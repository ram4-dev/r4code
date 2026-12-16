import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, vi } from "@effect/vitest";
import * as TestClock from "effect/testing/TestClock";
import {
  ChatAttachmentId,
  COMPOSER_CONTEXT_TERMINAL_TEXT_MAX_CHARS,
  ComposerContextId,
  CommandId,
  EnvironmentId,
  MessageId,
  EventId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RuntimeRequestId,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  ThreadId,
  TurnItemId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type ProjectBot,
  UNATTRIBUTABLE_MEMBER_ID,
} from "@t3tools/contracts";
import {
  expandAssistantCitationsForProvider,
  serializeAssistantCitation,
} from "@t3tools/shared/assistantCitations";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import { DispatchModeLimit } from "./DispatchModeLimit.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { revocableEditor } from "./testkit/memberGrants.ts";
import {
  BOT_RUN_WINDOW_CLOSED,
  BOT_THREAD_TAKES_NO_MESSAGES,
  ProjectBotRegistry,
} from "../bots/ProjectBotRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import { userFacingDispatchErrorMessage } from "./UserFacingErrors.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };

it.effect.each(
  (
    [
      [false, "during delivery"],
      [false, "before dispatch"],
      [true, "after delivery"],
      [true, "without native steering"],
      [true, "with interrupting native steering"],
      [true, "settled only"],
      [false, "during continuation"],
      ["question", "during delivery"],
    ] as const
  ).map(([kind, timing]) => ({
    mailbox: kind === true,
    question: kind === "question",
    timing,
    label:
      kind === "question" ? "delegated task question" : kind ? "mailbox notification" : "steering",
  })),
)("delivers $label when completion wins $timing", ({ mailbox, question, timing }) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace(`steering-completion-${timing.replaceAll(" ", "-")}`);
    const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
    const started: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
    const steerEntered = yield* Deferred.make<void>();
    const rejectSteer = yield* Deferred.make<void>();
    let steerCalls = 0;
    const capabilities = {
      ...CodexProviderCapabilitiesV2,
      turns: {
        ...CodexProviderCapabilitiesV2.turns,
        supportsActiveSteering: timing !== "without native steering",
        activeSteeringInterruptsTools: timing === "with interrupting native steering",
      },
    };
    const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
      instanceId,
      driver,
      getCapabilities: () => Effect.succeed(capabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: (input) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          return {
            instanceId,
            driver,
            providerSessionId: input.providerSessionId,
            providerSession: {
              id: input.providerSessionId,
              driver,
              providerInstanceId: instanceId,
              status: "ready",
              cwd,
              model: modelSelection.model,
              capabilities,
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
            events: Stream.fromQueue(events),
            ensureThread: ({ threadId }) =>
              Effect.succeed({
                id: ProviderThreadId.make(`provider-thread:${threadId}`),
                driver,
                providerInstanceId: instanceId,
                providerSessionId: input.providerSessionId,
                appThreadId: threadId,
                ownerNodeId: null,
                nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              }),
            resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
            startTurn: (turn) =>
              Effect.gen(function* () {
                started.push(turn);
                yield* Queue.offer(events, {
                  type: "provider_turn.updated",
                  driver,
                  providerTurn: {
                    id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                    providerThreadId: turn.providerThread.id,
                    nodeId: turn.rootNodeId,
                    runAttemptId: turn.attemptId,
                    nativeTurnRef: {
                      driver,
                      nativeId: `native:${turn.attemptId}`,
                      strength: "strong",
                    },
                    ordinal: turn.providerTurnOrdinal,
                    status: "running",
                    startedAt: now,
                    completedAt: null,
                  },
                });
              }),
            steerTurn: (turn) =>
              Effect.gen(function* () {
                steerCalls += 1;
                if (timing === "after delivery" || timing === "during continuation") return;
                yield* Deferred.succeed(steerEntered, undefined);
                yield* Deferred.await(rejectSteer);
                return yield* new ProviderAdapter.ProviderAdapterSteerRunError({
                  driver,
                  providerThreadId: turn.providerThread.id,
                  providerTurnId: turn.providerTurnId,
                  cause: "turn already completed",
                });
              }),
            interruptTurn: () => Effect.void,
            respondToRuntimeRequest: () => Effect.void,
            readThreadSnapshot: () => Effect.die("unused"),
            rollbackThread: () => Effect.die("unused"),
            forkThread: () => Effect.die("unused"),
          };
        }),
    };
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make("thread:steering-completion");
      const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
        orchestrator.streamDomainEvents.pipe(
          Stream.filter(predicate),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make("project:steering-completion"),
        title: "Steering race",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("first"),
        threadId,
        messageId: MessageId.make("message:first"),
        text: "first",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const running = yield* watch(
        (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
      );
      yield* worker.drain();
      yield* Fiber.join(running);
      const first = started[0]!;
      const messageId = MessageId.make("message:steering");
      const taskId = NodeId.make("task:mailbox");
      if (mailbox) {
        const sink = yield* EventSink.EventSinkV2;
        const current = yield* orchestrator.getThreadProjection(threadId);
        const parentRun = current.runs.find((run) => run.id === first.runId)!;
        const now = yield* DateTime.now;
        yield* sink.write({
          events: [
            {
              id: EventId.make("mailbox:cohort"),
              type: "run.updated",
              threadId,
              runId: first.runId,
              occurredAt: now,
              payload: {
                ...parentRun,
                delegatedCompletion: {
                  disposition: "open",
                  nextGeneration: 2,
                  delivery: { generation: 1, messageId, taskIds: [taskId] },
                },
              },
            },
            {
              id: EventId.make("mailbox:task"),
              type: "subagent.updated",
              threadId,
              runId: first.runId,
              nodeId: taskId,
              occurredAt: now,
              payload: {
                id: taskId,
                threadId,
                runId: first.runId,
                parentNodeId: first.rootNodeId,
                origin: "app_owned",
                createdBy: "agent",
                driver,
                providerInstanceId: instanceId,
                providerThreadId: null,
                childThreadId: null,
                nativeTaskRef: null,
                prompt: "Do background work",
                title: "Background test",
                model: null,
                completionWake: timing === "settled only" ? "settled_only" : "always",
                completionDelivery: { state: "claimed", observedByRunId: null },
                status: "completed",
                result: "done",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
              },
            },
          ],
        });
      }
      if (question) {
        const { thread } = yield* orchestrator.getThreadProjection(threadId);
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: EventId.make("event:composer-selection"),
              type: "thread.model-selection-updated",
              threadId,
              providerInstanceId: instanceId,
              occurredAt: yield* DateTime.now,
              payload: { ...thread, modelSelection: composerSelection },
            },
          ],
        });
      }
      const dispatchSteer = orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("steer"),
        threadId,
        messageId,
        text: "fix the popover",
        attachments: [
          {
            type: "image",
            id: "steering-screenshot",
            name: "image.png",
            mimeType: "image/png",
            sizeBytes: 10,
          },
        ],
        dispatchMode:
          mailbox || question
            ? { type: "queue_after_active" }
            : { type: "steer_active", targetRunId: first.runId },
        createdBy: mailbox || question ? "agent" : "user",
        creationSource: mailbox || question ? "server" : "web",
        ...(question
          ? {
              notification: {
                source: { kind: "delegated_task", taskIds: [taskId] },
                outcome: "updated",
                summary: "Delegated task has a question",
              },
            }
          : {}),
        ...(mailbox
          ? {
              delegatedCompletion: {
                parentRunId: first.runId,
                generation: 1,
                taskIds: [taskId],
              },
            }
          : {}),
      });
      if (timing !== "before dispatch") yield* dispatchSteer;
      if (timing === "during continuation") {
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const turn = projection.providerTurns[0]!;
        const failed = yield* watch(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "failed",
        );
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "failed", completedAt: yield* DateTime.now },
        });
        yield* Fiber.join(failed);
        yield* worker.drain();
        assert.equal(steerCalls, 1);
        assert.lengthOf(started, 1);
        const continued = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(continued.runs[0]?.status, "running");
        assert.equal(
          continued.messages.find((message) => message.id === messageId)?.runId,
          first.runId,
        );
        return;
      }
      if (timing === "after delivery") yield* worker.drain();
      const delivery =
        timing === "during delivery" ? yield* worker.runOnce().pipe(Effect.forkScoped) : null;
      if (delivery !== null) yield* Deferred.await(steerEntered);
      const completed = yield* watch(
        (event) =>
          event.type === "run.updated" &&
          event.payload.id === first.runId &&
          event.payload.status === "completed",
      );
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const turn = projection.providerTurns[0]!;
      yield* Queue.offer(events, {
        type: "provider_turn.updated",
        driver,
        providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
      });
      yield* Queue.offer(events, {
        type: "turn.terminal",
        driver,
        providerThreadId: turn.providerThreadId,
        providerTurnId: turn.id,
        runOrdinal: first.runOrdinal,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      yield* Fiber.join(completed);
      if (delivery !== null) {
        yield* Deferred.succeed(rejectSteer, undefined);
        yield* Fiber.join(delivery);
      }
      if (delivery !== null && !question) {
        const requeued = yield* orchestrator.getThreadProjection(threadId);
        assert.isTrue(requeued.runs.some((run) => run.status === "queued"));
        assert.isFalse(
          requeued.visibleTurnItems.some(
            ({ item }) => item.type === "user_message" && item.messageId === messageId,
          ),
          "a steer that fell back to the queue must not appear delivered",
        );
        const item = requeued.turnItems.find(
          (item) => item.type === "user_message" && item.messageId === messageId,
        );
        assert.equal(item?.status, "pending");
        assert.isNull(item?.startedAt);
        assert.isNull(item?.completedAt);
      }
      if (timing === "before dispatch") yield* dispatchSteer;
      yield* worker.drain();
      yield* orchestrator.resumeQueuedRuns;
      yield* worker.drain();
      if (timing === "after delivery") {
        assert.equal(steerCalls, 1);
        assert.equal(started.length, 1);
        if (mailbox) {
          const delivered = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(delivered.subagents[0]?.completionDelivery?.state, "delivered");
          assert.equal(delivered.subagents[0]?.completionDelivery?.observedByRunId, null);
          assert.equal(delivered.runs[0]?.delegatedCompletion?.delivery, null);
          assert.equal(
            delivered.turnItems.filter((item) => item.type === "notification").length,
            1,
          );
          yield* orchestrator.dispatch({
            type: "notification.delivery.accept",
            commandId: CommandId.make("duplicate-acceptance"),
            threadId,
            messageId,
          });
          yield* worker.drain();
          assert.equal(steerCalls, 1);
          yield* orchestrator.dispatch({
            type: "delegated_task.completion-delivery.acknowledge",
            commandId: CommandId.make("read-result"),
            parentThreadId: threadId,
            taskId,
            observedByRunId: first.runId,
          });
          const acknowledged = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(acknowledged.subagents[0]?.completionDelivery?.state, "acknowledged");
        }
        return;
      }
      assert.equal(started.length, 2);
      assert.equal(started[1]?.message.messageId, messageId);
      if (mailbox) assert.include(started[1]?.message.text ?? "", String(taskId));
      else assert.equal(started[1]?.message.text, "fix the popover");
      assert.deepEqual(started[1]?.message.attachments, [
        {
          type: "image",
          id: "steering-screenshot",
          name: "image.png",
          mimeType: "image/png",
          sizeBytes: 10,
        },
      ]);
      assert.equal(steerCalls, timing === "during delivery" ? 1 : 0);
      const final = yield* orchestrator.getThreadProjection(threadId);
      if (question) {
        assert.deepEqual(final.thread.modelSelection, composerSelection);
        assert.deepEqual(started[1]?.modelSelection, composerSelection);
      }
      if (!mailbox && !question) {
        assert.equal(
          final.turnItems.find(
            (item) => item.type === "user_message" && item.messageId === messageId,
          )?.status,
          "completed",
        );
      }
      assert.equal(final.messages.filter((message) => message.id === messageId).length, 1);
      assert.equal(
        final.messages.find((message) => message.id === messageId)?.runId,
        started[1]?.runId,
      );
      assert.equal(
        final.turnItems.filter((item) =>
          mailbox || question
            ? item.type === "notification"
            : item.type === "user_message" && item.messageId === messageId,
        ).length,
        1,
      );
      if (!mailbox && !question) {
        assert.equal(
          final.visibleTurnItems.filter(
            ({ item }) => item.type === "user_message" && item.messageId === messageId,
          ).length,
          1,
        );
      }
      yield* worker.drain();
      assert.equal(started.length, 2);
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          { name: `steering-completion-${timing}` },
          ProviderAdapterRegistry.layerSingle(adapter),
          { runEffectWorker: false },
        ),
      ),
    );
  }),
);

const runSelection = {
  instanceId,
  model: "test-model",
  options: [{ id: "effort", value: "xhigh" }],
};
const composerSelection = {
  ...runSelection,
  options: [...runSelection.options, { id: "fastMode", value: false }],
};

const supervised = { runtimeMode: "approval-required", interactionMode: "default" } as const;

const nextTurnSelectionHarness = Effect.fn("nextTurnSelectionHarness")(function* (
  name: string,
  canRestart = false,
  canSteer = true,
  interruptTurn: Effect.Effect<void> = Effect.void,
  steeringAcceptsAttachments = true,
  nativeGoals?: boolean,
  onSteer: (
    turn: ProviderAdapter.ProviderAdapterV2SteerInput,
  ) => Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error> = () => Effect.void,
  extraAdapters: ReadonlyArray<ProviderAdapter.ProviderAdapterV2["Service"]> = [],
  needsOwnTurn?: ProviderAdapter.ProviderAdapterV2["Service"]["needsOwnTurn"],
  providerSessionIdleTimeoutMs?: number,
) {
  const driver = ProviderDriverKind.make(nativeGoals === undefined ? "codex" : "opencode");
  const cwd = yield* checkpointWorkspace(name);
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  const started: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
  const steered: string[] = [];
  const steeredSelections: Array<ModelSelection | undefined> = [];
  const interrupted: ProviderTurnId[] = [];
  const capabilities = {
    ...CodexProviderCapabilitiesV2,
    turns: {
      ...CodexProviderCapabilitiesV2.turns,
      supportsActiveSteering: canSteer,
      supportsSteeringByInterruptRestart: canRestart,
      activeSteeringAcceptsAttachments: steeringAcceptsAttachments,
      ...(nativeGoals === undefined ? {} : { supportsNativeGoals: nativeGoals }),
    },
  };
  const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    ...(needsOwnTurn === undefined ? {} : { needsOwnTurn }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const turnUpdated = (
          turn: ProviderAdapter.ProviderAdapterV2TurnInput,
          status: "running" | "interrupted",
        ) =>
          Queue.offer(events, {
            type: "provider_turn.updated",
            driver,
            providerTurn: {
              id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
              providerThreadId: turn.providerThread.id,
              nodeId: turn.rootNodeId,
              runAttemptId: turn.attemptId,
              nativeTurnRef: {
                driver,
                nativeId: `native:${turn.attemptId}`,
                strength: "strong",
              },
              ordinal: turn.providerTurnOrdinal,
              status,
              startedAt: now,
              completedAt: status === "running" ? null : now,
            },
          });
        const startTurn = (turn: ProviderAdapter.ProviderAdapterV2TurnInput) =>
          Effect.gen(function* () {
            started.push(turn);
            yield* turnUpdated(turn, "running");
          });
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: runSelection.model,
            capabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: ({ threadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${threadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn,
          compactThread: startTurn,
          steerTurn: (turn) =>
            Effect.sync(() => {
              steered.push(turn.message.text);
              steeredSelections.push(turn.modelSelection);
            }).pipe(Effect.andThen(onSteer(turn))),
          interruptTurn: ({ providerTurnId }) =>
            Effect.sync(() => {
              interrupted.push(providerTurnId);
            }).pipe(
              Effect.andThen(interruptTurn),
              Effect.andThen(
                Effect.forEach(
                  started.filter(
                    (turn) =>
                      ProviderTurnId.make(`provider-turn:${turn.attemptId}`) === providerTurnId,
                  ),
                  (turn) =>
                    turnUpdated(turn, "interrupted").pipe(
                      Effect.andThen(
                        Queue.offer(events, {
                          type: "turn.terminal",
                          driver,
                          providerThreadId: turn.providerThread.id,
                          providerTurnId,
                          runOrdinal: turn.runOrdinal,
                          status: "interrupted",
                          failure: null,
                          threadDisposition: "reusable",
                        }),
                      ),
                    ),
                  { discard: true },
                ),
              ),
            ),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: (forkInput) =>
            Effect.gen(function* () {
              const now = yield* DateTime.now;
              return {
                ...forkInput.sourceProviderThread,
                id: ProviderThreadId.make(`provider-thread:${forkInput.targetThreadId}`),
                appThreadId: forkInput.targetThreadId,
                nativeThreadRef: {
                  driver,
                  nativeId: `native-fork:${forkInput.targetThreadId}`,
                  strength: "strong" as const,
                },
                handoffIds: [],
                status: "idle" as const,
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              };
            }),
        };
      }),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name },
    ProviderAdapterRegistry.layerFromAdapters([adapter, ...extraAdapters]),
    {
      runEffectWorker: false,
      ...(providerSessionIdleTimeoutMs === undefined ? {} : { providerSessionIdleTimeoutMs }),
    },
  );
  const startFirstTurn = Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const threadId = ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId: ProjectId.make(`project:${name}`),
      title: "Steer with changed options",
      modelSelection: runSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
      createdBy: "user",
      creationSource: "web",
    });
    const running = yield* orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("first"),
      threadId,
      messageId: MessageId.make("message:first"),
      text: "first",
      attachments: [],
      modelSelection: runSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* worker.drain();
    yield* Fiber.join(running);
    // Ingestion checks turn ownership under this lock after committing the running turn.
    yield* (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(threadId, Effect.void);
    return threadId;
  });
  return { cwd, events, started, steered, steeredSelections, interrupted, layer, startFirstTurn };
});

it.effect.each([
  { notice: "delegated task question", goal: null, steers: true },
  { notice: "delegated task question", goal: null, steers: false, summary: "/review is ready" },
  { notice: "background command", goal: "active", steers: true },
  { notice: "background command", goal: null, steers: false },
] as const)(
  "a $notice notice steers into the running turn: $steers (goal $goal)",
  ({ notice, goal, steers, ...row }) =>
    Effect.gen(function* () {
      const { started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        `notice-steer-${notice.replaceAll(" ", "-")}-${goal ?? "none"}-${steers}`,
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const { thread } = yield* orchestrator.getThreadProjection(threadId);
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: EventId.make("event:composer-selection"),
              type: "thread.model-selection-updated",
              threadId,
              providerInstanceId: instanceId,
              occurredAt: yield* DateTime.now,
              payload: { ...thread, modelSelection: composerSelection },
            },
          ],
        });
        if (goal !== null) {
          const providerThread = (yield* orchestrator.getThreadProjection(threadId))
            .providerThreads[0]!;
          yield* (yield* EventSink.EventSinkV2).write({
            events: [
              {
                id: EventId.make("event:goal-active"),
                type: "provider-thread.updated",
                threadId,
                occurredAt: yield* DateTime.now,
                payload: { ...providerThread, goal: { objective: "Ship it", status: goal } },
              },
            ],
          });
        }
        const messageId = MessageId.make("message:notice");
        const notification =
          notice === "delegated task question"
            ? {
                source: {
                  kind: "delegated_task" as const,
                  taskIds: [NodeId.make("task:question")],
                  childThreadId: ThreadId.make("thread:question-child"),
                },
                outcome: "updated" as const,
                summary: "summary" in row ? row.summary : "Delegated task has a question",
              }
            : {
                source: { kind: "command" as const },
                outcome: "completed" as const,
                summary: "Background command finished",
              };
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("notice-wake"),
          threadId,
          messageId,
          text: `${notification.summary}\nexit 0: built 12 files`,
          notification,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        });
        yield* worker.drain();
        const after = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(
          steered,
          steers ? [`${notification.summary}\nexit 0: built 12 files`] : [],
        );
        assert.lengthOf(started, 1);
        assert.equal(
          after.runs.some((run) => run.status === "queued"),
          !steers,
        );
        const message = after.messages.find((candidate) => candidate.id === messageId);
        assert.deepEqual(message?.notification, notification);
        if (steers) assert.equal(message?.runId, started[0]?.runId);
        assert.deepEqual(after.thread.modelSelection, composerSelection);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("sends a selected held message once and preserves the remaining queue order", () =>
  Effect.gen(function* () {
    const { started, steered, layer, startFirstTurn } =
      yield* nextTurnSelectionHarness("send-held-message");
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      yield* Effect.forEach(["queued-first", "selected", "queued-last"], (text) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(text),
          threadId,
          messageId: MessageId.make(`message:${text}`),
          text,
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        }),
      );
      const before = yield* orchestrator.getThreadProjection(threadId);
      const selected = before.runs.find(
        (run) => run.userMessageId === MessageId.make("message:selected"),
      )!;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      // Restart recovery cancels the active run and holds every queued message.
      yield* sink.write({
        events: [
          ...before.runs.map((run) => ({
            id: EventId.make(`restart:${run.id}`),
            type: "run.updated" as const,
            threadId,
            runId: run.id,
            occurredAt: now,
            payload:
              run.status === "queued"
                ? { ...run, queueHeld: true }
                : { ...run, status: "cancelled" as const, completedAt: now },
          })),
          ...before.providerTurns.map((turn) => ({
            id: EventId.make(`restart:${turn.id}`),
            type: "provider-turn.updated" as const,
            threadId,
            occurredAt: now,
            payload: { ...turn, status: "cancelled" as const, completedAt: now },
          })),
        ],
      });
      const command = {
        type: "queued-run.start" as const,
        commandId: CommandId.make("send-selected"),
        threadId,
        runId: selected.id,
      };
      yield* orchestrator.dispatch(command);
      yield* worker.drain();
      yield* orchestrator.dispatch(command);
      yield* worker.drain();
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(after.runs.find((run) => run.id === selected.id)?.status, "running");
      assert.deepEqual(
        started.map((input) => input.message.text),
        ["first", "selected"],
      );
      assert.equal(started[1]?.runId, selected.id);
      assert.equal(started[1]?.message.messageId, selected.userMessageId);
      assert.deepEqual(started[1]?.modelSelection, runSelection);
      assert.deepEqual(steered, []);
      assert.lengthOf(
        after.messages.filter((message) => message.id === selected.userMessageId),
        1,
      );
      assert.deepEqual(
        after.runs.filter((run) => run.status === "queued").map((run) => run.userMessageId),
        [MessageId.make("message:queued-first"), MessageId.make("message:queued-last")],
      );
      assert.isFalse(after.runs.some((run) => run.status === "queued" && run.queueHeld));
      const duplicate = yield* orchestrator
        .dispatch({
          ...command,
          commandId: CommandId.make("send-selected-again"),
        })
        .pipe(Effect.flip);
      assert.equal(duplicate._tag, "OrchestratorDispatchError");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect.each(
  (["preparing", "starting", "running"] as const).flatMap((status) =>
    [false, true].map((direct) => ({ status, direct })),
  ),
)("delivers a deferred steer for a $status run (direct: $direct)", ({ status, direct }) =>
  Effect.gen(function* () {
    const restarting = status === "starting" && !direct;
    const { started, steered, layer, startFirstTurn, events } = yield* nextTurnSelectionHarness(
      `deferred-steer-${status}-${direct}`,
      restarting,
      !restarting,
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const before = yield* orchestrator.getThreadProjection(threadId);
      const run = before.runs[0]!;
      const turn = before.providerTurns[0]!;
      const now = yield* DateTime.now;
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          {
            id: EventId.make("setup-run"),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: { ...run, status },
          },
          {
            id: EventId.make("setup-turn"),
            type: "provider-turn.updated",
            threadId,
            occurredAt: now,
            payload: { ...turn, status: "pending" },
          },
        ],
      });
      if (status === "preparing" && !direct) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("edited-steer"),
          threadId,
          messageId: MessageId.make("message:edited-steer"),
          text: "edit this steer",
          attachments: [],
          deliveryIntent: "steer",
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
        const edited = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (candidate) => candidate.userMessageId === MessageId.make("message:edited-steer"),
        )!;
        assert.equal(edited.steerWhenReadyRunId, run.id);
        yield* orchestrator.dispatch({
          type: "queued-run.edit",
          commandId: CommandId.make("edit-steer-to-compact"),
          modelSelection: composerSelection,
          threadId,
          runId: edited.id,
          text: "/compact",
        });
        const compact = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (candidate) => candidate.id === edited.id,
        )!;
        assert.isUndefined(compact.steerWhenReadyRunId);
        assert.deepEqual(compact.modelSelection, composerSelection);
        assert.equal(compact.queuePosition, edited.queuePosition);
      }
      if (direct) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("earlier-queue"),
          threadId,
          messageId: MessageId.make("message:earlier-queue"),
          text: "earlier queued selection",
          modelSelection: composerSelection,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
      }
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("queue"),
        threadId,
        messageId: MessageId.make("message:steer-after-setup"),
        text: "steer after setup",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        ...(direct ? { deliveryIntent: "steer" as const } : {}),
        createdBy: "user",
        creationSource: "web",
      });
      const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (candidate) => candidate.userMessageId === MessageId.make("message:steer-after-setup"),
      )!;
      assert.deepEqual(
        queued.modelSelection,
        status === "preparing" && !direct ? composerSelection : runSelection,
      );
      for (const text of ["/compact", "/logout"]) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`queue-${text}`),
          threadId,
          messageId: MessageId.make(`message:${text}`),
          text,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
        const maintenance = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (candidate) => candidate.userMessageId === MessageId.make(`message:${text}`),
        )!;
        yield* orchestrator.dispatch({
          type: "queued-message.promote-to-steer",
          commandId: CommandId.make(`promote-${text}`),
          threadId,
          queuedRunId: maintenance.id,
          targetRunId: run.id,
        });
        const promoted = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (candidate) => candidate.id === maintenance.id,
        )!;
        assert.equal(promoted.status, "queued");
        assert.equal(promoted.queuePosition, 1);
      }
      const command = {
        type: "queued-message.promote-to-steer" as const,
        commandId: CommandId.make("promote"),
        threadId,
        queuedRunId: queued.id,
        targetRunId: run.id,
      };
      if (!direct) {
        yield* orchestrator.dispatch(command);
        yield* orchestrator.dispatch(command);
      }
      let secondQueuedId: typeof queued.id | undefined;
      if (restarting) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("second"),
          threadId,
          messageId: MessageId.make("message:second"),
          text: "second steer",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
        secondQueuedId = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (candidate) => candidate.userMessageId === MessageId.make("message:second"),
        )!.id;
        yield* orchestrator.dispatch({
          ...command,
          commandId: CommandId.make("promote-second"),
          queuedRunId: secondQueuedId,
        });
      }
      const secondReDeferred = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === secondQueuedId &&
            event.payload.status === "queued",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      const secondPromoted = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === secondQueuedId &&
            event.payload.status === "cancelled",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* worker.drain();
      assert.deepEqual(steered, []);
      const promoted = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === queued.id &&
            event.payload.status === "cancelled",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          {
            id: EventId.make("ready-run"),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: run,
          },
        ],
      });
      yield* Queue.offer(events, { type: "provider_turn.updated", driver, providerTurn: turn });
      yield* Fiber.join(promoted);
      if (restarting) yield* Fiber.join(secondReDeferred);
      yield* worker.drain();
      if (restarting) {
        yield* Fiber.join(secondPromoted);
        yield* worker.drain();
        assert.deepEqual(
          started.map((turn) => turn.message.text),
          ["first", "steer after setup", "second steer"],
        );
      } else {
        assert.deepEqual(steered, ["steer after setup"]);
        assert.lengthOf(started, 1);
      }
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(
        after.messages.find((message) => message.id === queued.userMessageId)?.runId,
        run.id,
      );
      assert.equal(after.runs.find((candidate) => candidate.id === run.id)?.status, "running");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("force sends multiple queued messages and can force send a requeued message again", () =>
  Effect.gen(function* () {
    const { started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
      "multiple-promoted-messages",
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const queue = (text: string, commandId: string) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(commandId),
          threadId,
          messageId: MessageId.make(`message:${text}`),
          text,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
      for (const text of ["one", "two", "remaining"]) yield* queue(text, `queue-${text}`);
      const promote = Effect.fn("test.promote")(function* (text: string, commandId: string) {
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const queued = projection.runs.find(
          (run) =>
            run.status === "queued" && run.userMessageId === MessageId.make(`message:${text}`),
        )!;
        yield* orchestrator.dispatch({
          type: "queued-message.promote-to-steer",
          commandId: CommandId.make(commandId),
          threadId,
          queuedRunId: queued.id,
          targetRunId: started[0]!.runId,
        });
      });
      yield* promote("one", "promote-one");
      yield* promote("two", "promote-two");
      yield* worker.drain();
      assert.deepEqual(steered, ["one", "two"]);

      // The completion-race fallback redispatches the same message into the queue.
      yield* queue("one", "requeue-one");
      const requeued = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(
        requeued.turnItems.find(
          (item) => item.type === "user_message" && item.messageId === "message:one",
        )?.status,
        "pending",
      );
      yield* promote("one", "promote-one-again");
      yield* worker.drain();
      assert.deepEqual(steered, ["one", "two", "one"]);
      assert.lengthOf(started, 1);
      const final = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        final.runs.filter((run) => run.status === "queued").map((run) => run.userMessageId),
        [MessageId.make("message:remaining")],
      );
      for (const text of ["one", "two"]) {
        const items = final.turnItems.filter(
          (item) => item.type === "user_message" && item.messageId === `message:${text}`,
        );
        assert.lengthOf(items, 1);
        assert.equal(items[0]?.status, "completed");
      }
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("keeps a message queued when send now races with a running turn", () =>
  Effect.gen(function* () {
    const { started, layer, startFirstTurn } = yield* nextTurnSelectionHarness("send-queued-race");
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("queue"),
        threadId,
        messageId: MessageId.make("message:queued"),
        text: "queued",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
      const before = yield* orchestrator.getThreadProjection(threadId);
      const queued = before.runs.find((run) => run.status === "queued")!;
      const error = yield* orchestrator
        .dispatch({
          type: "queued-run.start",
          commandId: CommandId.make("send-now"),
          threadId,
          runId: queued.id,
        })
        .pipe(Effect.flip);
      yield* worker.drain();
      assert.equal(error._tag, "OrchestratorDispatchError");
      assert.equal(started.length, 1);
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(after.runs, before.runs);
    }).pipe(Effect.provide(layer));
  }),
);

// regression: #19210 a provider that can restart the turn must still steer, since restarting ends its native subagents
it.effect(
  "steers a changed turn-scoped selection into a running turn the provider could restart",
  () =>
    Effect.gen(function* () {
      const { started, steered, steeredSelections, layer, startFirstTurn } =
        yield* nextTurnSelectionHarness("steering-selection-change", true);
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const steer = (id: string, selection: ModelSelection) =>
          orchestrator
            .dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(id),
              threadId,
              messageId: MessageId.make(`message:${id}`),
              text: id,
              attachments: [],
              modelSelection: selection,
              dispatchMode: { type: "steer_active", targetRunId: started[0]!.runId },
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(Effect.andThen(worker.drain()));

        yield* steer("steer-changed", composerSelection);
        const changed = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, ["steer-changed"]);
        assert.equal(started.length, 1);
        assert.lengthOf(changed.attempts, 1);
        assert.equal(changed.runs[0]?.status, "running");
        assert.deepEqual(changed.runs[0]?.modelSelection, runSelection);
        assert.deepEqual(changed.thread.modelSelection, composerSelection);

        yield* steer("steer-reverted", runSelection);
        const reverted = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, ["steer-changed", "steer-reverted"]);
        assert.lengthOf(reverted.attempts, 1);
        assert.deepEqual(reverted.thread.modelSelection, runSelection);

        const otherSelection = {
          instanceId: ProviderInstanceId.make("codex-work"),
          model: "other",
        };
        const sink = yield* EventSink.EventSinkV2;
        yield* sink.write({
          events: [
            {
              id: EventId.make("switched-away"),
              type: "thread.provider-switched",
              threadId,
              providerInstanceId: otherSelection.instanceId,
              occurredAt: yield* DateTime.now,
              payload: {
                ...reverted.thread,
                providerInstanceId: otherSelection.instanceId,
                modelSelection: otherSelection,
              },
            },
          ],
        });
        yield* steer("steer-back", runSelection);
        const back = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, ["steer-changed", "steer-reverted", "steer-back"]);
        // The adapter gets each steer's selection so it can switch the live turn, and back.
        assert.deepEqual(steeredSelections, [composerSelection, runSelection, runSelection]);
        assert.equal(back.thread.providerInstanceId, instanceId);
        assert.deepEqual(back.thread.modelSelection, runSelection);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("restarts the turn for an image when native steering takes text only", () =>
  Effect.gen(function* () {
    const { started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
      "steering-text-only-attachment",
      true,
      true,
      Effect.void,
      false,
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const before = yield* orchestrator.getThreadProjection(threadId);
      const originalStart = before.runs[0]!.startedAt;
      assert.isNotNull(originalStart);
      // A feedback card the run showed before the restart, still waiting for the user.
      const card = {
        type: "feedback_request.record" as const,
        threadId,
        runId: before.runs[0]!.id,
        nodeId: before.runs[0]!.rootNodeId!,
        turnItemId: TurnItemId.make("turn-item:feedback-request:steer"),
        preview: {
          kind: "bug" as const,
          subject: "general",
          expected: "a",
          actual: "b",
          workaround: "",
          trace: null,
        },
      };
      yield* orchestrator.dispatch({
        ...card,
        commandId: CommandId.make("feedback-pending"),
        feedbackStatus: "pending",
      });
      yield* TestClock.adjust("10 seconds");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("steer-image"),
        threadId,
        messageId: MessageId.make("message:steer-image"),
        text: "look at this",
        attachments: [
          {
            type: "image",
            id: ChatAttachmentId.make("steer-image"),
            name: "screenshot.png",
            mimeType: "image/png",
            sizeBytes: 4,
          },
        ],
        modelSelection: runSelection,
        dispatchMode: { type: "steer_active", targetRunId: started[0]!.runId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(after.runs[0]?.id, before.runs[0]?.id);
      assert.deepEqual(after.runs[0]?.startedAt, originalStart);
      assert.equal(after.attempts[0]?.status, "superseded");
      const restartedAt = yield* DateTime.now;
      assert.deepEqual(after.attempts[1]?.startedAt, restartedAt);
      assert.deepEqual(
        after.nodes.find((node) => node.id === after.runs[0]?.rootNodeId)?.startedAt,
        restartedAt,
      );
      assert.deepEqual(steered, []);
      assert.deepEqual(
        started.map((turn) => [turn.message.text, turn.message.attachments.length]),
        [
          ["first", 0],
          ["look at this", 1],
        ],
      );
      // The restart replaced the root, and the user's answer can still close the card.
      assert.notEqual(after.runs[0]?.rootNodeId, card.nodeId);
      yield* orchestrator.dispatch({
        ...card,
        commandId: CommandId.make("feedback-sent"),
        feedbackStatus: "sent",
      });
      const closed = (yield* orchestrator.getThreadProjection(threadId)).turnItems.find(
        (item) => item.id === card.turnItemId,
      );
      assert.deepInclude(closed, {
        status: "completed",
        feedbackStatus: "sent",
        nodeId: card.nodeId,
      });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("records an answer that restarts the turn as going with the next turn", () =>
  Effect.gen(function* () {
    const { started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
      "steering-answer-restart",
      true,
      true,
      Effect.void,
      false,
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const runId = started[0]!.runId;
      const now = yield* DateTime.now;
      const requestId = RuntimeRequestId.make("answer-restart:request");
      const nodeId = NodeId.make("answer-restart:node");
      yield* (yield* EventSink.EventSinkV2).write({
        commandId: CommandId.make("answer-restart:seed"),
        events: [
          {
            id: EventId.make("answer-restart:node"),
            type: "node.updated",
            threadId,
            nodeId,
            occurredAt: now,
            payload: {
              id: nodeId,
              threadId,
              runId,
              parentNodeId: null,
              rootNodeId: nodeId,
              kind: "user_input_request",
              status: "waiting",
              countsForRun: false,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              runtimeRequestId: requestId,
              checkpointScopeId: null,
              startedAt: now,
              completedAt: null,
            },
          },
          {
            id: EventId.make("answer-restart:request"),
            type: "runtime-request.updated",
            threadId,
            nodeId,
            occurredAt: now,
            payload: {
              id: requestId,
              nodeId,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "message" },
              createdAt: now,
              resolvedAt: null,
            },
          },
          {
            id: EventId.make("answer-restart:item"),
            type: "turn-item.updated",
            threadId,
            nodeId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make("answer-restart:item"),
              type: "user_input_request",
              threadId,
              runId,
              nodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 0,
              status: "waiting",
              title: null,
              startedAt: now,
              completedAt: null,
              updatedAt: now,
              requestId,
              questions: [
                { id: "screen", header: "Screen", question: "Which screen?", options: [] },
              ],
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make("answer-restart:respond"),
        threadId,
        requestId,
        answers: { screen: "this one" },
        attachmentsByQuestionId: {
          screen: [
            {
              type: "image",
              id: ChatAttachmentId.make("answer-restart-image"),
              name: "screen.png",
              mimeType: "image/png",
              sizeBytes: 4,
            },
          ],
        },
      });
      yield* worker.drain();
      assert.deepEqual(steered, []);
      assert.deepEqual(
        started.map((turn) => [turn.message.text, turn.message.attachments.length]),
        [
          ["first", 0],
          ["Which screen?\nthis one", 1],
        ],
      );
      // No steer effect will confirm it, so a restart cannot later call it unconfirmed.
      assert.deepInclude(
        (yield* orchestrator.getThreadProjection(threadId)).runtimeRequests.find(
          (request) => request.id === requestId,
        ),
        { status: "resolved", delivery: "next_turn" },
      );
    }).pipe(Effect.provide(layer));
  }),
);

it.effect.each(["complete", "stop-before-end"] as const)(
  "starts a steer that missed the turn in its place on the saved next-turn selection: %s",
  (timing) =>
    Effect.gen(function* () {
      const { events, started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        `steering-selection-follow-up-${timing}`,
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const first = started[0]!;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("steer"),
          threadId,
          messageId: MessageId.make("message:steer"),
          text: "late steer",
          attachments: [],
          modelSelection: composerSelection,
          dispatchMode: { type: "steer_active", targetRunId: first.runId },
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("queued-later"),
          threadId,
          messageId: MessageId.make("message:queued-later"),
          text: "queued later",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
        if (timing === "stop-before-end") {
          yield* orchestrator.dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("stop"),
            threadId,
            runId: first.runId,
            holdQueue: true,
          });
        }
        const settled = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === first.runId &&
              event.payload.status === "completed",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: first.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(settled);
        yield* worker.drain();
        if (timing === "stop-before-end") {
          const queued = (yield* orchestrator.getThreadProjection(threadId)).runs
            .filter((run) => run.status === "queued")
            .toSorted((left, right) => (left.queuePosition ?? 0) - (right.queuePosition ?? 0));
          assert.deepEqual(
            queued.map((run) => [run.userMessageId, run.queueHeld === true]),
            [
              [MessageId.make("message:steer"), false],
              [MessageId.make("message:queued-later"), false],
            ],
          );
          return;
        }
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();

        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, []);
        assert.equal(started.length, 2);
        assert.equal(started[1]?.message.messageId, MessageId.make("message:steer"));
        assert.deepEqual(started[1]?.modelSelection, composerSelection);
        assert.deepEqual(projection.thread.modelSelection, composerSelection);
        const message = projection.turnItems.find(
          (item) =>
            item.type === "user_message" && item.messageId === MessageId.make("message:steer"),
        );
        assert.equal(message?.runId, started[1]!.runId);
        assert.isAbove(
          message!.ordinal,
          Math.max(
            ...projection.turnItems
              .filter((item) => item.runId === first.runId)
              .map((item) => item.ordinal),
          ),
        );
      }).pipe(Effect.provide(layer));
    }),
);

const declinedSteerTimings = [
  "complete",
  "stop-before-decline",
  "stop-after-decline",
  "queued-model",
  "two-steers",
  "member-lost-access",
] as const;

it.effect.each(declinedSteerTimings)(
  "persists a declined steer without blocking the worker: %s",
  (timing) =>
    Effect.gen(function* () {
      let beforeDecline: Effect.Effect<void> = Effect.void;
      const { events, started, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        `steering-declined-${timing}`,
        false,
        true,
        Effect.void,
        true,
        undefined,
        (turn) =>
          Effect.suspend(() => beforeDecline).pipe(
            Effect.andThen(
              Effect.fail(
                new ProviderAdapter.ProviderAdapterSteerDeclinedError({
                  driver,
                  providerThreadId: turn.providerThread.id,
                  providerTurnId: turn.providerTurnId,
                }),
              ),
            ),
          ),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const first = started[0]!;
        const stop = orchestrator
          .dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("stop"),
            threadId,
            runId: first.runId,
            holdQueue: true,
          })
          .pipe(Effect.asVoid, Effect.orDie);
        if (timing === "stop-before-decline") beforeDecline = stop;
        const steerSelection = { ...runSelection, model: "steer-model" };
        if (timing === "queued-model") {
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("queued-model"),
            threadId,
            messageId: MessageId.make("message:queued-model"),
            text: "already queued",
            attachments: [],
            modelSelection: composerSelection,
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          });
          beforeDecline = Effect.forEach(["queued-later", "steer-later", "queued-last"], (id) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(id),
              threadId,
              messageId: MessageId.make(`message:${id}`),
              text: id,
              attachments: [],
              dispatchMode:
                id === "steer-later"
                  ? { type: "steer_active", targetRunId: first.runId }
                  : { type: "queue_after_active" },
              createdBy: "user",
              creationSource: "web",
            }),
          ).pipe(Effect.asVoid, Effect.orDie);
        }
        if (timing === "two-steers") {
          // The second steer arrives before the first is declined.
          beforeDecline = orchestrator
            .dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("steer-second"),
              threadId,
              messageId: MessageId.make("message:steer-second"),
              text: "second",
              attachments: [],
              dispatchMode: { type: "steer_active", targetRunId: first.runId },
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(
              Effect.andThen(Effect.sync(() => (beforeDecline = Effect.void))),
              Effect.asVoid,
              Effect.orDie,
            );
        }
        const messageId = MessageId.make("message:declined");
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("steer"),
          threadId,
          messageId,
          text: "follow up",
          attachments: [],
          ...(timing === "queued-model" ? { modelSelection: steerSelection } : {}),
          // No member holds grants in this layer, as after the owner removed them.
          ...(timing === "member-lost-access" ? { requestedByMemberId: "ana" } : {}),
          dispatchMode: { type: "steer_active", targetRunId: first.runId },
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();
        const pending = yield* orchestrator.getThreadProjection(threadId);
        const queued = pending.runs.find(
          (run) => run.userMessageId === messageId && run.id !== first.runId,
        );
        const effects = yield* (yield* EffectOutbox.EffectOutboxV2).listByCommandId(
          CommandId.make("steer"),
        );
        assert.deepEqual(
          effects.map((effect) => [effect.request.type, effect.status]),
          [["provider-turn.steer", "succeeded"]],
        );
        assert.equal(started.length, 1);
        if (timing === "stop-before-decline") {
          assert.isUndefined(queued);
          return;
        }
        assert.equal(queued?.status, "queued");
        assert.equal(queued?.userMessageId, messageId);
        if (timing === "queued-model") {
          assert.deepEqual(queued?.modelSelection, steerSelection);
          assert.deepEqual(
            pending.runs
              .filter((run) => run.status === "queued")
              .toSorted(
                (left, right) =>
                  (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal),
              )
              .map((run) => run.userMessageId),
            [
              MessageId.make("message:queued-model"),
              messageId,
              MessageId.make("message:queued-later"),
              MessageId.make("message:steer-later"),
              MessageId.make("message:queued-last"),
            ],
          );
          return;
        }
        if (timing === "two-steers") {
          assert.deepEqual(
            pending.runs
              .filter((run) => run.status === "queued")
              .toSorted(
                (left, right) =>
                  (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal),
              )
              .map((run) => run.userMessageId),
            [messageId, MessageId.make("message:steer-second")],
          );
          return;
        }
        if (timing === "stop-after-decline") {
          yield* stop;
          yield* worker.drain();
          yield* orchestrator.resumeQueuedRuns;
          yield* worker.drain();
          const held = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(held.runs.find((run) => run.id === queued?.id)?.queueHeld, true);
          assert.equal(started.length, 1);
          return;
        }
        const settled = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === first.runId &&
              event.payload.status === "completed",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        const turn = pending.providerTurns[0]!;
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: first.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(settled);
        yield* worker.drain();
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();
        if (timing === "member-lost-access") {
          const after = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(started.length, 1);
          assert.equal(after.runs.find((run) => run.id === queued?.id)?.status, "cancelled");
          return;
        }
        assert.equal(started.length, 2);
        assert.equal(started[1]?.message.messageId, messageId);
        assert.equal(started[1]?.runId, queued?.id);
      }).pipe(Effect.provide(layer));
    }),
);

// regression: #41509 a declined steer of a delegated completion wake must still queue the wake
it.effect("queues a delegated completion wake whose steer the provider declined", () =>
  Effect.gen(function* () {
    const { events, started, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
      "steering-declined-delegated-completion",
      false,
      true,
      Effect.void,
      true,
      undefined,
      (turn) =>
        Effect.fail(
          new ProviderAdapter.ProviderAdapterSteerDeclinedError({
            driver,
            providerThreadId: turn.providerThread.id,
            providerTurnId: turn.providerTurnId,
          }),
        ),
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const first = started[0]!;
      const messageId = MessageId.make("message:declined-wake");
      const taskId = NodeId.make("task:declined-wake");
      const parentRun = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.id === first.runId,
      )!;
      const now = yield* DateTime.now;
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          {
            id: EventId.make("event:declined-wake:cohort"),
            type: "run.updated",
            threadId,
            runId: first.runId,
            occurredAt: now,
            payload: {
              ...parentRun,
              delegatedCompletion: {
                disposition: "open",
                nextGeneration: 2,
                delivery: { generation: 1, messageId, taskIds: [taskId] },
              },
            },
          },
          {
            id: EventId.make("event:declined-wake:task"),
            type: "subagent.updated",
            threadId,
            runId: first.runId,
            nodeId: taskId,
            occurredAt: now,
            payload: {
              id: taskId,
              threadId,
              runId: first.runId,
              parentNodeId: first.rootNodeId,
              origin: "app_owned",
              createdBy: "agent",
              driver,
              providerInstanceId: instanceId,
              providerThreadId: null,
              childThreadId: null,
              nativeTaskRef: null,
              prompt: "Do background work",
              title: "Background test",
              model: null,
              completionWake: "always",
              completionDelivery: { state: "claimed", observedByRunId: null },
              status: "completed",
              result: "done",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("wake"),
        threadId,
        messageId,
        text: "Delegated task completed",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        delegatedCompletion: { parentRunId: first.runId, generation: 1, taskIds: [taskId] },
        createdBy: "agent",
        creationSource: "server",
      });
      yield* worker.drain();
      const effects = yield* (yield* EffectOutbox.EffectOutboxV2).listByCommandId(
        CommandId.make("wake"),
      );
      assert.deepEqual(
        effects.map((effect) => [effect.request.type, effect.status]),
        [["provider-turn.steer", "succeeded"]],
        "the declined steer's queue fallback was rejected",
      );
      const pending = yield* orchestrator.getThreadProjection(threadId);
      const queued = pending.runs.find(
        (run) => run.userMessageId === messageId && run.id !== first.runId,
      );
      assert.equal(queued?.status, "queued");

      const turn = pending.providerTurns[0]!;
      const settled = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === first.runId &&
            event.payload.status === "completed",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* Queue.offer(events, {
        type: "provider_turn.updated",
        driver,
        providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
      });
      yield* Queue.offer(events, {
        type: "turn.terminal",
        driver,
        providerThreadId: turn.providerThreadId,
        providerTurnId: turn.id,
        runOrdinal: first.runOrdinal,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      yield* Fiber.join(settled);
      yield* worker.drain();
      yield* orchestrator.resumeQueuedRuns;
      yield* worker.drain();
      assert.equal(started[1]?.message.messageId, messageId, "the parent was never woken");
    }).pipe(Effect.provide(layer));
  }),
);

// regression: #26695 cancelling a Copilot prompt to steer it kills its background agents
it.effect("queues a steer until the turn ends when the provider cannot steer it", () =>
  Effect.gen(function* () {
    const { events, started, steered, interrupted, layer, startFirstTurn } =
      yield* nextTurnSelectionHarness("steering-unsupported", false, false);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const first = started[0]!;
      const messageId = MessageId.make("message:steer");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("steer"),
        threadId,
        messageId,
        text: "follow up",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "start_immediately" },
        deliveryIntent: "steer",
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();

      const held = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(steered, []);
      assert.deepEqual(interrupted, []);
      assert.equal(started.length, 1);
      assert.equal(held.runs.find((run) => run.id === first.runId)?.status, "running");
      const queued = held.runs.find((run) => run.userMessageId === messageId);
      assert.equal(queued?.status, "queued");

      const settled = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === first.runId &&
            event.payload.status === "completed",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      const turn = held.providerTurns[0]!;
      yield* Queue.offer(events, {
        type: "provider_turn.updated",
        driver,
        providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
      });
      yield* Queue.offer(events, {
        type: "turn.terminal",
        driver,
        providerThreadId: turn.providerThreadId,
        providerTurnId: turn.id,
        runOrdinal: first.runOrdinal,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      yield* Fiber.join(settled);
      yield* worker.drain();
      yield* orchestrator.resumeQueuedRuns;
      yield* worker.drain();

      assert.deepEqual(interrupted, []);
      assert.equal(started.length, 2);
      assert.equal(started[1]?.runId, queued?.id);
      assert.equal(started[1]?.message.text, "follow up");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "refuses a limited caller's steer into a turn started before its thread was lowered",
  () =>
    Effect.gen(function* () {
      const { steered, layer, startFirstTurn } =
        yield* nextTurnSelectionHarness("steer-above-limit");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        // Codex keeps its session, and its running turn the full-access policy it started with.
        yield* orchestrator.dispatch({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make("lower"),
          threadId,
          runtimeMode: "approval-required",
        });
        const steer = {
          type: "message.dispatch",
          commandId: CommandId.make("steer"),
          threadId,
          messageId: MessageId.make("message:steer"),
          text: "follow up",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          deliveryIntent: "steer",
          createdBy: "agent",
          creationSource: "mcp",
        } as const;
        const refused = yield* orchestrator
          .dispatch(steer)
          .pipe(Effect.provideService(DispatchModeLimit, supervised), Effect.flip);
        assert.ok(refused._tag === "OrchestratorThreadAboveModeLimitError");
        assert.equal(refused.runtimeMode, "full-access");
        yield* worker.drain();
        assert.deepEqual(steered, []);

        // The refusal records nothing, and a caller without the limit still reaches the turn.
        yield* orchestrator.dispatch(steer);
        yield* worker.drain();
        assert.lengthOf(steered, 1);

        // The turn's own record decides: one that started within the limit takes the steer.
        const attempt = (yield* orchestrator.getThreadProjection(threadId)).attempts[0]!;
        assert.deepEqual(attempt.startedModes, {
          runtimeMode: "full-access",
          interactionMode: "default",
        });
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: EventId.make("started-supervised"),
              type: "run-attempt.updated",
              threadId,
              occurredAt: yield* DateTime.now,
              payload: { ...attempt, startedModes: supervised },
            },
          ],
        });
        yield* orchestrator
          .dispatch({
            ...steer,
            commandId: CommandId.make("steer-within"),
            messageId: MessageId.make("message:steer-within"),
          })
          .pipe(Effect.provideService(DispatchModeLimit, supervised));
        yield* worker.drain();
        assert.lengthOf(steered, 2);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("queues a limited caller's steer into a turn that is not running yet", () =>
  Effect.gen(function* () {
    const { started, layer, startFirstTurn } = yield* nextTurnSelectionHarness("steer-not-ready");
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = yield* startFirstTurn;
      const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          {
            id: EventId.make("turn-not-ready"),
            type: "provider-turn.updated",
            threadId,
            occurredAt: yield* DateTime.now,
            payload: { ...turn, status: "pending" },
          },
        ],
      });
      const steer = (name: string) =>
        ({
          type: "message.dispatch",
          commandId: CommandId.make(name),
          threadId,
          messageId: MessageId.make(`message:${name}`),
          text: "follow up",
          attachments: [],
          dispatchMode: { type: "steer_active", targetRunId: started[0]!.runId },
          createdBy: "agent",
          creationSource: "mcp",
        }) as const;
      const queuedBy = Effect.fn("queuedBy")(function* (name: string) {
        return (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.userMessageId === MessageId.make(`message:${name}`),
        )!;
      });
      // Every MCP caller carries a limit; one at full access parks its steer like the owner.
      yield* orchestrator.dispatch(steer("parked")).pipe(
        Effect.provideService(DispatchModeLimit, {
          runtimeMode: "full-access",
          interactionMode: "default",
        }),
      );
      const parked = yield* queuedBy("parked");
      assert.equal(parked.steerWhenReadyRunId, started[0]!.runId);

      yield* orchestrator.dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make("lower"),
        threadId,
        runtimeMode: "approval-required",
      });
      // A parked steer is delivered by the server itself, which carries no caller limit.
      yield* orchestrator
        .dispatch({
          type: "queued-run.edit",
          commandId: CommandId.make("edit-parked"),
          threadId,
          runId: parked.id,
          text: "rewritten",
        })
        .pipe(Effect.provideService(DispatchModeLimit, supervised));
      assert.isUndefined((yield* queuedBy("parked")).steerWhenReadyRunId);

      yield* orchestrator
        .dispatch(steer("steer"))
        .pipe(Effect.provideService(DispatchModeLimit, supervised));
      const queued = yield* queuedBy("steer");
      assert.isUndefined(queued.steerWhenReadyRunId);

      yield* orchestrator
        .dispatch({
          type: "queued-message.promote-to-steer",
          commandId: CommandId.make("promote"),
          threadId,
          queuedRunId: queued.id,
          targetRunId: started[0]!.runId,
        })
        .pipe(Effect.provideService(DispatchModeLimit, supervised), Effect.flip);
      const kept = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.id === queued.id,
      )!;
      assert.equal(kept.status, "queued");
      assert.isUndefined(kept.steerWhenReadyRunId);
    }).pipe(Effect.provide(layer));
  }),
);

const startTurn = Effect.fn(function* (name: string, text: string, memberId?: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  const threadId = ThreadId.make(`thread:${name}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId,
    projectId: ProjectId.make(`project:${name}`),
    title: name,
    modelSelection: runSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const running = yield* orchestrator.streamDomainEvents.pipe(
    Stream.filter(
      (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
    ),
    Stream.take(1),
    Stream.runDrain,
    Effect.forkScoped,
  );
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("member-turn"),
    threadId,
    messageId: MessageId.make("message:member-turn"),
    text,
    attachments: [],
    modelSelection: runSelection,
    dispatchMode: { type: "start_immediately" },
    ...(memberId === undefined ? {} : { requestedByMemberId: memberId }),
    createdBy: "user",
    creationSource: "web",
  });
  yield* worker.drain();
  yield* Fiber.join(running);
  yield* (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(threadId, Effect.void);
  return threadId;
});

it.effect("does not steer a queued unattributable marker message when promoted", () =>
  Effect.gen(function* () {
    const { steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
      "marker-promote",
      false,
      true,
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const running = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("marker-queued"),
        threadId,
        messageId: MessageId.make("message:marker-queued"),
        text: "unattributable words",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        requestedByMemberId: UNATTRIBUTABLE_MEMBER_ID,
        createdBy: "user",
        creationSource: "web",
      });
      const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.userMessageId === MessageId.make("message:marker-queued"),
      )!;
      yield* orchestrator.dispatch({
        type: "queued-message.promote-to-steer",
        commandId: CommandId.make("promote"),
        threadId,
        queuedRunId: queued.id,
        targetRunId: running.id,
      });
      yield* worker.drain();

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(steered, []);
      assert.equal(after.runs.find((run) => run.id === queued.id)?.status, "cancelled");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("never carries an unattributable marker's unsent words into a side chat", () =>
  Effect.gen(function* () {
    const name = "marker-withheld-words";
    const { started, layer } = yield* nextTurnSelectionHarness(name);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make(`thread:${name}`);
      const sideChatId = ThreadId.make(`side:${name}`);
      yield* createThread(name, threadId);
      yield* memberMessage(
        threadId,
        "marker",
        "Marker's unsent words",
        "defer_start",
        UNATTRIBUTABLE_MEMBER_ID,
      );
      yield* worker.drain();
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("side-fork"),
        sourceThreadId: threadId,
        targetThreadId: sideChatId,
        sourcePoint: { type: "latest_stable" },
        sideChat: true,
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();
      yield* memberMessage(sideChatId, "side-1", "owner side question", "start_immediately");
      yield* worker.drain();

      const sideTurn = started.at(-1)!.message.text;
      assert.include(sideTurn, "owner side question");
      assert.include(sideTurn, "You are in a side chat beside the main thread.");
      assert.notInclude(sideTurn, "Marker's unsent words");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("an automatic continuation keeps the source run's unattributable marker", () =>
  Effect.gen(function* () {
    const name = "marker-automatic-continuation";
    const { layer } = yield* nextTurnSelectionHarness(name);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make(`thread:${name}`);
      yield* createThread(name, threadId);
      yield* memberMessage(
        threadId,
        "source",
        "marker source words",
        "defer_start",
        UNATTRIBUTABLE_MEMBER_ID,
      );
      yield* worker.drain();
      const source = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      const now = yield* DateTime.now;
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          {
            id: EventId.make(`${threadId}:cancelled`),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: { ...source, status: "cancelled" as const, completedAt: now },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:continue`),
        threadId,
        messageId: MessageId.make(`${threadId}:continue`),
        text: "Continue where you left off.",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "start_immediately" },
        restartContinuationOfRunId: source.id,
        createdBy: "agent",
        creationSource: "server",
      });
      const continued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.restartContinuationOfRunId === source.id,
      )!;
      assert.equal(continued.requestedByMemberId, UNATTRIBUTABLE_MEMBER_ID);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("does not deliver a member's restart steer once they lost access before it started", () =>
  Effect.gen(function* () {
    const name = "member-restart-steer-revoked";
    const { started, layer, startFirstTurn } = yield* nextTurnSelectionHarness(name, true, false);
    const grants = revocableEditor(ProjectId.make(`project:${name}`));
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("member-steer"),
        threadId,
        messageId: MessageId.make("message:member-steer"),
        text: "member steer",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "steer_active", targetRunId: started[0]!.runId },
        requestedByMemberId: "ana",
        createdBy: "user",
        creationSource: "web",
      });
      yield* grants.revoke;
      yield* worker.drain();

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        started.map((turn) => turn.message.text),
        ["first"],
      );
      assert.equal(
        `${after.runs[0]?.status}:${after.runs[0]?.requestedByMemberId}`,
        "cancelled:ana",
      );
    }).pipe(Effect.provide(layer.pipe(Layer.provide(grants.layer))));
  }),
);

it.effect("starts the owner's restart steer into a turn of a member who lost access", () =>
  Effect.gen(function* () {
    const name = "owner-restart-steer-member-turn";
    const { started, layer } = yield* nextTurnSelectionHarness(name, true, false);
    const grants = revocableEditor(ProjectId.make(`project:${name}`));
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startTurn(name, "member turn", "ana");
      yield* grants.revoke;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("owner-steer"),
        threadId,
        messageId: MessageId.make("message:owner-steer"),
        text: "owner steer",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "steer_active", targetRunId: started[0]!.runId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();

      assert.deepEqual(
        started.map((turn) => turn.message.text),
        ["member turn", "owner steer"],
      );
    }).pipe(Effect.provide(layer.pipe(Layer.provide(grants.layer))));
  }),
);

// Interrupts a turn whose prompt never reached the agent, revokes Ana, then resumes the turn.
const resumeUnsentTurn = Effect.fn(function* (input: {
  readonly name: string;
  readonly turnBy?: string;
  readonly resumedBy?: string;
  readonly revokedWhileStarting?: boolean;
}) {
  const { started, layer } = yield* nextTurnSelectionHarness(input.name);
  const grants = revocableEditor(ProjectId.make(`project:${input.name}`));
  yield* Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const threadId = yield* startTurn(input.name, "unsent words", input.turnBy);
    const before = yield* orchestrator.getThreadProjection(threadId);
    const run = before.runs[0]!;
    const now = yield* DateTime.now;
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        {
          id: EventId.make("resume-turn"),
          type: "provider-turn.updated",
          threadId,
          occurredAt: now,
          payload: {
            ...before.providerTurns[0]!,
            status: "interrupted",
            completedAt: now,
            promptDropped: true,
          },
        },
        {
          id: EventId.make("resume-run"),
          type: "run.updated",
          threadId,
          occurredAt: now,
          payload: { ...run, status: "interrupted", completedAt: now },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("resume"),
      threadId,
      messageId: MessageId.make("message:resume"),
      text: "Continue",
      attachments: [],
      modelSelection: runSelection,
      dispatchMode: { type: "start_immediately" },
      manualContinuationOfRunId: run.id,
      ...(input.resumedBy === undefined ? {} : { requestedByMemberId: input.resumedBy }),
      createdBy: "user",
      creationSource: "web",
    });
    yield* input.revokedWhileStarting === true ? grants.revokeAfterNextRead : grants.revoke;
    yield* worker.drain();
  }).pipe(Effect.provide(layer.pipe(Layer.provide(grants.layer))));
  return started.length;
});

it.effect("does not deliver a member's unsent words when someone resumes their turn", () =>
  Effect.gen(function* () {
    assert.equal(
      yield* resumeUnsentTurn({ name: "owner-resumes-member-unsent", turnBy: "ana" }),
      1,
    );
  }),
);

it.effect(
  "does not deliver a member's unsent words when they lose access while a resume starts",
  () =>
    Effect.gen(function* () {
      assert.equal(
        yield* resumeUnsentTurn({
          name: "owner-resume-member-revoked-while-starting",
          turnBy: "ana",
          revokedWhileStarting: true,
        }),
        1,
      );
    }),
);

it.effect("does not resume unsent words for a member who lost access", () =>
  Effect.gen(function* () {
    assert.equal(
      yield* resumeUnsentTurn({ name: "member-resumes-owner-unsent", resumedBy: "ana" }),
      1,
    );
  }),
);

// Settles a thread's latest turn as the provider would, optionally with its prompt dropped.
const settleLatestTurn = Effect.fn(function* (
  threadId: ThreadId,
  status: "interrupted" | "completed",
  promptDropped: boolean,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(threadId, Effect.void);
  const projection = yield* orchestrator.getThreadProjection(threadId);
  const run = projection.runs.at(-1)!;
  const turn = projection.providerTurns.find((turn) => turn.runAttemptId === run.activeAttemptId)!;
  const now = yield* DateTime.now;
  yield* (yield* EventSink.EventSinkV2).write({
    events: [
      {
        id: EventId.make(`${run.id}:settled-turn`),
        type: "provider-turn.updated",
        threadId,
        occurredAt: now,
        payload: { ...turn, status, completedAt: now, ...(promptDropped ? { promptDropped } : {}) },
      },
      {
        id: EventId.make(`${run.id}:settled-run`),
        type: "run.updated",
        threadId,
        occurredAt: now,
        payload: { ...run, status, completedAt: now },
      },
    ],
  });
});

it.effect(
  "ends the provider event fiber and MCP refresh when a member is refused during prompt construction",
  () =>
    Effect.gen(function* () {
      const name = "member-refused-start-fiber";
      const { events, started, layer } = yield* nextTurnSelectionHarness(
        name,
        false,
        true,
        Effect.void,
        true,
        undefined,
        undefined,
        [],
        undefined,
        4 * 60 * 60 * 1000,
      );
      const grants = revocableEditor(ProjectId.make(`project:${name}`));
      let touches = 0;
      const touch = vi.spyOn(McpSessionRegistry, "touchActiveMcpThread").mockImplementation(() =>
        Effect.sync(() => {
          touches += 1;
        }),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const activity = yield* PreviewAgentActivity.PreviewAgentActivity;
        const threadId = yield* startTurn(name, "Ana's unsent words", "ana");
        const beforeResume = yield* orchestrator.getThreadProjection(threadId);
        const run = beforeResume.runs[0]!;
        const turn = beforeResume.providerTurns[0]!;
        const settled = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === run.id &&
              event.payload.status === "interrupted",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped({ startImmediately: true }),
        );
        const now = yield* DateTime.now;
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "interrupted", completedAt: now, promptDropped: true },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: run.ordinal,
          status: "interrupted",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(settled);

        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("resume"),
          threadId,
          messageId: MessageId.make("message:resume"),
          text: "Continue",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          manualContinuationOfRunId: run.id,
          createdBy: "user",
          creationSource: "web",
        });
        yield* grants.revokeAfterNextRead;
        yield* worker.drain();

        assert.lengthOf(started, 1);
        assert.isFalse(yield* activity.active(threadId));
        assert.equal(touches, 2);
        yield* TestClock.adjust("1 hour");
        assert.equal(touches, 2);
      }).pipe(
        Effect.provide(layer.pipe(Layer.provide(grants.layer))),
        Effect.ensuring(Effect.sync(() => touch.mockRestore())),
      );
    }),
);

it.effect("renders a carried side chat digest without a removed member's unsent words", () =>
  Effect.gen(function* () {
    const name = "side-chat-carried-digest";
    const { started, layer } = yield* nextTurnSelectionHarness(name);
    const grants = revocableEditor(ProjectId.make(`project:${name}`));
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startTurn(name, "Ana's unsent words", "ana");
      yield* settleLatestTurn(threadId, "interrupted", true);
      const sideChatId = ThreadId.make(`side:${name}`);
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("side-fork"),
        sourceThreadId: threadId,
        targetThreadId: sideChatId,
        sourcePoint: { type: "latest_stable" },
        sideChat: true,
        createdBy: "user",
        creationSource: "web",
      });
      const send = (key: string, text: string) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(key),
          threadId: sideChatId,
          messageId: MessageId.make(`message:${key}`),
          text,
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
      // A slash command sends no context, so the digest built while Ana was an editor is carried.
      const sideRunning = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.threadId === sideChatId &&
            event.type === "provider-turn.updated" &&
            event.payload.status === "running",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* send("side-1", "/status");
      yield* worker.drain();
      yield* Fiber.join(sideRunning);
      yield* settleLatestTurn(sideChatId, "completed", false);
      yield* grants.revoke;
      yield* send("side-2", "owner side question");
      yield* worker.drain();

      const sideTurn = started.at(-1)!.message.text;
      assert.include(sideTurn, "owner side question");
      assert.include(sideTurn, "You are in a side chat beside the main thread.");
      assert.notInclude(sideTurn, "Ana's unsent words");
    }).pipe(Effect.provide(layer.pipe(Layer.provide(grants.layer))));
  }),
);

// Ana's unsent fork words reach the main thread in a merge-back, then a side chat digests it.
const mergeBackIntoSideChat = Effect.fn(function* (name: string, mainTurn: "slash" | "dropped") {
  const { started, layer } = yield* nextTurnSelectionHarness(name);
  const grants = revocableEditor(ProjectId.make(`project:${name}`));
  return yield* Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const main = ThreadId.make(`thread:${name}`);
    const fork = ThreadId.make(`fork:${name}`);
    const side = ThreadId.make(`side:${name}`);
    const send = Effect.fn(function* (
      threadId: ThreadId,
      key: string,
      text: string,
      memberId?: string,
    ) {
      const running = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.threadId === threadId &&
            event.type === "provider-turn.updated" &&
            event.payload.status === "running",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(key),
        threadId,
        messageId: MessageId.make(`message:${key}`),
        text,
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "start_immediately" },
        ...(memberId === undefined ? {} : { requestedByMemberId: memberId }),
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();
      yield* Fiber.join(running);
    });
    const latestRunId = (threadId: ThreadId) =>
      orchestrator.getThreadProjection(threadId).pipe(Effect.map(({ runs }) => runs.at(-1)!.id));
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId: main,
      projectId: ProjectId.make(`project:${name}`),
      title: name,
      modelSelection: runSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* send(main, "m1", "owner opening request");
    yield* settleLatestTurn(main, "completed", false);
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("fork"),
      sourceThreadId: main,
      targetThreadId: fork,
      sourcePoint: { type: "run", runId: yield* latestRunId(main) },
      createdBy: "user",
      creationSource: "web",
    });
    yield* worker.drain();
    yield* send(fork, "ana", "Ana's unsent words", "ana");
    yield* settleLatestTurn(fork, "interrupted", true);
    yield* send(fork, "f2", "/status");
    yield* settleLatestTurn(fork, "completed", false);
    yield* orchestrator.dispatch({
      type: "thread.merge_back",
      commandId: CommandId.make("merge"),
      sourceThreadId: fork,
      targetThreadId: main,
      sourcePoint: { type: "run", runId: yield* latestRunId(fork) },
      createdBy: "user",
      creationSource: "web",
    });
    yield* worker.drain();
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("side-fork"),
      sourceThreadId: main,
      targetThreadId: side,
      sourcePoint: { type: "latest_stable" },
      sideChat: true,
      createdBy: "user",
      creationSource: "web",
    });
    yield* worker.drain();
    // The merge-back turn carries no words of Ana's to a provider, so they never reached one.
    yield* send(main, "m2", mainTurn === "slash" ? "/status" : "owner follow-up");
    yield* settleLatestTurn(
      main,
      mainTurn === "dropped" ? "interrupted" : "completed",
      mainTurn === "dropped",
    );
    yield* grants.revoke;
    yield* send(side, "side-1", "owner side question");
    return started.at(-1)!.message.text;
  }).pipe(Effect.provide(layer.pipe(Layer.provide(grants.layer))));
});

it.effect.each(["slash", "dropped"] as const)(
  "keeps a removed member's unsent fork words out of a side chat after a merge-back turn that was %s",
  (mainTurn) =>
    Effect.gen(function* () {
      const sideTurn = yield* mergeBackIntoSideChat(`merge-back-side-chat-${mainTurn}`, mainTurn);
      assert.include(sideTurn, "owner side question");
      assert.include(sideTurn, "- Handoff:");
      assert.notInclude(sideTurn, "Ana's unsent words");
    }),
);

const memberMessage = (
  threadId: ThreadId,
  key: string,
  text: string,
  dispatchMode: "defer_start" | "start_immediately" | "queue_after_active",
  memberId?: string,
) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(key),
      threadId,
      messageId: MessageId.make(`message:${key}`),
      text,
      attachments: [],
      modelSelection: runSelection,
      dispatchMode: { type: dispatchMode },
      ...(memberId === undefined ? {} : { requestedByMemberId: memberId }),
      createdBy: "user",
      creationSource: "web",
    }),
  );

const createThread = (name: string, threadId: ThreadId) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make(`project:${name}`),
      title: name,
      modelSelection: runSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    }),
  );

it.effect.each(["a launch", "an owner turn"] as const)(
  "keeps a removed member's words out of a side chat while their run on %s is still preparing",
  (opening) =>
    Effect.gen(function* () {
      const name = `preparing-side-chat-${opening === "a launch" ? "launch" : "owner"}`;
      const { started, layer } = yield* nextTurnSelectionHarness(name);
      const grants = revocableEditor(ProjectId.make(`project:${name}`));
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make(`thread:${name}`);
        const sideChatId = ThreadId.make(`side:${name}`);
        if (opening === "an owner turn") {
          yield* startTurn(name, "owner opening request");
          yield* settleLatestTurn(threadId, "completed", false);
        } else {
          yield* createThread(name, threadId);
        }
        yield* memberMessage(threadId, "ana", "Ana's preparing words", "defer_start", "ana");
        yield* worker.drain();
        const anaRun = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
        assert.strictEqual(anaRun.status, "preparing");
        yield* orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make("side-fork"),
          sourceThreadId: threadId,
          targetThreadId: sideChatId,
          sourcePoint: { type: "latest_stable" },
          sideChat: true,
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();
        yield* grants.revoke;
        yield* memberMessage(sideChatId, "side-1", "owner side question", "start_immediately");
        yield* worker.drain();
        yield* orchestrator.dispatch({
          type: "prepared-run.release",
          commandId: CommandId.make("release"),
          threadId,
          runId: anaRun.id,
        });
        yield* worker.drain();

        const sideTurn = started.at(-1)!.message.text;
        assert.include(sideTurn, "owner side question");
        assert.include(sideTurn, "You are in a side chat beside the main thread.");
        assert.isFalse(started.some((turn) => turn.message.text.includes("Ana's preparing words")));
      }).pipe(Effect.provide(layer.pipe(Layer.provide(grants.layer))));
    }),
);

it.effect("settles a removed member's queued, preparing and starting runs at once", () =>
  Effect.gen(function* () {
    const name = "removed-member-pending-runs";
    const { started, layer } = yield* nextTurnSelectionHarness(name);
    const grants = revocableEditor(ProjectId.make(`project:${name}`));
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const running = ThreadId.make(`thread:${name}`);
      const launch = ThreadId.make(`launch:${name}`);
      yield* createThread(name, running);
      yield* createThread(name, launch);
      yield* memberMessage(launch, "ana-launch", "Ana's launch words", "defer_start", "ana");
      yield* worker.drain();
      yield* memberMessage(
        running,
        "ana-start",
        "Ana's starting words",
        "start_immediately",
        "ana",
      );
      yield* memberMessage(running, "owner-queued", "owner queued", "queue_after_active");
      yield* memberMessage(
        running,
        "ana-queued",
        "Ana's queued words",
        "queue_after_active",
        "ana",
      );
      const statuses = Effect.fn(function* (threadId: ThreadId) {
        return (yield* orchestrator.getThreadProjection(threadId)).runs.map(
          (run) => `${run.status}:${run.requestedByMemberId ?? "owner"}`,
        );
      });
      assert.deepStrictEqual(yield* statuses(launch), ["preparing:ana"]);
      assert.deepStrictEqual(yield* statuses(running), [
        "starting:ana",
        "queued:owner",
        "queued:ana",
      ]);

      yield* grants.revoke;
      yield* orchestrator.cancelRevokedMemberRuns("ana");
      assert.deepStrictEqual(yield* statuses(launch), ["interrupted:ana"]);
      assert.deepStrictEqual(
        (yield* statuses(running)).filter((status) => status.endsWith(":ana")),
        ["interrupted:ana", "cancelled:ana"],
      );

      yield* worker.drain();
      yield* worker.drain();
      assert.strictEqual(started.length, 1);
      assert.include(started[0]!.message.text, "owner queued");
      assert.notMatch(started[0]!.message.text, /Ana's/);
    }).pipe(Effect.provide(layer.pipe(Layer.provide(grants.layer))));
  }),
);

it.effect("keeps the owner's queue moving past a refused member start", () =>
  Effect.gen(function* () {
    const name = "refused-member-start-queue";
    const { started, layer } = yield* nextTurnSelectionHarness(name);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make(`thread:${name}`);
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make(`project:${name}`),
        title: name,
        modelSelection: runSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      // No member holds grants in this layer, as after the owner removed them.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("member"),
        threadId,
        messageId: MessageId.make("message:member"),
        text: "revoked member start",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "start_immediately" },
        requestedByMemberId: "ana",
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("owner"),
        threadId,
        messageId: MessageId.make("message:owner"),
        text: "owner queued",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();
      yield* worker.drain();

      assert.deepEqual(
        started.map((turn) => turn.message.text),
        ["owner queued"],
      );
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("does not start a turn whose member lost access", () =>
  Effect.gen(function* () {
    const { started, layer } = yield* nextTurnSelectionHarness("member-start-revoked");
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make("thread:member-start-revoked");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make("project:member-start-revoked"),
        title: "Revoked member",
        modelSelection: runSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      // No member holds grants in this layer, as after the owner removed them; restart and
      // usage-limit continuations of a member's turn reach this start the same way.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("member-start"),
        threadId,
        messageId: MessageId.make("message:member-start"),
        text: "Continue where you left off.",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "start_immediately" },
        requestedByMemberId: "ana",
        createdBy: "agent",
        creationSource: "server",
      });
      yield* worker.drain();

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(started, []);
      assert.equal(after.runs[0]?.status, "cancelled");
      assert.equal(
        after.turnItems.find((item) => item.type === "error")?.title,
        "Turn not started",
      );
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a paused bot finishes the run it started but starts no client turn in its thread", () =>
  Effect.gen(function* () {
    const { started, layer } = yield* nextTurnSelectionHarness("bot-start-paused");
    const threadId = ThreadId.make("thread:bot-start-paused");
    const pausedBot = { botId: "bot1", name: "Review Bot", status: "paused" } as ProjectBot;
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make("project:bot-start-paused"),
        title: "Bot run",
        modelSelection: runSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "server",
      });
      yield* orchestrator.dispatch(
        {
          type: "message.dispatch",
          commandId: CommandId.make("bot-start"),
          threadId,
          messageId: MessageId.make("message:bot-start"),
          text: "Review the diff.",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "server",
        },
        { serverStartedTurn: true },
      );
      yield* worker.drain();
      assert.equal(started.length, 1);
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("bot-stop"),
        threadId,
        runId: started[0]!.runId,
      });
      yield* worker.drain();
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("bot-follow-up"),
        threadId,
        messageId: MessageId.make("message:bot-follow-up"),
        text: "And the tests?",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(started.length, 1);
      assert.equal(
        after.runs.find((run) => run.ordinal !== started[0]!.runOrdinal)?.status,
        "cancelled",
      );
      const refusal = after.turnItems.find((item) => item.type === "error");
      assert.equal(refusal?.title, "Turn not started");
      assert.equal(
        refusal?.type === "error" ? refusal.failure.message : undefined,
        BOT_THREAD_TAKES_NO_MESSAGES,
      );
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provide(
            Layer.mock(ProjectBotRegistry)({
              botForThread: (id) =>
                Effect.succeed(
                  id === threadId
                    ? Option.some({
                        ...pausedBot,
                        projectId: ProjectId.make("project:bot-start-paused"),
                      })
                    : Option.none(),
                ),
              isBotThread: (id) => Effect.succeed(id === threadId),
              admitsRunTurn: () => Effect.succeed(true),
              openRunTurn: () => Effect.succeedSome(MessageId.make("message:bot-start")),
              beginRun: () => Effect.void,
              endRun: () => Effect.void,
            }),
          ),
        ),
      ),
    );
  }),
);

it.effect("a paused bot starts the turn a restart continues", () =>
  Effect.gen(function* () {
    const { started, layer } = yield* nextTurnSelectionHarness("bot-restart-paused");
    const threadId = ThreadId.make("thread:bot-restart-paused");
    const projectId = ProjectId.make("project:bot-restart-paused");
    const pausedBot = { botId: "bot1", name: "Review Bot", status: "paused" } as ProjectBot;
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId,
        title: "Bot run",
        modelSelection: runSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "server",
      });
      yield* orchestrator.dispatch(
        {
          type: "message.dispatch",
          commandId: CommandId.make("bot-start"),
          threadId,
          messageId: MessageId.make("message:bot-start"),
          text: "Review the diff.",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "server",
        },
        { serverStartedTurn: true },
      );
      yield* worker.drain();
      assert.equal(started.length, 1);
      const before = yield* orchestrator.getThreadProjection(threadId);
      const source = before.runs[0]!;
      const now = yield* DateTime.now;
      // Restart recovery cancels the run it cut, then continues it in a new one.
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          {
            id: EventId.make(`restart:${source.id}`),
            type: "run.updated",
            threadId,
            runId: source.id,
            occurredAt: now,
            payload: { ...source, status: "cancelled" as const, completedAt: now },
          },
          ...before.providerTurns.map((turn) => ({
            id: EventId.make(`restart:${turn.id}`),
            type: "provider-turn.updated" as const,
            threadId,
            occurredAt: now,
            payload: { ...turn, status: "cancelled" as const, completedAt: now },
          })),
        ],
      });

      yield* orchestrator.dispatch(
        {
          type: "message.dispatch",
          commandId: CommandId.make("bot-continuation"),
          threadId,
          messageId: MessageId.make("message:bot-continuation"),
          text: "Continue where you left off.",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          restartContinuationOfRunId: source.id,
          createdBy: "system",
          creationSource: "server",
        },
        // Restart recovery continues the bot's own run, as the server does after a crash.
        { serverStartedTurn: true },
      );
      yield* worker.drain();
      assert.equal(started.length, 2);
      assert.equal(
        (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.restartContinuationOfRunId === source.id,
        )?.status,
        "running",
      );
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("bot-stop"),
        threadId,
        runId: started[1]!.runId,
      });
      yield* worker.drain();

      // A client's turn in the same thread is refused: a bot's thread takes none.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("bot-follow-up"),
        threadId,
        messageId: MessageId.make("message:bot-follow-up"),
        text: "And the tests?",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(started.length, 2);
      assert.deepEqual(
        after.runs.toSorted((left, right) => left.ordinal - right.ordinal).map((run) => run.status),
        ["cancelled", "interrupted", "cancelled"],
      );
      assert.equal(
        after.runs.find((run) => run.restartContinuationOfRunId === source.id)?.status,
        "interrupted",
      );
      const refusal = after.turnItems.find(
        (item) => item.type === "error" && item.failure.message === BOT_THREAD_TAKES_NO_MESSAGES,
      );
      assert.equal(refusal?.title, "Turn not started");
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provide(
            Layer.mock(ProjectBotRegistry)({
              botForThread: (id) =>
                Effect.succeed(
                  id === threadId ? Option.some({ ...pausedBot, projectId }) : Option.none(),
                ),
              isBotThread: (id) => Effect.succeed(id === threadId),
              // The window the bot opened for its first message admits the continuation's turn.
              admitsRunTurn: (id, messageId) =>
                Effect.succeed(
                  id === threadId && messageId === MessageId.make("message:bot-start"),
                ),
              openRunTurn: (id) =>
                Effect.succeed(
                  id === threadId
                    ? Option.some(MessageId.make("message:bot-start"))
                    : Option.none(),
                ),
              beginRun: () => Effect.void,
              endRun: () => Effect.void,
            }),
          ),
        ),
      ),
    );
  }),
);

it.effect("a bot starts the turn its usage-limit continuation asks for", () =>
  Effect.gen(function* () {
    const { started, layer } = yield* nextTurnSelectionHarness("bot-limit-continuation");
    const threadId = ThreadId.make("thread:bot-limit-continuation");
    const projectId = ProjectId.make("project:bot-limit-continuation");
    const activeBot = { botId: "bot1", name: "Review Bot", status: "active" } as ProjectBot;
    // The window the bot opened for its launch; a limit retry carries a message of its own.
    const openRuns = new Map<ThreadId, MessageId>([
      [threadId, MessageId.make("message:bot-start")],
    ]);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const eventSink = yield* EventSink.EventSinkV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId,
        title: "Bot run",
        modelSelection: runSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "server",
      });
      yield* orchestrator.dispatch(
        {
          type: "message.dispatch",
          commandId: CommandId.make("bot-start"),
          threadId,
          messageId: MessageId.make("message:bot-start"),
          text: "Review the diff.",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "server",
        },
        { serverStartedTurn: true },
      );
      yield* worker.drain();
      assert.equal(started.length, 1);

      const before = yield* orchestrator.getThreadProjection(threadId);
      const source = before.runs[0]!;
      const now = yield* DateTime.now;
      const failedAt = DateTime.subtract(now, { minutes: 10 });
      const resetAt = DateTime.formatIso(DateTime.subtract(now, { minutes: 1 }));
      // The provider reports its usage limit, and the run stops on it.
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("limit:error"),
            type: "turn-item.updated",
            threadId,
            runId: source.id,
            nodeId: source.rootNodeId!,
            providerInstanceId: source.providerInstanceId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make("limit:error"),
              type: "error",
              threadId,
              runId: source.id,
              nodeId: source.rootNodeId!,
              providerThreadId: source.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "failed",
              title: "Usage limit",
              startedAt: now,
              completedAt: failedAt,
              updatedAt: now,
              failure: {
                class: "usage_limit",
                message: "Usage limit reached",
                code: "usage_limit",
                retryable: null,
                resetAt,
              },
            },
          },
          {
            id: EventId.make("limit:failed"),
            type: "run.updated",
            threadId,
            runId: source.id,
            providerInstanceId: source.providerInstanceId,
            occurredAt: now,
            payload: { ...source, status: "failed" as const, completedAt: failedAt },
          },
        ],
      });
      // Recovery arms itself for the reset, as the sweep does once the limit has passed.
      const armed = CommandId.make("limit:arm");
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: armed,
        threadId,
        limitRecovery: { runId: source.id, resetAt, autoResume: true, snooze: false },
      });
      // The recovery worker's retry, which starts the bot's turn itself.
      yield* orchestrator.dispatch(
        {
          type: "message.dispatch",
          commandId: CommandId.make("limit:resume"),
          threadId,
          messageId: MessageId.make("limit:resume"),
          usageLimitContinuationOfRunId: source.id,
          usageLimitRecoveryRequestId: armed,
          text: "Continue where you left off.",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
        },
        { serverStartedTurn: true },
      );
      yield* worker.drain();

      assert.equal(started.length, 2);
      assert.equal(
        (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.usageLimitContinuationOfRunId === source.id,
        )?.status,
        "running",
      );
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provide(
            Layer.mock(ProjectBotRegistry)({
              botForThread: (id) =>
                Effect.succeed(
                  id === threadId ? Option.some({ ...activeBot, projectId }) : Option.none(),
                ),
              isBotThread: (id) => Effect.succeed(id === threadId),
              admitsRunTurn: (id, messageId) => Effect.sync(() => openRuns.get(id) === messageId),
              openRunTurn: (id) => Effect.sync(() => Option.fromNullishOr(openRuns.get(id))),
              beginRun: (id, messageId) =>
                Effect.sync(() => {
                  openRuns.set(id, messageId);
                }),
              endRun: (id) =>
                Effect.sync(() => {
                  openRuns.delete(id);
                }),
            }),
          ),
        ),
      ),
    );
  }),
);

it.effect("a bot's usage-limit continuation starts only while its run is open", () =>
  Effect.gen(function* () {
    const { started, layer } = yield* nextTurnSelectionHarness("bot-limit-window");
    const threadId = ThreadId.make("thread:bot-limit-window");
    const projectId = ProjectId.make("project:bot-limit-window");
    const activeBot = { botId: "bot1", name: "Review Bot", status: "active" } as ProjectBot;
    // The window the bot opened for its launch, open while the run it serves does.
    const openRuns = new Map<ThreadId, MessageId>([
      [threadId, MessageId.make("message:bot-start")],
    ]);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const registry = yield* ProjectBotRegistry;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId,
        title: "Bot run",
        modelSelection: runSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "server",
      });
      yield* orchestrator.dispatch(
        {
          type: "message.dispatch",
          commandId: CommandId.make("bot-start"),
          threadId,
          messageId: MessageId.make("message:bot-start"),
          text: "Review the diff.",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "server",
        },
        { serverStartedTurn: true },
      );
      yield* worker.drain();
      assert.equal(started.length, 1);

      const now = yield* DateTime.now;
      const failedAt = DateTime.subtract(now, { minutes: 10 });
      const resetAt = DateTime.formatIso(DateTime.subtract(now, { minutes: 1 }));
      // The provider reports its usage limit, the run stops on it, and recovery arms for the reset.
      const limitRun = Effect.fn("limitRun")(function* (
        run: OrchestrationV2Run,
        attempt: string,
        armed: CommandId,
      ) {
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`limit:error-${attempt}`),
              type: "turn-item.updated",
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId!,
              providerInstanceId: run.providerInstanceId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make(`limit:error-${attempt}`),
                type: "error",
                threadId,
                runId: run.id,
                nodeId: run.rootNodeId!,
                providerThreadId: run.providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 2,
                status: "failed",
                title: "Usage limit",
                startedAt: now,
                completedAt: failedAt,
                updatedAt: now,
                failure: {
                  class: "usage_limit",
                  message: "Usage limit reached",
                  code: "usage_limit",
                  retryable: null,
                  resetAt,
                },
              },
            },
            {
              id: EventId.make(`limit:failed-${attempt}`),
              type: "run.updated",
              threadId,
              runId: run.id,
              providerInstanceId: run.providerInstanceId,
              occurredAt: now,
              payload: { ...run, status: "failed" as const, completedAt: failedAt },
            },
          ],
        });
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: armed,
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: true, snooze: false },
        });
      });
      // Every retry is the recovery worker's own turn, dispatched as the server starts it.
      const resume = (messageId: string, source: OrchestrationV2Run, armed: CommandId) =>
        orchestrator.dispatch(
          {
            type: "message.dispatch",
            commandId: CommandId.make(messageId),
            threadId,
            messageId: MessageId.make(messageId),
            usageLimitContinuationOfRunId: source.id,
            usageLimitRecoveryRequestId: armed,
            text: "Continue where you left off.",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "agent",
            creationSource: "server",
          },
          { serverStartedTurn: true },
        );

      const source = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      const armed = CommandId.make("limit:arm");
      yield* limitRun(source, "1", armed);
      // While the run's window is open, the continuation starts and belongs to the run it continues.
      yield* resume("limit:resume", source, armed);
      yield* worker.drain();
      assert.equal(started.length, 2);
      const continued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.usageLimitContinuationOfRunId === source.id,
      )!;
      assert.equal(continued.status, "running");

      // The retry hits the limit too, and the run settles. Hours later the sweep's retry arrives.
      const armedLate = CommandId.make("limit:arm-late");
      yield* limitRun(continued, "2", armedLate);
      yield* registry.endRun(threadId);
      yield* resume("limit:resume-late", continued, armedLate);
      yield* worker.drain();

      const after = yield* orchestrator.getThreadProjection(threadId);
      // No turn starts for a run that is gone, so nothing counts toward the bot's concurrency.
      assert.equal(started.length, 2);
      const late = after.runs.toSorted((left, right) => left.ordinal - right.ordinal).at(-1)!;
      assert.equal(late.status, "cancelled");
      assert.equal(late.usageLimitContinuationOfRunId, continued.id);
      const refusal = after.turnItems.find(
        (item) =>
          item.type === "error" &&
          item.runId === late.id &&
          item.failure.message === BOT_RUN_WINDOW_CLOSED,
      );
      assert.equal(refusal?.title, "Turn not started");
      // The sweep derives the same command and message ids for one limit, so a later sweep retries
      // nothing: the history and the provider turns stay as they are.
      yield* resume("limit:resume-late", continued, armedLate);
      yield* worker.drain();
      assert.equal(started.length, 2);
      assert.deepEqual(
        (yield* orchestrator.getThreadProjection(threadId)).runs.map((run) => run.status),
        after.runs.map((run) => run.status),
      );
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provideMerge(
            Layer.mock(ProjectBotRegistry)({
              botForThread: (id) =>
                Effect.succeed(
                  id === threadId ? Option.some({ ...activeBot, projectId }) : Option.none(),
                ),
              isBotThread: (id) => Effect.succeed(id === threadId),
              admitsRunTurn: (id, messageId) => Effect.sync(() => openRuns.get(id) === messageId),
              openRunTurn: (id) => Effect.sync(() => Option.fromNullishOr(openRuns.get(id))),
              beginRun: (id, messageId) =>
                Effect.sync(() => {
                  openRuns.set(id, messageId);
                }),
              endRun: (id) =>
                Effect.sync(() => {
                  openRuns.delete(id);
                }),
            }),
          ),
        ),
      ),
    );
  }),
);

it.effect("a bot's provider continuation runs only while its run is open", () =>
  Effect.gen(function* () {
    const { started, layer } = yield* nextTurnSelectionHarness(
      "bot-continuation-window",
      false,
      false,
    );
    const threadId = ThreadId.make("thread:bot-continuation-window");
    const projectId = ProjectId.make("project:bot-continuation-window");
    const activeBot = { botId: "bot1", name: "Review Bot", status: "active" } as ProjectBot;
    // The window the bot's run opened: every server turn it admits belongs to that run.
    const openRuns = new Map<ThreadId, Set<MessageId>>([
      [threadId, new Set([MessageId.make("message:bot-start")])],
    ]);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const registry = yield* ProjectBotRegistry;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId,
        title: "Bot run",
        modelSelection: runSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "server",
      });
      yield* orchestrator.dispatch(
        {
          type: "message.dispatch",
          commandId: CommandId.make("bot-start"),
          threadId,
          messageId: MessageId.make("message:bot-start"),
          text: "Review the diff.",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "server",
        },
        { serverStartedTurn: true },
      );
      yield* worker.drain();
      assert.equal(started.length, 1);

      // The continuation the service sends once a background task finishes.
      const continuation = (name: string) =>
        orchestrator.dispatch(
          {
            type: "message.dispatch",
            commandId: CommandId.make(`provider-continuation:${name}`),
            threadId,
            messageId: MessageId.make(`provider-continuation:${name}`),
            text: "Background task completed.",
            notification: {
              source: { kind: "background_task" },
              outcome: "updated",
              summary: "Background activity updated",
            },
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "agent",
            creationSource: "server",
          },
          { serverStartedTurn: true },
        );
      // The service admits the continuation's message before it dispatches, as an answer does.
      yield* registry.admitServerTurn(threadId, MessageId.make("provider-continuation:task"));
      yield* continuation("task");
      yield* worker.drain();
      // The run's own turn ends, so the queued continuation takes the next turn of the run.
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("bot-stop"),
        threadId,
        runId: started[0]!.runId,
      });
      yield* worker.drain();
      yield* orchestrator.resumeQueuedRuns;
      yield* worker.drain();

      // The queued continuation starts exactly one turn of its own, in the run it continues.
      assert.deepEqual(
        started.map((startedTurn) => startedTurn.message.messageId),
        [MessageId.make("message:bot-start"), MessageId.make("provider-continuation:task")],
      );

      // The run settles, so the window closes and the same continuation starts nothing.
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("bot-stop-continuation"),
        threadId,
        runId: started[1]!.runId,
      });
      yield* worker.drain();
      yield* registry.endRun(threadId);
      yield* continuation("late");
      yield* worker.drain();
      yield* orchestrator.resumeQueuedRuns;
      yield* worker.drain();
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(started.length, 2);
      const late = after.runs.toSorted((left, right) => left.ordinal - right.ordinal).at(-1)!;
      assert.equal(late.userMessageId, MessageId.make("provider-continuation:late"));
      assert.equal(late.status, "cancelled");
      const refusal = after.turnItems.find(
        (item) =>
          item.type === "error" &&
          item.runId === late.id &&
          item.failure.message === BOT_RUN_WINDOW_CLOSED,
      );
      assert.equal(refusal?.title, "Turn not started");
      // A repeated continuation retries nothing: the run list stays as the refusal left it.
      yield* continuation("late");
      yield* worker.drain();
      assert.deepEqual(
        (yield* orchestrator.getThreadProjection(threadId)).runs.map((run) => run.id),
        after.runs.map((run) => run.id),
      );
      assert.equal(started.length, 2);
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provideMerge(
            Layer.mock(ProjectBotRegistry)({
              botForThread: (id) =>
                Effect.succeed(
                  id === threadId ? Option.some({ ...activeBot, projectId }) : Option.none(),
                ),
              isBotThread: (id) => Effect.succeed(id === threadId),
              admitsRunTurn: (id, messageId) =>
                Effect.sync(() => openRuns.get(id)?.has(messageId) === true),
              openRunTurn: (id) =>
                Effect.sync(() => Option.fromNullishOr(openRuns.get(id)?.values().next().value)),
              beginRun: (id, messageId) =>
                Effect.sync(() => {
                  openRuns.set(id, new Set([messageId]));
                }),
              admitServerTurn: (id, messageId) =>
                Effect.sync(() => {
                  openRuns.get(id)?.add(messageId);
                }),
              endRun: (id) =>
                Effect.sync(() => {
                  openRuns.delete(id);
                }),
            }),
          ),
        ),
      ),
    );
  }),
);

it.effect("an active bot starts no later turn in its thread once the run ends", () =>
  Effect.gen(function* () {
    const { started, layer } = yield* nextTurnSelectionHarness("bot-start-active");
    const threadId = ThreadId.make("thread:bot-start-active");
    const activeBot = { botId: "bot1", name: "Review Bot", status: "active" } as ProjectBot;
    // The run's window: opened for the message it was woken by, closed once it settles.
    const openRuns = new Map<ThreadId, MessageId>([
      [threadId, MessageId.make("message:bot-start")],
    ]);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const registry = yield* ProjectBotRegistry;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make("project:bot-start-active"),
        title: "Bot run",
        modelSelection: runSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "server",
      });
      yield* orchestrator.dispatch(
        {
          type: "message.dispatch",
          commandId: CommandId.make("bot-start"),
          threadId,
          messageId: MessageId.make("message:bot-start"),
          text: "Review the diff.",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "server",
        },
        { serverStartedTurn: true },
      );
      yield* worker.drain();
      assert.equal(started.length, 1);
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("bot-stop"),
        threadId,
        runId: started[0]!.runId,
      });
      yield* worker.drain();
      yield* registry.endRun(threadId);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("bot-follow-up"),
        threadId,
        messageId: MessageId.make("message:bot-follow-up"),
        text: "And the tests?",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(started.length, 1);
      assert.equal(
        after.runs.find((run) => run.ordinal !== started[0]!.runOrdinal)?.status,
        "cancelled",
      );
      const refusal = after.turnItems.find((item) => item.type === "error");
      assert.equal(refusal?.title, "Turn not started");
      assert.equal(
        refusal?.type === "error" ? refusal.failure.message : undefined,
        BOT_THREAD_TAKES_NO_MESSAGES,
      );
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provideMerge(
            Layer.mock(ProjectBotRegistry)({
              botForThread: (id) =>
                Effect.succeed(
                  id === threadId
                    ? Option.some({
                        ...activeBot,
                        projectId: ProjectId.make("project:bot-start-active"),
                      })
                    : Option.none(),
                ),
              isBotThread: (id) => Effect.succeed(id === threadId),
              admitsRunTurn: (id, messageId) => Effect.sync(() => openRuns.get(id) === messageId),
              openRunTurn: (id) => Effect.sync(() => Option.fromNullishOr(openRuns.get(id))),
              beginRun: (id, messageId) =>
                Effect.sync(() => {
                  openRuns.set(id, messageId);
                }),
              endRun: (id) =>
                Effect.sync(() => {
                  openRuns.delete(id);
                }),
            }),
          ),
        ),
      ),
    );
  }),
);

it.effect("an active bot starts no turn for a notice arriving after its run settled", () =>
  Effect.gen(function* () {
    const { started, layer } = yield* nextTurnSelectionHarness("bot-notice-settled");
    const threadId = ThreadId.make("thread:bot-notice-settled");
    const projectId = ProjectId.make("project:bot-notice-settled");
    const activeBot = { botId: "bot1", name: "Review Bot", status: "active" } as ProjectBot;
    // The run's window, closed once the run settles.
    const openRuns = new Map<ThreadId, MessageId>([
      [threadId, MessageId.make("message:bot-start")],
    ]);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const registry = yield* ProjectBotRegistry;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId,
        title: "Bot run",
        modelSelection: runSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "server",
      });
      yield* orchestrator.dispatch(
        {
          type: "message.dispatch",
          commandId: CommandId.make("bot-start"),
          threadId,
          messageId: MessageId.make("message:bot-start"),
          text: "Review the diff.",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "server",
        },
        { serverStartedTurn: true },
      );
      yield* worker.drain();
      assert.equal(started.length, 1);
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("bot-stop"),
        threadId,
        runId: started[0]!.runId,
      });
      yield* worker.drain();
      yield* registry.endRun(threadId);
      // A background task's notice arrives once the run it belonged to has settled. The provider
      // dispatches it as the server's own turn, as a buffered wake does.
      yield* orchestrator.dispatch(
        {
          type: "message.dispatch",
          commandId: CommandId.make("bot-notice"),
          threadId,
          messageId: MessageId.make("message:bot-notice"),
          text: "Background command finished\nexit 0: built 12 files",
          notification: {
            source: { kind: "command" },
            outcome: "completed",
            summary: "Background command finished",
          },
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        },
        { serverStartedTurn: true },
      );
      yield* worker.drain();

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(started.length, 1);
      assert.equal(
        after.runs.find((run) => run.ordinal !== started[0]!.runOrdinal)?.status,
        "cancelled",
      );
      const refusal = after.turnItems.find((item) => item.type === "error");
      assert.equal(refusal?.title, "Turn not started");
      assert.equal(
        refusal?.type === "error" ? refusal.failure.message : undefined,
        BOT_RUN_WINDOW_CLOSED,
      );
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provideMerge(
            Layer.mock(ProjectBotRegistry)({
              botForThread: (id) =>
                Effect.succeed(
                  id === threadId ? Option.some({ ...activeBot, projectId }) : Option.none(),
                ),
              isBotThread: (id) => Effect.succeed(id === threadId),
              admitsRunTurn: (id, messageId) => Effect.sync(() => openRuns.get(id) === messageId),
              openRunTurn: (id) => Effect.sync(() => Option.fromNullishOr(openRuns.get(id))),
              beginRun: (id, messageId) =>
                Effect.sync(() => {
                  openRuns.set(id, messageId);
                }),
              endRun: (id) =>
                Effect.sync(() => {
                  openRuns.delete(id);
                }),
            }),
          ),
        ),
      ),
    );
  }),
);

it.effect("an active bot refuses a second turn queued in its run thread while the first runs", () =>
  Effect.gen(function* () {
    const { started, layer } = yield* nextTurnSelectionHarness("bot-queued-turn");
    const threadId = ThreadId.make("thread:bot-queued-turn");
    const projectId = ProjectId.make("project:bot-queued-turn");
    const activeBot = { botId: "bot1", name: "Review Bot", status: "active" } as ProjectBot;
    // The window the run opened for its own message, still open while the row reads running.
    const openRuns = new Map<ThreadId, MessageId>([
      [threadId, MessageId.make("message:bot-start")],
    ]);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId,
        title: "Bot run",
        modelSelection: runSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "server",
      });
      yield* orchestrator.dispatch(
        {
          type: "message.dispatch",
          commandId: CommandId.make("bot-start"),
          threadId,
          messageId: MessageId.make("message:bot-start"),
          text: "Review the diff.",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "server",
        },
        { serverStartedTurn: true },
      );
      yield* worker.drain();
      assert.equal(started.length, 1);

      // A member's second message waits in the thread while the run's own turn is still going.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("bot-queued"),
        threadId,
        messageId: MessageId.make("message:bot-queued"),
        text: "And the tests?",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();
      assert.equal(started.length, 1);
      const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.userMessageId === MessageId.make("message:bot-queued"),
      )!;
      // Ending the first turn promotes the queued message while the run's window is still open.
      // Whether the turn is refused or starts, the run moves off queued exactly once here.
      const promoted = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === queued.id &&
            (event.payload.status === "cancelled" || event.payload.status === "running"),
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("bot-stop"),
        threadId,
        runId: started[0]!.runId,
      });
      yield* worker.drain();
      yield* Fiber.join(promoted);

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(started.length, 1);
      assert.equal(after.runs.find((run) => run.id === queued.id)?.status, "cancelled");
      const refusal = after.turnItems.find((item) => item.type === "error");
      assert.equal(refusal?.title, "Turn not started");
      assert.equal(
        refusal?.type === "error" ? refusal.failure.message : undefined,
        BOT_THREAD_TAKES_NO_MESSAGES,
      );
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provide(
            Layer.mock(ProjectBotRegistry)({
              botForThread: (id) =>
                Effect.succeed(
                  id === threadId ? Option.some({ ...activeBot, projectId }) : Option.none(),
                ),
              isBotThread: (id) => Effect.succeed(id === threadId),
              admitsRunTurn: (id, messageId) => Effect.sync(() => openRuns.get(id) === messageId),
              openRunTurn: (id) => Effect.sync(() => Option.fromNullishOr(openRuns.get(id))),
              beginRun: (id, messageId) =>
                Effect.sync(() => {
                  openRuns.set(id, messageId);
                }),
              endRun: (id) =>
                Effect.sync(() => {
                  openRuns.delete(id);
                }),
            }),
          ),
        ),
      ),
    );
  }),
);

it.effect("does not steer a queued message whose member lost access when promoted", () =>
  Effect.gen(function* () {
    const { steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
      "member-promote-revoked",
      false,
      true,
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const running = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      // No member holds grants in this layer, as after the owner removed them.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("member-queued"),
        threadId,
        messageId: MessageId.make("message:member-queued"),
        text: "revoked member words",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        requestedByMemberId: "ana",
        createdBy: "user",
        creationSource: "web",
      });
      const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.userMessageId === MessageId.make("message:member-queued"),
      )!;
      yield* orchestrator.dispatch({
        type: "queued-message.promote-to-steer",
        commandId: CommandId.make("promote"),
        threadId,
        queuedRunId: queued.id,
        targetRunId: running.id,
      });
      yield* worker.drain();

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(steered, []);
      assert.equal(after.runs.find((run) => run.id === queued.id)?.status, "cancelled");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("drops a parked steer whose member lost access before the turn ran", () =>
  Effect.gen(function* () {
    const { steered, started, layer, startFirstTurn, events } = yield* nextTurnSelectionHarness(
      "member-parked-steer",
      false,
      true,
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const sink = yield* EventSink.EventSinkV2;
      const threadId = yield* startFirstTurn;
      const before = yield* orchestrator.getThreadProjection(threadId);
      const run = before.runs[0]!;
      const turn = before.providerTurns[0]!;
      const now = yield* DateTime.now;
      yield* sink.write({
        events: [
          {
            id: EventId.make("member-steer-setup-run"),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: { ...run, status: "preparing" },
          },
          {
            id: EventId.make("member-steer-setup-turn"),
            type: "provider-turn.updated",
            threadId,
            occurredAt: now,
            payload: { ...turn, status: "pending" },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("member-steer"),
        threadId,
        messageId: MessageId.make("message:member-steer"),
        text: "member steer",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        deliveryIntent: "steer",
        requestedByMemberId: "ana",
        createdBy: "user",
        creationSource: "web",
      });
      const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (candidate) => candidate.userMessageId === MessageId.make("message:member-steer"),
      )!;
      assert.equal(queued.steerWhenReadyRunId, run.id);
      const cancelled = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === queued.id &&
            event.payload.status === "cancelled",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      yield* worker.drain();
      yield* sink.write({
        events: [
          {
            id: EventId.make("member-steer-ready-run"),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: run,
          },
        ],
      });
      yield* Queue.offer(events, { type: "provider_turn.updated", driver, providerTurn: turn });
      yield* Fiber.join(cancelled);
      yield* worker.drain();
      // This layer has no member grants, so "ana" holds none, as after her removal.
      assert.deepEqual(steered, []);
      assert.lengthOf(started, 1);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("refuses a limited caller's answer to a turn started above its limit", () =>
  Effect.gen(function* () {
    const { started, layer, startFirstTurn } = yield* nextTurnSelectionHarness("answer-above");
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = yield* startFirstTurn;
      const now = yield* DateTime.now;
      const requestId = RuntimeRequestId.make("request:question");
      const session = (yield* orchestrator.getThreadProjection(threadId)).providerSessions[0]!;
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          {
            id: EventId.make("question"),
            type: "runtime-request.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: requestId,
              nodeId: started[0]!.rootNodeId,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "command",
              status: "pending",
              responseCapability: { type: "live", providerSessionId: session.id },
              createdAt: now,
              resolvedAt: null,
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make("lower"),
        threadId,
        runtimeMode: "approval-required",
      });
      const respond = {
        type: "runtime-request.respond",
        commandId: CommandId.make("respond"),
        threadId,
        requestId,
        decision: "accept",
      } as const;
      const refused = yield* orchestrator
        .dispatch(respond)
        .pipe(Effect.provideService(DispatchModeLimit, supervised), Effect.flip);
      assert.ok(refused._tag === "OrchestratorThreadAboveModeLimitError");
      assert.equal(refused.runtimeMode, "full-access");

      yield* orchestrator.dispatch(respond);
      assert.equal(
        (yield* orchestrator.getThreadProjection(threadId)).runtimeRequests[0]?.status,
        "resolved",
      );
    }).pipe(Effect.provide(layer));
  }),
);

// regression: #39404 a later agent message steers ahead of one queued behind /compact
it.effect("delivers agent messages queued behind /compact before a later one steers", () =>
  Effect.gen(function* () {
    const { events, started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
      "agent-order-after-compact",
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const nextRunning = Effect.fn("nextRunning")(function* () {
        return yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
      });
      const lock = (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(
        threadId,
        Effect.void,
      );
      const finishTurn = Effect.fn("finishTurn")(function* (index: number) {
        const turnInput = started[index]!;
        const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns.find(
          (candidate) => candidate.runAttemptId === turnInput.attemptId,
        )!;
        const settled = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === turnInput.runId &&
              event.payload.status === "completed",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: turnInput.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(settled);
        yield* worker.drain();
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();
      });
      yield* finishTurn(0);
      const compactRunning = yield* nextRunning();
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("compact"),
        threadId,
        messageId: MessageId.make("message:compact"),
        text: "/compact",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();
      yield* Fiber.join(compactRunning);
      yield* lock;
      const sendFromAgent = (codeword: string) =>
        Effect.gen(function* () {
          const active = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
            (run) => run.status === "running",
          )!;
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`send-${codeword}`),
            threadId,
            messageId: MessageId.make(`message:${codeword}`),
            text: codeword,
            attachments: [],
            dispatchMode: { type: "steer_active", targetRunId: active.id },
            deliveryIntent: "auto",
            createdBy: "agent",
            creationSource: "mcp",
            senderThreadId: ThreadId.make("thread:orchestrator"),
          });
          yield* worker.drain();
        });
      yield* sendFromAgent("ALPHA");
      yield* sendFromAgent("BRAVO");
      const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.filter(
        (run) => run.status === "queued",
      );
      assert.lengthOf(queued, 2);
      assert.deepEqual(steered, []);

      const alphaRunning = yield* nextRunning();
      yield* finishTurn(1);
      yield* Fiber.join(alphaRunning);
      yield* lock;
      assert.deepEqual(
        started.map((turn) => turn.message.text.split("\n").at(-1)),
        ["first", "/compact", "ALPHA"],
      );

      yield* sendFromAgent("CHARLIE");
      const delivered = [...steered, ...started.slice(3).map((turn) => turn.message.text)]
        .map((text) => text.split("\n").at(-1))
        .filter((text) => text === "BRAVO" || text === "CHARLIE");
      // Whatever reaches the agent so far does so in send order: CHARLIE never before BRAVO.
      assert.deepEqual(delivered, ["BRAVO", "CHARLIE"].slice(0, delivered.length));
    }).pipe(Effect.provide(layer));
  }),
);

// regression: #33454 a steer that restarts a completion wake run left its cohort claimed forever
const restartCompletionWake = Effect.fn("restartCompletionWake")(function* (
  harness: Pick<
    Effect.Success<ReturnType<typeof nextTurnSelectionHarness>>,
    "events" | "started" | "startFirstTurn"
  >,
  siblingFinishesFirst: boolean,
  userRunBeforeWake = false,
  intentNamesTarget = false,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  const sink = yield* EventSink.EventSinkV2;
  const threadId = yield* harness.startFirstTurn;
  const watchRun = (runId: string, status: string) =>
    orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) =>
          event.type === "run.updated" &&
          event.payload.id === runId &&
          event.payload.status === status,
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
  const watchTurnRunning = (ordinal: number) =>
    orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) =>
          event.type === "provider-turn.updated" &&
          event.payload.status === "running" &&
          event.payload.ordinal === ordinal,
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
  const finishTurn = (turn: ProviderAdapter.ProviderAdapterV2TurnInput) =>
    Effect.gen(function* () {
      const providerTurn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns.find(
        (candidate) => candidate.runAttemptId === turn.attemptId,
      )!;
      const settled = yield* watchRun(turn.runId, "completed");
      yield* Queue.offer(harness.events, {
        type: "provider_turn.updated",
        driver,
        providerTurn: {
          ...providerTurn,
          status: "completed",
          completedAt: yield* DateTime.now,
        },
      });
      yield* Queue.offer(harness.events, {
        type: "turn.terminal",
        driver,
        providerThreadId: providerTurn.providerThreadId,
        providerTurnId: providerTurn.id,
        runOrdinal: turn.runOrdinal,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      yield* Fiber.join(settled);
      yield* worker.drain();
    });

  const origin = harness.started[0]!;
  const firstTaskId = NodeId.make("task:steered-wake-first");
  const siblingTaskId = NodeId.make("task:steered-wake-sibling");
  const now = yield* DateTime.now;
  yield* sink.write({
    events: [firstTaskId, siblingTaskId].map((taskId) => ({
      id: EventId.make(`event:seed:${taskId}`),
      type: "subagent.updated" as const,
      threadId,
      runId: origin.runId,
      nodeId: taskId,
      occurredAt: now,
      payload: {
        id: taskId,
        threadId,
        runId: origin.runId,
        parentNodeId: origin.rootNodeId,
        origin: "app_owned" as const,
        createdBy: "agent" as const,
        driver,
        providerInstanceId: instanceId,
        providerThreadId: null,
        childThreadId: null,
        remoteChild: {
          environmentId: EnvironmentId.make("environment:box"),
          threadId: ThreadId.make(`thread:remote:${taskId}`),
          label: "box",
        },
        nativeTaskRef: null,
        prompt: "Do background work",
        title: null,
        model: null,
        completionWake: "always" as const,
        completionDelivery: { state: "pending" as const, observedByRunId: null },
        status: "running" as const,
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      },
    })),
  });
  yield* finishTurn(origin);
  // The wake queues behind a user run that started after the origin run finished.
  if (userRunBeforeWake) {
    const userRunning = yield* watchTurnRunning(2);
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("command:user-run"),
      threadId,
      messageId: MessageId.make("message:user-run"),
      text: "unrelated question",
      attachments: [],
      modelSelection: runSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* worker.drain();
    yield* Fiber.join(userRunning);
  }

  const completeTask = (taskId: NodeId) =>
    orchestrator.dispatch({
      type: "delegated_task.remote.complete",
      commandId: CommandId.make(`command:remote-complete:${taskId}`),
      parentThreadId: threadId,
      taskId,
      status: "completed",
      result: `${taskId} finished`,
      stoppedThere: "ran-out",
    });
  yield* completeTask(firstTaskId);
  const firstDelivery = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
    (run) => run.id === origin.runId,
  )!.delegatedCompletion!.delivery!;
  assert.deepEqual(firstDelivery.taskIds, [firstTaskId]);
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("command:first-wake"),
    threadId,
    messageId: firstDelivery.messageId,
    text: "Delegated task completed",
    attachments: [],
    modelSelection: runSelection,
    dispatchMode: { type: "queue_after_active" },
    delegatedCompletion: {
      parentRunId: origin.runId,
      generation: firstDelivery.generation,
      taskIds: firstDelivery.taskIds,
    },
    createdBy: "agent",
    creationSource: "server",
  });
  const wakeOrdinal = userRunBeforeWake ? 3 : 2;
  const wakeRunning = yield* watchTurnRunning(wakeOrdinal);
  if (userRunBeforeWake) yield* finishTurn(harness.started[1]!);
  yield* orchestrator.resumeQueuedRuns;
  yield* worker.drain();
  yield* Fiber.join(wakeRunning);
  const wake = harness.started[wakeOrdinal - 1]!;
  assert.equal(wake.message.messageId, firstDelivery.messageId);
  if (userRunBeforeWake) {
    // The wake's run holds a compaction, so the origin run's records are older than the window.
    const compactedAt = yield* DateTime.now;
    yield* sink.write({
      events: [
        {
          id: EventId.make("event:wake-compaction"),
          type: "turn-item.updated" as const,
          threadId,
          runId: wake.runId,
          nodeId: wake.rootNodeId,
          occurredAt: compactedAt,
          payload: {
            id: TurnItemId.make("item:wake-compaction"),
            threadId,
            runId: wake.runId,
            nodeId: wake.rootNodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1_000,
            status: "completed" as const,
            title: null,
            startedAt: compactedAt,
            completedAt: compactedAt,
            updatedAt: compactedAt,
            type: "compaction" as const,
            driver,
          },
        },
      ],
    });
  }

  if (siblingFinishesFirst) {
    yield* completeTask(siblingTaskId);
  }

  // The provider cannot steer natively, so the steer restarts the wake run.
  const steeredRunning = yield* watchTurnRunning(wakeOrdinal + 1);
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("command:steer-wake"),
    threadId,
    messageId: MessageId.make("message:steer-wake"),
    text: "also check the logs",
    attachments: [],
    modelSelection: runSelection,
    ...(intentNamesTarget
      ? { dispatchMode: { type: "start_immediately" as const }, deliveryIntent: "restart" as const }
      : { dispatchMode: { type: "steer_active" as const, targetRunId: wake.runId } }),
    createdBy: "user",
    creationSource: "web",
  });
  yield* worker.drain();
  yield* Fiber.join(steeredRunning);
  const steered = harness.started[wakeOrdinal]!;
  assert.equal(steered.runId, wake.runId);
  assert.equal(
    (yield* orchestrator.getThreadProjection(threadId)).attempts.find(
      (attempt) => attempt.id === steered.attemptId,
    )?.reason,
    "steering_restart",
  );
  return {
    threadId,
    origin,
    wake,
    steered,
    firstTaskId,
    siblingTaskId,
    watchRun,
    finishTurn,
    completeTask,
  };
});

it.effect("wakes the parent for a sibling result after a steer restarts the completion wake", () =>
  Effect.gen(function* () {
    const harness = yield* nextTurnSelectionHarness("steered-completion-wake", true, false);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const {
        threadId,
        origin,
        wake,
        steered,
        firstTaskId,
        siblingTaskId,
        watchRun,
        finishTurn,
        completeTask,
      } = yield* restartCompletionWake(harness, false);

      // A follow-up queued behind the wake starts once the terminal-run listener has settled it.
      const followUp = MessageId.make("message:follow-up");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("command:follow-up"),
        threadId,
        messageId: followUp,
        text: "follow up",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
      const followUpRun = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.userMessageId === followUp,
      )!;
      const followUpStarted = yield* watchRun(followUpRun.id, "starting");
      yield* finishTurn(steered);
      yield* Fiber.join(followUpStarted);
      assert.equal(
        (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.id === wake.runId,
        )?.status,
        "completed",
      );

      yield* completeTask(siblingTaskId);
      const final = yield* orchestrator.getThreadProjection(threadId);
      const tasks = new Map(
        final.subagents.map((task) => [task.id, task.completionDelivery?.state]),
      );
      assert.deepInclude(
        final.runs.find((run) => run.id === origin.runId)?.delegatedCompletion?.delivery ?? {},
        { generation: 2, taskIds: [siblingTaskId] },
        "the sibling finished after the steered wake but no new completion wake was reserved",
      );
      assert.equal(tasks.get(siblingTaskId), "claimed");
      assert.equal(
        tasks.get(firstTaskId),
        "delivered",
        "the steered wake run's own task stays claimed after that run completed",
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect.each(["auto", "deferred", "promote-edited"] as const)(
  "rejects expanded steering input before commit: %s",
  (delivery) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { started, steered, interrupted, layer, startFirstTurn } =
          yield* nextTurnSelectionHarness(`oversized-steer-${delivery}`, true);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const outbox = yield* EffectOutbox.EffectOutboxV2;
          const sink = yield* EventSink.EventSinkV2;
          const threadId = yield* startFirstTurn;
          const first = started[0]!;
          const citation = serializeAssistantCitation({
            version: 1,
            environmentId: EnvironmentId.make("env"),
            threadId,
            messageId: MessageId.make("assistant"),
            text: "\u0001".repeat(8_000),
            start: 0,
            end: 8_000,
            prefix: "",
            suffix: "",
          });
          const text = `${"x".repeat(80_000)}${citation}`;
          // Context excerpts are not part of the limit, matching the web composer's check.
          const largeContextText =
            "Read [one](t3-context://v1/terminal/one) and [two](t3-context://v1/terminal/two)";
          const context = {
            version: 1 as const,
            records: (["one", "two"] as const).map((id) => ({
              version: 1 as const,
              kind: "terminal" as const,
              contextId: ComposerContextId.make(id),
              label: id,
              terminalId: "terminal",
              terminalLabel: "Terminal",
              lineStart: 1,
              lineEnd: 1,
              text: "y".repeat(COMPOSER_CONTEXT_TERMINAL_TEXT_MAX_CHARS),
            })),
          };
          assert.isBelow(text.length, PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
          assert.isAbove(
            expandAssistantCitationsForProvider(text).length,
            PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
          );
          assert.isAbove(
            projectComposerContextForProvider({
              text: largeContextText,
              records: context.records,
            }).length,
            PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
          );
          if (delivery === "deferred") {
            const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
            yield* sink.write({
              events: [
                {
                  id: EventId.make("turn-not-ready"),
                  type: "provider-turn.updated",
                  threadId,
                  occurredAt: yield* DateTime.now,
                  payload: { ...turn, status: "pending" },
                },
              ],
            });
          }
          const commandId = CommandId.make("oversized-steer");
          let command: Parameters<typeof orchestrator.dispatch>[0] = {
            type: "message.dispatch",
            commandId,
            threadId,
            messageId: MessageId.make("oversized"),
            text,
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            deliveryIntent: delivery === "deferred" ? "steer" : "auto",
            createdBy: "user",
            creationSource: "mobile",
          };
          if (delivery === "promote-edited") {
            yield* orchestrator.dispatch({
              ...command,
              commandId: CommandId.make("queue"),
              text: "Initially valid queued message",
              dispatchMode: { type: "queue_after_active" },
              deliveryIntent: undefined,
            });
            const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
              (run) => run.status === "queued",
            )!;
            yield* orchestrator.dispatch({
              type: "queued-run.edit",
              commandId: CommandId.make("edit"),
              threadId,
              runId: queued.id,
              text,
            });
            command = {
              type: "queued-message.promote-to-steer",
              commandId,
              threadId,
              queuedRunId: queued.id,
              targetRunId: first.runId,
            };
          }
          const before = yield* orchestrator.getThreadProjection(threadId);
          const sequence = yield* orchestrator.getThreadEventSequence(threadId);
          const error = yield* orchestrator.dispatch(command).pipe(Effect.flip);
          assert.instanceOf(error, Orchestrator.OrchestratorCommandRejectedError);
          assert.equal(
            userFacingDispatchErrorMessage(error),
            `Message exceeds 120,000 characters after expanding quotes (it has ${expandAssistantCitationsForProvider(text).length.toLocaleString("en-US")}). Shorten it and try again.`,
          );
          assert.deepEqual(yield* outbox.listByCommandId(commandId), []);
          assert.deepEqual(yield* sink.readByCommandId({ commandId }).pipe(Stream.runCollect), []);
          yield* worker.drain();
          assert.equal(yield* orchestrator.getThreadEventSequence(threadId), sequence);
          assert.deepEqual(yield* orchestrator.getThreadProjection(threadId), before);
          assert.deepEqual(steered, []);
          assert.deepEqual(interrupted, []);
          assert.lengthOf(started, 1);
          if (delivery === "auto") {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("large-context-steer"),
              threadId,
              messageId: MessageId.make("large-context"),
              text: largeContextText,
              context,
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              deliveryIntent: "auto",
              createdBy: "user",
              creationSource: "mobile",
            });
            yield* worker.drain();
            assert.lengthOf(steered, 1);
          }
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect.each([
  { label: "steered into the last turn starts from its checkpoint", steered: true },
  { label: "removed from the queue snapshots the workspace", steered: false },
])("a turn after a queued message $label", ({ steered }) =>
  Effect.gen(function* () {
    const { cwd, events, started, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
      `baseline-after-queued-${steered}`,
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const send = (
        name: string,
        dispatchMode: { readonly type: "queue_after_active" | "start_immediately" },
      ) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(name),
          threadId,
          messageId: MessageId.make(`message:${name}`),
          text: name,
          attachments: [],
          modelSelection: runSelection,
          dispatchMode,
          createdBy: "user",
          creationSource: "web",
        });
      yield* send("queued", { type: "queue_after_active" });
      const queuedRun = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.status === "queued",
      )!;
      yield* orchestrator.dispatch(
        steered
          ? {
              type: "queued-message.promote-to-steer",
              commandId: CommandId.make("promote"),
              threadId,
              queuedRunId: queuedRun.id,
              targetRunId: started[0]!.runId,
            }
          : {
              type: "queued-run.cancel",
              commandId: CommandId.make("remove"),
              threadId,
              runId: queuedRun.id,
            },
      );
      yield* worker.drain();
      const completed = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === started[0]!.runId &&
            event.payload.status === "completed",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
      yield* Queue.offer(events, {
        type: "turn.terminal",
        driver,
        providerThreadId: turn.providerThreadId,
        providerTurnId: turn.id,
        runOrdinal: started[0]!.runOrdinal,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      yield* Fiber.join(completed);
      yield* worker.drain();
      yield* send("next", { type: "start_immediately" });
      yield* worker.drain();

      const end = (yield* orchestrator.getThreadProjection(threadId)).checkpoints.find(
        (checkpoint) => checkpoint.runId === started[0]!.runId,
      )!;
      // --verify prints a commit only when the ref resolves to one.
      const commitOf = (ref: string) =>
        ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
          spawner.string(
            ChildProcess.make("git", ["rev-parse", "--verify", `${ref}^{commit}`], { cwd }),
          ),
        ).pipe(Effect.provide(NodeServices.layer));
      const baselineRef = `${end.ref.slice(0, end.ref.lastIndexOf("/"))}/${queuedRun.ordinal}`;
      const [baseline, source] = [yield* commitOf(baselineRef), yield* commitOf(end.ref)];
      assert.match(baseline, /^[0-9a-f]{40,64}\n$/);
      assert.match(source, /^[0-9a-f]{40,64}\n$/);
      assert.strictEqual(baseline === source, steered);
    }).pipe(Effect.provide(layer));
  }),
);

// regression: #32891 a restart that Stop already reached is lost
it.effect.each([true])(
  "refuses a steer after Stop (provider turn ready: %s)",
  (providerTurnReady) =>
    Effect.gen(function* () {
      const { started, steered, layer, startFirstTurn } =
        yield* nextTurnSelectionHarness("restart-after-stop");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const first = started[0]!;
        // The worker has not delivered the interrupt yet, so the run still reads as running.
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("stop"),
          threadId,
          runId: first.runId,
        });
        const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
        if (!providerTurnReady) {
          yield* (yield* EventSink.EventSinkV2).write({
            events: [
              {
                id: EventId.make("turn-not-ready"),
                type: "provider-turn.updated",
                threadId,
                occurredAt: yield* DateTime.now,
                payload: { ...turn, status: "pending" },
              },
            ],
          });
        }
        const steerError = yield* orchestrator
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("steer"),
            threadId,
            messageId: MessageId.make("message:steer"),
            text: "steer",
            attachments: [],
            modelSelection: runSelection,
            dispatchMode: { type: "steer_active", targetRunId: first.runId },
            createdBy: "user",
            creationSource: "web",
          })
          .pipe(Effect.flip);
        assert.equal(steerError._tag, "OrchestratorDispatchError");
        assert.include(String(steerError.cause), "is stopping and cannot be steered");
        if (!providerTurnReady) {
          yield* (yield* EventSink.EventSinkV2).write({
            events: [
              {
                id: EventId.make("restore-ready-turn"),
                type: "provider-turn.updated",
                threadId,
                occurredAt: yield* DateTime.now,
                payload: turn,
              },
            ],
          });
        }
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("restart"),
          threadId,
          messageId: MessageId.make("message:restart"),
          text: "restart",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "restart_active", targetRunId: first.runId },
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();

        assert.deepEqual(steered, []);
        assert.deepEqual(
          started.map((turn) => turn.message.text),
          ["first", "restart"],
        );
      }).pipe(Effect.provide(layer));
    }),
);

// regression: #32891 a restart that arrives after the turn ended is lost
it.effect.each([
  { status: "completed", settled: true },
  { status: "completed", settled: false },
  { status: "interrupted", settled: true },
  { status: "interrupted", settled: false },
] as const)(
  "starts a restart that missed the turn ($status, run settled: $settled) as a new turn",
  ({ status, settled: runSettled }) =>
    Effect.gen(function* () {
      const { events, started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        `restart-after-${status}-${runSettled ? "settled" : "unsettled"}`,
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const first = started[0]!;
        const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
        const turnEnded = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "provider-turn.updated" &&
              event.payload.id === turn.id &&
              event.payload.status === status,
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status, completedAt: yield* DateTime.now },
        });
        yield* Fiber.join(turnEnded);
        const settleRun = Effect.gen(function* () {
          const settled = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "run.updated" &&
                event.payload.id === first.runId &&
                event.payload.status !== "running",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          yield* Queue.offer(events, {
            type: "turn.terminal",
            driver,
            providerThreadId: turn.providerThreadId,
            providerTurnId: turn.id,
            runOrdinal: first.runOrdinal,
            status,
            failure: null,
            threadDisposition: "reusable",
          });
          yield* Fiber.join(settled);
          yield* worker.drain();
        });
        if (runSettled) yield* settleRun;

        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("restart"),
          threadId,
          messageId: MessageId.make("message:restart"),
          text: "restart",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "restart_active", targetRunId: first.runId },
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();
        if (!runSettled) {
          const restartLeftQueue = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "run.updated" &&
                event.payload.userMessageId === "message:restart" &&
                event.payload.status !== "queued",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          yield* settleRun;
          yield* Fiber.join(restartLeftQueue);
          yield* worker.drain();
        }

        assert.deepEqual(steered, []);
        assert.deepEqual(
          started.map((turn) => turn.message.text),
          ["first", "restart"],
        );
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("queues a plain send behind the stopped queue and releases its hold", () =>
  Effect.gen(function* () {
    const interruptReached = yield* Deferred.make<void>();
    const releaseInterrupt = yield* Deferred.make<void>();
    const { started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
      "plain-send-after-stop",
      false,
      true,
      Deferred.succeed(interruptReached, undefined).pipe(
        Effect.andThen(Deferred.await(releaseInterrupt)),
      ),
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const send = (id: string, delivery: "queue" | "auto") =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(id),
          threadId,
          messageId: MessageId.make(`message:${id}`),
          text: id,
          attachments: [],
          modelSelection: runSelection,
          ...(delivery === "queue"
            ? { dispatchMode: { type: "queue_after_active" } }
            : { dispatchMode: { type: "start_immediately" }, deliveryIntent: "auto" }),
          createdBy: "user",
          creationSource: "web",
        });
      yield* send("queued", "queue");
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("stop"),
        threadId,
        runId: started[0]!.runId,
        holdQueue: true,
      });
      // The provider has not stopped yet, so a plain send still resolves to a steer.
      yield* send("sent", "auto");
      // Once the stop settles, the run-update reactor promotes the queue on
      // its own fiber, so read the queue while the provider is still stopping.
      const draining = yield* worker.drain().pipe(Effect.forkScoped);
      yield* Deferred.await(interruptReached);

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(started.length, 1);
      const queued = projection.runs
        .filter((run) => run.status === "queued")
        .sort((left, right) => (left.queuePosition ?? 0) - (right.queuePosition ?? 0));
      assert.deepEqual(
        queued.map(
          (run) => projection.messages.find((message) => message.id === run.userMessageId)?.text,
        ),
        ["queued", "sent"],
      );
      // The user sent it, so the queue they stopped runs again once the provider stops.
      assert.isFalse(queued.some((run) => run.queueHeld === true));
      yield* Deferred.succeed(releaseInterrupt, undefined);
      yield* Fiber.join(draining);
      assert.deepEqual(steered, []);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "ends the run as interrupted when the provider finishes before an accepted Stop reaches it",
  () =>
    Effect.gen(function* () {
      const interruptReached = yield* Deferred.make<void>();
      const releaseInterrupt = yield* Deferred.make<void>();
      const { events, started, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        "stop-loses-to-completion",
        false,
        true,
        Deferred.succeed(interruptReached, undefined).pipe(
          Effect.andThen(Deferred.await(releaseInterrupt)),
        ),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const first = started[0]!;
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("stop"),
          threadId,
          runId: first.runId,
        });
        const draining = yield* worker.drain().pipe(Effect.forkScoped);
        yield* Deferred.await(interruptReached);
        const completed = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === first.runId &&
              event.payload.status === "completed",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: first.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(completed);
        yield* Deferred.succeed(releaseInterrupt, undefined);
        yield* Fiber.join(draining);
        yield* worker.drain();

        const projection = yield* orchestrator.getThreadProjection(threadId);
        const run = projection.runs.find((candidate) => candidate.id === first.runId);
        assert.equal(run?.status, "interrupted");
        assert.isNotNull(run?.checkpointId);
        assert.deepEqual(
          projection.turnItems.flatMap((item) =>
            item.type === "run_interrupt_result" ? [item.message] : [],
          ),
          ["Stopped by user"],
        );
      }).pipe(Effect.provide(layer));
    }),
);

const goalHarness = Effect.fn("goalHarness")(function* (
  name: string,
  nativeGoals?: boolean,
  needsOwnTurn?: ProviderAdapter.ProviderAdapterV2["Service"]["needsOwnTurn"],
) {
  const harness = yield* nextTurnSelectionHarness(
    name,
    false,
    true,
    Effect.void,
    true,
    nativeGoals,
    undefined,
    [],
    needsOwnTurn,
  );
  const send = (id: string, text: string, delivery: "queue" | "auto", freshContext = false) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(id),
        threadId: ThreadId.make(`thread:${name}`),
        messageId: MessageId.make(`message:${id}`),
        text,
        attachments: [],
        modelSelection: runSelection,
        ...(freshContext ? { freshContext } : {}),
        ...(delivery === "queue"
          ? { dispatchMode: { type: "queue_after_active" } }
          : { dispatchMode: { type: "start_immediately" }, deliveryIntent: "auto" }),
        createdBy: "user",
        creationSource: "web",
      });
    });
  const read = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const projection = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(threadId);
      const textOf = (run: (typeof projection.runs)[number]) =>
        projection.messages.find((message) => message.id === run.userMessageId)?.text;
      return {
        queue: projection.runs
          .filter((run) => run.status === "queued")
          .toSorted((left, right) => (left.queuePosition ?? 0) - (right.queuePosition ?? 0))
          .map(textOf),
        started: harness.started.map((turn) => turn.message.text),
        stopRequested: projection.turnItems.some(
          (item) =>
            item.type === "run_interrupt_request" && item.runId === harness.started[0]?.runId,
        ),
      };
    });
  return { ...harness, send, read };
});

it.effect.each([undefined, false, true])(
  "goal dispatch stops the active turn only with native support: %s",
  (nativeGoals) =>
    Effect.gen(function* () {
      const { steered, layer, startFirstTurn, send, read } = yield* goalHarness(
        "goal-steer",
        nativeGoals,
      );
      yield* Effect.gen(function* () {
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        yield* send("queued", "queued", "queue");
        yield* send("goal", "/goal all tests pass", "auto");
        yield* worker.drain();

        assert.deepEqual(steered, []);
        assert.deepEqual(yield* read(threadId), {
          queue: nativeGoals === false ? ["queued", "/goal all tests pass"] : ["queued"],
          started: nativeGoals === false ? ["first"] : ["first", "/goal all tests pass"],
          stopRequested: nativeGoals !== false,
        });
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("restarts by stopping the running turn when the provider cannot interrupt-restart", () =>
  Effect.gen(function* () {
    const { started, steered, layer, startFirstTurn, send, read } = yield* goalHarness(
      "restart-without-interrupt-restart",
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      yield* send("queued", "queued", "queue");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("restart"),
        threadId,
        messageId: MessageId.make("message:restart"),
        text: "do this instead",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "restart_active", targetRunId: started[0]!.runId },
        createdBy: "agent",
        creationSource: "server",
      });
      yield* worker.drain();

      assert.deepEqual(steered, []);
      assert.deepEqual(yield* read(threadId), {
        queue: ["queued"],
        started: ["first", "do this instead"],
        stopRequested: true,
      });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("replays an accepted steer after its target turn completes", () =>
  Effect.gen(function* () {
    const name = "steer-retry-after-completion";
    const { events, started, steered, layer, startFirstTurn } =
      yield* nextTurnSelectionHarness(name);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const threadId = yield* startFirstTurn;
      const input = {
        projectId: ProjectId.make(`project:${name}`),
        commandId: CommandId.make("steer"),
        threadId,
        messageId: MessageId.make("message:steer"),
        text: "Please report the test result",
        attachments: [],
        mode: "steer",
        createdBy: "agent",
        creationSource: "mcp",
      } as const;
      const accepted = yield* threadManagement.sendToThread(input);
      assert.equal(accepted.delivery, "steered");
      yield* worker.drain();

      const waiting = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === accepted.run.id &&
            event.payload.status === "completed",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped({ startImmediately: true }),
      );
      const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
      yield* Queue.offer(events, {
        type: "provider_turn.updated",
        driver,
        providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
      });
      yield* Queue.offer(events, {
        type: "turn.terminal",
        driver,
        providerThreadId: turn.providerThreadId,
        providerTurnId: turn.id,
        runOrdinal: accepted.run.ordinal,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      yield* Fiber.join(waiting);
      yield* worker.drain();

      const replayed = yield* threadManagement.sendToThread(input);
      assert.equal(replayed.dispatch.replayed, true);
      assert.equal(replayed.delivery, accepted.delivery);
      assert.equal(replayed.message.id, accepted.message.id);
      assert.equal(replayed.run.id, accepted.run.id);
      assert.equal(replayed.run.status, "completed");

      const fresh = yield* threadManagement
        .sendToThread({
          ...input,
          commandId: CommandId.make("fresh-steer"),
          messageId: MessageId.make("message:fresh-steer"),
        })
        .pipe(Effect.flip);
      assert.equal(fresh._tag, "ThreadManagementNoSteerableRunError");
      yield* worker.drain();
      assert.deepEqual(steered, [
        `[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat.]\n\n${input.text}`,
      ]);
      assert.lengthOf(started, 1);
    }).pipe(
      Effect.provide(
        ThreadManagementService.layer.pipe(
          Layer.provideMerge(layer),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(
            CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
          ),
        ),
      ),
    );
  }),
);

it.effect("promoting a queued /context moves it first and does not steer", () =>
  Effect.gen(function* () {
    const { started, steered, layer, startFirstTurn, send, read } =
      yield* goalHarness("slash-promote");
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      yield* send("queued", "queued", "queue");
      yield* send("context", "/context", "queue");
      const queuedRun = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.userMessageId === MessageId.make("message:context"),
      )!;
      yield* orchestrator.dispatch({
        type: "queued-message.promote-to-steer",
        commandId: CommandId.make("promote"),
        threadId,
        queuedRunId: queuedRun.id,
        targetRunId: started[0]!.runId,
      });
      yield* worker.drain();

      assert.deepEqual(steered, []);
      assert.deepEqual(yield* read(threadId), {
        queue: ["/context", "queued"],
        started: ["first"],
        stopRequested: false,
      });
    }).pipe(Effect.provide(layer));
  }),
);

// regression: #48950 Send now on a skill message the agent runs only in its own turn
it.effect(
  "promoting a message that needs its own turn moves it first, then says it runs next",
  () =>
    Effect.gen(function* () {
      const { started, steered, layer, startFirstTurn, send, read } = yield* goalHarness(
        "own-turn-promote",
        undefined,
        ({ text }) => Effect.succeed(text.includes("$aso")),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        yield* send("queued", "queued", "queue");
        yield* send("skill", "list it using $aso", "queue");
        const queuedRun = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.userMessageId === MessageId.make("message:skill"),
        )!;
        const promote = (id: string) =>
          orchestrator.dispatch({
            type: "queued-message.promote-to-steer",
            commandId: CommandId.make(id),
            threadId,
            queuedRunId: queuedRun.id,
            targetRunId: started[0]!.runId,
          });
        yield* promote("promote");
        yield* worker.drain();
        const again = yield* promote("promote-again").pipe(Effect.flip);
        yield* worker.drain();

        assert.deepEqual(steered, []);
        assert.deepEqual(yield* read(threadId), {
          queue: ["list it using $aso", "queued"],
          started: ["first"],
          stopRequested: false,
        });
        assert.include(String(again.cause), "will run when the turn ends");
      }).pipe(Effect.provide(layer));
    }),
);

// A fresh message skips compaction as its own turn, which steering a running turn would not.
it.effect.each(["next"])("promoting %s into a compaction stops it and sends it next", (promoted) =>
  Effect.gen(function* () {
    const { events, layer, send, read, started, steered, startFirstTurn } = yield* goalHarness(
      `compaction-promote-${promoted.length}`,
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      yield* send("compact", "/compact", "queue");
      yield* send("queued", "queued", "queue");
      yield* send("next", promoted, "queue", promoted.startsWith("fresh"));
      const settled = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === started[0]!.runId &&
            event.payload.status === "completed",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      const compacting = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "provider-turn.updated" &&
            event.payload.status === "running" &&
            event.payload.runAttemptId !== started[0]!.attemptId,
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped,
      );
      const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
      yield* Queue.offer(events, {
        type: "provider_turn.updated",
        driver,
        providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
      });
      yield* Queue.offer(events, {
        type: "turn.terminal",
        driver,
        providerThreadId: turn.providerThreadId,
        providerTurnId: turn.id,
        runOrdinal: started[0]!.runOrdinal,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      yield* Fiber.join(settled);
      yield* worker.drain();
      yield* orchestrator.resumeQueuedRuns;
      yield* worker.drain();
      yield* Fiber.join(compacting);
      const compactRun = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.userMessageId === MessageId.make("message:compact"),
      )!;
      const nextRun = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.userMessageId === MessageId.make("message:next"),
      )!;
      yield* orchestrator.dispatch({
        type: "queued-message.promote-to-steer",
        commandId: CommandId.make("promote"),
        threadId,
        queuedRunId: nextRun.id,
        targetRunId: compactRun.id,
      });
      yield* worker.drain();

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(steered, []);
      assert.isTrue(
        projection.turnItems.some(
          (item) => item.type === "run_interrupt_request" && item.runId === compactRun.id,
        ),
      );
      assert.deepEqual((yield* read(threadId)).queue, ["queued"]);
      assert.deepEqual(
        started.map((turn) => turn.message.text),
        ["first", "/compact", promoted],
      );
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("stops the running turn when a goal clear ends the goal driving it", () =>
  Effect.gen(function* () {
    const { events, layer, startFirstTurn, send, read, steered } =
      yield* goalHarness("goal-clear-active");
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = yield* startFirstTurn;
      const providerThread = (yield* orchestrator.getThreadProjection(threadId))
        .providerThreads[0]!;
      const goalSeen = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "provider-thread.updated" && event.payload.goal?.status === "active",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* Queue.offer(events, {
        type: "provider_thread.updated",
        driver,
        providerThread: {
          ...providerThread,
          goal: { objective: "all tests pass", status: "active" },
        },
      });
      yield* Fiber.join(goalSeen);
      yield* send("clear", "/goal clear", "auto");
      yield* worker.drain();

      assert.deepEqual(steered, []);
      assert.deepEqual(yield* read(threadId), {
        queue: [],
        started: ["first", "/goal clear"],
        stopRequested: true,
      });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("an agent's auto send steers past its own explicitly queued message", () =>
  Effect.gen(function* () {
    const name = "agent-auto-after-explicit-queue";
    const { started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(name);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const manager = yield* ThreadManagementService.ThreadManagementService;
      const threadId = yield* startFirstTurn;
      const send = (text: string, mode: "auto" | "queue") =>
        manager.sendToThread({
          projectId: ProjectId.make(`project:${name}`),
          threadId,
          commandId: CommandId.make(text),
          messageId: MessageId.make(text),
          text,
          attachments: [],
          mode,
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: ThreadId.make("thread:sender"),
        });
      const later = yield* send("later", "queue");
      const now = yield* send("now", "auto");
      yield* worker.drain();

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        {
          later: later.delivery,
          now: now.delivery,
          targetsRunningTurn: now.run.id === started[0]?.runId,
          adapterReceived: steered.map((text) => text.split("\n").at(-1)),
          queuedRunIds: projection.runs
            .filter((run) => run.status === "queued")
            .map((run) => run.id),
        },
        {
          later: "queued",
          now: "steered",
          targetsRunningTurn: true,
          adapterReceived: ["now"],
          queuedRunIds: [later.run.id],
        },
      );
    }).pipe(
      Effect.provide(
        ThreadManagementService.layer.pipe(
          Layer.provideMerge(layer),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(
            CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
          ),
        ),
      ),
    );
  }),
);
