import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";

import * as ServerSettings from "../serverSettings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderRuntimeRecovery from "./ProviderRuntimeRecoveryService.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for delivery tracking tests"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "runtime-answer-delivery-tracking" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
    },
  ),
);

it.effect(
  "one of two concurrent answers wins and its delivery is tracked apart from the answer",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make("thread:answer-race");
      const sessionId = ProviderSessionId.make("session:answer-race");
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-answer-race"),
        threadId,
        projectId: ProjectId.make("project:answer-race"),
        title: "Protected action",
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* projections.apply({
        id: EventId.make("session:answer-race"),
        type: "provider-session.attached",
        threadId,
        occurredAt: now,
        payload: {
          id: sessionId,
          driver: adapter.driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/repo",
          model: modelSelection.model,
          capabilities: CodexProviderCapabilitiesV2,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      });
      for (const name of ["deploy", "migrate"]) {
        yield* projections.apply({
          id: EventId.make(`request:${name}`),
          type: "runtime-request.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: RuntimeRequestId.make(name),
            nodeId: NodeId.make(`node:${name}`),
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "command",
            status: "pending",
            responseCapability: { type: "live", providerSessionId: sessionId },
            createdAt: now,
            resolvedAt: null,
          },
        });
      }
      const deploy = RuntimeRequestId.make("deploy");
      const answers = [
        { by: "ana", decision: "accept" as const },
        { by: "beto", decision: "decline" as const },
      ];
      const results = yield* Effect.forEach(
        answers,
        ({ by, decision }) =>
          orchestrator
            .dispatch({
              type: "runtime-request.respond",
              commandId: CommandId.make(`answer-race:${by}`),
              threadId,
              requestId: deploy,
              decision,
              requestedByMemberId: by,
            })
            .pipe(Effect.result),
        { concurrency: "unbounded" },
      );
      const winners = answers.filter((_, index) => Result.isSuccess(results[index]!));
      assert.lengthOf(winners, 1);
      const winner = winners[0]!;
      const loser = answers.find((answer) => answer !== winner)!;
      const resolved = (yield* projections.getThreadProjection(threadId)).runtimeRequests.find(
        (request) => request.id === deploy,
      );
      assert.deepInclude(resolved, {
        status: "resolved",
        decision: winner.decision,
        delivery: "pending",
        requestedByMemberId: winner.by,
      });
      // The protected action reaches the provider once, with the winning decision only.
      assert.deepEqual(
        (yield* outbox.listByCommandId(CommandId.make(`answer-race:${winner.by}`))).map(
          (effect) => effect.request,
        ),
        [
          {
            type: "runtime-request.respond",
            providerSessionId: sessionId,
            requestId: deploy,
            decision: winner.decision,
          },
        ],
      );
      assert.deepEqual(
        yield* outbox.listByCommandId(CommandId.make(`answer-race:${loser.by}`)),
        [],
      );
      // A restart reads the answer still on its way so it can say where it got.
      assert.deepEqual(
        (yield* projections.getRuntimeRecoveryProjection(threadId)).runtimeRequests.map(
          (request) => [request.id, request.status],
        ),
        [
          ["deploy", "resolved"],
          ["migrate", "pending"],
        ],
      );

      const delivery = Effect.fnUntraced(function* (requestId: string) {
        return (yield* projections.getThreadProjection(threadId)).runtimeRequests.find(
          (request) => request.id === requestId,
        )?.delivery;
      });
      yield* orchestrator.dispatch({
        type: "runtime-request.delivery.confirm",
        commandId: CommandId.make("answer-race:applied"),
        threadId,
        requestId: deploy,
        delivery: "applied",
      });
      assert.equal(yield* delivery("deploy"), "applied");
      // A settled delivery keeps its outcome.
      yield* orchestrator.dispatch({
        type: "runtime-request.delivery.confirm",
        commandId: CommandId.make("answer-race:late-confirm"),
        threadId,
        requestId: deploy,
        delivery: "next_turn",
      });
      assert.equal(yield* delivery("deploy"), "applied");

      yield* orchestrator.dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make("answer-migrate"),
        threadId,
        requestId: RuntimeRequestId.make("migrate"),
        decision: "accept",
      });
      assert.equal(yield* delivery("migrate"), "pending");
      yield* orchestrator.dispatch({
        type: "runtime-request.delivery.fail",
        commandId: CommandId.make("answer-migrate:failed"),
        threadId,
        requestId: RuntimeRequestId.make("migrate"),
      });
      assert.equal(yield* delivery("migrate"), "not_applied");
      assert.isEmpty((yield* projections.getRuntimeRecoveryProjection(threadId)).runtimeRequests);
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["startup", "shutdown"] as const)(
  "recovery records where an unconfirmed answer got to ($0)",
  (trigger) => {
    const threadId = ThreadId.make(`thread-recovery-delivery-${trigger}`);
    let committedInput: Parameters<EventSink.EventSinkV2["Service"]["commitCommand"]>[0] | null =
      null;
    const projection = {
      thread: { id: threadId },
      runtimeRequests: [
        {
          id: RuntimeRequestId.make("request-unconfirmed"),
          nodeId: NodeId.make("node-unconfirmed"),
          kind: "command",
          status: "resolved",
          delivery: "pending",
          resolvedAt: DateTime.makeUnsafe("2026-12-09T00:00:00.000Z"),
          responseCapability: { type: "live", providerSessionId: "session-old" },
          createdAt: DateTime.makeUnsafe("2026-12-09T00:00:00.000Z"),
        },
        {
          id: RuntimeRequestId.make("request-applied"),
          nodeId: NodeId.make("node-applied"),
          kind: "command",
          status: "resolved",
          delivery: "applied",
          resolvedAt: DateTime.makeUnsafe("2026-12-09T00:00:00.000Z"),
          responseCapability: { type: "live", providerSessionId: "session-old" },
          createdAt: DateTime.makeUnsafe("2026-12-09T00:00:00.000Z"),
        },
        {
          id: RuntimeRequestId.make("request-pending"),
          nodeId: NodeId.make("node-pending"),
          kind: "command",
          status: "pending",
          responseCapability: { type: "live", providerSessionId: "session-old" },
          createdAt: DateTime.makeUnsafe("2026-12-09T00:00:00.000Z"),
          resolvedAt: null,
        },
      ],
      providerSessions: [],
      providerThreads: [],
      providerTurns: [],
      runs: [],
      attempts: [],
      nodes: [],
      subagents: [],
      messages: [],
      turnItems: [],
    } as unknown as OrchestrationV2ThreadProjection;
    const layer = ProviderRuntimeRecovery.layer.pipe(
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getRecoveryThreadIds: () => Effect.succeed([threadId]),
            getRuntimeRecoveryProjection: () => Effect.succeed(projection),
          }),
          Layer.mock(EventSink.EventSinkV2)({
            commitCommand: (input) => {
              committedInput = input;
              return Effect.succeed({ committed: true, cancelledEffectCount: 0 } as never);
            },
          }),
          IdAllocator.layer,
          Layer.mock(EffectWorker.OrchestrationEffectWorkerV2)({
            runRecoveryOnce: Effect.succeed(false),
          }),
          Layer.mock(EffectOutbox.EffectOutboxV2)({
            reconcileAfterProcessLoss: Effect.succeed({ requeued: 0, cancelled: 0 }),
          }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const recovery = yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService;
      yield* recovery.reconcile(trigger);
      const command = committedInput;
      assert.isNotNull(command);
      if (command === null) return;
      const updated = command.events.flatMap((event) =>
        event.type === "runtime-request.updated"
          ? [[event.payload.id, event.payload.status, event.payload.delivery] as const]
          : [],
      );
      assert.deepInclude(updated, [
        RuntimeRequestId.make("request-unconfirmed"),
        "resolved",
        "not_applied",
      ]);
      assert.isFalse(updated.some(([id]) => id === RuntimeRequestId.make("request-applied")));
      assert.deepInclude(updated, [
        RuntimeRequestId.make("request-pending"),
        trigger === "startup" ? "expired" : "cancelled",
        undefined,
      ]);
    }).pipe(Effect.provide(layer));
  },
);

it.effect("a message-mode answer with no active turn goes with the next turn", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("thread-message-answer-delivery");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-message-answer-delivery"),
      threadId,
      projectId: ProjectId.make("project-message-answer-delivery"),
      title: "Message answer delivery",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const requestId = RuntimeRequestId.make("request-message-answer");
    const nodeId = NodeId.make("node-message-answer");
    const itemId = TurnItemId.make("item-message-answer");
    yield* eventSink.write({
      commandId: CommandId.make("seed-message-answer"),
      events: [
        {
          id: EventId.make("seed-message-answer:node"),
          type: "node.updated",
          threadId,
          nodeId,
          occurredAt: now,
          payload: {
            id: nodeId,
            threadId,
            runId: null,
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
          id: EventId.make("seed-message-answer:request"),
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
          id: EventId.make("seed-message-answer:item"),
          type: "turn-item.updated",
          threadId,
          nodeId,
          occurredAt: now,
          payload: {
            id: itemId,
            type: "user_input_request",
            threadId,
            runId: null,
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
            questions: [{ id: "color", header: "Color", question: "Which color?", options: [] }],
          },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer-message-answer"),
      threadId,
      requestId,
      answers: { color: "Blue" },
    });
    const request = (yield* orchestrator.getThreadProjection(threadId)).runtimeRequests.find(
      (candidate) => candidate.id === requestId,
    );
    assert.deepInclude(request, { status: "resolved", delivery: "next_turn" });
    assert.equal(
      (yield* orchestrator.getThreadProjection(threadId)).messages.at(-1)?.text,
      "Which color?\nBlue",
    );
  }).pipe(Effect.provide(layerTest)),
);
