import {
  type ProjectId,
  type ThreadCallEndReason,
  ThreadCallError,
  type ThreadCallEvent,
  type ThreadCallRef,
  type ThreadCallStartInput,
  type ThreadCallStartResult,
  type ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";

import { memberMayRunProject, ProjectMemberGrants } from "../auth/ProjectMemberGrants.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import { RuntimePolicyV2 } from "../orchestration-v2/RuntimePolicy.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

/** Who placed a call. The transport decides it from the session, never the payload. */
export type ThreadCallCaller =
  | { readonly kind: "owner" }
  | { readonly kind: "member"; readonly memberId: string };

/** How long a call outlives the last client following it, so a dropped socket can come back. */
export const THREAD_CALL_RECONNECT_GRACE = "20 seconds";

interface CallEntry {
  readonly callId: string;
  readonly threadId: ThreadId;
  readonly memberId: string | undefined;
  readonly ended: Deferred.Deferred<ThreadCallEndReason>;
  call: ProviderAdapter.ProviderAdapterV2RealtimeCall | undefined;
  watchers: number;
  grace: Fiber.Fiber<void> | undefined;
}

/**
 * Voice calls with a thread's agent, at most one per thread. The provider session holds the call;
 * this service only ties it to the people who may follow it. A member's call ends the moment they
 * lose the thread, and a call nobody follows ends after the reconnect grace.
 */
export class ThreadCallService extends Context.Service<
  ThreadCallService,
  {
    readonly start: (
      input: ThreadCallStartInput,
      caller: ThreadCallCaller,
    ) => Effect.Effect<ThreadCallStartResult, ThreadCallError>;
    readonly watch: (
      input: ThreadCallRef,
      caller: ThreadCallCaller,
    ) => Stream.Stream<ThreadCallEvent, ThreadCallError>;
    readonly hangup: (
      input: ThreadCallRef,
      caller: ThreadCallCaller,
    ) => Effect.Effect<void, ThreadCallError>;
  }
>()("t3/threadCall/ThreadCallService") {}

const callerMemberId = (caller: ThreadCallCaller) =>
  caller.kind === "member" ? caller.memberId : undefined;

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const runtimePolicy = yield* RuntimePolicyV2;
  const grants = yield* Effect.serviceOption(ProjectMemberGrants);
  const random = yield* SecureRandom.SecureRandom;
  const scope = yield* Effect.scope;
  const calls = new Map<ThreadId, CallEntry>();

  const fail = (threadId: ThreadId, reason: ThreadCallError["reason"]) =>
    new ThreadCallError({ threadId, reason });

  const end = Effect.fn("ThreadCallService.end")(function* (
    entry: CallEntry,
    reason: ThreadCallEndReason,
  ) {
    if (!(yield* Deferred.succeed(entry.ended, reason))) return;
    if (calls.get(entry.threadId) === entry) calls.delete(entry.threadId);
    const grace = entry.grace;
    entry.grace = undefined;
    if (grace !== undefined) yield* Fiber.interrupt(grace).pipe(Effect.forkIn(scope));
    // A provider error may leave the native session open, so only a clean close skips the stop.
    if (entry.call !== undefined && reason !== "provider-closed") yield* entry.call.stop;
  }, Effect.uninterruptible);

  const startGrace = Effect.fn("ThreadCallService.startGrace")(function* (entry: CallEntry) {
    if (entry.grace !== undefined || Deferred.isDoneUnsafe(entry.ended)) return;
    entry.grace = yield* Effect.sleep(THREAD_CALL_RECONNECT_GRACE).pipe(
      Effect.andThen(Effect.suspend(() => end(entry, "disconnected"))),
      Effect.forkIn(scope),
    );
  });

  const projectOf = (threadId: ThreadId) =>
    threads.getThreadLinkMetadata([threadId]).pipe(
      Effect.map((metadata) => metadata[threadId]?.projectId ?? null),
      Effect.orElseSucceed(() => null),
    );

  /** Completes once the thread is recorded in a project other than `projectId`, or can't be followed. */
  const leavesProject = (threadId: ThreadId, afterSequence: number, projectId: ProjectId) =>
    threads.streamStoredEventsFrom({ threadId, afterSequence }).pipe(
      Stream.filter(
        ({ event }) =>
          event.type.startsWith("thread.") &&
          Predicate.hasProperty(event.payload, "projectId") &&
          event.payload.projectId !== projectId,
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.ignore,
    );

  /** Completes once a member may no longer run the thread's agent: their role or the thread's project changed. */
  const accessLost = Effect.fn("ThreadCallService.accessLost")(function* (
    memberId: string,
    threadId: ThreadId,
  ) {
    while (true) {
      if (Option.isNone(grants)) return;
      // The cursor is read before the project, so a move committed in between is replayed.
      const afterSequence = yield* threads.getThreadEventSequence(threadId).pipe(Effect.option);
      if (Option.isNone(afterSequence)) return;
      const projectId = yield* projectOf(threadId);
      if (projectId === null || !(yield* memberMayRunProject(grants, memberId, projectId))) return;
      yield* Effect.raceFirst(
        grants.value.awaitChange(memberId),
        leavesProject(threadId, afterSequence.value, projectId),
      );
    }
  });

  const resolveRealtime = Effect.fn("ThreadCallService.resolveRealtime")(function* (
    threadId: ThreadId,
  ) {
    const projection = yield* threads
      .getThreadRecords(threadId, ["providerThreads", "providerSessions"])
      .pipe(Effect.mapError(() => fail(threadId, "not-found")));
    if (projection.thread.deletedAt != null) return yield* fail(threadId, "not-found");
    const providerThread =
      projection.providerThreads.find(
        (candidate) => candidate.id === projection.thread.activeProviderThreadId,
      ) ?? projection.providerThreads.at(-1);
    // A call joins the thread's conversation, so there must already be one to join.
    if (providerThread === undefined || providerThread.status === "error") {
      return yield* fail(threadId, "session-stopped");
    }
    const providerSessionId = providerThread.providerSessionId;
    const nativeThreadId = providerThread.nativeThreadRef?.nativeId;
    if (providerSessionId == null || nativeThreadId == null) {
      return yield* fail(threadId, "session-stopped");
    }
    // Sessions unload when idle and on restart; a call reopens it the way a new turn would.
    const runtime = yield* Effect.gen(function* () {
      const live = yield* providerSessions.get(providerSessionId);
      if (Option.isSome(live)) return live.value;
      const modelSelection = projection.thread.modelSelection;
      const existingSession = projection.providerSessions.find(
        (candidate) => candidate.id === providerSessionId,
      );
      return yield* providerSessions.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy: yield* runtimePolicy.resolve({ thread: projection.thread, modelSelection }),
        expectedDriver: providerThread.nativeThreadRef?.driver ?? providerThread.driver,
        initialNativeThreadId: nativeThreadId,
        ...(existingSession === undefined ? {} : { resumeFromSession: existingSession }),
        ...(providerThread.nativeMetadata?.itemIdentityVersion === undefined
          ? {}
          : {
              initialProviderItemIdentityVersion: providerThread.nativeMetadata.itemIdentityVersion,
            }),
      });
    }).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("Thread call could not open the provider session", { threadId, cause }),
      ),
      Effect.mapError(() => fail(threadId, "session-stopped")),
    );
    if (runtime.realtime === undefined) return yield* fail(threadId, "provider-unsupported");
    return { providerThread, realtime: runtime.realtime };
  });

  const start = Effect.fn("ThreadCallService.start")(function* (
    input: ThreadCallStartInput,
    caller: ThreadCallCaller,
  ) {
    if (calls.has(input.threadId)) return yield* fail(input.threadId, "busy");
    const callId = yield* random.uuidV4();
    // Only the negotiation may be interrupted: once the provider answered, the call must get its
    // watchers and grace timer, or an unreachable call would hold the thread forever.
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if (calls.has(input.threadId)) return yield* fail(input.threadId, "busy");
        const entry: CallEntry = {
          callId,
          threadId: input.threadId,
          memberId: callerMemberId(caller),
          ended: Deferred.makeUnsafe<ThreadCallEndReason>(),
          call: undefined,
          watchers: 0,
          grace: undefined,
        };
        // Held before the first yield, so a second start on the thread is refused while this negotiates.
        calls.set(input.threadId, entry);
        const negotiated = yield* restore(
          Effect.gen(function* () {
            const { providerThread, realtime } = yield* resolveRealtime(input.threadId);
            return yield* realtime.start({
              threadId: input.threadId,
              providerThread,
              offerSdp: input.offerSdp,
            });
          }),
        ).pipe(
          Effect.mapError((cause) =>
            cause._tag === "ThreadCallError" ? cause : fail(input.threadId, "negotiation-failed"),
          ),
          Effect.onError(() =>
            Effect.sync(() => {
              if (calls.get(input.threadId) === entry) calls.delete(input.threadId);
            }),
          ),
        );
        entry.call = negotiated;
        if (Deferred.isDoneUnsafe(entry.ended)) {
          yield* negotiated.stop;
          return yield* fail(input.threadId, "not-found");
        }
        yield* negotiated.closed.pipe(
          Effect.flatMap((closed) =>
            end(entry, closed === "error" ? "provider-error" : "provider-closed"),
          ),
          Effect.raceFirst(Deferred.await(entry.ended).pipe(Effect.asVoid)),
          Effect.forkIn(scope),
        );
        if (entry.memberId !== undefined) {
          yield* accessLost(entry.memberId, input.threadId).pipe(
            Effect.andThen(end(entry, "access-revoked")),
            Effect.raceFirst(Deferred.await(entry.ended).pipe(Effect.asVoid)),
            Effect.forkIn(scope),
          );
        }
        yield* startGrace(entry);
        return { callId: entry.callId, answerSdp: negotiated.answerSdp };
      }),
    );
  });

  /** A member reaches only calls it placed; the owner reaches every call. */
  const find = (input: ThreadCallRef, caller: ThreadCallCaller) => {
    const entry = calls.get(input.threadId);
    return entry === undefined ||
      entry.callId !== input.callId ||
      entry.call === undefined ||
      (caller.kind === "member" && entry.memberId !== caller.memberId)
      ? Effect.fail(fail(input.threadId, "not-found"))
      : Effect.succeed(entry);
  };

  const watch = (input: ThreadCallRef, caller: ThreadCallCaller) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const entry = yield* find(input, caller);
        yield* Effect.acquireRelease(
          Effect.gen(function* () {
            entry.watchers += 1;
            const grace = entry.grace;
            entry.grace = undefined;
            if (grace !== undefined) yield* Fiber.interrupt(grace);
          }),
          () =>
            Effect.suspend(() => {
              entry.watchers -= 1;
              return entry.watchers === 0 ? startGrace(entry) : Effect.void;
            }),
        );
        return Stream.concat(
          Stream.make<[ThreadCallEvent]>({ type: "live" }),
          Stream.fromEffect(
            Deferred.await(entry.ended).pipe(
              Effect.map((reason): ThreadCallEvent => ({ type: "ended", reason })),
            ),
          ),
        );
      }),
    );

  const hangup = Effect.fn("ThreadCallService.hangup")(function* (
    input: ThreadCallRef,
    caller: ThreadCallCaller,
  ) {
    const entry = yield* find(input, caller);
    yield* end(entry, "hangup");
  });

  return ThreadCallService.of({ start, watch, hangup });
});

export const layer = Layer.effect(ThreadCallService, make);
