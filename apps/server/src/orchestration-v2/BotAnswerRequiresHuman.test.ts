import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  type ProjectBot,
  ProjectBotId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
  UNATTRIBUTABLE_MEMBER_ID,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import {
  BOT_ANSWER_OTHER_MEMBER,
  BOT_ANSWER_RUN_ENDED,
  ProjectBotRegistry,
} from "../bots/ProjectBotRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for bot answer tests"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "bot-answer-requires-human" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
    },
  ),
);

it.effect("a bot run's request is answered only by its mentioner or the owner", () => {
  const threadId = ThreadId.make("thread:bot-approval");
  const sessionId = ProviderSessionId.make("session:bot-approval");
  const botFixture: ProjectBot = {
    botId: ProjectBotId.make("bot1"),
    projectId: ProjectId.make("project:bot-approval"),
    name: "Review Bot",
    instructions: "",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    toolOverrides: {},
    credentialRefs: [],
    maxConcurrentRuns: 1,
    notes: "",
    notesVersion: 0,
    status: "active",
    createdAt: DateTime.makeUnsafe("2026-12-09T00:00:00.000Z"),
    updatedAt: DateTime.makeUnsafe("2026-12-09T00:00:00.000Z"),
  };
  // The run the bot opened for this thread; the test closes it by dropping the entry.
  const openTurn = Ref.makeUnsafe<
    ReadonlyMap<
      ThreadId,
      { readonly admitted: ReadonlySet<MessageId>; readonly requestedByMemberId: string | null }
    >
  >(
    new Map([
      [
        threadId,
        {
          admitted: new Set([MessageId.make("bot-run:bot-approval")]),
          requestedByMemberId: "member:bea",
        },
      ],
    ]),
  );
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-bot-approval"),
      threadId,
      projectId: ProjectId.make("project:bot-approval"),
      title: "Bot run",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("session:bot-approval"),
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
    const seedApproval = (name: string) =>
      projections.apply({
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
          responseCapability: {
            type: "live",
            providerSessionId: sessionId,
            supportsFeedback: true,
          },
          createdAt: now,
          resolvedAt: null,
        },
      });

    // An accepted approval inside the open run resolves without starting a turn of its own.
    yield* seedApproval("approval");
    const acceptedId = CommandId.make("respond:bot-accept");
    yield* orchestrator.dispatch(
      {
        type: "runtime-request.respond",
        commandId: acceptedId,
        threadId,
        requestId: RuntimeRequestId.make("approval"),
        decision: "accept",
      },
      { ownerAnswer: true },
    );
    const accepted = yield* projections.getThreadProjection(threadId);
    assert.equal(
      accepted.runtimeRequests.find((request) => request.id === "approval")?.status,
      "resolved",
    );
    assert.equal(accepted.runs.length, 0);
    assert.isEmpty(accepted.messages);
    assert.deepEqual(
      (yield* outbox.listByCommandId(acceptedId)).map((effect) => effect.request.type),
      ["runtime-request.respond"],
    );

    // A decline with feedback is still the run's answer: it records the reply, not a turn.
    yield* seedApproval("feedback");
    const feedback = "Run it in a safer manner.";
    const feedbackId = CommandId.make("respond:bot-feedback");
    yield* orchestrator.dispatch(
      {
        type: "runtime-request.respond",
        commandId: feedbackId,
        threadId,
        requestId: RuntimeRequestId.make("feedback"),
        decision: "decline",
        feedback,
      },
      { ownerAnswer: true },
    );
    const replied = yield* projections.getThreadProjection(threadId);
    assert.equal(replied.runs.length, 0);
    assert.equal(replied.messages.length, 1);
    assert.equal(replied.messages.at(-1)?.text, feedback);
    const history = yield* projections.getTimelinePage(threadId, { limit: 20, view: "messages" });
    assert.ok(
      history.items.some(({ item }) => item.type === "user_message" && item.text === feedback),
    );
    assert.deepEqual(
      (yield* outbox.listByCommandId(feedbackId)).map((effect) => effect.request.type),
      ["runtime-request.respond"],
    );

    // Another member cannot answer the run: its identity is neither the one it acts for nor the owner.
    yield* seedApproval("other-member");
    const otherMemberId = CommandId.make("respond:bot-other-member");
    const otherMember = yield* orchestrator
      .dispatch({
        type: "runtime-request.respond",
        commandId: otherMemberId,
        threadId,
        requestId: RuntimeRequestId.make("other-member"),
        decision: "accept",
        requestedByMemberId: "member:beto",
      })
      .pipe(Effect.flip);
    assert.equal(otherMember.cause, BOT_ANSWER_OTHER_MEMBER);
    const afterOtherMember = yield* projections.getThreadProjection(threadId);
    assert.equal(
      afterOtherMember.runtimeRequests.find((request) => request.id === "other-member")?.status,
      "pending",
    );
    assert.equal(afterOtherMember.messages.length, 1);
    assert.deepEqual(yield* outbox.listByCommandId(otherMemberId), []);
    const afterOtherMemberHistory = yield* projections.getTimelinePage(threadId, {
      limit: 20,
      view: "messages",
    });
    assert.equal(afterOtherMemberHistory.items.length, history.items.length);

    // A command that names no actor at all is refused too: the owner is never assumed.
    yield* seedApproval("no-actor");
    const noActorId = CommandId.make("respond:bot-no-actor");
    const noActor = yield* orchestrator
      .dispatch({
        type: "runtime-request.respond",
        commandId: noActorId,
        threadId,
        requestId: RuntimeRequestId.make("no-actor"),
        decision: "accept",
      })
      .pipe(Effect.flip);
    assert.equal(noActor.cause, BOT_ANSWER_OTHER_MEMBER);
    const afterNoActor = yield* projections.getThreadProjection(threadId);
    assert.equal(
      afterNoActor.runtimeRequests.find((request) => request.id === "no-actor")?.status,
      "pending",
    );
    assert.equal(afterNoActor.messages.length, 1);
    assert.deepEqual(yield* outbox.listByCommandId(noActorId), []);

    // The member the run acts for answers it, as does the owner who needed no member.
    yield* seedApproval("acting-member");
    const memberId = CommandId.make("respond:bot-acting-member");
    yield* orchestrator.dispatch({
      type: "runtime-request.respond",
      commandId: memberId,
      threadId,
      requestId: RuntimeRequestId.make("acting-member"),
      decision: "accept",
      requestedByMemberId: "member:bea",
    });
    const afterMember = yield* projections.getThreadProjection(threadId);
    assert.equal(
      afterMember.runtimeRequests.find((request) => request.id === "acting-member")?.status,
      "resolved",
    );
    assert.deepEqual(
      (yield* outbox.listByCommandId(memberId)).map((effect) => effect.request.type),
      ["runtime-request.respond"],
    );

    yield* seedApproval("owner");
    const ownerId = CommandId.make("respond:bot-owner");
    yield* orchestrator.dispatch(
      {
        type: "runtime-request.respond",
        commandId: ownerId,
        threadId,
        requestId: RuntimeRequestId.make("owner"),
        decision: "accept",
      },
      { ownerAnswer: true },
    );
    assert.equal(
      (yield* projections.getThreadProjection(threadId)).runtimeRequests.find(
        (request) => request.id === "owner",
      )?.status,
      "resolved",
    );

    // Neither the unattributable marker nor a mismatched stamped identity is the run's member.
    yield* Ref.update(openTurn, (all) => {
      const next = new Map(all);
      const window = next.get(threadId)!;
      next.set(threadId, { ...window, requestedByMemberId: UNATTRIBUTABLE_MEMBER_ID });
      return next;
    });
    yield* seedApproval("unattributable");
    const unattributableId = CommandId.make("respond:bot-unattributable");
    const unattributable = yield* orchestrator
      .dispatch({
        type: "runtime-request.respond",
        commandId: unattributableId,
        threadId,
        requestId: RuntimeRequestId.make("unattributable"),
        decision: "accept",
        requestedByMemberId: UNATTRIBUTABLE_MEMBER_ID,
      })
      .pipe(Effect.flip);
    assert.equal(unattributable.cause, BOT_ANSWER_OTHER_MEMBER);
    assert.equal(
      (yield* projections.getThreadProjection(threadId)).runtimeRequests.find(
        (request) => request.id === "unattributable",
      )?.status,
      "pending",
    );
    assert.deepEqual(yield* outbox.listByCommandId(unattributableId), []);

    yield* Ref.update(openTurn, (all) => {
      const next = new Map(all);
      const window = next.get(threadId)!;
      next.set(threadId, { ...window, requestedByMemberId: "member:bea" });
      return next;
    });
    yield* seedApproval("mismatch");
    const mismatchId = CommandId.make("respond:bot-mismatch");
    const mismatch = yield* orchestrator
      .dispatch(
        {
          type: "runtime-request.respond",
          commandId: mismatchId,
          threadId,
          requestId: RuntimeRequestId.make("mismatch"),
          decision: "accept",
          requestedByMemberId: "member:beto",
        },
        { ownerAnswer: true },
      )
      .pipe(Effect.flip);
    assert.equal(mismatch.cause, BOT_ANSWER_OTHER_MEMBER);
    assert.equal(
      (yield* projections.getThreadProjection(threadId)).runtimeRequests.find(
        (request) => request.id === "mismatch",
      )?.status,
      "pending",
    );
    assert.deepEqual(yield* outbox.listByCommandId(mismatchId), []);

    // Once the run settles the same answer is refused, and nothing is recorded or sent.
    yield* Ref.update(openTurn, (all) => {
      const next = new Map(all);
      next.delete(threadId);
      return next;
    });
    yield* seedApproval("ended");
    const endedId = CommandId.make("respond:bot-ended");
    const ended = yield* orchestrator
      .dispatch(
        {
          type: "runtime-request.respond",
          commandId: endedId,
          threadId,
          requestId: RuntimeRequestId.make("ended"),
          decision: "accept",
        },
        { ownerAnswer: true },
      )
      .pipe(Effect.flip);
    assert.equal(ended.cause, BOT_ANSWER_RUN_ENDED);
    const afterEnd = yield* projections.getThreadProjection(threadId);
    assert.equal(
      afterEnd.runtimeRequests.find((request) => request.id === "ended")?.status,
      "pending",
    );
    assert.equal(afterEnd.messages.length, 1);
    assert.deepEqual(yield* outbox.listByCommandId(endedId), []);
  }).pipe(
    Effect.provide(
      layerTest.pipe(
        Layer.provideMerge(
          Layer.mock(ProjectBotRegistry)({
            botForThread: (id) =>
              Effect.succeed(id === threadId ? Option.some(botFixture) : Option.none()),
            isBotThread: (id) => Effect.succeed(id === threadId),
            openRunTurn: (id) =>
              Ref.get(openTurn).pipe(
                Effect.map((all) =>
                  Option.fromNullishOr(all.get(id)?.admitted.values().next().value),
                ),
              ),
            openRunAnswerer: (id) =>
              Ref.get(openTurn).pipe(
                Effect.map((all) => {
                  const window = all.get(id);
                  return window === undefined
                    ? Option.none()
                    : Option.some({ requestedByMemberId: window.requestedByMemberId });
                }),
              ),
            admitServerTurn: (id, messageId) =>
              Ref.update(openTurn, (all) => {
                const window = all.get(id);
                return window === undefined
                  ? all
                  : new Map(all).set(id, {
                      ...window,
                      admitted: new Set(window.admitted).add(messageId),
                    });
              }),
            admitsRunTurn: (id, messageId) =>
              Ref.get(openTurn).pipe(
                Effect.map((all) => all.get(id)?.admitted.has(messageId) === true),
              ),
          }),
        ),
      ),
    ),
  );
});
