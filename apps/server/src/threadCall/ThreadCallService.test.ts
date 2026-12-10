import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  ProjectId,
  type ThreadCallError,
  type ThreadCallEvent,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { type MemberEntry, ProjectMemberGrants } from "../auth/ProjectMemberGrants.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import { RuntimePolicyV2 } from "../orchestration-v2/RuntimePolicy.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadCallService from "./ThreadCallService.ts";

const threadId = ThreadId.make("thread-call");
const projectId = ProjectId.make("project-call");
const owner = { kind: "owner" } as const;
const ana = { kind: "member", memberId: "ana" } as const;
const bea = { kind: "member", memberId: "bea" } as const;

const makeHarness = Effect.fn("makeHarness")(function* (options?: {
  readonly realtime?: false;
  readonly live?: false;
  readonly conversation?: false;
}) {
  const providerClosed = yield* Deferred.make<"closed" | "error">();
  const grantsChanged = { current: yield* Deferred.make<void>() };
  const threadProject = { current: projectId };
  const threadEvents = yield* Queue.unbounded<never>();
  const moveThread = (next: ProjectId) =>
    Effect.gen(function* () {
      threadProject.current = next;
      yield* Queue.offer(threadEvents, {
        event: { type: "thread.meta-updated", threadId, payload: { projectId: next } },
      } as never);
    });
  const roles = new Map<string, MemberEntry["roles"]>([
    ["ana", new Map([[projectId, "editor"]])],
    ["bea", new Map([[projectId, "editor"]])],
  ]);
  const native = {
    starts: 0,
    stops: 0,
    offers: [] as Array<string>,
    opens: [] as Array<string | undefined>,
    stopped: yield* Deferred.make<void>(),
  };
  const runtime = (
    options?.realtime === false
      ? {}
      : {
          realtime: {
            start: ({ offerSdp }: { readonly offerSdp: string }) =>
              Effect.sync(() => {
                native.starts += 1;
                native.offers.push(offerSdp);
                return {
                  answerSdp: "answer-sdp",
                  closed: Deferred.await(providerClosed),
                  stop: Effect.sync(() => void (native.stops += 1)).pipe(
                    Effect.andThen(Deferred.succeed(native.stopped, undefined)),
                  ),
                };
              }),
          },
        }
  ) as never;
  const layer = ThreadCallService.layer.pipe(
    Layer.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadRecords: () =>
          Effect.succeed({
            thread: { activeProviderThreadId: "provider-thread", modelSelection: {} },
            providerThreads: [
              {
                id: "provider-thread",
                providerSessionId: "session",
                driver: "codex",
                nativeThreadRef:
                  options?.conversation === false ? null : { driver: "codex", nativeId: "native" },
              },
            ],
            providerSessions: [],
          } as never),
        getThreadLinkMetadata: () =>
          Effect.sync(() => ({ [threadId]: { projectId: threadProject.current } }) as never),
        getThreadEventSequence: () => Effect.succeed(0),
        streamStoredEventsFrom: () => Stream.fromQueue(threadEvents),
      }),
    ),
    Layer.provide(
      Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
        get: () => Effect.succeed(options?.live === false ? Option.none() : Option.some(runtime)),
        open: (input) =>
          Effect.sync(() => {
            native.opens.push(input.initialNativeThreadId);
            return runtime;
          }),
      }),
    ),
    Layer.provide(Layer.mock(RuntimePolicyV2)({ resolve: () => Effect.succeed({} as never) })),
    Layer.provide(
      Layer.mock(ProjectMemberGrants)({
        member: (memberId) =>
          Effect.sync(() => {
            const memberRoles = roles.get(memberId);
            return memberRoles === undefined
              ? Option.none()
              : Option.some({ name: memberId, createdAt: "", roles: memberRoles } as never);
          }),
        awaitChange: () => Effect.suspend(() => Deferred.await(grantsChanged.current)),
      }),
    ),
    Layer.provide(NodeCrypto.layer),
  );
  const service = Context.get(yield* Layer.build(layer), ThreadCallService.ThreadCallService);
  const changeGrants = (memberId: string, next: MemberEntry["roles"] | undefined) =>
    Effect.gen(function* () {
      if (next === undefined) roles.delete(memberId);
      else roles.set(memberId, next);
      const changed = grantsChanged.current;
      grantsChanged.current = yield* Deferred.make<void>();
      yield* Deferred.succeed(changed, undefined);
    });
  return { service, native, providerClosed, changeGrants, moveThread };
});

/** Follows a call and returns once the stream is attached, i.e. its first event arrived. */
const collect = Effect.fn("collect")(function* (
  stream: Stream.Stream<ThreadCallEvent, ThreadCallError>,
) {
  const attached = yield* Deferred.make<void>();
  const fiber = yield* stream.pipe(
    Stream.tap(() => Deferred.succeed(attached, undefined)),
    Stream.runCollect,
    Effect.forkChild,
  );
  yield* Deferred.await(attached);
  return fiber;
});

describe("ThreadCallService", () => {
  it.effect("a hangup ends the call once and stops the provider once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { service, native } = yield* makeHarness();
        const { callId, answerSdp } = yield* service.start({ threadId, offerSdp: "offer" }, owner);
        assert.strictEqual(answerSdp, "answer-sdp");
        assert.deepStrictEqual(native.offers, ["offer"]);
        const events = yield* collect(service.watch({ threadId, callId }, owner));
        yield* service.hangup({ threadId, callId }, owner);
        assert.deepStrictEqual(yield* Fiber.join(events), [
          { type: "live" },
          { type: "ended", reason: "hangup" },
        ]);
        assert.strictEqual(native.stops, 1);
        const again = yield* service.hangup({ threadId, callId }, owner).pipe(Effect.flip);
        assert.strictEqual(again.reason, "not-found");
        assert.strictEqual(native.stops, 1);
      }),
    ),
  );

  it.effect("one call per thread, on a conversation whose session supports calls", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { service } = yield* makeHarness();
        yield* service.start({ threadId, offerSdp: "offer" }, owner);
        const busy = yield* service.start({ threadId, offerSdp: "offer" }, ana).pipe(Effect.flip);
        assert.strictEqual(busy.reason, "busy");

        const unsupported = yield* (yield* makeHarness({ realtime: false })).service
          .start({ threadId, offerSdp: "offer" }, owner)
          .pipe(Effect.flip);
        assert.strictEqual(unsupported.reason, "provider-unsupported");
        const noConversation = yield* (yield* makeHarness({ conversation: false })).service
          .start({ threadId, offerSdp: "offer" }, owner)
          .pipe(Effect.flip);
        assert.strictEqual(noConversation.reason, "session-stopped");

        const unloaded = yield* makeHarness({ live: false });
        yield* unloaded.service.start({ threadId, offerSdp: "offer" }, owner);
        assert.deepStrictEqual(unloaded.native.opens, ["native"]);
        assert.strictEqual(unloaded.native.starts, 1);
      }),
    ),
  );

  it.effect("a member reaches only its own call; the owner reaches every call", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { service, native } = yield* makeHarness();
        const { callId } = yield* service.start({ threadId, offerSdp: "offer" }, ana);
        const watched = yield* service
          .watch({ threadId, callId }, bea)
          .pipe(Stream.runCollect, Effect.flip);
        assert.strictEqual(watched.reason, "not-found");
        const hungUp = yield* service.hangup({ threadId, callId }, bea).pipe(Effect.flip);
        assert.strictEqual(hungUp.reason, "not-found");
        assert.strictEqual(native.stops, 0);
        yield* service.hangup({ threadId, callId }, owner);
        assert.strictEqual(native.stops, 1);
      }),
    ),
  );

  it.effect("a member who loses the thread is hung up at once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { service, native, changeGrants } = yield* makeHarness();
        const { callId } = yield* service.start({ threadId, offerSdp: "offer" }, ana);
        const events = yield* collect(service.watch({ threadId, callId }, ana));
        yield* changeGrants("ana", new Map([[projectId, "editor"]]));
        yield* Effect.yieldNow;
        assert.strictEqual(native.stops, 0);
        yield* changeGrants("ana", new Map([[projectId, "viewer"]]));
        assert.deepStrictEqual(yield* Fiber.join(events), [
          { type: "live" },
          { type: "ended", reason: "access-revoked" },
        ]);
        assert.strictEqual(native.stops, 1);
      }),
    ),
  );

  it.effect("a member is hung up once the thread moves to a project they can't run", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { service, native, moveThread } = yield* makeHarness();
        const { callId } = yield* service.start({ threadId, offerSdp: "offer" }, ana);
        const events = yield* collect(service.watch({ threadId, callId }, ana));
        yield* moveThread(ProjectId.make("project-elsewhere"));
        assert.deepStrictEqual(yield* Fiber.join(events), [
          { type: "live" },
          { type: "ended", reason: "access-revoked" },
        ]);
        yield* Deferred.await(native.stopped);
        assert.strictEqual(native.stops, 1);
      }),
    ),
  );

  it.effect(
    "a call nobody follows ends after the reconnect grace; a returning client keeps it",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { service, native } = yield* makeHarness();
          const { callId } = yield* service.start({ threadId, offerSdp: "offer" }, owner);
          yield* TestClock.adjust("15 seconds");
          const first = yield* collect(
            service.watch({ threadId, callId }, owner).pipe(Stream.take(1)),
          );
          assert.deepStrictEqual(yield* Fiber.join(first), [{ type: "live" }]);
          yield* TestClock.adjust("15 seconds");
          const returning = yield* collect(service.watch({ threadId, callId }, owner));
          yield* TestClock.adjust("60 seconds");
          assert.strictEqual(native.stops, 0);
          yield* Fiber.interrupt(returning);
          yield* TestClock.adjust(ThreadCallService.THREAD_CALL_RECONNECT_GRACE);
          assert.strictEqual(native.stops, 1);
          const gone = yield* service.hangup({ threadId, callId }, owner).pipe(Effect.flip);
          assert.strictEqual(gone.reason, "not-found");
        }),
      ),
  );

  it.effect.each(["closed", "error"] as const)(
    "the provider ending the call (%s) frees the thread, and only an error still sends a stop",
    (outcome) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { service, native, providerClosed } = yield* makeHarness();
          const { callId } = yield* service.start({ threadId, offerSdp: "offer" }, owner);
          const events = yield* collect(service.watch({ threadId, callId }, owner));
          yield* Deferred.succeed(providerClosed, outcome);
          assert.deepStrictEqual(yield* Fiber.join(events), [
            { type: "live" },
            { type: "ended", reason: outcome === "error" ? "provider-error" : "provider-closed" },
          ]);
          assert.strictEqual(native.stops, outcome === "error" ? 1 : 0);
          yield* service.start({ threadId, offerSdp: "again" }, owner);
          assert.strictEqual(native.starts, 2);
        }),
      ),
  );
});
