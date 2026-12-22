import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { type ProjectMemberRole, ProjectId, UNATTRIBUTABLE_MEMBER_ID } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Latch from "effect/Latch";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectMemberGrants from "../auth/ProjectMemberGrants.ts";
import * as McpWriteProvenance from "../mcp/McpWriteProvenanceContext.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import * as WorkflowStore from "./WorkflowStore.ts";
import * as Workflows from "./Workflows.ts";
import { step, wait, waitAs, within, workflow, type WorkflowDefinition } from "./workflow.ts";
import { signal, signalAll } from "./stepServices.ts";

const status = (wanted: WorkflowStore.WorkflowRunStatus) => (run: WorkflowStore.WorkflowRun) =>
  run.status === wanted;

const pausedOrCompleted = (run: WorkflowStore.WorkflowRun) =>
  run.status === "paused" || run.status === "completed";

const makeGrants = (
  members: Record<string, ReadonlyArray<readonly [string, ProjectMemberRole]>>,
) => {
  const state = new Map<string, ProjectMemberGrants.MemberEntry>(
    Object.entries(members).map(([memberId, roles]) => [
      memberId,
      {
        name: memberId,
        createdAt: "2026-01-01T00:00:00.000Z",
        roles: new Map(roles.map(([projectId, role]) => [ProjectId.make(projectId), role])),
      },
    ]),
  );
  const service = ProjectMemberGrants.ProjectMemberGrants.of({
    member: (memberId) => Effect.sync(() => Option.fromNullishOr(state.get(memberId))),
    members: () => Effect.succeed(state),
    isSharedProject: (projectId) =>
      Effect.sync(() => [...state.values()].some((entry) => entry.roles.has(projectId))),
    awaitChange: () => Effect.never,
    write: (memberId, entry) =>
      Effect.sync(() => {
        if (entry === undefined) state.delete(memberId);
        else state.set(memberId, entry);
      }),
  });
  return {
    service,
    layer: Layer.succeed(ProjectMemberGrants.ProjectMemberGrants, service),
    remove: (memberId: string) => service.write(memberId, undefined).pipe(Effect.orDie),
  };
};

const makeStore = (
  wrap?: (
    inner: WorkflowStore.WorkflowStore["Service"],
    sql: SqlClient.SqlClient,
  ) => Partial<WorkflowStore.WorkflowStore["Service"]>,
) =>
  Layer.effect(
    WorkflowStore.WorkflowStore,
    Effect.gen(function* () {
      const inner = yield* WorkflowStore.make;
      const sql = yield* SqlClient.SqlClient;
      const wrapped = wrap?.(inner, sql);
      return WorkflowStore.WorkflowStore.of(
        wrapped === undefined ? inner : { ...inner, ...wrapped },
      );
    }),
  );

const awaitDiscard = (deleted: Deferred.Deferred<string>) =>
  Deferred.await(deleted).pipe(
    Effect.timeoutOption("5 seconds"),
    Effect.map(Option.getOrUndefined),
  );

const runWorkflows = <A, E>(
  definitions: ReadonlyArray<WorkflowDefinition>,
  grants: ReturnType<typeof makeGrants> | undefined,
  use: Effect.Effect<A, E, Workflows.Workflows | SqlClient.SqlClient>,
  options: {
    readonly store?: typeof WorkflowStore.layer;
    readonly logger?: Logger.Logger<unknown, void>;
    readonly callerGrants?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const database = SqlitePersistence.layerMemory;
    const engine = WorkflowEngine.layer(definitions, options.store ?? makeStore()).pipe(
      Layer.provide(Layer.mock(WorkflowAgents)({})),
      Layer.provide(database),
      Layer.provide(NodeCrypto.layer),
    );
    const withGrants = grants === undefined ? engine : engine.pipe(Layer.provide(grants.layer));
    const base =
      options.logger === undefined
        ? withGrants
        : withGrants.pipe(
            Layer.provideMerge(Logger.layer([options.logger], { mergeWithExisting: false })),
          );
    const callerLayers =
      grants === undefined || options.callerGrants === false
        ? database
        : Layer.merge(database, grants.layer);
    const callerUse = use.pipe(Effect.provide(callerLayers));
    const clock = yield* Latch.make(true);
    return yield* Effect.raceFirst(
      Effect.scoped(Effect.provide(callerUse, base)),
      Effect.forever(Effect.andThen(clock.await, TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const gate = workflow(
  "gate",
  { version: 1, payload: Schema.Struct({}), returns: Schema.String },
  () =>
    wait("go", { returns: Schema.String }).pipe(
      Effect.map((value) => Option.getOrElse(value, () => "none")),
    ),
);

const delayed = (entered: Deferred.Deferred<void>, release: Deferred.Deferred<void>) =>
  workflow("delayed", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () =>
    Effect.gen(function* () {
      yield* step(
        "hold",
        { returns: Schema.Void },
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      );
      const value = yield* wait("go", { returns: Schema.String });
      return Option.getOrElse(value, () => "none");
    }),
  );

const channelled = (entered: Deferred.Deferred<void>, release: Deferred.Deferred<void>) =>
  workflow("channelled", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () =>
    Effect.gen(function* () {
      yield* step(
        "hold",
        { returns: Schema.Void },
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      );
      const value = yield* wait("go", { returns: Schema.String, channel: "shared" });
      return Option.getOrElse(value, () => "none");
    }),
  );

const channelGate = workflow(
  "channelGate",
  { version: 1, payload: Schema.Struct({}), returns: Schema.String },
  () =>
    wait("go", { returns: Schema.String, channel: "shared" }).pipe(
      Effect.map((value) => Option.getOrElse(value, () => "none")),
    ),
);

const Answer = Schema.Struct({
  choice: Schema.String,
  answeredBy: Schema.optional(Schema.String),
  answeredBySession: Schema.optional(Schema.String),
  askedAt: Schema.optional(Schema.String),
  answeredAt: Schema.optional(Schema.String),
  requestedByMemberId: Schema.optional(Schema.String),
});

const asker = workflow("asker", { version: 1, payload: Schema.Struct({}), returns: Answer }, () =>
  waitAs("ask", "question", {
    returns: Answer,
    request: { title: "Which?", choices: [{ value: "Yes" }] },
  }).pipe(Effect.map((value) => Option.getOrThrow(value))),
);

const makeFlaky = () => {
  const failures = { count: 1 };
  const definition = workflow(
    "flaky",
    { version: 1, payload: Schema.Struct({}), returns: Schema.String },
    () =>
      step(
        "work",
        { returns: Schema.String },
        Effect.gen(function* () {
          if (failures.count > 0) {
            failures.count--;
            return yield* Effect.fail("boom");
          }
          return "ok";
        }),
      ),
  );
  return { definition, failures };
};

const rowOf = (runId: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql<{
        readonly requested_by_member_id: string | null;
        readonly owner_sealed: number;
        readonly resumed_by_member_id: string | null;
      }>`SELECT requested_by_member_id, owner_sealed, resumed_by_member_id
      FROM workflow_runs WHERE run_id = ${runId}`,
  ).pipe(Effect.map((rows) => rows[0]!));

const mailRows = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) =>
    sql<{ signal_id: string; value_json: string; sender_json: string | null }>`
    SELECT signal_id, value_json, sender_json FROM workflow_mail ORDER BY rowid`,
);

const legacied = (runId: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`UPDATE workflow_runs SET requested_by_member_id = NULL, owner_sealed = 0
      WHERE run_id = ${runId}`,
  );

const subjectOn = (projectId: string) => ({
  kind: "issue",
  key: `issue-${projectId}`,
  address: { projectId, tracker: "github", scope: "me/app", key: projectId },
  title: "",
  url: null,
});

it.effect(
  "member signals carry the member to the wait and its question answer and refuse revoked senders",
  () =>
    Effect.gen(function* () {
      const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
      const captured: Array<string | null> = [];
      const store = makeStore((inner, sql) => ({
        waitClosed: (runId, name) =>
          Effect.gen(function* () {
            const rows = yield* sql<{ readonly sender_json: string | null }>`
              SELECT sender_json FROM workflow_waits WHERE run_id = ${runId} AND name = ${name}
            `;
            captured.push(rows[0]?.sender_json ?? null);
            yield* inner.waitClosed(runId, name);
          }).pipe(Effect.orDie),
      }));
      yield* runWorkflows(
        [gate, asker],
        grants,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const gateRun = yield* workflows.start("gate", {}, { idempotencyKey: "gate-member" });
          yield* workflows.waitFor(
            gateRun.runId,
            (run) => run.status === "waiting" && run.detail === "go",
          );
          assert.equal(
            yield* workflows.signal({ runId: gateRun.runId, wait: "go" }, "hello", {
              id: "s-member",
              caller: { kind: "member", memberId: "member:bea" },
            }),
            "delivered",
          );
          yield* workflows.waitFor(gateRun.runId, status("completed"));
          assert.isDefined(captured[0]);
          assert.equal(JSON.parse(captured[0]!).requestedByMemberId, "member:bea");

          const askRun = yield* workflows.start("asker", {}, { idempotencyKey: "asker-member" });
          yield* workflows.waitFor(
            askRun.runId,
            (run) => run.status === "waiting" && run.detail === "question",
          );
          yield* workflows.signal(
            { runId: askRun.runId, wait: "question" },
            {
              choice: "Yes",
              answeredBy: "spoofed",
              answeredBySession: "spoofed",
              requestedByMemberId: "spoofed",
            },
            { id: "answer-member", caller: { kind: "member", memberId: "member:bea" } },
          );
          const answered = yield* workflows.waitFor(askRun.runId, status("completed"));
          assert.equal((answered.result as { readonly choice: string }).choice, "Yes");
          assert.equal(
            (answered.result as { readonly requestedByMemberId?: string }).requestedByMemberId,
            "member:bea",
          );
          assert.isUndefined((answered.result as { readonly answeredBy?: string }).answeredBy);

          const markerRun = yield* workflows.start("gate", {}, { idempotencyKey: "gate-marker" });
          yield* workflows.waitFor(
            markerRun.runId,
            (run) => run.status === "waiting" && run.detail === "go",
          );
          const markerRefused = yield* workflows
            .signal({ runId: markerRun.runId, wait: "go" }, "x", {
              id: "s-marker",
              caller: { kind: "member", memberId: UNATTRIBUTABLE_MEMBER_ID },
            })
            .pipe(Effect.flip);
          assert.equal(markerRefused._tag, "WorkflowInputError");
          assert.equal((yield* workflows.get(markerRun.runId)).run.status, "waiting");

          yield* grants.remove("member:bea");
          const revoked = yield* workflows
            .signal({ runId: markerRun.runId, wait: "go" }, "x", {
              id: "s-revoked",
              caller: { kind: "member", memberId: "member:bea" },
            })
            .pipe(Effect.flip);
          assert.equal(revoked._tag, "WorkflowInputError");
          assert.equal((yield* workflows.get(markerRun.runId)).run.status, "waiting");
        }),
        { store },
      );
    }),
);

it.effect(
  "a buffered signal revalidated on the late signal path is discarded and never wakes the wait",
  () =>
    Effect.gen(function* () {
      const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
      const deleted = yield* Deferred.make<string>();
      let hideNextWait = false;
      const store = makeStore((inner) => ({
        waitAt: (address) =>
          hideNextWait
            ? Effect.sync(() => {
                hideNextWait = false;
                return undefined;
              })
            : inner.waitAt(address),
        mailPut: (mail) => inner.mailPut(mail).pipe(Effect.andThen(grants.remove("member:bea"))),
        mailDelete: (signalId, sender) =>
          inner
            .mailDelete(signalId, sender)
            .pipe(
              Effect.tap((discarded) =>
                discarded ? Deferred.succeed(deleted, signalId) : Effect.void,
              ),
            ),
      }));
      const logs: Array<string> = [];
      const logger = Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") logs.push(JSON.stringify(message));
      });
      yield* runWorkflows(
        [gate],
        grants,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const run = yield* workflows.start("gate", {}, { idempotencyKey: "late" });
          yield* workflows.waitFor(
            run.runId,
            (running) => running.status === "waiting" && running.detail === "go",
          );
          hideNextWait = true;
          const refused = yield* workflows
            .signal({ runId: run.runId, wait: "go" }, "go on", {
              id: "late-signal",
              caller: { kind: "member", memberId: "member:bea" },
            })
            .pipe(Effect.flip);
          assert.equal(refused._tag, "WorkflowInputError");
          assert.equal(yield* awaitDiscard(deleted), "late-signal");
          assert.equal((yield* workflows.get(run.runId)).run.status, "waiting");
          assert.isTrue(
            logs.some((entry) => entry.includes("late-signal") && entry.includes("revoked")),
          );
        }),
        { store, logger },
      );
    }),
);

it.effect("a buffered member signal stores its member on the wait it later claims", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const captured: Array<string | null> = [];
    const store = makeStore((inner, sql) => ({
      waitClosed: (runId, name) =>
        Effect.gen(function* () {
          const rows = yield* sql<{ readonly sender_json: string | null }>`
            SELECT sender_json FROM workflow_waits WHERE run_id = ${runId} AND name = ${name}
          `;
          captured.push(rows[0]?.sender_json ?? null);
          yield* inner.waitClosed(runId, name);
        }).pipe(Effect.orDie),
    }));
    yield* runWorkflows(
      [delayed(entered, release)],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start("delayed", {}, { idempotencyKey: "buffered-sender" });
        yield* Deferred.await(entered);
        assert.equal(
          yield* workflows.signal({ runId: run.runId, wait: "go" }, "go on", {
            id: "buffered-sender",
            caller: { kind: "member", memberId: "member:bea" },
          }),
          "buffered",
        );
        yield* Deferred.succeed(release, undefined);
        yield* workflows.waitFor(run.runId, status("completed"));
        assert.isDefined(captured[0]);
        assert.equal(JSON.parse(captured[0]!).requestedByMemberId, "member:bea");
      }),
      { store },
    );
  }),
);

it.effect("a buffered signal revalidated when the wait opens is discarded without waking it", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const deleted = yield* Deferred.make<string>();
    const store = makeStore((inner) => ({
      mailDelete: (signalId, sender) =>
        inner
          .mailDelete(signalId, sender)
          .pipe(
            Effect.tap((discarded) =>
              discarded ? Deferred.succeed(deleted, signalId) : Effect.void,
            ),
          ),
    }));
    const logs: Array<string> = [];
    const logger = Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn") logs.push(JSON.stringify(message));
    });
    yield* runWorkflows(
      [delayed(entered, release)],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start("delayed", {}, { idempotencyKey: "early" });
        yield* Deferred.await(entered);
        assert.equal(
          yield* workflows.signal({ runId: run.runId, wait: "go" }, "go on", {
            id: "early-signal",
            caller: { kind: "member", memberId: "member:bea" },
          }),
          "buffered",
        );
        yield* grants.remove("member:bea");
        yield* Deferred.succeed(release, undefined);
        assert.equal(yield* awaitDiscard(deleted), "early-signal");
        assert.equal((yield* workflows.get(run.runId)).run.status, "waiting");
        assert.isTrue(
          logs.some((entry) => entry.includes("early-signal") && entry.includes("revoked")),
        );
      }),
      { store, logger },
    );
  }),
);

it.effect("signal and resume member checks use the destination run's project when it has one", () =>
  Effect.gen(function* () {
    const grants = makeGrants({
      "member:bea": [["p2", "editor"]],
    });
    const flaky = makeFlaky();
    yield* runWorkflows(
      [gate, flaky.definition],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start(
          "gate",
          {},
          { idempotencyKey: "project-gate", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          run.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        const signalRefused = yield* workflows
          .signal({ runId: run.runId, wait: "go" }, "go on", {
            id: "s-project",
            caller: { kind: "member", memberId: "member:bea" },
          })
          .pipe(Effect.flip);
        assert.equal(signalRefused._tag, "WorkflowInputError");
        assert.equal((yield* workflows.get(run.runId)).run.status, "waiting");

        const resumeRun = yield* workflows.start(
          "flaky",
          {},
          { idempotencyKey: "project-flaky", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(resumeRun.runId, status("paused"));
        const resumeRefused = yield* workflows
          .resume(resumeRun.runId, { caller: { kind: "member", memberId: "member:bea" } })
          .pipe(Effect.flip);
        assert.equal(resumeRefused._tag, "WorkflowInputError");
        assert.equal((yield* workflows.get(resumeRun.runId)).run.status, "paused");
        assert.isNull((yield* rowOf(resumeRun.runId)).resumed_by_member_id);
      }),
    );
  }),
);

it.effect(
  "a buffered member channel signal does not bind the channel and another project's wait discards it",
  () =>
    Effect.gen(function* () {
      const grants = makeGrants({ "member:bea": [["p2", "editor"]] });
      const deleted = yield* Deferred.make<string>();
      const store = makeStore((inner) => ({
        mailDelete: (signalId, sender) =>
          inner
            .mailDelete(signalId, sender)
            .pipe(
              Effect.tap((discarded) =>
                discarded && signalId === "member-buffer-p2"
                  ? Deferred.succeed(deleted, signalId)
                  : Effect.void,
              ),
            ),
      }));
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      yield* runWorkflows(
        [channelled(entered, release)],
        grants,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const sql = yield* SqlClient.SqlClient;
          const run = yield* workflows.start(
            "channelled",
            {},
            { idempotencyKey: "member-buffer-p2-run", subject: subjectOn("p1") },
          );
          yield* Deferred.await(entered);
          assert.equal(
            yield* workflows.signal({ workflow: "channelled", channel: "shared" }, "x", {
              id: "member-buffer-p2",
              caller: { kind: "member", memberId: "member:bea" },
            }),
            "buffered",
          );
          const before = yield* sql`
            SELECT project_id FROM workflow_channels
            WHERE workflow = 'channelled' AND channel = 'shared'
          `;
          assert.deepEqual(before, []);
          yield* Deferred.succeed(release, undefined);
          assert.equal(yield* awaitDiscard(deleted), "member-buffer-p2");
          yield* workflows.waitFor(
            run.runId,
            (running) => running.status === "waiting" && running.detail === "go",
          );
          assert.deepEqual(yield* mailRows, []);
          const [bound] = yield* sql<{ readonly project_id: string | null }>`
            SELECT project_id FROM workflow_channels
            WHERE workflow = 'channelled' AND channel = 'shared'
          `;
          assert.equal(bound!.project_id, "p1");
        }),
        { store },
      );
    }),
);

it.effect(
  "buffered channel mail from a member without access to the destination project is discarded when the wait opens",
  () =>
    Effect.gen(function* () {
      const grants = makeGrants({ "member:bea": [["p2", "editor"]] });
      const deleted = yield* Deferred.make<string>();
      let innerStore: WorkflowStore.WorkflowStore["Service"] | undefined;
      const store = makeStore((inner) => {
        innerStore = inner;
        return {
          mailDelete: (signalId, sender) =>
            inner
              .mailDelete(signalId, sender)
              .pipe(
                Effect.tap((discarded) =>
                  discarded && signalId === "legacy-buffered"
                    ? Deferred.succeed(deleted, signalId)
                    : Effect.void,
                ),
              ),
        };
      });
      const logs: Array<string> = [];
      const logger = Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") logs.push(JSON.stringify(message));
      });
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      yield* runWorkflows(
        [channelled(entered, release)],
        grants,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const run = yield* workflows.start(
            "channelled",
            {},
            { idempotencyKey: "legacy-buffered", subject: subjectOn("p1") },
          );
          yield* Deferred.await(entered);
          yield* innerStore!.mailPut({
            signalId: "legacy-buffered",
            address: { workflow: "channelled", channel: "shared" },
            valueJson: JSON.stringify("x"),
            expiresAt: "9999-12-31T23:59:59.999Z",
            sender: {
              requestedByMemberId: "member:bea",
              answeredAt: "2026-01-01T00:00:00.000Z",
            },
          });
          yield* Deferred.succeed(release, undefined);
          assert.equal(yield* awaitDiscard(deleted), "legacy-buffered");
          yield* workflows.waitFor(
            run.runId,
            (running) => running.status === "waiting" && running.detail === "go",
          );
          assert.deepEqual(yield* mailRows, []);
          assert.isTrue(
            logs.some(
              (entry) => entry.includes("legacy-buffered") && entry.includes("no_project_access"),
            ),
          );
        }),
        { store, logger },
      );
    }),
);

it.effect(
  "member resumes record the last resumer without changing initiating provenance or sealing",
  () =>
    Effect.gen(function* () {
      const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
      const flaky = makeFlaky();
      yield* runWorkflows(
        [flaky.definition],
        grants,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          let owned = 0;
          const startOwned = () =>
            workflows
              .start("flaky", {}, { idempotencyKey: `owned-${++owned}` })
              .pipe(
                Effect.provideService(McpWriteProvenance.McpWriteDispatch, Option.none<string>()),
              );

          const first = yield* startOwned();
          yield* workflows.waitFor(first.runId, status("paused"));
          yield* workflows.resume(first.runId, {
            caller: { kind: "member", memberId: "member:bea" },
          });
          yield* workflows.waitFor(first.runId, status("completed"));
          assert.deepEqual(yield* rowOf(first.runId), {
            requested_by_member_id: null,
            owner_sealed: 1,
            resumed_by_member_id: "member:bea",
          });

          flaky.failures.count = 1;
          const second = yield* startOwned();
          yield* workflows.waitFor(second.runId, status("paused"));
          yield* legacied(second.runId);
          yield* workflows.resume(second.runId, {
            caller: { kind: "member", memberId: "member:bea" },
          });
          yield* workflows.waitFor(second.runId, status("completed"));
          assert.deepEqual(yield* rowOf(second.runId), {
            requested_by_member_id: null,
            owner_sealed: 0,
            resumed_by_member_id: "member:bea",
          });

          flaky.failures.count = 1;
          const third = yield* startOwned();
          yield* workflows.waitFor(third.runId, status("paused"));
          yield* legacied(third.runId);
          yield* workflows.resume(third.runId, { caller: { kind: "owner" } });
          yield* workflows.waitFor(third.runId, status("completed"));
          assert.deepEqual(yield* rowOf(third.runId), {
            requested_by_member_id: null,
            owner_sealed: 1,
            resumed_by_member_id: null,
          });

          flaky.failures.count = 2;
          const fourth = yield* workflows.start("flaky", {}, { idempotencyKey: "internal-resume" });
          yield* workflows.waitFor(
            fourth.runId,
            (run) => run.status === "paused" && run.pauses === 1,
          );
          yield* workflows.resume(fourth.runId, {
            caller: { kind: "member", memberId: "member:bea" },
          });
          yield* workflows.waitFor(
            fourth.runId,
            (run) => run.status === "paused" && run.pauses >= 2,
          );
          assert.equal((yield* rowOf(fourth.runId)).resumed_by_member_id, "member:bea");
          yield* workflows.resume(fourth.runId);
          yield* workflows.waitFor(fourth.runId, status("completed"));
          assert.deepEqual(yield* rowOf(fourth.runId), {
            requested_by_member_id: UNATTRIBUTABLE_MEMBER_ID,
            owner_sealed: 0,
            resumed_by_member_id: null,
          });

          flaky.failures.count = 1;
          const fifth = yield* startOwned();
          yield* workflows.waitFor(fifth.runId, status("paused"));
          yield* grants.remove("member:bea");
          const refused = yield* workflows
            .resume(fifth.runId, { caller: { kind: "member", memberId: "member:bea" } })
            .pipe(Effect.flip);
          assert.equal(refused._tag, "WorkflowInputError");
          assert.deepEqual(yield* rowOf(fifth.runId), {
            requested_by_member_id: null,
            owner_sealed: 1,
            resumed_by_member_id: null,
          });
        }),
      );
    }),
);

it.effect("member signal validation fails closed when grants are unavailable", () =>
  runWorkflows(
    [gate],
    undefined,
    Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const run = yield* workflows.start("gate", {}, { idempotencyKey: "no-grants" });
      yield* workflows.waitFor(
        run.runId,
        (running) => running.status === "waiting" && running.detail === "go",
      );
      const refused = yield* workflows
        .signal({ runId: run.runId, wait: "go" }, "x", {
          id: "s-no-grants",
          caller: { kind: "member", memberId: "member:bea" },
        })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "WorkflowInputError");
      assert.equal((yield* workflows.get(run.runId)).run.status, "waiting");
    }),
  ),
);

it.effect("a member cannot reuse a buffered owner signal id to wake a destination run", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p2", "editor"]] });
    yield* runWorkflows(
      [channelGate],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const address = { workflow: "channelGate", channel: "shared" };
        assert.equal(
          yield* workflows.signal(address, 123, { id: "dup", caller: { kind: "owner" } }),
          "buffered",
        );
        const run = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "dup-channel", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          run.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        const refused = yield* workflows
          .signal(address, "bea-value", {
            id: "dup",
            caller: { kind: "member", memberId: "member:bea" },
          })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "WorkflowInputError");
        assert.equal((yield* workflows.get(run.runId)).run.status, "waiting");
        const kept = yield* mailRows;
        assert.equal(kept.length, 1);
        assert.equal(kept[0]!.signal_id, "dup");
        assert.equal(kept[0]!.value_json, "123");
        assert.notInclude(kept[0]!.sender_json ?? "", "member:bea");
        assert.equal(
          yield* workflows.signal(address, "owner-value", {
            id: "dup",
            caller: { kind: "owner" },
          }),
          "delivered",
        );
        const done = yield* workflows.waitFor(run.runId, status("completed"));
        assert.equal(done.result, "owner-value");
      }),
    );
  }),
);

it.effect("a resume on a run that does not resume leaves the last resumer alone", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    const flaky = makeFlaky();
    yield* runWorkflows(
      [flaky.definition],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        flaky.failures.count = 0;
        const completed = yield* workflows.start(
          "flaky",
          {},
          { idempotencyKey: "resume-completed" },
        );
        yield* workflows.waitFor(completed.runId, status("completed"));
        yield* workflows.resume(completed.runId, {
          caller: { kind: "member", memberId: "member:bea" },
        });
        assert.isNull((yield* rowOf(completed.runId)).resumed_by_member_id);

        flaky.failures.count = 1;
        const paused = yield* workflows.start(
          "flaky",
          {},
          { idempotencyKey: "resume-then-finish" },
        );
        yield* workflows.waitFor(paused.runId, status("paused"));
        yield* workflows.resume(paused.runId, {
          caller: { kind: "member", memberId: "member:bea" },
        });
        yield* workflows.waitFor(paused.runId, status("completed"));
        assert.equal((yield* rowOf(paused.runId)).resumed_by_member_id, "member:bea");
        yield* workflows.resume(paused.runId, { caller: { kind: "owner" } });
        assert.equal((yield* rowOf(paused.runId)).resumed_by_member_id, "member:bea");
      }),
    );
  }),
);

it.effect(
  "a mailPut race keeps the first sender's buffered signal and refuses the other sender",
  () =>
    Effect.gen(function* () {
      const grants = makeGrants({ "member:bea": [["p2", "editor"]] });
      const ownerSender = { answeredAt: "2026-01-01T00:00:00.000Z" };
      const address = { workflow: "channelGate", channel: "shared" };
      const store = makeStore((inner) => ({
        mailPut: (mail) =>
          mail.signalId === "race" && mail.sender.requestedByMemberId === "member:bea"
            ? inner
                .mailPut({
                  ...mail,
                  valueJson: JSON.stringify("owner-early"),
                  sender: ownerSender,
                })
                .pipe(Effect.andThen(inner.mailPut(mail)))
            : inner.mailPut(mail),
      }));
      yield* runWorkflows(
        [channelGate],
        grants,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const refused = yield* workflows
            .signal(address, "bea-value", {
              id: "race",
              caller: { kind: "member", memberId: "member:bea" },
            })
            .pipe(Effect.flip);
          assert.equal(refused._tag, "WorkflowInputError");
          const mail = yield* mailRows;
          assert.equal(mail.length, 1);
          assert.equal(mail[0]!.value_json, JSON.stringify("owner-early"));
          assert.notInclude(mail[0]!.sender_json ?? "", "member:bea");
          const run = yield* workflows.start(
            "channelGate",
            {},
            { idempotencyKey: "mail-put-race", subject: subjectOn("p2") },
          );
          const done = yield* workflows.waitFor(run.runId, status("completed"));
          assert.equal(done.result, "owner-early");
        }),
        { store },
      );
    }),
);

it.effect("a refused member signal deletes only its own buffered mail, atomically", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p2", "editor"]] });
    const address = { workflow: "channelGate", channel: "shared" };
    const ownerSenderJson = JSON.stringify({ answeredAt: "2026-01-01T00:00:00.000Z" });
    let innerStore: WorkflowStore.WorkflowStore["Service"] | undefined;
    let armed = false;
    const store = makeStore((inner, sql) => {
      innerStore = inner;
      const swap = Effect.suspend(() => {
        if (!armed) return Effect.void;
        armed = false;
        return sql`
          UPDATE workflow_mail SET value_json = '123', sender_json = ${ownerSenderJson}
          WHERE signal_id = 'atomic'
        `;
      }).pipe(Effect.orDie);
      return {
        mailDelete: (signalId, sender) =>
          (signalId === "atomic" ? swap : Effect.void).pipe(
            Effect.andThen(inner.mailDelete(signalId, sender)),
          ),
      };
    });
    yield* runWorkflows(
      [channelGate],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "atomic-discard", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          run.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        yield* innerStore!.mailPut({
          signalId: "atomic",
          address,
          valueJson: JSON.stringify("bea-value"),
          expiresAt: "9999-12-31T23:59:59.999Z",
          sender: { requestedByMemberId: "member:bea", answeredAt: "2026-01-01T00:00:00.000Z" },
        });
        armed = true;
        const refused = yield* workflows
          .signal(address, "bea-value", {
            id: "atomic",
            caller: { kind: "member", memberId: "member:bea" },
          })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "WorkflowInputError");
        assert.equal((yield* workflows.get(run.runId)).run.status, "waiting");
        const mail = yield* mailRows;
        assert.equal(mail.length, 1);
        assert.equal(mail[0]!.value_json, "123");
        assert.notInclude(mail[0]!.sender_json ?? "", "member:bea");
      }),
      { store },
    );
  }),
);

it.effect("a refused member signal deletes its own buffered signal", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p2", "editor"]] });
    const address = { workflow: "channelGate", channel: "shared" };
    let innerStore: WorkflowStore.WorkflowStore["Service"] | undefined;
    const store = makeStore((inner) => {
      innerStore = inner;
      return {};
    });
    yield* runWorkflows(
      [channelGate],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "own-discard", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          run.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        yield* innerStore!.mailPut({
          signalId: "own",
          address,
          valueJson: JSON.stringify("bea-value"),
          expiresAt: "9999-12-31T23:59:59.999Z",
          sender: { requestedByMemberId: "member:bea", answeredAt: "2026-01-01T00:00:00.000Z" },
        });
        const refused = yield* workflows
          .signal(address, "bea-value", {
            id: "own",
            caller: { kind: "member", memberId: "member:bea" },
          })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "WorkflowInputError");
        assert.equal((yield* workflows.get(run.runId)).run.status, "waiting");
        assert.deepEqual(yield* mailRows, []);
      }),
      { store },
    );
  }),
);

it.effect(
  "a channel opened in one project fails closed for another project's run and member signal",
  () =>
    Effect.gen(function* () {
      const grants = makeGrants({ "member:bea": [["p2", "editor"]] });
      const address = { workflow: "channelGate", channel: "shared" };
      yield* runWorkflows(
        [channelGate],
        grants,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const p1Run = yield* workflows.start(
            "channelGate",
            {},
            { idempotencyKey: "channel-p1", subject: subjectOn("p1") },
          );
          yield* workflows.waitFor(
            p1Run.runId,
            (running) => running.status === "waiting" && running.detail === "go",
          );
          const p2Run = yield* workflows.start(
            "channelGate",
            {},
            { idempotencyKey: "channel-p2", subject: subjectOn("p2") },
          );
          const paused = yield* workflows.waitFor(p2Run.runId, pausedOrCompleted);
          assert.equal(paused.status, "paused");
          assert.include(
            paused.detail ?? "",
            "A workflow channel cannot span more than one project.",
          );
          const refused = yield* workflows
            .signal(address, "bea-value", {
              id: "bea-other-project",
              caller: { kind: "member", memberId: "member:bea" },
            })
            .pipe(Effect.flip);
          assert.equal(refused._tag, "WorkflowInputError");
          assert.include(refused.message, "A workflow channel cannot span more than one project.");
          assert.equal((yield* workflows.get(p1Run.runId)).run.status, "waiting");
          assert.equal((yield* workflows.get(p2Run.runId)).run.status, "paused");
          assert.deepEqual(yield* mailRows, []);

          assert.equal(
            yield* workflows.signal(address, "owner-first", {
              id: "owner-first",
              caller: { kind: "owner" },
            }),
            "delivered",
          );
          assert.equal(
            (yield* workflows.waitFor(p1Run.runId, status("completed"))).result,
            "owner-first",
          );
          const afterClose = yield* workflows
            .signal(address, "bea-after-close", {
              id: "bea-after-close",
              caller: { kind: "member", memberId: "member:bea" },
            })
            .pipe(Effect.flip);
          assert.equal(afterClose._tag, "WorkflowInputError");
          assert.deepEqual(yield* mailRows, []);
        }),
      );
    }),
);

it.effect("a refused member signal keeps another sender's mail that arrived during the check", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p2", "editor"]] });
    const ownerSender = { answeredAt: "2026-01-01T00:00:00.000Z" };
    const address = { workflow: "channelGate", channel: "shared" };
    let armed = false;
    const store = makeStore((inner) => ({
      mailSender: (signalId) =>
        inner.mailSender(signalId).pipe(
          Effect.tap(() =>
            armed && signalId === "race2"
              ? Effect.suspend(() => {
                  armed = false;
                  return inner.mailPut({
                    signalId,
                    address,
                    valueJson: "123",
                    expiresAt: "9999-12-31T23:59:59.999Z",
                    sender: ownerSender,
                  });
                })
              : Effect.void,
          ),
        ),
    }));
    yield* runWorkflows(
      [channelGate],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "race-before-loop", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          run.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        armed = true;
        const refused = yield* workflows
          .signal(address, "bea-value", {
            id: "race2",
            caller: { kind: "member", memberId: "member:bea" },
          })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "WorkflowInputError");
        assert.equal((yield* workflows.get(run.runId)).run.status, "waiting");
        const mail = yield* mailRows;
        assert.equal(mail.length, 1);
        assert.equal(mail[0]!.value_json, "123");
        assert.notInclude(mail[0]!.sender_json ?? "", "member:bea");
      }),
      { store },
    );
  }),
);

it.effect("a member with access to the destination cannot reuse an owner signal id", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    const address = { workflow: "channelGate", channel: "shared" };
    yield* runWorkflows(
      [channelGate],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        assert.equal(
          yield* workflows.signal(address, 123, { id: "dup", caller: { kind: "owner" } }),
          "buffered",
        );
        const run = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "dup-access", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          run.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        const refused = yield* workflows
          .signal(address, "bea-value", {
            id: "dup",
            caller: { kind: "member", memberId: "member:bea" },
          })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "WorkflowInputError");
        assert.equal((yield* workflows.get(run.runId)).run.status, "waiting");
        const kept = yield* mailRows;
        assert.equal(kept.length, 1);
        assert.equal(kept[0]!.value_json, "123");
        assert.notInclude(kept[0]!.sender_json ?? "", "member:bea");
        assert.equal(
          yield* workflows.signal(address, "bea-own", {
            id: "bea-own",
            caller: { kind: "member", memberId: "member:bea" },
          }),
          "delivered",
        );
        const done = yield* workflows.waitFor(run.runId, status("completed"));
        assert.equal(done.result, "bea-own");
      }),
    );
  }),
);

it.effect("a member resume that queues for its place records the resumer", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    let failures = 1;
    const definition = workflow(
      "pooledFlaky",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        within(
          "resume-pool",
          { limit: 1 },
          Effect.gen(function* () {
            yield* step(
              "try",
              { returns: Schema.Void },
              Effect.suspend(() => {
                if (failures > 0) {
                  failures--;
                  return Effect.fail("boom");
                }
                return Effect.void;
              }),
            );
            const value = yield* wait("go", { returns: Schema.String });
            return Option.getOrElse(value, () => "none");
          }),
        ),
    );
    yield* runWorkflows(
      [definition],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start("pooledFlaky", {}, { idempotencyKey: "pooled-resume" });
        yield* workflows.waitFor(run.runId, status("paused"));
        yield* workflows.resume(run.runId, {
          caller: { kind: "member", memberId: "member:bea" },
        });
        assert.equal((yield* rowOf(run.runId)).resumed_by_member_id, "member:bea");
        yield* workflows.waitFor(
          run.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
      }),
    );
  }),
);

it.effect("a member who edits more than one project cannot signal an unbound channel", () =>
  Effect.gen(function* () {
    const grants = makeGrants({
      "member:bea": [
        ["p1", "editor"],
        ["p2", "editor"],
      ],
    });
    const target = workflow(
      "ambigTarget",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        wait("go", { returns: Schema.String, channel: "ambig" }).pipe(
          Effect.map((value) => Option.getOrElse(value, () => "none")),
        ),
    );
    yield* runWorkflows(
      [target],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const refused = yield* workflows
          .signal({ workflow: "ambigTarget", channel: "ambig" }, "x", {
            id: "ambig-1",
            caller: { kind: "member", memberId: "member:bea" },
          })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "WorkflowInputError");
        assert.include(refused.message, "edit more than one project");
        assert.deepEqual(yield* mailRows, []);
        const run = yield* workflows.start(
          "ambigTarget",
          {},
          { idempotencyKey: "ambig-p1", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          run.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        assert.equal(
          yield* workflows.signal({ workflow: "ambigTarget", channel: "ambig" }, "x", {
            id: "ambig-2",
            caller: { kind: "member", memberId: "member:bea" },
          }),
          "delivered",
        );
        assert.equal((yield* workflows.waitFor(run.runId, status("completed"))).result, "x");
      }),
    );
  }),
);

it.effect(
  "a member channel signal waits for a project wait to bind and refuses another project",
  () =>
    Effect.gen(function* () {
      const grants = makeGrants({
        "member:bea": [["p1", "editor"]],
        "member:carol": [["p2", "editor"]],
      });
      const address = { workflow: "channelGate", channel: "shared" };
      yield* runWorkflows(
        [channelGate],
        grants,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const sql = yield* SqlClient.SqlClient;
          assert.equal(
            yield* workflows.signal(address, "bea-value", {
              id: "bind-1",
              caller: { kind: "member", memberId: "member:bea" },
            }),
            "buffered",
          );
          const before = yield* sql`
          SELECT project_id FROM workflow_channels
          WHERE workflow = 'channelGate' AND channel = 'shared'
        `;
          assert.deepEqual(before, []);
          const p1Run = yield* workflows.start(
            "channelGate",
            {},
            { idempotencyKey: "bind-p1", subject: subjectOn("p1") },
          );
          assert.equal(
            (yield* workflows.waitFor(p1Run.runId, status("completed"))).result,
            "bea-value",
          );
          const p2Run = yield* workflows.start(
            "channelGate",
            {},
            { idempotencyKey: "bind-p2", subject: subjectOn("p2") },
          );
          const paused = yield* workflows.waitFor(p2Run.runId, pausedOrCompleted);
          assert.equal(paused.status, "paused");
          assert.include(
            paused.detail ?? "",
            "A workflow channel cannot span more than one project.",
          );
          const refused = yield* workflows
            .signal(address, "carol-value", {
              id: "bind-2",
              caller: { kind: "member", memberId: "member:carol" },
            })
            .pipe(Effect.flip);
          assert.equal(refused._tag, "WorkflowInputError");
          assert.include(refused.message, "A workflow channel cannot span more than one project.");
          const afterClose = yield* workflows
            .signal(address, "carol-after", {
              id: "bind-3",
              caller: { kind: "member", memberId: "member:carol" },
            })
            .pipe(Effect.flip);
          assert.equal(afterClose._tag, "WorkflowInputError");
          assert.include(
            afterClose.message,
            "A workflow channel cannot span more than one project.",
          );
          assert.deepEqual(yield* mailRows, []);
        }),
      );
    }),
);

it.effect("a step's channel signal binds the channel to the step's run project", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    const sender = workflow(
      "stepSender",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        Effect.gen(function* () {
          yield* step(
            "announce",
            { returns: Schema.Void },
            signal({ workflow: "stepTarget", channel: "step-shared" }, "from-step").pipe(
              Effect.asVoid,
            ),
          );
          return "sent";
        }),
    );
    const target = workflow(
      "stepTarget",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        wait("go", { returns: Schema.String, channel: "step-shared" }).pipe(
          Effect.map((value) => Option.getOrElse(value, () => "none")),
        ),
    );
    yield* runWorkflows(
      [sender, target],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const sent = yield* workflows.start(
          "stepSender",
          {},
          { idempotencyKey: "step-sender-p2", subject: subjectOn("p2") },
        );
        assert.equal((yield* workflows.waitFor(sent.runId, status("completed"))).result, "sent");
        const p1Run = yield* workflows.start(
          "stepTarget",
          {},
          { idempotencyKey: "step-target-p1", subject: subjectOn("p1") },
        );
        const paused = yield* workflows.waitFor(p1Run.runId, pausedOrCompleted);
        assert.equal(paused.status, "paused");
        assert.include(
          paused.detail ?? "",
          "A workflow channel cannot span more than one project.",
        );
        const p2Run = yield* workflows.start(
          "stepTarget",
          {},
          { idempotencyKey: "step-target-p2", subject: subjectOn("p2") },
        );
        assert.equal(
          (yield* workflows.waitFor(p2Run.runId, status("completed"))).result,
          "from-step",
        );
      }),
    );
  }),
);

it.effect("signalAll checks the calling step's project against the channel's", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    const target = workflow(
      "allTarget",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        wait("go", { returns: Schema.String, channel: "all-shared" }).pipe(
          Effect.map((value) => Option.getOrElse(value, () => "none")),
        ),
    );
    const sender = workflow(
      "allSender",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        Effect.gen(function* () {
          yield* step(
            "broadcast",
            { returns: Schema.Void },
            signalAll({ workflow: "allTarget", channel: "all-shared" }, "all-go").pipe(
              Effect.asVoid,
            ),
          );
          return "sent";
        }),
    );
    yield* runWorkflows(
      [target, sender],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const waiting = yield* workflows.start(
          "allTarget",
          {},
          { idempotencyKey: "all-target-p1", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          waiting.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        const refused = yield* workflows.start(
          "allSender",
          {},
          { idempotencyKey: "all-sender-p2", subject: subjectOn("p2") },
        );
        const paused = yield* workflows.waitFor(refused.runId, pausedOrCompleted);
        assert.equal(paused.status, "paused");
        assert.include(
          paused.detail ?? "",
          "A workflow channel cannot span more than one project.",
        );
        assert.equal((yield* workflows.get(waiting.runId)).run.status, "waiting");
        const sent = yield* workflows.start(
          "allSender",
          {},
          { idempotencyKey: "all-sender-p1", subject: subjectOn("p1") },
        );
        assert.equal((yield* workflows.waitFor(sent.runId, status("completed"))).result, "sent");
        assert.equal(
          (yield* workflows.waitFor(waiting.runId, status("completed"))).result,
          "all-go",
        );
      }),
    );
  }),
);

it.effect(
  "a legacy channel spanning projects with an open wait fails closed for waits and signals",
  () =>
    Effect.gen(function* () {
      const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
      const legacy = workflow(
        "legacyChannel",
        { version: 1, payload: Schema.Struct({}), returns: Schema.String },
        () =>
          wait("go", { returns: Schema.String, channel: "legacy-shared" }).pipe(
            Effect.map((value) => Option.getOrElse(value, () => "none")),
          ),
      );
      yield* runWorkflows(
        [legacy],
        grants,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const sql = yield* SqlClient.SqlClient;
          const open = yield* workflows.start(
            "legacyChannel",
            {},
            { idempotencyKey: "legacy-open", subject: subjectOn("p1") },
          );
          yield* workflows.waitFor(
            open.runId,
            (running) => running.status === "waiting" && running.detail === "go",
          );
          yield* sql`
            UPDATE workflow_channels SET project_id = NULL, conflict_json = '["p1","p2"]'
            WHERE workflow = 'legacyChannel' AND channel = 'legacy-shared'
          `;
          const run = yield* workflows.start(
            "legacyChannel",
            {},
            { idempotencyKey: "legacy-run", subject: subjectOn("p2") },
          );
          const paused = yield* workflows.waitFor(run.runId, pausedOrCompleted);
          assert.equal(paused.status, "paused");
          assert.include(paused.detail ?? "", "already spans projects p1, p2");
          const memberRefused = yield* workflows
            .signal({ workflow: "legacyChannel", channel: "legacy-shared" }, "x", {
              id: "legacy-member",
              caller: { kind: "member", memberId: "member:bea" },
            })
            .pipe(Effect.flip);
          assert.equal(memberRefused._tag, "WorkflowInputError");
          assert.include(memberRefused.message, "already spans projects p1, p2");
          const ownerRefused = yield* workflows
            .signal({ workflow: "legacyChannel", channel: "legacy-shared" }, "x", {
              id: "legacy-owner",
              caller: { kind: "owner" },
            })
            .pipe(Effect.flip);
          assert.equal(ownerRefused._tag, "WorkflowInputError");
          assert.include(ownerRefused.message, "once its open waits are closed");
          assert.equal((yield* workflows.get(open.runId)).run.status, "waiting");
          assert.deepEqual(yield* mailRows, []);
        }),
      );
    }),
);

it.effect("a project-scoped wait releases an empty conflicted channel", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    yield* runWorkflows(
      [channelGate],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO workflow_channels (workflow, channel, project_id, conflict_json, created_at)
          VALUES (
            'channelGate', 'shared', NULL, '["p1","p2"]', '2026-01-01T00:00:00.000Z'
          )
        `;
        const run = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "release-wait", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          run.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        const rows = yield* sql<{
          readonly project_id: string | null;
          readonly conflict_json: string | null;
        }>`
          SELECT project_id, conflict_json FROM workflow_channels
          WHERE workflow = 'channelGate' AND channel = 'shared'
        `;
        assert.deepStrictEqual(rows, [{ project_id: "p1", conflict_json: null }]);
        assert.equal(
          yield* workflows.signal({ workflow: "channelGate", channel: "shared" }, "released", {
            id: "release-wait-signal",
            caller: { kind: "owner" },
          }),
          "delivered",
        );
        assert.equal((yield* workflows.waitFor(run.runId, status("completed"))).result, "released");
      }),
    );
  }),
);

it.effect("live mail keeps a conflicted channel blocked until the mail is gone", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    yield* runWorkflows(
      [channelGate],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO workflow_channels (workflow, channel, project_id, conflict_json, created_at)
          VALUES (
            'channelGate', 'shared', NULL, '["p1","p2"]', '2026-01-01T00:00:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO workflow_mail (signal_id, address, value_json, expires_at, sender_json)
          VALUES (
            'live-blocker', ${JSON.stringify(["key", "channelGate", "shared"])}, '"kept"',
            '9999-12-31T23:59:59.999Z', NULL
          )
        `;
        const blocked = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "release-mail-blocked", subject: subjectOn("p1") },
        );
        const paused = yield* workflows.waitFor(blocked.runId, pausedOrCompleted);
        assert.equal(paused.status, "paused");
        assert.include(paused.detail ?? "", "already spans projects p1, p2");
        const kept = yield* sql<{ readonly project_id: string | null }>`
          SELECT project_id FROM workflow_channels
          WHERE workflow = 'channelGate' AND channel = 'shared'
        `;
        assert.isNull(kept[0]!.project_id);
        yield* sql`DELETE FROM workflow_mail WHERE signal_id = 'live-blocker'`;
        const released = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "release-mail-gone", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          released.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        assert.equal(
          yield* workflows.signal({ workflow: "channelGate", channel: "shared" }, "after-mail", {
            id: "release-mail-signal",
            caller: { kind: "owner" },
          }),
          "delivered",
        );
        assert.equal(
          (yield* workflows.waitFor(released.runId, status("completed"))).result,
          "after-mail",
        );
      }),
    );
  }),
);

it.effect("a member channel signal cannot release an empty conflicted channel", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    yield* runWorkflows(
      [channelGate],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO workflow_channels (workflow, channel, project_id, conflict_json, created_at)
          VALUES (
            'channelGate', 'shared', NULL, '["p1","p2"]', '2026-01-01T00:00:00.000Z'
          )
        `;
        const refused = yield* workflows
          .signal({ workflow: "channelGate", channel: "shared" }, "from-member", {
            id: "release-member",
            caller: { kind: "member", memberId: "member:bea" },
          })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "WorkflowInputError");
        assert.include(refused.message, "already spans projects p1, p2");
        const rows = yield* sql<{
          readonly project_id: string | null;
          readonly conflict_json: string | null;
        }>`
          SELECT project_id, conflict_json FROM workflow_channels
          WHERE workflow = 'channelGate' AND channel = 'shared'
        `;
        assert.deepStrictEqual(rows, [{ project_id: null, conflict_json: '["p1","p2"]' }]);
        assert.deepEqual(yield* mailRows, []);
      }),
    );
  }),
);

it.effect("a step channel signal releases an empty conflicted channel", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    const target = workflow(
      "releaseStepTarget",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        wait("go", { returns: Schema.String, channel: "release-step" }).pipe(
          Effect.map((value) => Option.getOrElse(value, () => "none")),
        ),
    );
    const sender = workflow(
      "releaseStepSender",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        Effect.gen(function* () {
          yield* step(
            "send",
            { returns: Schema.Void },
            signal({ workflow: "releaseStepTarget", channel: "release-step" }, "from-step").pipe(
              Effect.asVoid,
            ),
          );
          return "sent";
        }),
    );
    yield* runWorkflows(
      [sender, target],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO workflow_channels (workflow, channel, project_id, conflict_json, created_at)
          VALUES (
            'releaseStepTarget', 'release-step', NULL, '["p1","p2"]',
            '2026-01-01T00:00:00.000Z'
          )
        `;
        const sent = yield* workflows.start(
          "releaseStepSender",
          {},
          { idempotencyKey: "release-step-send", subject: subjectOn("p2") },
        );
        assert.equal((yield* workflows.waitFor(sent.runId, status("completed"))).result, "sent");
        const rows = yield* sql<{
          readonly project_id: string | null;
          readonly conflict_json: string | null;
        }>`
          SELECT project_id, conflict_json FROM workflow_channels
          WHERE workflow = 'releaseStepTarget' AND channel = 'release-step'
        `;
        assert.deepStrictEqual(rows, [{ project_id: "p2", conflict_json: null }]);
        const run = yield* workflows.start(
          "releaseStepTarget",
          {},
          { idempotencyKey: "release-step-run", subject: subjectOn("p2") },
        );
        assert.equal(
          (yield* workflows.waitFor(run.runId, status("completed"))).result,
          "from-step",
        );
      }),
    );
  }),
);

it.effect("a step channel signal from another project cannot reach a bound channel", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    const target = workflow(
      "guardStepTarget",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        wait("go", { returns: Schema.String, channel: "guard-step" }).pipe(
          Effect.map((value) => Option.getOrElse(value, () => "none")),
        ),
    );
    const sender = workflow(
      "guardStepSender",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        Effect.gen(function* () {
          yield* step(
            "send",
            { returns: Schema.Void },
            signal({ workflow: "guardStepTarget", channel: "guard-step" }, "cross").pipe(
              Effect.asVoid,
            ),
          );
          return "sent";
        }),
    );
    yield* runWorkflows(
      [target, sender],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const waiting = yield* workflows.start(
          "guardStepTarget",
          {},
          { idempotencyKey: "guard-step-target", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          waiting.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        const refused = yield* workflows.start(
          "guardStepSender",
          {},
          { idempotencyKey: "guard-step-sender", subject: subjectOn("p2") },
        );
        const paused = yield* workflows.waitFor(refused.runId, pausedOrCompleted);
        assert.equal(paused.status, "paused");
        assert.include(
          paused.detail ?? "",
          "A workflow channel cannot span more than one project.",
        );
        assert.equal((yield* workflows.get(waiting.runId)).run.status, "waiting");
      }),
    );
  }),
);

it.effect("a project-free signalAll cannot wake a conflicted channel", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    const target = workflow(
      "guardAllConflictTarget",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        wait("go", { returns: Schema.String, channel: "guard-all-conflict" }).pipe(
          Effect.map((value) => Option.getOrElse(value, () => "none")),
        ),
    );
    const sender = workflow(
      "guardAllConflictSender",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        Effect.gen(function* () {
          yield* step(
            "all",
            { returns: Schema.Void },
            signalAll(
              { workflow: "guardAllConflictTarget", channel: "guard-all-conflict" },
              "all",
            ).pipe(Effect.asVoid),
          );
          return "sent";
        }),
    );
    yield* runWorkflows(
      [target, sender],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const sql = yield* SqlClient.SqlClient;
        const waiting = yield* workflows.start(
          "guardAllConflictTarget",
          {},
          { idempotencyKey: "guard-all-conflict-target", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          waiting.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        yield* sql`
          UPDATE workflow_channels SET project_id = NULL, conflict_json = '["p1","p2"]'
          WHERE workflow = 'guardAllConflictTarget' AND channel = 'guard-all-conflict'
        `;
        const refused = yield* workflows.start(
          "guardAllConflictSender",
          {},
          { idempotencyKey: "guard-all-conflict-sender" },
        );
        const paused = yield* workflows.waitFor(refused.runId, pausedOrCompleted);
        assert.equal(paused.status, "paused");
        assert.include(paused.detail ?? "", "already spans projects p1, p2");
        assert.equal((yield* workflows.get(waiting.runId)).run.status, "waiting");
        assert.deepEqual(yield* mailRows, []);
      }),
    );
  }),
);

it.effect("signalAll refuses before waking a wait outside its channel's project", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    const target = workflow(
      "guardAllWaitTarget",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        wait("go", { returns: Schema.String, channel: "guard-all-wait" }).pipe(
          Effect.map((value) => Option.getOrElse(value, () => "none")),
        ),
    );
    const sender = workflow(
      "guardAllWaitSender",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        Effect.gen(function* () {
          yield* step(
            "all",
            { returns: Schema.Void },
            signalAll({ workflow: "guardAllWaitTarget", channel: "guard-all-wait" }, "all").pipe(
              Effect.asVoid,
            ),
          );
          return "sent";
        }),
    );
    yield* runWorkflows(
      [target, sender],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const sql = yield* SqlClient.SqlClient;
        const waiting = yield* workflows.start(
          "guardAllWaitTarget",
          {},
          { idempotencyKey: "guard-all-wait-target", subject: subjectOn("p2") },
        );
        yield* workflows.waitFor(
          waiting.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        yield* sql`
          UPDATE workflow_channels SET project_id = 'p1'
          WHERE workflow = 'guardAllWaitTarget' AND channel = 'guard-all-wait'
        `;
        const refused = yield* workflows.start(
          "guardAllWaitSender",
          {},
          { idempotencyKey: "guard-all-wait-sender", subject: subjectOn("p1") },
        );
        const paused = yield* workflows.waitFor(refused.runId, pausedOrCompleted);
        assert.equal(paused.status, "paused");
        assert.include(paused.detail ?? "", "so a run for project p2 cannot wait on it");
        assert.equal((yield* workflows.get(waiting.runId)).run.status, "waiting");
        assert.deepEqual(yield* mailRows, []);
      }),
    );
  }),
);

it.effect(
  "a channel signal cannot deliver to a wait whose run is outside the channel's project",
  () =>
    Effect.gen(function* () {
      const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
      yield* runWorkflows(
        [channelGate],
        grants,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const run = yield* workflows.start(
            "channelGate",
            {},
            { idempotencyKey: "guard-wait-none" },
          );
          yield* workflows.waitFor(
            run.runId,
            (running) => running.status === "waiting" && running.detail === "go",
          );
          const refused = yield* workflows
            .signal({ workflow: "channelGate", channel: "shared" }, "bea-value", {
              id: "guard-deliver-other",
              caller: { kind: "member", memberId: "member:bea" },
            })
            .pipe(Effect.flip);
          assert.equal(refused._tag, "WorkflowInputError");
          assert.include(refused.message, "and this run has no project");
          assert.equal((yield* workflows.get(run.runId)).run.status, "waiting");
          assert.deepEqual(yield* mailRows, []);
        }),
      );
    }),
);

it.effect("an owner signal on an empty conflicted channel is refused and cannot release it", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    yield* runWorkflows(
      [channelGate],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO workflow_channels (workflow, channel, project_id, conflict_json, created_at)
          VALUES (
            'channelGate', 'shared', NULL, '["p1","p2"]', '2026-01-01T00:00:00.000Z'
          )
        `;
        const refused = yield* workflows
          .signal({ workflow: "channelGate", channel: "shared" }, "owner", {
            id: "owner-empty-conflict",
            caller: { kind: "owner" },
          })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "WorkflowInputError");
        assert.include(refused.message, "once its open waits are closed");
        const rows = yield* sql<{
          readonly project_id: string | null;
          readonly conflict_json: string | null;
        }>`
          SELECT project_id, conflict_json FROM workflow_channels
          WHERE workflow = 'channelGate' AND channel = 'shared'
        `;
        assert.deepStrictEqual(rows, [{ project_id: null, conflict_json: '["p1","p2"]' }]);
        assert.deepEqual(yield* mailRows, []);
      }),
    );
  }),
);

it.effect("a channel signal that meets a conflict before buffering refuses to keep mail", () =>
  Effect.gen(function* () {
    const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
    let reads = 0;
    const store = makeStore((inner) => ({
      channelBinding: (workflow, channel) => {
        reads += 1;
        return reads === 2
          ? Effect.succeed({
              kind: "conflicted" as const,
              projectIds: [ProjectId.make("p1"), ProjectId.make("p2")],
            })
          : inner.channelBinding(workflow, channel);
      },
    }));
    yield* runWorkflows(
      [channelGate],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const refused = yield* workflows
          .signal({ workflow: "channelGate", channel: "shared" }, "buffered", {
            id: "buffer-race",
            caller: { kind: "owner" },
          })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "WorkflowInputError");
        assert.include(refused.message, "cannot keep signals until it is released");
        assert.deepEqual(yield* mailRows, []);
      }),
      { store },
    );
  }),
);

it.effect("a member who edits two projects cannot signal an empty conflicted channel", () =>
  Effect.gen(function* () {
    const grants = makeGrants({
      "member:bea": [
        ["p1", "editor"],
        ["p2", "editor"],
      ],
    });
    let innerStore: WorkflowStore.WorkflowStore["Service"] | undefined;
    const store = makeStore((inner) => {
      innerStore = inner;
      return {};
    });
    yield* runWorkflows(
      [channelGate],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
            INSERT INTO workflow_channels (workflow, channel, project_id, conflict_json, created_at)
            VALUES (
              'channelGate', 'shared', NULL, '["p1","p2"]', '2026-01-01T00:00:00.000Z'
            )
          `;
        const refused = yield* workflows
          .signal({ workflow: "channelGate", channel: "shared" }, "bea-value", {
            id: "r5-member-two-projects",
            caller: { kind: "member", memberId: "member:bea" },
          })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "WorkflowInputError");
        assert.include(refused.message, "already spans projects p1, p2");
        assert.deepStrictEqual(yield* innerStore!.channelConflicts, [
          {
            workflow: "channelGate",
            channel: "shared",
            projectIds: [ProjectId.make("p1"), ProjectId.make("p2")],
          },
        ]);
        assert.deepEqual(yield* mailRows, []);
      }),
      { store },
    );
  }),
);

it.effect(
  "a project-free step signal is refused by an empty conflicted channel without crashing",
  () =>
    Effect.gen(function* () {
      const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
      const target = workflow(
        "r6Target",
        { version: 1, payload: Schema.Struct({}), returns: Schema.String },
        () =>
          wait("go", { returns: Schema.String, channel: "r6-shared" }).pipe(
            Effect.map((value) => Option.getOrElse(value, () => "none")),
          ),
      );
      const sender = workflow(
        "r6Sender",
        { version: 1, payload: Schema.Struct({}), returns: Schema.String },
        () =>
          Effect.gen(function* () {
            yield* step(
              "send",
              { returns: Schema.Void },
              signal({ workflow: "r6Target", channel: "r6-shared" }, "projectless").pipe(
                Effect.asVoid,
              ),
            );
            return "sent";
          }),
      );
      let innerStore: WorkflowStore.WorkflowStore["Service"] | undefined;
      const store = makeStore((inner) => {
        innerStore = inner;
        return {};
      });
      yield* runWorkflows(
        [target, sender],
        grants,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            INSERT INTO workflow_channels (workflow, channel, project_id, conflict_json, created_at)
            VALUES (
              'r6Target', 'r6-shared', NULL, '["p1","p2"]', '2026-01-01T00:00:00.000Z'
            )
          `;
          const run = yield* workflows.start(
            "r6Sender",
            {},
            { idempotencyKey: "r6-project-free-step" },
          );
          const paused = yield* workflows.waitFor(run.runId, pausedOrCompleted);
          assert.equal(paused.status, "paused");
          assert.include(paused.detail ?? "", "already spans projects p1, p2");
          assert.deepStrictEqual(yield* innerStore!.channelConflicts, [
            {
              workflow: "r6Target",
              channel: "r6-shared",
              projectIds: [ProjectId.make("p1"), ProjectId.make("p2")],
            },
          ]);
          assert.deepEqual(yield* mailRows, []);
        }),
        { store },
      );
    }),
);

it.effect("a channel signal skips an older wait with no project and wakes the project's wait", () =>
  Effect.gen(function* () {
    const grants = makeGrants({});
    yield* runWorkflows(
      [channelGate],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const free = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "mixed-free-wait" },
        );
        yield* workflows.waitFor(
          free.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        const p1 = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "mixed-p1-wait", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          p1.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        assert.equal(
          yield* workflows.signal({ workflow: "channelGate", channel: "shared" }, "for-p1", {
            id: "mixed-owner-signal",
            caller: { kind: "owner" },
          }),
          "delivered",
        );
        assert.equal((yield* workflows.waitFor(p1.runId, status("completed"))).result, "for-p1");
        assert.equal((yield* workflows.get(free.runId)).run.status, "waiting");
        assert.equal(
          yield* workflows.signal({ runId: free.runId, wait: "go" }, "for-free", {
            id: "mixed-free-signal",
            caller: { kind: "owner" },
          }),
          "delivered",
        );
        assert.equal(
          (yield* workflows.waitFor(free.runId, status("completed"))).result,
          "for-free",
        );
      }),
    );
  }),
);

it.effect("a refused step channel signal leaves an unbound channel unbound", () =>
  Effect.gen(function* () {
    const target = workflow(
      "failedBindTarget",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        wait("go", { returns: Schema.String, channel: "failed-bind" }).pipe(
          Effect.map((value) => Option.getOrElse(value, () => "none")),
        ),
    );
    const sender = workflow(
      "failedBindSender",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        Effect.gen(function* () {
          yield* step(
            "send",
            { returns: Schema.Void },
            signal({ workflow: "failedBindTarget", channel: "failed-bind" }, "from-step").pipe(
              Effect.asVoid,
            ),
          );
          return "sent";
        }),
    );
    const grants = makeGrants({});
    yield* runWorkflows(
      [target, sender],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const sql = yield* SqlClient.SqlClient;
        const free = yield* workflows.start(
          "failedBindTarget",
          {},
          { idempotencyKey: "failed-bind-free" },
        );
        yield* workflows.waitFor(
          free.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        const denied = yield* workflows.start(
          "failedBindSender",
          {},
          { idempotencyKey: "failed-bind-sender", subject: subjectOn("p1") },
        );
        const paused = yield* workflows.waitFor(denied.runId, pausedOrCompleted);
        assert.equal(paused.status, "paused");
        assert.include(paused.detail ?? "", "and this run has no project");
        const channels = yield* sql<{
          readonly project_id: string | null;
          readonly conflict_json: string | null;
        }>`
          SELECT project_id, conflict_json FROM workflow_channels
          WHERE workflow = 'failedBindTarget' AND channel = 'failed-bind'
        `;
        assert.deepEqual(channels, []);
        assert.deepEqual(yield* mailRows, []);
        assert.equal(
          yield* workflows.signal({ workflow: "failedBindTarget", channel: "failed-bind" }, "ok", {
            id: "failed-bind-owner",
            caller: { kind: "owner" },
          }),
          "delivered",
        );
        assert.equal((yield* workflows.waitFor(free.runId, status("completed"))).result, "ok");
      }),
    );
  }),
);

it.effect(
  "signalAll refuses an unbound channel's project-free wait before claiming or waking",
  () =>
    Effect.gen(function* () {
      const sender = workflow(
        "unboundAllSender",
        { version: 1, payload: Schema.Struct({}), returns: Schema.String },
        () =>
          Effect.gen(function* () {
            yield* step(
              "all",
              { returns: Schema.Void },
              signalAll({ workflow: "channelGate", channel: "shared" }, "all").pipe(Effect.asVoid),
            );
            return "sent";
          }),
      );
      const grants = makeGrants({});
      yield* runWorkflows(
        [channelGate, sender],
        grants,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const sql = yield* SqlClient.SqlClient;
          const free = yield* workflows.start(
            "channelGate",
            {},
            { idempotencyKey: "unbound-all-free" },
          );
          yield* workflows.waitFor(
            free.runId,
            (running) => running.status === "waiting" && running.detail === "go",
          );
          const denied = yield* workflows.start(
            "unboundAllSender",
            {},
            { idempotencyKey: "unbound-all-sender", subject: subjectOn("p1") },
          );
          const paused = yield* workflows.waitFor(denied.runId, pausedOrCompleted);
          assert.equal(paused.status, "paused");
          assert.include(paused.detail ?? "", "and this run has no project");
          const channels = yield* sql<{
            readonly project_id: string | null;
            readonly conflict_json: string | null;
          }>`
          SELECT project_id, conflict_json FROM workflow_channels
          WHERE workflow = 'channelGate' AND channel = 'shared'
        `;
          assert.deepEqual(channels, []);
          assert.equal((yield* workflows.get(free.runId)).run.status, "waiting");
          assert.deepEqual(yield* mailRows, []);
          assert.equal(
            yield* workflows.signal({ workflow: "channelGate", channel: "shared" }, "ok", {
              id: "unbound-all-owner",
              caller: { kind: "owner" },
            }),
            "delivered",
          );
          assert.equal((yield* workflows.waitFor(free.runId, status("completed"))).result, "ok");
        }),
      );
    }),
);

it.effect("signalAll validates every target wait before waking any of them", () =>
  Effect.gen(function* () {
    const sender = workflow(
      "mixedAllSender",
      { version: 1, payload: Schema.Struct({}), returns: Schema.String },
      () =>
        Effect.gen(function* () {
          yield* step(
            "all",
            { returns: Schema.Void },
            signalAll({ workflow: "channelGate", channel: "shared" }, "all").pipe(Effect.asVoid),
          );
          return "sent";
        }),
    );
    const grants = makeGrants({});
    yield* runWorkflows(
      [channelGate, sender],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const sql = yield* SqlClient.SqlClient;
        const p1 = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "mixed-all-p1", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          p1.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        const free = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "mixed-all-free" },
        );
        const pausedFree = yield* workflows.waitFor(free.runId, pausedOrCompleted);
        assert.equal(pausedFree.status, "paused");
        yield* sql`
          INSERT INTO workflow_waits (
            run_id, name, workflow, token, key, schema_json, request_json, watch_json, deadline,
            opened_at
          )
          SELECT ${free.runId}, 'go', 'channelGate', 'mixed-free-token', 'shared', schema_json,
            NULL, NULL, NULL, '9999-12-31T23:59:58.000Z'
          FROM workflow_waits WHERE run_id = ${p1.runId} AND name = 'go'
        `;
        const denied = yield* workflows.start(
          "mixedAllSender",
          {},
          { idempotencyKey: "mixed-all-sender", subject: subjectOn("p1") },
        );
        const paused = yield* workflows.waitFor(denied.runId, pausedOrCompleted);
        assert.equal(paused.status, "paused");
        assert.include(paused.detail ?? "", "and this run has no project");
        const [held] = yield* sql<{ readonly signalled_at: string | null }>`
          SELECT signalled_at FROM workflow_waits
          WHERE run_id = ${p1.runId} AND name = 'go'
        `;
        assert.isNull(held!.signalled_at);
        assert.equal((yield* workflows.get(p1.runId)).run.status, "waiting");
        assert.deepEqual(yield* mailRows, []);
      }),
    );
  }),
);

it.effect("a late channel delivery checks the binding before waking a newly opened wait", () =>
  Effect.gen(function* () {
    const put = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let blockMailNext = false;
    const store = makeStore((inner) => ({
      mailPut: (mail) =>
        inner
          .mailPut(mail)
          .pipe(
            Effect.tap(() =>
              mail.signalId === "late-bind-race"
                ? Deferred.succeed(put, undefined).pipe(Effect.andThen(Deferred.await(release)))
                : Effect.void,
            ),
          ),
      mailNext: (addresses, passed) =>
        blockMailNext ? Effect.succeed(undefined) : inner.mailNext(addresses, passed),
    }));
    const grants = makeGrants({});
    yield* runWorkflows(
      [channelGate],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const signalFiber = yield* Effect.forkChild(
          workflows.signal({ workflow: "channelGate", channel: "shared" }, "late-value", {
            id: "late-bind-race",
            caller: { kind: "owner" },
          }),
        );
        yield* Deferred.await(put);
        blockMailNext = true;
        const free = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "late-bind-free" },
        );
        yield* workflows.waitFor(
          free.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        const p1 = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "late-bind-p1", subject: subjectOn("p1") },
        );
        yield* workflows.waitFor(
          p1.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        blockMailNext = false;
        yield* Deferred.succeed(release, undefined);
        assert.equal(yield* Fiber.join(signalFiber), "delivered");
        assert.equal(
          (yield* workflows.waitFor(p1.runId, status("completed"))).result,
          "late-value",
        );
        assert.equal((yield* workflows.get(free.runId)).run.status, "waiting");
        assert.deepEqual(yield* mailRows, []);
      }),
      { store },
    );
  }),
);

it.effect("a late channel delivery removes its mail when the channel became conflicted", () =>
  Effect.gen(function* () {
    const put = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let blockMailNext = false;
    const store = makeStore((inner) => ({
      mailPut: (mail) =>
        inner
          .mailPut(mail)
          .pipe(
            Effect.tap(() =>
              mail.signalId === "late-conflict-race"
                ? Deferred.succeed(put, undefined).pipe(Effect.andThen(Deferred.await(release)))
                : Effect.void,
            ),
          ),
      mailNext: (addresses, passed) =>
        blockMailNext ? Effect.succeed(undefined) : inner.mailNext(addresses, passed),
    }));
    const grants = makeGrants({});
    yield* runWorkflows(
      [channelGate],
      grants,
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const sql = yield* SqlClient.SqlClient;
        const signalFiber = yield* Effect.forkChild(
          workflows.signal({ workflow: "channelGate", channel: "shared" }, "late-value", {
            id: "late-conflict-race",
            caller: { kind: "owner" },
          }),
        );
        yield* Deferred.await(put);
        blockMailNext = true;
        const free = yield* workflows.start(
          "channelGate",
          {},
          { idempotencyKey: "late-conflict-free" },
        );
        yield* workflows.waitFor(
          free.runId,
          (running) => running.status === "waiting" && running.detail === "go",
        );
        yield* sql`
          INSERT INTO workflow_channels (workflow, channel, project_id, conflict_json, created_at)
          VALUES (
            'channelGate', 'shared', NULL, '["p1","p2"]', '2026-01-01T00:00:00.000Z'
          )
        `;
        blockMailNext = false;
        yield* Deferred.succeed(release, undefined);
        const refused = yield* Effect.flip(Fiber.join(signalFiber));
        assert.equal(refused._tag, "WorkflowInputError");
        assert.include(refused.message, "cannot keep signals until it is released");
        assert.equal((yield* workflows.get(free.runId)).run.status, "waiting");
        assert.deepEqual(yield* mailRows, []);
      }),
      { store },
    );
  }),
);

it.effect(
  "a member signal is refused when another project's wait binds the channel before delivery",
  () =>
    Effect.gen(function* () {
      const grants = makeGrants({ "member:bea": [["p1", "editor"]] });
      const looked = yield* Deferred.make<void>();
      const opened = yield* Deferred.make<void>();
      let firstWait = true;
      const store = makeStore((inner) => ({
        waitAt: (address) => {
          if (!firstWait || "runId" in address) return inner.waitAt(address);
          firstWait = false;
          return Deferred.succeed(looked, undefined).pipe(
            Effect.andThen(Deferred.await(opened)),
            Effect.andThen(inner.waitAt(address)),
          );
        },
      }));
      yield* runWorkflows(
        [channelGate],
        grants,
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const signalFiber = yield* Effect.forkChild(
            workflows.signal({ workflow: "channelGate", channel: "shared" }, "bea-value", {
              id: "direct-sender-check",
              caller: { kind: "member", memberId: "member:bea" },
            }),
          );
          yield* Deferred.await(looked);
          const p2Run = yield* workflows.start(
            "channelGate",
            {},
            { idempotencyKey: "direct-sender-check-p2", subject: subjectOn("p2") },
          );
          yield* workflows.waitFor(
            p2Run.runId,
            (running) => running.status === "waiting" && running.detail === "go",
          );
          yield* Deferred.succeed(opened, undefined);
          const refused = yield* Effect.flip(Fiber.join(signalFiber));
          assert.equal(refused._tag, "WorkflowInputError");
          assert.equal((yield* workflows.get(p2Run.runId)).run.status, "waiting");
          assert.deepEqual(yield* mailRows, []);
        }),
        { store },
      );
    }),
);
