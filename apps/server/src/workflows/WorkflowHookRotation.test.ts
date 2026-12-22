import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { AuthOrchestrationReadScope, ProjectId, type WorkflowHook } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Latch from "effect/Latch";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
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
import WorkflowChannelProjectsMigration from "../persistence/Migrations/140_WorkflowChannelProjects.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ProjectMemberGrants from "../auth/ProjectMemberGrants.ts";
import * as ProjectMembers from "../auth/ProjectMembers.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import * as WorkflowHookTokens from "./WorkflowHookTokens.ts";
import * as Workflows from "./Workflows.ts";
import { WebhookRequest, webhook } from "./triggers.ts";
import { workflow, type WorkflowDefinition } from "./workflow.ts";

const inbound = workflow(
  "inbound",
  {
    version: 1,
    payload: WebhookRequest,
    returns: Schema.String,
    triggers: [webhook("push"), webhook("ping")],
  },
  (request) => Effect.succeed(request.body),
);

const retired = workflow(
  "retired",
  {
    version: 1,
    payload: WebhookRequest,
    returns: Schema.String,
    triggers: [webhook("old")],
  },
  (request) => Effect.succeed(request.body),
);

const allDefinitions = [inbound, retired];

const parseHookPath = (path: string) => {
  const parts = path.split("/");
  return {
    hookId: decodeURIComponent(parts.at(-2) ?? ""),
    token: decodeURIComponent(parts.at(-1) ?? ""),
  };
};

const findHook = (hooks: ReadonlyArray<WorkflowHook>, workflowName: string, hookName: string) => {
  const hook = hooks.find(
    (candidate) => candidate.workflow === workflowName && candidate.name === hookName,
  );
  assert.isDefined(hook, `missing hook ${workflowName}/${hookName}`);
  return hook!;
};

const request = (delivery: string, body: string) => ({
  method: "POST",
  headers: { "x-delivery": delivery },
  query: "",
  body,
});

const status = (wanted: "completed" | "failed" | "skipped") => (run: { readonly status: string }) =>
  run.status === wanted;

const engineLayer = (definitions: ReadonlyArray<WorkflowDefinition>, sql: SqlClient.SqlClient) =>
  WorkflowEngine.layer(definitions).pipe(
    Layer.provide(Layer.mock(WorkflowAgents)({})),
    Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
    Layer.provide(NodeCrypto.layer),
  );

const withDatabase = <A, E, R>(
  dbPath: string,
  use: (sql: SqlClient.SqlClient) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* use(sql);
    }).pipe(Effect.provide(SqlitePersistence.layerFromPath(dbPath))),
  );

const prepareWorkflowDatabase = (dbPath: string) =>
  Effect.scoped(
    Effect.gen(function* () {}).pipe(
      Effect.andThen(WorkflowsMigration),
      Effect.andThen(WorkflowSkippedRunsMigration),
      Effect.andThen(WorkflowRunTagsMigration),
      Effect.andThen(WorkflowMailSenderMigration),
      Effect.andThen(WorkflowPoolsMigration),
      Effect.andThen(WorkflowRunSubjectMigration),
      Effect.andThen(WorkflowOpenedRunReceiptsMigration),
      Effect.andThen(WorkflowRunTagIndexMigration),
      Effect.andThen(WorkflowRunResultPreviewsMigration),
      Effect.andThen(WorkflowAnswerReceiptsMigration),
      Effect.andThen(WorkflowRunProvenanceMigration),
      Effect.andThen(WorkflowChannelProjectsMigration),
      Effect.asVoid,
      Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
    ),
  );

const withWorkflowDatabase = <A, E, R>(
  dbPath: string,
  use: (sql: SqlClient.SqlClient) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* use(sql);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath }))),
  );

const withTempDatabasePath = <A, E, R>(use: (dbPath: string) => Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-hook-rotation-" });
      return yield* use(path.join(directory, "state.sqlite"));
    }),
  );

const withClock = <A, E, R>(clock: Latch.Latch, effect: Effect.Effect<A, E, R>) =>
  Effect.raceFirst(
    effect,
    Effect.forever(Effect.andThen(clock.await, TestClock.adjust("1 second"))),
  );

/**
 * Boots one workflow engine over the database file. `boot` takes a preset so a test can make it
 * the first server, a restarted one, or one of two live engines.
 */
const withEngine = <A, E, R>(
  sql: SqlClient.SqlClient,
  clock: Latch.Latch,
  definitions: ReadonlyArray<WorkflowDefinition>,
  use: Effect.Effect<A, E, Workflows.Workflows | R>,
) => withClock(clock, Effect.scoped(Effect.provide(use, engineLayer(definitions, sql))));

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "Workflow hook token rotation",
  (it) => {
    it.effect(
      "rotating a hook invalidates its old path before runs, idempotency and rate limits, and a valid path starts an owner-sealed run",
      () =>
        Effect.gen(function* () {
          const clock = yield* Latch.make(true);
          const result = yield* withTempDatabasePath((dbPath) =>
            Effect.gen(function* () {
              yield* prepareWorkflowDatabase(dbPath);
              return yield* withWorkflowDatabase(dbPath, (sql) =>
                Effect.gen(function* () {
                  const started = yield* withEngine(
                    sql,
                    clock,
                    allDefinitions,
                    Effect.gen(function* () {
                      const workflows = yield* Workflows.Workflows;
                      const before = yield* workflows.hooks;
                      const push = findHook(before, "inbound", "push");
                      const ping = findHook(before, "inbound", "ping");
                      const { hookId, token } = parseHookPath(push.path);
                      const unknown = yield* workflows
                        .rotateHook("inbound", "nope")
                        .pipe(Effect.flip);
                      assert.equal(unknown._tag, "WorkflowHookNotFoundError");
                      assert.deepStrictEqual(yield* workflows.hooks, before);

                      const rotated = yield* workflows.rotateHook("inbound", "push");
                      assert.notEqual(rotated.path, push.path);
                      const afterRotation = yield* workflows.hooks;
                      assert.equal(findHook(afterRotation, "inbound", "ping").path, ping.path);
                      assert.equal(findHook(afterRotation, "inbound", "push").path, rotated.path);
                      yield* clock.close;
                      const delivered = yield* Effect.gen(function* () {
                        for (let attempt = 0; attempt < 61; attempt++) {
                          const stale = yield* workflows.deliver({
                            hookId,
                            token,
                            request: request("d1", "stale"),
                          });
                          assert.isTrue(Option.isNone(stale));
                        }
                        assert.lengthOf(yield* workflows.list(), 0);

                        const freshToken = parseHookPath(rotated.path).token;
                        return Option.getOrThrow(
                          yield* workflows.deliver({
                            hookId,
                            token: freshToken,
                            request: request("d1", "fresh"),
                          }),
                        );
                      }).pipe(Effect.ensuring(clock.open));
                      const done = yield* workflows.waitFor(delivered.runId, status("completed"));
                      assert.equal(done.result, "fresh");
                      assert.lengthOf(yield* workflows.list(), 1);
                      return { runId: delivered.runId, rotatedPath: rotated.path };
                    }),
                  );
                  const rows = yield* sql<{
                    readonly requested_by_member_id: string | null;
                    readonly owner_sealed: number;
                  }>`SELECT requested_by_member_id, owner_sealed FROM workflow_runs WHERE run_id = ${started.runId}`;
                  assert.deepStrictEqual(rows[0], {
                    requested_by_member_id: null,
                    owner_sealed: 1,
                  });
                  return started;
                }),
              );
            }),
          );
          assert.include(result.rotatedPath, "/api/hooks/");
        }),
    );

    it.effect(
      "a rotated hook keeps its new path across restarts, and two live engines read the same persisted token",
      () =>
        Effect.gen(function* () {
          const clock = yield* Latch.make(true);
          yield* withTempDatabasePath((dbPath) =>
            Effect.gen(function* () {
              yield* prepareWorkflowDatabase(dbPath);
              yield* withWorkflowDatabase(dbPath, (sql) =>
                Effect.gen(function* () {
                  const first = yield* withEngine(
                    sql,
                    clock,
                    allDefinitions,
                    Effect.gen(function* () {
                      const workflows = yield* Workflows.Workflows;
                      const push = findHook(yield* workflows.hooks, "inbound", "push");
                      const rotated = yield* workflows.rotateHook("inbound", "push");
                      return { oldPath: push.path, newPath: rotated.path };
                    }),
                  );
                  const second = yield* withEngine(
                    sql,
                    clock,
                    allDefinitions,
                    Effect.gen(function* () {
                      const workflows = yield* Workflows.Workflows;
                      const push = findHook(yield* workflows.hooks, "inbound", "push");
                      assert.equal(push.path, first.newPath);
                      const old = parseHookPath(first.oldPath);
                      const current = parseHookPath(push.path);
                      assert.isTrue(
                        Option.isNone(
                          yield* workflows.deliver({
                            hookId: old.hookId,
                            token: old.token,
                            request: request("restart-old", "old"),
                          }),
                        ),
                      );
                      const delivered = Option.getOrThrow(
                        yield* workflows.deliver({
                          hookId: current.hookId,
                          token: current.token,
                          request: request("restart-new", "new"),
                        }),
                      );
                      const done = yield* workflows.waitFor(delivered.runId, status("completed"));
                      assert.equal(done.result, "new");
                      return { runId: delivered.runId };
                    }),
                  );
                  assert.isTrue(second.runId.length > 0);

                  const concurrent = yield* withClock(
                    clock,
                    Effect.scoped(
                      Effect.gen(function* () {
                        const scope = yield* Effect.scope;
                        const ctxA = yield* Layer.buildWithScope(
                          engineLayer(allDefinitions, sql),
                          scope,
                        );
                        const ctxB = yield* Layer.buildWithScope(
                          engineLayer(allDefinitions, sql),
                          scope,
                        );
                        const a = Context.get(ctxA, Workflows.Workflows);
                        const b = Context.get(ctxB, Workflows.Workflows);
                        const pathBefore = findHook(yield* a.hooks, "inbound", "push").path;
                        const rotated = yield* a.rotateHook("inbound", "push");
                        assert.equal(
                          findHook(yield* b.hooks, "inbound", "push").path,
                          rotated.path,
                        );
                        const old = parseHookPath(pathBefore);
                        const current = parseHookPath(rotated.path);
                        assert.isTrue(
                          Option.isNone(
                            yield* b.deliver({
                              hookId: old.hookId,
                              token: old.token,
                              request: request("engine-b-old", "old"),
                            }),
                          ),
                        );
                        const fromA = Option.getOrThrow(
                          yield* a.deliver({
                            hookId: current.hookId,
                            token: current.token,
                            request: request("engine-a", "a"),
                          }),
                        );
                        const fromB = Option.getOrThrow(
                          yield* b.deliver({
                            hookId: current.hookId,
                            token: current.token,
                            request: request("engine-b", "b"),
                          }),
                        );
                        return { fromA: fromA.runId, fromB: fromB.runId };
                      }),
                    ),
                  );
                  assert.notEqual(concurrent.fromA, concurrent.fromB);
                }),
              );
            }),
          );
        }),
    );

    it.effect(
      "a removed definition's persisted hook path no longer delivers, and its rotation is refused",
      () =>
        Effect.gen(function* () {
          const clock = yield* Latch.make(true);
          yield* withTempDatabasePath((dbPath) =>
            Effect.gen(function* () {
              yield* prepareWorkflowDatabase(dbPath);
              yield* withWorkflowDatabase(dbPath, (sql) =>
                Effect.gen(function* () {
                  const retiredHook = yield* withEngine(
                    sql,
                    clock,
                    allDefinitions,
                    Effect.gen(function* () {
                      const workflows = yield* Workflows.Workflows;
                      const hook = findHook(yield* workflows.hooks, "retired", "old");
                      return parseHookPath(hook.path);
                    }),
                  );
                  yield* withEngine(
                    sql,
                    clock,
                    [inbound],
                    Effect.gen(function* () {
                      const workflows = yield* Workflows.Workflows;
                      assert.isTrue(
                        Option.isNone(
                          yield* workflows.deliver({
                            hookId: retiredHook.hookId,
                            token: retiredHook.token,
                            request: request("removed", "body"),
                          }),
                        ),
                      );
                      assert.lengthOf(yield* workflows.list(), 0);
                      const refused = yield* workflows
                        .rotateHook("retired", "old")
                        .pipe(Effect.flip);
                      assert.equal(refused._tag, "WorkflowHookNotFoundError");
                    }),
                  );
                }),
              );
            }),
          );
        }),
    );

    it.effect(
      "grant changes rotate every persisted hook token before revocation, fail closed if rotation fails, and leave additions and upgrades unchanged",
      () =>
        Effect.gen(function* () {
          const projectA = ProjectId.make("project:hooks");
          const projectB = ProjectId.make("project:hooks-b");
          const device = { deviceType: "mobile" as const, os: "iOS", browser: "Safari" };
          const bearer = (token: string) =>
            ({
              cookies: {},
              headers: { authorization: `Bearer ${token}` },
            }) as unknown as Parameters<
              EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]
            >[0];
          const layerAdmin = (sql: SqlClient.SqlClient) =>
            Layer.mergeAll(ProjectMembers.layerAdmin, WorkflowHookTokens.layer).pipe(
              Layer.provideMerge(ProjectMemberGrants.layerGrants),
              Layer.provideMerge(EnvironmentAuth.layer),
              Layer.provide(
                Layer.mock(Orchestrator.OrchestratorV2)({
                  cancelRevokedMemberRuns: () => Effect.void,
                }),
              ),
              Layer.provide(
                Layer.mock(ProjectStore.ProjectStoreV2)({
                  listShells: (options) =>
                    Effect.succeed(
                      (options?.projectIds ?? [])
                        .filter((projectId) => projectId === projectA || projectId === projectB)
                        .map((id) => ({ id }) as never),
                    ),
                }),
              ),
              Layer.provide(ManagedPolicy.layerTest()),
              Layer.provide(ServerSecretStore.layer),
              Layer.provide(ServerEnvironment.layerIdentity),
              Layer.provide(
                ServerConfig.layerTest(process.cwd(), { prefix: "t3-hook-rotation-admin-" }),
              ),
              Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
            );

          yield* withTempDatabasePath((dbPath) =>
            withDatabase(dbPath, (sql) =>
              Effect.scoped(
                Effect.gen(function* () {
                  const admin = yield* ProjectMembers.ProjectMembersAdmin;
                  const auth = yield* EnvironmentAuth.EnvironmentAuth;
                  const hookTokens = yield* WorkflowHookTokens.WorkflowHookTokens;
                  const hookIds = [
                    Workflows.hookId("inbound", "push"),
                    Workflows.hookId("inbound", "ping"),
                    Workflows.hookId("retired", "old"),
                    "never.loaded.hook",
                  ];
                  for (const hookId of hookIds) yield* hookTokens.ensure(hookId);

                  const readTokens = Effect.forEach(hookIds, (hookId) =>
                    hookTokens
                      .current(hookId)
                      .pipe(Effect.map((token) => [hookId, token] as const)),
                  );
                  const before = yield* readTokens;
                  const expectRotatedFrom = (previous: typeof before, after: typeof before) => {
                    const previousMap = new Map(
                      previous.map(([id, token]) => [id, Option.getOrThrow(token)] as const),
                    );
                    const values = new Set<string>();
                    for (const [id, token] of after) {
                      const value = Option.getOrThrow(token);
                      assert.notEqual(value, previousMap.get(id));
                      values.add(value);
                    }
                    assert.equal(values.size, hookIds.length);
                  };
                  const expectRotated = (after: typeof before) => expectRotatedFrom(before, after);

                  const ana = yield* admin.upsert({
                    name: "Ana",
                    grants: [{ projectId: projectA, role: "editor" }],
                  });
                  const anaId = ana.find((member) => member.name === "Ana")!.memberId;
                  const anaPair = yield* admin.createPairing(anaId);
                  const anaSession = yield* auth.exchangeBootstrapCredentialForAccessToken(
                    anaPair.credential,
                    [AuthOrchestrationReadScope],
                    device,
                  );
                  yield* admin.createPairing(anaId);

                  const tokensBeforeAdds = yield* readTokens;
                  const bea = yield* admin.upsert({
                    name: "Bea",
                    grants: [{ projectId: projectA, role: "viewer" }],
                  });
                  const beaId = bea.find((member) => member.name === "Bea")!.memberId;
                  const beaPair = yield* admin.createPairing(beaId);
                  const beaSession = yield* auth.exchangeBootstrapCredentialForAccessToken(
                    beaPair.credential,
                    [AuthOrchestrationReadScope],
                    device,
                  );
                  yield* admin.createPairing(beaId);
                  yield* admin.upsert({
                    memberId: beaId,
                    name: "Bea",
                    grants: [{ projectId: projectA, role: "editor" }],
                  });
                  const cara = yield* admin.upsert({ name: "Cara", grants: [] });
                  const caraId = cara.find((member) => member.name === "Cara")!.memberId;
                  yield* admin.remove(caraId);
                  assert.deepStrictEqual(yield* readTokens, tokensBeforeAdds);

                  yield* admin.upsert({
                    memberId: anaId,
                    name: "Ana",
                    grants: [{ projectId: projectA, role: "viewer" }],
                  });
                  const afterAnaDowngrade = yield* readTokens;
                  expectRotated(afterAnaDowngrade);
                  assert.equal(
                    (yield* auth.authenticateHttpRequest(bearer(anaSession.access_token))).subject,
                    `member:${anaId}`,
                  );

                  yield* sql`
                  CREATE TRIGGER fail_workflow_hook_rotation
                  BEFORE UPDATE ON workflow_hooks
                  BEGIN SELECT RAISE(ABORT, 'rotation blocked'); END
                `;
                  const failedDowngrade = yield* admin
                    .upsert({
                      memberId: beaId,
                      name: "Bea",
                      grants: [{ projectId: projectA, role: "viewer" }],
                    })
                    .pipe(Effect.flip);
                  assert.equal(failedDowngrade.reason, "failed");
                  assert.deepStrictEqual(yield* readTokens, afterAnaDowngrade);
                  assert.equal(
                    (yield* admin.list()).find((member) => member.memberId === beaId)?.grants[0]
                      ?.role,
                    "editor",
                  );
                  assert.equal(
                    (yield* auth.authenticateHttpRequest(bearer(beaSession.access_token))).subject,
                    `member:${beaId}`,
                  );

                  const failedRemove = yield* admin.remove(beaId).pipe(Effect.flip);
                  assert.equal(failedRemove.reason, "failed");
                  assert.deepStrictEqual(yield* readTokens, afterAnaDowngrade);
                  assert.isDefined(
                    (yield* admin.list()).find((member) => member.memberId === beaId),
                  );
                  assert.equal(
                    (yield* auth.authenticateHttpRequest(bearer(beaSession.access_token))).subject,
                    `member:${beaId}`,
                  );
                  const freshPairing = yield* admin.createPairing(beaId);
                  yield* auth.exchangeBootstrapCredentialForAccessToken(
                    freshPairing.credential,
                    [AuthOrchestrationReadScope],
                    device,
                  );
                  const revokedPairing = yield* admin.createPairing(beaId);

                  yield* sql`DROP TRIGGER fail_workflow_hook_rotation`;
                  const removed = yield* admin.remove(beaId);
                  assert.isUndefined(removed.find((member) => member.memberId === beaId));
                  const afterRemoval = yield* readTokens;
                  expectRotated(afterRemoval);
                  assert.match(
                    (yield* auth
                      .authenticateHttpRequest(bearer(beaSession.access_token))
                      .pipe(Effect.flip))._tag,
                    /Error$/,
                  );
                  const revoked = yield* auth
                    .exchangeBootstrapCredentialForAccessToken(
                      revokedPairing.credential,
                      [AuthOrchestrationReadScope],
                      device,
                    )
                    .pipe(Effect.flip);
                  assert.match(revoked._tag, /Error$/);
                  const unusedAfterRemoval = yield* admin.createPairing(beaId).pipe(Effect.flip);
                  assert.equal(unusedAfterRemoval.reason, "not_found");

                  const withSecondProject = yield* admin.upsert({
                    memberId: anaId,
                    name: "Ana",
                    grants: [
                      { projectId: projectA, role: "viewer" },
                      { projectId: projectB, role: "editor" },
                    ],
                  });
                  assert.deepStrictEqual(
                    withSecondProject.find((member) => member.memberId === anaId)?.grants,
                    [
                      { projectId: projectA, role: "viewer" },
                      { projectId: projectB, role: "editor" },
                    ],
                  );
                  assert.deepStrictEqual(yield* readTokens, afterRemoval);

                  const withoutSecondProject = yield* admin.upsert({
                    memberId: anaId,
                    name: "Ana",
                    grants: [{ projectId: projectA, role: "viewer" }],
                  });
                  expectRotatedFrom(afterRemoval, yield* readTokens);
                  assert.deepStrictEqual(
                    withoutSecondProject.find((member) => member.memberId === anaId)?.grants,
                    [{ projectId: projectA, role: "viewer" }],
                  );
                  assert.equal(
                    (yield* auth.authenticateHttpRequest(bearer(anaSession.access_token))).subject,
                    `member:${anaId}`,
                  );
                }).pipe(Effect.provide(layerAdmin(sql))),
              ),
            ),
          );
        }),
    );
  },
);
