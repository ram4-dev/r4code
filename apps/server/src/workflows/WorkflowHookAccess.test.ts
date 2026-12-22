import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  UNATTRIBUTABLE_MEMBER_ID,
  WS_METHODS,
  type WorkflowHook,
  WorkflowRequestError,
  WsRpcGroup,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Latch from "effect/Latch";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema, McpServer } from "effect/ai";
import * as RpcTest from "effect/rpc/RpcTest";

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
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as McpWriteProvenance from "../mcp/McpWriteProvenanceContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as WorkflowHandlers from "../mcp/toolkits/workflow/handlers.ts";
import { WorkflowToolkit } from "../mcp/toolkits/workflow/tools.ts";
import * as ProjectBotRegistry from "../bots/ProjectBotRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as ProjectMemberRpc from "../auth/ProjectMemberRpc.ts";
import { workflow } from "./workflow.ts";
import { WebhookRequest, webhook } from "./triggers.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import * as Workflows from "./Workflows.ts";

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
const definitions = [inbound];

const engineLayer = (sql: SqlClient.SqlClient) =>
  WorkflowEngine.layer(definitions).pipe(
    Layer.provide(Layer.mock(WorkflowAgents)({})),
    Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
    Layer.provide(NodeCrypto.layer),
  );

const prepareDatabase = (dbPath: string) =>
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

const withDatabase = <A, E, R>(
  dbPath: string,
  use: (sql: SqlClient.SqlClient) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* use(sql);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath }))),
  );

const withTempDatabase = <A, E, R>(use: (dbPath: string) => Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-hook-access-" });
      const dbPath = path.join(directory, "state.sqlite");
      yield* prepareDatabase(dbPath);
      return yield* use(dbPath);
    }),
  );

const withClock = <A, E, R>(clock: Latch.Latch, effect: Effect.Effect<A, E, R>) =>
  Effect.raceFirst(
    effect,
    Effect.forever(Effect.andThen(clock.await, TestClock.adjust("1 second"))),
  );

const parseHookPath = (path: string) => {
  const parts = path.split("/");
  return {
    hookId: decodeURIComponent(parts.at(-2) ?? ""),
    token: decodeURIComponent(parts.at(-1) ?? ""),
  };
};

const request = (delivery: string, body: string) => ({
  method: "POST",
  headers: { "x-delivery": delivery },
  query: "",
  body,
});

const projectId = ProjectId.make("project:hook-access");
const instanceId = ProviderInstanceId.make("codex");
const ownerThreadId = ThreadId.make("thread:owner");
const memberThreadId = ThreadId.make("thread:member");
const unattributableThreadId = ThreadId.make("thread:unattributable");
const absentThreadId = ThreadId.make("thread:absent");
const linkedThreadId = ThreadId.make("thread:linked");
const botThreadId = ThreadId.make("thread:bot");

const runId = (threadId: ThreadId) => RunId.make(`run:${threadId}`);

const shells = new Map<ThreadId, OrchestrationV2ThreadShell>(
  [
    ownerThreadId,
    memberThreadId,
    unattributableThreadId,
    absentThreadId,
    linkedThreadId,
    botThreadId,
  ].map((threadId) => {
    const base = liveThreadShell(threadId, { activeRunId: runId(threadId) });
    const shell =
      threadId === linkedThreadId
        ? {
            ...base,
            linkOrigin: {
              sessionId: "client:linked",
              label: "Linked environment",
              access: "full-access" as const,
            },
          }
        : base;
    return [threadId, shell] as const;
  }),
);

const projectionRuns = new Map<
  ThreadId,
  ReadonlyArray<{ id: RunId; requestedByMemberId?: string }>
>([
  [ownerThreadId, [{ id: runId(ownerThreadId) }]],
  [memberThreadId, [{ id: runId(memberThreadId), requestedByMemberId: "member:bea" }]],
  [
    unattributableThreadId,
    [{ id: runId(unattributableThreadId), requestedByMemberId: UNATTRIBUTABLE_MEMBER_ID }],
  ],
  [absentThreadId, []],
  [linkedThreadId, [{ id: runId(linkedThreadId) }]],
  [botThreadId, [{ id: runId(botThreadId) }]],
]);

const threadScope = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:hook-access"),
  requestNamespace: `provider:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider:${threadId}`,
    providerInstanceId: instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

const clientScope = (
  overrides: Partial<NonNullable<McpInvocationContext.McpInvocationScope["client"]>> = {},
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:hook-access"),
  requestNamespace: "client:session",
  thread: undefined,
  client: {
    sessionId: "session",
    label: "Claude Code",
    access: "full-access",
    ...overrides,
  },
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "hook-access-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "hook-access-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const threadsLayer = Layer.mock(ThreadManagement.ThreadManagementService)({
  getThreadShell: (threadId) => Effect.succeed(shells.get(threadId) ?? null),
  getProjectThreadRecords: ({ threadId }) =>
    Effect.succeed({
      runs: projectionRuns.get(threadId) ?? [],
    } as unknown as OrchestrationV2ThreadProjection),
});

const mcpServerLayer = (sql: SqlClient.SqlClient) =>
  McpHttpServer.toolkitRegistration(WorkflowToolkit, WorkflowHandlers.layer).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(
      Layer.mergeAll(
        engineLayer(sql),
        threadsLayer,
        Layer.mock(ProjectBotRegistry.ProjectBotRegistry)({
          isBotThread: (threadId) => Effect.succeed(threadId === botThreadId),
        }),
      ),
    ),
    Layer.provide(NodeCrypto.layer),
  );

const failureCode = (result: McpSchema.CallToolResult): string | undefined => {
  const part = result.content[0];
  if (result.isError !== true || part?.type !== "text") return undefined;
  const parsed = JSON.parse(part.text) as { code?: string };
  return parsed.code;
};

const successPayload = (result: McpSchema.CallToolResult): Record<string, unknown> => {
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  if (result.structuredContent !== undefined && typeof result.structuredContent === "object") {
    return result.structuredContent as Record<string, unknown>;
  }
  const part = result.content[0];
  if (part?.type !== "text") throw new Error("Expected a text MCP result");
  return JSON.parse(part.text) as Record<string, unknown>;
};

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("Workflow hook access", (it) => {
  it.effect(
    "the real t3_workflow MCP tool gives hook paths and rotation only to the owner, from every non-owner caller",
    () =>
      Effect.gen(function* () {
        const clock = yield* Latch.make(true);
        yield* withTempDatabase((dbPath) =>
          withClock(
            clock,
            withDatabase(dbPath, (sql) =>
              Effect.scoped(
                Effect.gen(function* () {
                  const scope = yield* Effect.scope;
                  const context = yield* Layer.buildWithScope(mcpServerLayer(sql), scope);
                  const server = Context.get(context, McpServer.McpServer);
                  const workflows = Context.get(context, Workflows.Workflows);
                  const call = (
                    invocation: McpInvocationContext.McpInvocationScope,
                    args: Record<string, unknown>,
                    service?: {
                      readonly dispatch?: Option.Option<string>;
                      readonly provenance?: Option.Option<string>;
                    },
                  ) =>
                    server
                      .callTool({ name: "t3_workflow", arguments: args })
                      .pipe(
                        Effect.provideService(
                          McpInvocationContext.McpInvocationContext,
                          invocation,
                        ),
                        Effect.provideService(McpSchema.McpServerClient, mcpClient),
                        Effect.provideService(
                          McpWriteProvenance.McpWriteDispatch,
                          service?.dispatch,
                        ),
                        Effect.provideService(
                          McpWriteProvenance.McpWriteProvenance,
                          service?.provenance ?? Option.some(UNATTRIBUTABLE_MEMBER_ID),
                        ),
                      );

                  const owner = clientScope();
                  const initial = successPayload(yield* call(owner, { action: "hooks" }));
                  const initialHooks = initial.hooks as ReadonlyArray<WorkflowHook>;
                  assert.lengthOf(initialHooks, 2);
                  const push = initialHooks.find(
                    (hook) => hook.workflow === "inbound" && hook.name === "push",
                  )!;
                  const rotated = successPayload(
                    yield* call(owner, {
                      action: "rotate_hook",
                      workflow: "inbound",
                      name: "push",
                    }),
                  );
                  const rotatedHooks = rotated.hooks as ReadonlyArray<WorkflowHook>;
                  assert.lengthOf(rotatedHooks, 1);
                  const next = rotatedHooks[0]!;
                  assert.equal(next.workflow, "inbound");
                  assert.equal(next.name, "push");
                  assert.notEqual(next.path, push.path);

                  const oldPath = parseHookPath(push.path);
                  const newPath = parseHookPath(next.path);
                  assert.isTrue(
                    Option.isNone(
                      yield* workflows.deliver({
                        hookId: oldPath.hookId,
                        token: oldPath.token,
                        request: request("mcp-old", "old"),
                      }),
                    ),
                  );
                  const started = Option.getOrThrow(
                    yield* workflows.deliver({
                      hookId: newPath.hookId,
                      token: newPath.token,
                      request: request("mcp-new", "new"),
                    }),
                  );
                  const runs = yield* workflows.list();
                  assert.lengthOf(runs, 1);
                  assert.equal(runs[0]?.workflow, "inbound");
                  assert.equal(runs[0]?.runId, started.runId);

                  const hidden = yield* call(threadScope(ownerThreadId), { action: "hooks" }).pipe(
                    Effect.flip,
                  );
                  if (!("_tag" in hidden) || !("message" in hidden)) {
                    throw new Error("Expected the workflow tool to be hidden");
                  }
                  assert.equal(hidden._tag, "InvalidParams");
                  assert.include(hidden.message, "not found");

                  const beforeRefusals = yield* workflows.hooks;
                  const nonOwners: ReadonlyArray<
                    readonly [
                      string,
                      McpInvocationContext.McpInvocationScope,
                      {
                        readonly dispatch?: Option.Option<string>;
                        readonly provenance?: Option.Option<string>;
                      }?,
                    ]
                  > = [
                    ["an unattributed client", { ...clientScope(), client: undefined }],
                    ["a linked full-access client", clientScope({ linked: true })],
                    [
                      "a peer-forwarded linked client",
                      clientScope({
                        linked: true,
                        senderThread: {
                          environmentId: EnvironmentId.make("environment:peer"),
                          threadId: ThreadId.make("thread:peer"),
                          title: "Peer thread",
                        },
                      }),
                    ],
                    ["a read-only client", clientScope({ access: "read-only" })],
                    [
                      "a client under an owner write stamp",
                      clientScope({ access: "read-only" }),
                      { dispatch: Option.none<string>(), provenance: Option.none<string>() },
                    ],
                  ];
                  for (const [label, invocation, stamp] of nonOwners) {
                    const read = yield* call(invocation, { action: "hooks" }, stamp);
                    assert.equal(failureCode(read), "capability_denied", label);
                    assert.notInclude(JSON.stringify(read), "/api/hooks/", label);
                    const write = yield* call(
                      invocation,
                      { action: "rotate_hook", workflow: "inbound", name: "push" },
                      stamp,
                    );
                    assert.equal(failureCode(write), "capability_denied", label);
                    assert.notInclude(JSON.stringify(write), "/api/hooks/", label);
                  }

                  const toolkitLayer = McpToolAccess.HandlersLayer.layer(
                    WorkflowHandlers.layer,
                  ).pipe(
                    Layer.provideMerge(
                      Layer.mergeAll(
                        engineLayer(sql),
                        threadsLayer,
                        Layer.mock(ProjectBotRegistry.ProjectBotRegistry)({
                          isBotThread: (threadId) => Effect.succeed(threadId === botThreadId),
                        }),
                      ),
                    ),
                    Layer.provide(NodeCrypto.layer),
                  );
                  yield* Effect.gen(function* () {
                    const toolkit = yield* WorkflowToolkit;
                    const toolkitCall = (
                      invocation: McpInvocationContext.McpInvocationScope,
                      args: Record<string, unknown>,
                      stamp?: {
                        readonly dispatch?: Option.Option<string>;
                        readonly provenance?: Option.Option<string>;
                      },
                    ) =>
                      toolkit.handle("t3_workflow", args as never).pipe(
                        Stream.unwrap,
                        Stream.runCollect,
                        Effect.map((parts) => parts.at(-1)?.result as Record<string, unknown>),
                        Effect.provideService(
                          McpInvocationContext.McpInvocationContext,
                          invocation,
                        ),
                        Effect.provideService(McpWriteProvenance.McpWriteDispatch, stamp?.dispatch),
                        Effect.provideService(
                          McpWriteProvenance.McpWriteProvenance,
                          stamp?.provenance ?? Option.some(UNATTRIBUTABLE_MEMBER_ID),
                        ),
                      );
                    assert.deepEqual(
                      (yield* toolkitCall(owner, { action: "hooks" })).hooks,
                      yield* workflows.hooks,
                    );
                    const refusedThreads: ReadonlyArray<
                      readonly [
                        string,
                        McpInvocationContext.McpInvocationScope,
                        {
                          readonly dispatch?: Option.Option<string>;
                          readonly provenance?: Option.Option<string>;
                        }?,
                      ]
                    > = [
                      ["an owner thread", threadScope(ownerThreadId)],
                      ["a member thread", threadScope(memberThreadId)],
                      ["an unattributable thread", threadScope(unattributableThreadId)],
                      ["a thread whose provenance cannot be read", threadScope(absentThreadId)],
                      ["a thread started by a linked environment", threadScope(linkedThreadId)],
                      ["a bot's own run", threadScope(botThreadId)],
                      ["a linked full-access client", clientScope({ linked: true })],
                      [
                        "a peer-forwarded linked client",
                        clientScope({
                          linked: true,
                          senderThread: {
                            environmentId: EnvironmentId.make("environment:peer"),
                            threadId: ThreadId.make("thread:peer"),
                            title: "Peer thread",
                          },
                        }),
                      ],
                      ["a read-only client", clientScope({ access: "read-only" })],
                      [
                        "a member thread under an owner write stamp",
                        threadScope(memberThreadId),
                        { dispatch: Option.none<string>(), provenance: Option.none<string>() },
                      ],
                    ];
                    for (const [label, invocation, stamp] of refusedThreads) {
                      const read = yield* toolkitCall(invocation, { action: "hooks" }, stamp);
                      assert.equal(read.code, "capability_denied", label);
                      assert.notInclude(JSON.stringify(read), "/api/hooks/", label);
                      const write = yield* toolkitCall(
                        invocation,
                        { action: "rotate_hook", workflow: "inbound", name: "push" },
                        stamp,
                      );
                      assert.equal(write.code, "capability_denied", label);
                      assert.notInclude(JSON.stringify(write), "/api/hooks/", label);
                    }
                  }).pipe(Effect.provide(toolkitLayer));
                  assert.deepEqual(yield* workflows.hooks, beforeRefusals);
                  assert.lengthOf(yield* workflows.list(), 1);
                }),
              ),
            ),
          ),
        );
      }),
  );

  it.effect(
    "workflows.hooks and workflows.rotateHook over the WS RPC require access:write, refuse members by default, and drive the real engine",
    () =>
      Effect.gen(function* () {
        const clock = yield* Latch.make(true);
        yield* withTempDatabase((dbPath) =>
          withClock(
            clock,
            withDatabase(dbPath, (sql) =>
              Effect.scoped(
                Effect.gen(function* () {
                  assert.equal(
                    RpcAuthorization.requiredScopeForRpcMethod(WS_METHODS.workflowsHooks),
                    AuthAccessWriteScope,
                  );
                  assert.equal(
                    RpcAuthorization.requiredScopeForRpcMethod(WS_METHODS.workflowsRotateHook),
                    AuthAccessWriteScope,
                  );

                  const tested = [
                    WS_METHODS.workflowsHooks,
                    WS_METHODS.workflowsRotateHook,
                  ] as const;
                  const group = WsRpcGroup.omit(
                    ...[...WsRpcGroup.requests.keys()].filter(
                      (
                        tag,
                      ): tag is Exclude<
                        keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
                        (typeof tested)[number]
                      > => !(tested as ReadonlyArray<string>).includes(tag),
                    ),
                  );
                  assert.isTrue(tested.every((tag) => group.requests.has(tag)));

                  const scope = yield* Effect.scope;
                  const engineContext = yield* Layer.buildWithScope(engineLayer(sql), scope);
                  const workflows = Context.get(engineContext, Workflows.Workflows);
                  const calls: Array<string> = [];
                  const toWorkflowRequestError = (error: Workflows.WorkflowError) =>
                    new WorkflowRequestError({ message: error.message });
                  const handlers = Layer.mergeAll(
                    group.toLayerHandler(WS_METHODS.workflowsHooks, () =>
                      Effect.sync(() => void calls.push("hooks")).pipe(
                        Effect.andThen(workflows.hooks),
                        Effect.mapError(toWorkflowRequestError),
                      ),
                    ),
                    group.toLayerHandler(WS_METHODS.workflowsRotateHook, (input) =>
                      Effect.sync(() => void calls.push("rotate")).pipe(
                        Effect.andThen(workflows.rotateHook(input.workflow, input.name)),
                        Effect.mapError(toWorkflowRequestError),
                      ),
                    ),
                  );

                  const ownerClient = yield* RpcTest.makeClient(group).pipe(
                    Effect.provide(
                      Layer.merge(handlers, RpcAuthorization.layer([AuthAccessWriteScope])),
                    ),
                  );
                  const before = yield* ownerClient[WS_METHODS.workflowsHooks]({});
                  assert.lengthOf(before, 2);
                  const push = before.find(
                    (hook) => hook.workflow === "inbound" && hook.name === "push",
                  )!;
                  const rotated = yield* ownerClient[WS_METHODS.workflowsRotateHook]({
                    workflow: "inbound",
                    name: "push",
                  });
                  assert.equal(rotated.workflow, "inbound");
                  assert.equal(rotated.name, "push");
                  assert.notEqual(rotated.path, push.path);
                  const after = yield* ownerClient[WS_METHODS.workflowsHooks]({});
                  assert.equal(
                    after.find((hook) => hook.workflow === "inbound" && hook.name === "push")?.path,
                    rotated.path,
                  );

                  const memberSession: ProjectMemberRpc.MemberAccess = {
                    memberId: "bea",
                    member: () =>
                      Effect.succeedSome({
                        name: "Bea",
                        createdAt: "2026-12-16T00:00:00.000Z",
                        roles: new Map([[projectId, "editor" as const]]),
                      }),
                    threadProjects: () => Effect.succeed(new Map()),
                    readableProjects: () => Effect.succeed(new Set([projectId])),
                    awaitChange: Effect.never,
                  };
                  const refusedByMember = yield* RpcTest.makeClient(group).pipe(
                    Effect.provide(
                      Layer.merge(
                        handlers,
                        RpcAuthorization.layer(
                          [AuthAccessWriteScope],
                          undefined,
                          (method, payload, requiredScopes) =>
                            ProjectMemberRpc.authorizeMemberRpc(
                              memberSession,
                              method,
                              payload,
                              requiredScopes,
                            ),
                        ),
                      ),
                    ),
                  );
                  const reader = yield* RpcTest.makeClient(group).pipe(
                    Effect.provide(
                      Layer.merge(handlers, RpcAuthorization.layer([AuthOrchestrationReadScope])),
                    ),
                  );
                  const callsBefore = calls.length;
                  const readerRefused = yield* Effect.all([
                    reader[WS_METHODS.workflowsHooks]({}).pipe(Effect.flip),
                    reader[WS_METHODS.workflowsRotateHook]({
                      workflow: "inbound",
                      name: "push",
                    }).pipe(Effect.flip),
                  ]);
                  assert.deepEqual(
                    readerRefused.map((error) => error._tag),
                    ["EnvironmentAuthorizationError", "EnvironmentAuthorizationError"],
                  );
                  const memberRefused = yield* Effect.all([
                    refusedByMember[WS_METHODS.workflowsHooks]({}).pipe(Effect.flip),
                    refusedByMember[WS_METHODS.workflowsRotateHook]({
                      workflow: "inbound",
                      name: "push",
                    }).pipe(Effect.flip),
                  ]);
                  assert.deepEqual(
                    memberRefused.map((error) => error._tag),
                    ["EnvironmentAuthorizationError", "EnvironmentAuthorizationError"],
                  );
                  assert.equal(calls.length, callsBefore);
                  assert.equal(
                    (yield* workflows.hooks).find(
                      (hook) => hook.workflow === "inbound" && hook.name === "push",
                    )?.path,
                    rotated.path,
                  );

                  const unknown = yield* ownerClient[WS_METHODS.workflowsRotateHook]({
                    workflow: "inbound",
                    name: "nope",
                  }).pipe(Effect.flip);
                  assert.equal(unknown._tag, "WorkflowRequestError");
                  assert.notInclude(unknown.message, "/api/hooks/");
                }),
              ),
            ),
          ),
        );
      }),
  );
});
