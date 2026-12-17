// @effect-diagnostics globalJsonInEffect:off - the in-memory sideband and tool replies speak raw JSON frames.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  CloudSpeechError,
  ProjectId,
  type ThreadCallError,
  type ThreadCallEvent,
  type ThreadCallStartResult,
  ThreadId,
} from "@t3tools/contracts";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";

import { type MemberEntry, ProjectMemberGrants } from "../auth/ProjectMemberGrants.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import { RuntimePolicyV2 } from "../orchestration-v2/RuntimePolicy.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as CloudSpeech from "../speech/CloudSpeech.ts";
import * as OpenAiRealtimeVoice from "./OpenAiRealtimeVoice.ts";
import * as ThreadCallService from "./ThreadCallService.ts";

export const threadId = ThreadId.make("thread-call");
export const projectId = ProjectId.make("project-call");
export const owner = { kind: "owner" } as const;
export const ana = { kind: "member", memberId: "ana" } as const;
export const bea = { kind: "member", memberId: "bea" } as const;
/** The refusal a contaminated call gets before it reads anything the model said. */
export const NOT_SENT_QUOTED =
  "Not sent: the person hasn't asked for anything since the last result. Wait for them to ask.";

export type TestSockets = Array<TestWebSocket> & { readonly changes: Queue.Queue<void> };
export type SocketEvent = { readonly code?: number; readonly data?: unknown };
export type SocketListener = (event: SocketEvent) => void;

/** The sideband in memory: it records what the server writes and emits the provider's frames. */
export class TestWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;

  readyState = TestWebSocket.CONNECTING;
  readonly sent: Array<string> = [];
  readonly sentChanges: Queue.Queue<void>;
  private readonly listeners = new Map<string, Set<SocketListener>>();

  constructor(sentChanges: Queue.Queue<void>) {
    this.sentChanges = sentChanges;
  }

  addEventListener(type: string, listener: SocketListener) {
    const listeners = this.listeners.get(type) ?? new Set<SocketListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: SocketListener) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string) {
    this.sent.push(data);
    Queue.offerUnsafe(this.sentChanges, undefined);
  }

  close(code = 1000) {
    if (this.readyState === TestWebSocket.CLOSED) return;
    this.readyState = TestWebSocket.CLOSED;
    this.emit("close", { code });
  }

  open() {
    this.readyState = TestWebSocket.OPEN;
    this.emit("open", {});
  }

  /** One event from the provider, as the sideband carries it. */
  frame(event: unknown) {
    this.emit("message", { data: JSON.stringify(event) });
  }

  private emit(type: string, event: SocketEvent) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

/** One frame the server wrote to the provider. */
export interface SentFrame {
  readonly type: string;
  readonly response?: { readonly tool_choice?: string };
  readonly item?: {
    readonly type?: string;
    readonly role?: string;
    readonly call_id?: string;
    readonly output?: string;
    readonly content?: ReadonlyArray<{ readonly text?: string }>;
  };
}

const sentFrames = (socket: TestWebSocket) =>
  socket.sent.map((text) => JSON.parse(text) as SentFrame);

export const makeHarness = Effect.fn("makeHarness")(function* (options?: {
  readonly realtime?: false;
  readonly live?: false;
  readonly conversation?: false;
  /** The thread's agent has no voice of its own, so OpenAI lends one. */
  readonly openai?: true;
  readonly openaiKey?: false;
  /** The thread's provider instance was disabled or deleted, so none resolves. */
  readonly instance?: false;
  /** The assistant text the thread's last run reports as its result. */
  readonly assistantText?: string;
  /** The thread's pending runtime requests, as read by the task follower. */
  readonly runtimeRequests?: () => ReadonlyArray<{ readonly status: string }>;
  /** The first stored-event subscription fails, as a stream that dies while the thread lives would. */
  readonly streamFailsOnce?: true;
  /** Every stored-event subscription fails at once, as a stream that can't be read does. */
  readonly streamFailsAlways?: true;
  /** The task follower's link-metadata reads at these 1-based positions fail. */
  readonly followLinkMetadataReadFailures?: ReadonlyArray<number>;
  /** The task follower's wait reads at these 1-based positions fail. */
  readonly followWaitReadFailures?: ReadonlyArray<number>;
  /** Every wait the task follower makes fails, as a projection that can't be read does. */
  readonly followWaitReadFailsAlways?: true;
  /** The mock voice parks after its start until the test releases it. */
  readonly voiceGated?: true;
  /** Runs the real OpenAI adapter behind the service over an in-memory sideband. */
  readonly voice?: "real";
  /** The provider's first stop dies, as an adapter failure would during a hangup. */
  readonly stopFailsOnce?: true;
  /** Builds the service layer into this scope instead of the test's. */
  readonly scope?: Scope.Scope;
}) {
  const providerClosed = yield* Deferred.make<"closed" | "error">();
  // The mock voice parks inside its start when a test gates it, so a negotiation can outlive the service.
  const negotiation = {
    entered: yield* Deferred.make<void>(),
    release: yield* Deferred.make<void>(),
  };
  const sockets: TestSockets = Object.assign([] as Array<TestWebSocket>, {
    changes: yield* Queue.unbounded<void>(),
  });
  const socketFrames = yield* Queue.unbounded<void>();
  const providerRequests: Array<string> = [];
  const providerClient = HttpClient.make((request) => {
    const path = new URL(request.url).pathname;
    providerRequests.push(`${request.method} ${path}`);
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        path.endsWith("/hangup")
          ? new Response("", { status: 200 })
          : new Response("provider-answer", {
              status: 201,
              headers: { location: "/v1/realtime/calls/rtc_1" },
            }),
      ),
    );
  });
  const grantsChanged = { current: yield* Deferred.make<void>() };
  const threadProject = { current: projectId };
  // Disarmed until a test arms it, then parks the first metadata read until the test releases it.
  const gate = {
    armed: false,
    entered: yield* Deferred.make<void>(),
    release: yield* Deferred.make<void>(),
  };
  const armGate = Effect.sync(() => {
    gate.armed = true;
  });
  // Every watcher of the thread sees every event, including ones from before it subscribed.
  const threadEvents = yield* PubSub.unbounded<never>({ replay: 16 });
  const moveThread = (next: ProjectId) =>
    Effect.gen(function* () {
      threadProject.current = next;
      yield* PubSub.publish(threadEvents, {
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
  type RunEnd = "running" | "completed" | "failed" | "waiting";
  const runs = new Map<string, Deferred.Deferred<RunEnd>>();
  const lent = {
    starts: [] as Array<{ readonly offerSdp: string; readonly instructions: string }>,
    stops: 0,
    replies: [] as Array<{ readonly id: string; readonly output: unknown }>,
    tells: yield* Queue.unbounded<string>(),
    quoted: yield* Queue.unbounded<string>(),
    toolCalls: yield* Queue.unbounded<OpenAiRealtimeVoice.VoiceToolCall>(),
    closed: yield* Deferred.make<"closed" | "error">(),
    sends: [] as Array<ThreadManagement.ThreadManagementSendInput>,
    replied: yield* Queue.unbounded<void>(),
  };
  const sent = yield* Queue.unbounded<ThreadManagement.ThreadManagementSendInput>();
  const streamFailure = {
    /** A watcher is attached before the test releases this, so the failure can't end an unwatched call. */
    release: yield* Deferred.make<void>(),
    /** The one failing subscription has been handed out, so the next read of the thread is a retry. */
    happened: false,
    reread: yield* Deferred.make<void>(),
  };
  const streamAttempts = { count: 0 };
  const followReads = { started: false, linkMetadata: 0, wait: 0 };
  const projectionLoadError = () =>
    new ThreadManagement.ThreadManagementProjectionLoadError({
      projectId,
      threadId,
      cause: new Error("projection unavailable"),
    });
  const deleteThread = PubSub.publish(threadEvents, {
    event: { type: "thread.deleted", threadId, payload: {} },
  } as never);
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
                  stop: Effect.sync(() => {
                    native.stops += 1;
                    if (options?.stopFailsOnce && native.stops === 1) {
                      throw new Error("provider stop failed");
                    }
                  }).pipe(Effect.andThen(Deferred.succeed(native.stopped, undefined))),
                };
              }),
          },
        }
  ) as never;
  const layer = ThreadCallService.layer.pipe(
    Layer.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadRecords: (_threadId, fields) =>
          Effect.gen(function* () {
            // The deletion watcher reads the whole thread, and only after its subscription ended.
            if (streamFailure.happened && fields.length === 0) {
              yield* Deferred.succeed(streamFailure.reread, undefined);
            }
            return {
              thread: {
                activeProviderThreadId: "provider-thread",
                modelSelection: { instanceId: "agent" },
              },
              ...(fields.includes("turnItems" as never)
                ? {
                    messages: [],
                    providerTurns: [],
                    turnItems: [
                      {
                        id: "item",
                        type: "assistant_message",
                        runId: "run-1",
                        ordinal: 1,
                        status: "completed",
                        text: options?.assistantText ?? "Tests pass.",
                      },
                    ],
                  }
                : {}),
              runtimeRequests: options?.runtimeRequests?.() ?? [],
              providerThreads: [
                {
                  id: "provider-thread",
                  providerSessionId: "session",
                  driver: "codex",
                  nativeThreadRef:
                    options?.conversation === false
                      ? null
                      : { driver: "codex", nativeId: "native" },
                },
              ],
              providerSessions: [],
            } as never;
          }),
        getThreadLinkMetadata: () =>
          Effect.gen(function* () {
            if (followReads.started) {
              followReads.linkMetadata += 1;
              if (
                options?.followLinkMetadataReadFailures?.includes(followReads.linkMetadata) === true
              ) {
                return yield* Effect.fail(projectionLoadError() as never);
              }
            }
            if (gate.armed) {
              gate.armed = false;
              yield* Deferred.succeed(gate.entered, undefined);
              yield* Deferred.await(gate.release);
            }
            return { [threadId]: { projectId: threadProject.current } } as never;
          }),
        getThreadEventSequence: () => Effect.succeed(0),
        streamStoredEventsFrom: () => {
          streamAttempts.count += 1;
          if (options?.streamFailsAlways === true) return Stream.fail(undefined as never);
          if (options?.streamFailsOnce === true && !streamFailure.happened) {
            streamFailure.happened = true;
            // The stream lives until the test releases it, then dies under the watcher.
            return Stream.fromEffect(Deferred.await(streamFailure.release)).pipe(
              Stream.drain,
              Stream.concat(Stream.fail(undefined as never)),
            );
          }
          return Stream.fromPubSub(threadEvents);
        },
        sendToThread: (input) =>
          Effect.gen(function* () {
            followReads.started = true;
            lent.sends.push(input);
            const runId = `run-${lent.sends.length}`;
            runs.set(runId, yield* Deferred.make<RunEnd>());
            yield* Queue.offer(sent, input);
            return { delivery: "started", run: { id: runId } } as never;
          }),
        // A wait ends with the run's state at the end of its slice and opens the next one.
        waitForThread: (input) => {
          followReads.wait += 1;
          if (
            options?.followWaitReadFailsAlways === true ||
            options?.followWaitReadFailures?.includes(followReads.wait) === true
          ) {
            return Effect.fail(projectionLoadError());
          }
          return Deferred.await(runs.get(input.runId!)!).pipe(
            Effect.tap(() =>
              Deferred.make<RunEnd>().pipe(Effect.map((next) => void runs.set(input.runId!, next))),
            ),
            Effect.map(
              (status) =>
                ({
                  run: { id: input.runId, status, activeAttemptId: null },
                  timedOut: status === "waiting",
                }) as never,
            ),
          );
        },
      }),
    ),
    Layer.provide(
      Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
        getInstance: () =>
          Effect.succeed(
            options?.instance === false
              ? undefined
              : ({
                  displayName: "Claude",
                  driverKind: "claudeAgent",
                  orchestrationAdapter: {
                    nativeVoice: options?.openai !== true && options?.voice !== "real",
                  },
                } as never),
          ),
      }),
    ),
    Layer.provide(
      Layer.mock(CloudSpeech.CloudSpeech)({
        apiKey: (provider) =>
          options?.openaiKey === false
            ? Effect.fail(new CloudSpeechError({ provider, reason: "missing-key" }))
            : Effect.succeed(Redacted.make("sk-test")),
      }),
    ),
    Layer.provide(
      options?.voice === "real"
        ? OpenAiRealtimeVoice.layer.pipe(
            Layer.provide(Layer.succeed(HttpClient.HttpClient, providerClient)),
            Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
            Layer.provide(
              Layer.succeed(Socket.WebSocketConstructor)(() => {
                const socket = new TestWebSocket(socketFrames);
                sockets.push(socket);
                Queue.offerUnsafe(sockets.changes, undefined);
                return socket as never;
              }),
            ),
          )
        : Layer.succeed(OpenAiRealtimeVoice.OpenAiRealtimeVoice)({
            start: ({ offerSdp, instructions }) =>
              Effect.gen(function* () {
                lent.starts.push({ offerSdp, instructions });
                if (options?.voiceGated === true) {
                  yield* Deferred.succeed(negotiation.entered, undefined);
                  yield* Deferred.await(negotiation.release);
                }
                return {
                  answerSdp: "openai-answer",
                  closed: Deferred.await(lent.closed),
                  toolCalls: Stream.fromQueue(lent.toolCalls),
                  reply: (id, output) =>
                    Effect.sync(() => lent.replies.push({ id, output: JSON.parse(output) })).pipe(
                      Effect.andThen(Queue.offer(lent.replied, undefined)),
                    ),
                  tell: (note) => Queue.offer(lent.tells, note).pipe(Effect.asVoid),
                  tellQuoted: (text) => Queue.offer(lent.quoted, text).pipe(Effect.asVoid),
                  stop: Effect.sync(() => void (lent.stops += 1)),
                };
              }),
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
  const context =
    options?.scope === undefined
      ? yield* Layer.build(layer)
      : yield* Layer.buildWithScope(layer, options.scope);
  const service = Context.get(context, ThreadCallService.ThreadCallService);
  const setRoles = (memberId: string, next: MemberEntry["roles"] | undefined) =>
    Effect.sync(() => {
      if (next === undefined) roles.delete(memberId);
      else roles.set(memberId, next);
    });
  const changeGrants = (memberId: string, next: MemberEntry["roles"] | undefined) =>
    Effect.gen(function* () {
      yield* setRoles(memberId, next);
      const changed = grantsChanged.current;
      grantsChanged.current = yield* Deferred.make<void>();
      yield* Deferred.succeed(changed, undefined);
    });
  const finishRun = (runId: string, status: RunEnd) =>
    Effect.suspend(() => Deferred.succeed(runs.get(runId)!, status));
  return {
    service,
    native,
    providerClosed,
    changeGrants,
    setRoles,
    streamAttempts,
    moveThread,
    deleteThread,
    lent,
    sent,
    gate,
    armGate,
    finishRun,
    streamFailure,
    negotiation,
    sockets,
    providerRequests,
  };
});

/** Follows a call and returns once the stream is attached, i.e. its first event arrived. */
export const collect = Effect.fn("collect")(function* (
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

/** The fake sideband the call opens, once the adapter has created it. */
const awaitSocket = Effect.fn("awaitSocket")(function* (sockets: TestSockets) {
  for (;;) {
    const socket = sockets[0];
    if (socket !== undefined) return socket;
    yield* Queue.take(sockets.changes);
  }
});

/** Starts a call on the real adapter: it answers only once the sideband socket opens. */
export const openCall = Effect.fn("openCall")(function* (
  starting: Effect.Effect<ThreadCallStartResult, ThreadCallError>,
  sockets: TestSockets,
) {
  const fiber = yield* Effect.forkChild(starting);
  const socket = yield* awaitSocket(sockets);
  socket.open();
  return { call: yield* Fiber.join(fiber), socket };
});

/** The first frame the server wrote that matches, waiting for it to be written. */
export const awaitFrame = Effect.fn("awaitFrame")(function* (
  socket: TestWebSocket,
  match: (frame: SentFrame) => boolean,
) {
  for (;;) {
    const frame = sentFrames(socket).find(match);
    if (frame !== undefined) return frame;
    yield* Queue.take(socket.sentChanges);
  }
});

/** The output the server answered a tool call with. */
export const toolReply = Effect.fn("toolReply")(function* (socket: TestWebSocket, callId: string) {
  const frame = yield* awaitFrame(
    socket,
    (candidate) =>
      candidate.type === "conversation.item.create" &&
      candidate.item?.type === "function_call_output" &&
      candidate.item.call_id === callId,
  );
  return JSON.parse(frame.item?.output ?? "") as unknown;
});

/** The voice asks the agent for something, as the provider reports it. */
export const askAgent = (socket: TestWebSocket, callId: string, instruction: string) =>
  Effect.sync(() =>
    socket.frame({
      type: "response.function_call_arguments.done",
      call_id: callId,
      name: "send_to_agent",
      arguments: JSON.stringify({ instruction }),
    }),
  );
