import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import WorkflowsMigration from "../persistence/Migrations/110_Workflows.ts";
import WorkflowSkippedRunsMigration from "../persistence/Migrations/113_WorkflowSkippedRuns.ts";
import WorkflowRunTagsMigration from "../persistence/Migrations/115_WorkflowRunTags.ts";
import WorkflowMailSenderMigration from "../persistence/Migrations/117_WorkflowMailSender.ts";
import WorkflowPoolsMigration from "../persistence/Migrations/118_WorkflowPools.ts";
import WorkflowRunSubjectMigration from "../persistence/Migrations/119_WorkflowRunSubject.ts";
import WorkflowOpenedRunReceiptsMigration from "../persistence/Migrations/122_WorkflowOpenedRunReceipts.ts";
import WorkflowRunTagIndexMigration from "../persistence/Migrations/123_WorkflowRunTagIndex.ts";
import WorkflowRunResultPreviewsMigration from "../persistence/Migrations/131_WorkflowRunResultPreviews.ts";
import WorkflowAnswerReceiptsMigration from "../persistence/Migrations/135_WorkflowAnswerReceipts.ts";
import WorkflowRunProvenanceMigration from "../persistence/Migrations/137_WorkflowRunProvenance.ts";
import WorkflowActionProvenanceMigration from "../persistence/Migrations/139_WorkflowActionProvenance.ts";
import WorkflowChannelProjectsMigration from "../persistence/Migrations/140_WorkflowChannelProjects.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import * as WorkflowStore from "./WorkflowStore.ts";
import { waitAs, workflow } from "./workflow.ts";
import * as Workflows from "./Workflows.ts";

const migrate = Effect.gen(function* () {
  yield* WorkflowsMigration;
  yield* WorkflowSkippedRunsMigration;
  yield* WorkflowRunTagsMigration;
  yield* WorkflowMailSenderMigration;
  yield* WorkflowPoolsMigration;
  yield* WorkflowRunSubjectMigration;
  yield* WorkflowOpenedRunReceiptsMigration;
  yield* WorkflowRunTagIndexMigration;
  yield* WorkflowRunResultPreviewsMigration;
  yield* WorkflowAnswerReceiptsMigration;
  yield* WorkflowRunProvenanceMigration;
  yield* WorkflowActionProvenanceMigration;
  yield* WorkflowChannelProjectsMigration;
});

const withStore = <A, E>(
  use: Effect.Effect<A, E, WorkflowStore.WorkflowStore | SqlClient.SqlClient>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-answer-store-" });
    const database = NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") });
    yield* Effect.provide(migrate, database);
    return yield* Effect.provide(use, WorkflowStore.layer.pipe(Layer.provideMerge(database)));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

/** A question whose codec refuses a value its JSON Schema lets through. */
const counting = workflow(
  "counting",
  { version: 1, payload: Schema.Struct({}), returns: Schema.Number },
  Effect.fn(function* () {
    const answer = yield* waitAs("ask", "count", {
      returns: Schema.Struct({ value: Schema.FiniteFromString }),
      request: { title: "How many?", choices: ["many", "42"] },
    });
    return Option.match(answer, { onNone: () => -1, onSome: (it) => it.value });
  }),
);

/** A question that ends unanswered by timeout or withdrawal. */
const asking = workflow(
  "asking",
  { version: 1, payload: Schema.Struct({}), returns: Schema.String },
  Effect.fn(function* () {
    const answer = yield* waitAs("ask", "quick", {
      returns: Schema.Struct({ choice: Schema.String }),
      request: { title: "Pick one?", choices: ["A", "B"] },
      timeout: "2 seconds",
    });
    return Option.match(answer, { onNone: () => "nobody answered", onSome: (it) => it.choice });
  }),
);

/** Store that records each reopen token and hands out its service for a test to await changes. */
const recordingReopen = () => {
  const reopened = Ref.makeUnsafe<
    ReadonlyArray<{ readonly runId: string; readonly token: string }>
  >([]);
  const current = Ref.makeUnsafe<WorkflowStore.WorkflowStore["Service"] | undefined>(undefined);
  return {
    reopened,
    store: Effect.suspend(() => {
      const store = Ref.getUnsafe(current);
      return store === undefined
        ? Effect.die("the workflow store has not been built")
        : Effect.succeed(store);
    }),
    layer: Layer.effect(
      WorkflowStore.WorkflowStore,
      Effect.gen(function* () {
        const real = yield* WorkflowStore.make;
        const service = WorkflowStore.WorkflowStore.of({
          ...real,
          waitReopened: (runId, name, token) =>
            Effect.andThen(
              Ref.update(reopened, (rows) => [...rows, { runId, token }]),
              real.waitReopened(runId, name, token),
            ),
        });
        yield* Ref.set(current, service);
        return service;
      }),
    ),
  };
};

const engineHarness = Effect.fnUntraced(function* (store?: typeof WorkflowStore.layer) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-answer-engine-" });
  const database = NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") });
  yield* Effect.provide(migrate, database);
  const definitions = [counting, asking];
  const engineOf = () =>
    WorkflowEngine.layer(definitions, store).pipe(
      Layer.provide(Layer.mock(WorkflowAgents)({})),
      Layer.provide(database),
      Layer.provide(NodeCrypto.layer),
    );
  const clock = yield* Latch.make(true);
  const boot = <A, E>(use: Effect.Effect<A, E, Workflows.Workflows>) =>
    Effect.raceFirst(
      Effect.scoped(Effect.provide(use, engineOf())),
      Effect.forever(Effect.andThen(clock.await, TestClock.adjust("1 second"))),
    );
  return { boot, clock };
});

const laptop = { label: "Laptop", sessionId: "session-laptop" };
const phone = { label: "Phone", sessionId: "session-phone" };

const reopenSettled = (
  store: WorkflowStore.WorkflowStore["Service"],
  runId: string,
  name: string,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const changes = yield* PubSub.subscribe(store.changes);
      while ((yield* store.waitAt({ runId, wait: name })) === undefined) {
        yield* Effect.repeat(PubSub.take(changes), { until: (changed) => changed === runId });
      }
    }),
  );

it.effect("replaying a reopen with the same token keeps the winning claim and its receipt", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* WorkflowStore.WorkflowStore;
      yield* store.runStarted({
        runId: "r1",
        workflow: "counting",
        version: 1,
        engineTag: "counting@1",
        idempotencyKey: "r1",
        input: {},
      });
      yield* store.waitOpened({
        runId: "r1",
        name: "count",
        workflow: "counting",
        key: undefined,
        token: "t0",
        schemaJson: "{}",
        requestJson: '{"title":"How many?"}',
        watchJson: null,
        deadline: null,
      });
      yield* store.waitReopened("r1", "count", "t1");
      const askedAt = (yield* store.waitAt({ runId: "r1", wait: "count" }))!.opened_at;
      const woke = { expired: false, value: { value: "42" } };
      const receipt = { askedAt, session: phone.sessionId, contentSha: "sha-42" };
      const sender = {
        requestedByMemberId: "member:bea",
        answeredAt: "2026-01-01T00:00:00.000Z",
      };
      const senderJson = Effect.flatMap(
        SqlClient.SqlClient,
        (sql) =>
          sql<{ readonly sender_json: string | null }>`
          SELECT sender_json FROM workflow_waits WHERE run_id = 'r1' AND name = 'count'`,
      ).pipe(Effect.map((rows) => rows[0]?.sender_json ?? null));
      assert.equal(
        yield* store.waitSignalled("r1", "count", woke, "answer:t1", undefined, receipt, sender),
        "claimed",
      );
      assert.include((yield* senderJson) ?? "", "member:bea");

      // The reopen activity runs again after a crash with the same wake token.
      yield* store.waitReopened("r1", "count", "t1");
      assert.deepStrictEqual(
        (yield* store.waitsClaimed("r1")).map((wait) => [wait.name, wait.token, wait.woke_json]),
        [["count", "t1", WorkflowStore.jsonText(woke)]],
      );
      assert.deepStrictEqual(yield* store.answerReceipt("r1", "count", askedAt), {
        session: phone.sessionId,
        contentSha: "sha-42",
      });
      assert.include((yield* senderJson) ?? "", "member:bea");

      // A later reopen under its own fresh token does clear the rejected claim and receipt.
      yield* store.waitReopened("r1", "count", "t2");
      assert.deepStrictEqual(yield* store.waitsClaimed("r1"), []);
      assert.isUndefined(yield* store.answerReceipt("r1", "count", askedAt));
      const wait = yield* store.waitAt({ runId: "r1", wait: "count" });
      assert.deepStrictEqual([wait?.token, wait?.woke_json], ["t2", null]);
      assert.isNull(yield* senderJson);
    }),
  ),
);

it.effect("the again wake token stays stable across an engine replay", () =>
  Effect.gen(function* () {
    const recorded = recordingReopen();
    const { boot } = yield* engineHarness(recorded.layer);
    const first = yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const store = yield* recorded.store;
        const { runId } = yield* workflows.start("counting", {}, { idempotencyKey: "replay" });
        yield* workflows.waitFor(runId, (run) => run.status === "waiting");
        const askedAt = (yield* workflows.questions).find((it) => it.runId === runId)!.askedAt;
        yield* workflows.answer(runId, "count", { value: "many" }, laptop, askedAt);
        yield* reopenSettled(store, runId, "count");
        return { runId, askedAt };
      }),
    );
    const firstToken = (yield* Ref.get(recorded.reopened)).at(-1)?.token;
    assert.isString(firstToken);
    assert.deepStrictEqual(
      (yield* Ref.get(recorded.reopened)).map((row) => row.token),
      [firstToken],
    );

    // A second engine over the same file replays the waiting run and expects the same again/1 token.
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const store = yield* recorded.store;
        const waiting = yield* store.waitAt({ runId: first.runId, wait: "count" });
        assert.equal(waiting?.token, firstToken);
        yield* workflows.answer(first.runId, "count", { value: "many" }, laptop, first.askedAt);
        yield* reopenSettled(store, first.runId, "count");
        const tokens = (yield* Ref.get(recorded.reopened)).map((row) => row.token);
        assert.lengthOf(tokens, 2);
        assert.notEqual(tokens[1], firstToken);
        yield* workflows.answer(first.runId, "count", { value: "42" }, phone, first.askedAt);
        const done = yield* workflows.waitFor(first.runId, (run) => run.status === "completed");
        assert.equal(done.result, 42);
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a rejected retry after the asking closes says someone answered it first", () =>
  Effect.gen(function* () {
    const recorded = recordingReopen();
    const { boot } = yield* engineHarness(recorded.layer);
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const store = yield* recorded.store;
        const { runId } = yield* workflows.start("counting", {}, { idempotencyKey: "closed" });
        yield* workflows.waitFor(runId, (run) => run.status === "waiting");
        const askedAt = (yield* workflows.questions).find((it) => it.runId === runId)!.askedAt;
        yield* workflows.answer(runId, "count", { value: "many" }, laptop, askedAt);
        yield* reopenSettled(store, runId, "count");
        yield* workflows.answer(runId, "count", { value: "42" }, phone, askedAt);
        const done = yield* workflows.waitFor(runId, (run) => run.status === "completed");
        assert.equal(done.result, 42);
        const refused = yield* workflows
          .answer(runId, "count", { value: "many" }, laptop, askedAt)
          .pipe(Effect.flip);
        assert.include(refused.message, "someone answered it first");
        assert.notInclude(refused.message, "answered, withdrawn or timed out");
        yield* workflows.answer(runId, "count", { value: "42" }, phone, askedAt);
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a closed asking without a receipt keeps the generic refusal", () =>
  Effect.gen(function* () {
    const { boot, clock } = yield* engineHarness();
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const startAsked = Effect.fnUntraced(function* (workflowName: string, key: string) {
          const { runId } = yield* workflows.start(workflowName, {}, { idempotencyKey: key });
          yield* workflows.waitFor(runId, (run) => run.status === "waiting");
          const askedAt = (yield* workflows.questions).find((it) => it.runId === runId)!.askedAt;
          return { runId, askedAt };
        });

        const withdrawn = yield* startAsked("asking", "withdrawn");
        assert.equal(
          yield* workflows.withdraw(withdrawn.runId, "quick", { by: "t3 CLI" }),
          "withdrawn",
        );
        yield* workflows.waitFor(withdrawn.runId, (run) => run.status === "completed");
        const afterWithdraw = yield* workflows
          .answer(withdrawn.runId, "quick", { choice: "A" }, laptop, withdrawn.askedAt)
          .pipe(Effect.flip);
        assert.include(afterWithdraw.message, "answered, withdrawn or timed out");
        assert.notInclude(afterWithdraw.message, "someone answered it first");

        yield* clock.close;
        const timedOut = yield* startAsked("asking", "timed-out");
        yield* TestClock.adjust("3 seconds");
        yield* workflows.sweep;
        yield* clock.open;
        yield* workflows.waitFor(timedOut.runId, (run) => run.status === "completed");
        const afterTimeout = yield* workflows
          .answer(timedOut.runId, "quick", { choice: "A" }, laptop, timedOut.askedAt)
          .pipe(Effect.flip);
        assert.include(afterTimeout.message, "answered, withdrawn or timed out");
        assert.notInclude(afterTimeout.message, "someone answered it first");

        const signaled = yield* startAsked("counting", "plain-signal");
        yield* workflows.signal(
          { runId: signaled.runId, wait: "count" },
          { value: "42" },
          { id: "plain" },
        );
        yield* workflows.waitFor(signaled.runId, (run) => run.status === "completed");
        const afterSignal = yield* workflows
          .answer(signaled.runId, "count", { value: "43" }, phone, signaled.askedAt)
          .pipe(Effect.flip);
        assert.include(afterSignal.message, "answered, withdrawn or timed out");
        assert.notInclude(afterSignal.message, "someone answered it first");
      }),
    ).pipe(Effect.ensuring(clock.open));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
