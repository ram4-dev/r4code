import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  type OrchestrationV2DomainEvent,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  UNATTRIBUTABLE_MEMBER_ID,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as DelegatedTaskQuestionReactor from "./DelegatedTaskQuestionReactor.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for reactor provenance"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

const makeTestLayer = (
  wrapProjectionStore?: (
    store: ProjectionStore.ProjectionStoreV2Shape,
  ) => ProjectionStore.ProjectionStoreV2Shape,
) => {
  const database = SqlitePersistence.layerMemory;
  const baseProjection = ProjectionStore.layer.pipe(
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provide(database),
  );
  const projectionStore =
    wrapProjectionStore === undefined
      ? baseProjection
      : Layer.effect(
          ProjectionStore.ProjectionStoreV2,
          Effect.gen(function* () {
            return wrapProjectionStore(yield* ProjectionStore.ProjectionStoreV2);
          }),
        ).pipe(Layer.provide(baseProjection));
  return Layer.mergeAll(
    database,
    projectionStore,
    EffectOutbox.layer.pipe(Layer.provide(database)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "reactor-provenance" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      {
        databaseLayer: database,
        runEffectWorker: false,
        ...(wrapProjectionStore ? { wrapProjectionStore } : {}),
      },
    ),
  );
};

const layerWith = (
  wrapProjectionStore?: (
    store: ProjectionStore.ProjectionStoreV2Shape,
  ) => ProjectionStore.ProjectionStoreV2Shape,
) =>
  DelegatedTaskQuestionReactor.layer.pipe(Layer.provideMerge(makeTestLayer(wrapProjectionStore)));

const askQuestion = (
  parentThreadId: ThreadId,
  parentMemberId: string | undefined,
  requestId: string,
  beforeQuestion?: (childThreadId: ThreadId) => void,
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const reactor = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;
    const eventSink = yield* EventSink.EventSinkV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${requestId}`),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:reactor-provenance"),
      title: "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`start:${requestId}`),
      threadId: parentThreadId,
      messageId: MessageId.make(`message:${requestId}`),
      text: "Delegate the research",
      attachments: [],
      ...(parentMemberId === undefined ? {} : { requestedByMemberId: parentMemberId }),
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parentRun = (yield* projections.getThreadProjection(parentThreadId)).runs[0]!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make(`delegate:${requestId}`),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: "Research the sources",
      completionWake: "settled_only",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "server",
    });
    const task = (yield* projections.getThreadProjection(parentThreadId)).subagents[0]!;
    const childThreadId = task.childThreadId!;
    const childRun = (yield* projections.getThreadRecords(childThreadId, ["runs"])).runs[0]!;
    beforeQuestion?.(childThreadId);
    const now = yield* DateTime.now;
    const event = {
      id: EventId.make(`event:${requestId}`),
      type: "runtime-request.updated",
      threadId: childThreadId,
      runId: childRun.id,
      occurredAt: now,
      payload: {
        id: RuntimeRequestId.make(requestId),
        nodeId: childRun.rootNodeId!,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status: "pending",
        responseCapability: { type: "message" },
        createdAt: now,
        resolvedAt: null,
      },
    } satisfies OrchestrationV2DomainEvent;
    yield* eventSink.write({ events: [event] });
    yield* reactor.handle(event);
    const messages = (yield* projections.getThreadProjection(parentThreadId)).messages;
    const wake = messages.find((message) => message.text.includes(`requestId ${requestId}`))!;
    const wakeRun = (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.find(
      (run) => run.userMessageId === wake.id,
    )!;
    return { childThreadId, childRun, wake, wakeRun };
  });

it.effect("a member-stamped child's question wakes the parent with that member", () =>
  Effect.gen(function* () {
    const { childRun, wakeRun } = yield* askQuestion(
      ThreadId.make("thread:reactor-member-parent"),
      "member:bea",
      "request:member",
    );
    assert.equal(childRun.requestedByMemberId, "member:bea");
    assert.equal(wakeRun.status, "queued");
    assert.equal(wakeRun.requestedByMemberId, "member:bea");
  }).pipe(Effect.provide(layerWith())),
);

it.effect("a readable owner-started child leaves the wake without a member stamp", () =>
  Effect.gen(function* () {
    const { childRun, wakeRun } = yield* askQuestion(
      ThreadId.make("thread:reactor-owner-parent"),
      undefined,
      "request:owner",
    );
    assert.isUndefined(childRun.requestedByMemberId);
    assert.equal(wakeRun.status, "queued");
    assert.isUndefined(wakeRun.requestedByMemberId);
  }).pipe(Effect.provide(layerWith())),
);

it.effect("an unreadable child projection stamps the unattributable marker on the wake", () =>
  Effect.gen(function* () {
    let childThreadId: ThreadId | null = null;
    const layer = layerWith((store) => ({
      ...store,
      getThreadRecords: (threadId, fields, filter) =>
        childThreadId === threadId && (fields as ReadonlyArray<string>).includes("nodes")
          ? Effect.die("projection cannot be read")
          : store.getThreadRecords(threadId, fields, filter),
    }));
    yield* Effect.gen(function* () {
      const { wakeRun } = yield* askQuestion(
        ThreadId.make("thread:reactor-unreadable-parent"),
        "member:bea",
        "request:unreadable",
        (id) => {
          childThreadId = id;
        },
      );
      assert.equal(wakeRun.status, "queued");
      assert.equal(wakeRun.requestedByMemberId, UNATTRIBUTABLE_MEMBER_ID);
    }).pipe(Effect.provide(layer));
  }),
);

const withBrokenChildProjection = (broken: "no-runs" | "no-nodes", requestId: string) =>
  Effect.gen(function* () {
    let childThreadId: ThreadId | null = null;
    const layer = layerWith((store) => ({
      ...store,
      getThreadRecords: (threadId, fields, filter) =>
        childThreadId === threadId && (fields as ReadonlyArray<string>).includes("nodes")
          ? store
              .getThreadRecords(threadId, fields, filter)
              .pipe(
                Effect.map((records) =>
                  broken === "no-runs" ? { ...records, runs: [] } : { ...records, nodes: [] },
                ),
              )
          : store.getThreadRecords(threadId, fields, filter),
    }));
    yield* Effect.gen(function* () {
      const { wakeRun } = yield* askQuestion(
        ThreadId.make(`thread:reactor-${broken}-parent`),
        "member:bea",
        requestId,
        (id) => {
          childThreadId = id;
        },
      );
      assert.equal(wakeRun.status, "queued");
      assert.equal(wakeRun.requestedByMemberId, UNATTRIBUTABLE_MEMBER_ID);
    }).pipe(Effect.provide(layer));
  });

it.effect("a partial child projection without its run stamps the unattributable marker", () =>
  withBrokenChildProjection("no-runs", "request:no-runs"),
);

it.effect("a partial child projection without its node stamps the unattributable marker", () =>
  withBrokenChildProjection("no-nodes", "request:no-nodes"),
);
