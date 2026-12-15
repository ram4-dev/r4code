import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type ProjectBot,
  ProjectBotId,
  type ProjectBotsSnapshot,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  UNATTRIBUTABLE_MEMBER_ID,
  WS_METHODS,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { McpSchema, McpServer } from "effect/ai";

import * as ProjectMemberRpc from "../auth/ProjectMemberRpc.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as BotsHandlers from "../mcp/toolkits/bots/handlers.ts";
import { BotToolkit } from "../mcp/toolkits/bots/tools.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectBotRegistry from "./ProjectBotRegistry.ts";
import * as ProjectBots from "./ProjectBots.ts";

const projectId = ProjectId.make("project:bot-access");
const botId = ProjectBotId.make("bot-access");
const instanceId = ProviderInstanceId.make("codex");
const now = DateTime.makeUnsafe("2026-12-15T00:00:00.000Z");

const bot: ProjectBot = {
  botId,
  projectId,
  name: "Access Bot",
  instructions: "Check access.",
  modelSelection: { instanceId, model: "gpt-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  toolOverrides: { mcpServers: {} },
  credentialRefs: [],
  maxConcurrentRuns: 1,
  notes: "",
  notesVersion: 0,
  status: "active",
  createdAt: now,
  updatedAt: now,
};

const snapshot: ProjectBotsSnapshot = {
  projectId,
  bots: [bot],
  runs: [],
  events: [],
};

const ownerWriter = ThreadId.make("thread:owner-writer");
const memberWriter = ThreadId.make("thread:member-writer");
const unattributableWriter = ThreadId.make("thread:unattributable-writer");
const absentWriter = ThreadId.make("thread:absent-writer");
const linkedWriter = ThreadId.make("thread:linked-writer");
const botWriter = ThreadId.make("thread:bot-writer");

const runId = (threadId: ThreadId) => RunId.make(`run:${threadId}`);

const shellFor = (threadId: ThreadId): OrchestrationV2ThreadShell => {
  const shell = liveThreadShell(threadId, { activeRunId: runId(threadId) });
  return threadId === linkedWriter
    ? {
        ...shell,
        linkOrigin: {
          sessionId: "client:linked",
          label: "Linked environment",
          access: "full-access",
        },
      }
    : shell;
};

const shells = new Map(
  [ownerWriter, memberWriter, unattributableWriter, absentWriter, linkedWriter, botWriter].map(
    (threadId) => [threadId, shellFor(threadId)] as const,
  ),
);

const projectionRuns = new Map<
  ThreadId,
  ReadonlyArray<{ id: RunId; requestedByMemberId?: string }>
>([
  [ownerWriter, [{ id: runId(ownerWriter) }]],
  [memberWriter, [{ id: runId(memberWriter), requestedByMemberId: "member:ana" }]],
  [
    unattributableWriter,
    [{ id: runId(unattributableWriter), requestedByMemberId: UNATTRIBUTABLE_MEMBER_ID }],
  ],
  [absentWriter, []],
  [linkedWriter, [{ id: runId(linkedWriter) }]],
  [botWriter, [{ id: runId(botWriter) }]],
]);

const threadScope = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:bot-access"),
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
  environmentId: EnvironmentId.make("environment:bot-access"),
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
  clientInfo: { name: "bot-access-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bot-access-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

interface Calls {
  readonly status: Array<{ actor: ProjectBots.ProjectBotActor; status: string }>;
}

const serverLayer = (calls: Calls, botThread = false) =>
  McpHttpServer.toolkitRegistration(BotToolkit, BotsHandlers.layer).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) => Effect.succeed(shells.get(threadId) ?? null),
        getProjectThreadRecords: ({ threadId }) =>
          Effect.succeed({
            runs: projectionRuns.get(threadId) ?? [],
          } as unknown as OrchestrationV2ThreadProjection),
        getThreadLinkMetadata: (threadIds) =>
          Effect.succeed(
            Object.fromEntries(
              threadIds.map((threadId) => [threadId, { projectId }] as const),
            ) as never,
          ),
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectBots.ProjectBots)({
        snapshot: (projectId) => Effect.succeed({ ...snapshot, projectId }),
        create: (_actor, input) => Effect.succeed({ ...bot, ...input }),
        update: () => Effect.succeed(bot),
        setStatus: (actor, input) =>
          Effect.sync(() => {
            calls.status.push({ actor, status: input.status });
            return { ...bot, status: input.status };
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectBotRegistry.ProjectBotRegistry)({
        isBotThread: (threadId) => Effect.succeed(botThread && threadId === botWriter),
      }),
    ),
  );

const callTool = (
  scope: McpInvocationContext.McpInvocationScope,
  name: string,
  args: Record<string, unknown>,
  calls: Calls,
  botThread = false,
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
  }).pipe(Effect.provide(serverLayer(calls, botThread)));

const statusArgs = { projectId, botId, status: "paused" };

const failureCode = (result: McpSchema.CallToolResult): string | undefined => {
  const part = result.content[0];
  if (result.isError !== true || part?.type !== "text") return undefined;
  const parsed = JSON.parse(part.text) as { code?: string };
  return parsed.code;
};

it.effect("lets an owner-attributed run and an owner-approved client change a bot", () =>
  Effect.gen(function* () {
    for (const scope of [threadScope(ownerWriter), clientScope()]) {
      const calls: Calls = { status: [] };
      const result = yield* callTool(scope, "t3_bot_set_status", statusArgs, calls);
      expect(result.isError).not.toBe(true);
      expect(calls.status).toEqual([{ actor: ProjectBots.OWNER_ACTOR, status: "paused" }]);
    }
  }),
);

it.effect("lets a member run list project bots without exposing bot writes", () =>
  Effect.gen(function* () {
    const calls: Calls = { status: [] };
    const result = yield* callTool(threadScope(memberWriter), "t3_bot_list", { projectId }, calls);
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ projectId, bots: [{ botId }] });
    const write = yield* callTool(
      threadScope(memberWriter),
      "t3_bot_set_status",
      statusArgs,
      calls,
    );
    expect(failureCode(write)).toBe("capability_denied");
    expect(calls.status).toEqual([]);
  }),
);

it.effect.each([
  ["a member-stamped run", () => threadScope(memberWriter)],
  ["an unattributable run", () => threadScope(unattributableWriter)],
  ["a run whose provenance cannot be read", () => threadScope(absentWriter)],
  ["a thread started by a linked environment", () => threadScope(linkedWriter)],
  ["a linked full-access client", () => clientScope({ linked: true })],
  [
    "a peer-forwarded linked client call",
    () =>
      clientScope({
        linked: true,
        senderThread: {
          environmentId: EnvironmentId.make("environment:peer"),
          threadId: ThreadId.make("thread:peer"),
          title: "Peer thread",
        },
      }),
  ],
] as const)("refuses bot writes from %s", ([, scope]) =>
  Effect.gen(function* () {
    const calls: Calls = { status: [] };
    const result = yield* callTool(scope(), "t3_bot_set_status", statusArgs, calls);
    expect(failureCode(result)).toBe("capability_denied");
    expect(calls.status).toEqual([]);
  }),
);

it.effect("refuses bot writes from a bot's own run", () =>
  Effect.gen(function* () {
    const calls: Calls = { status: [] };
    const result = yield* callTool(
      threadScope(botWriter),
      "t3_bot_set_status",
      statusArgs,
      calls,
      true,
    );
    expect(failureCode(result)).toBe("capability_denied");
    expect(calls.status).toEqual([]);
  }),
);

it.effect("keeps member sessions refused on the bot write RPCs and allowed on the snapshot", () =>
  Effect.gen(function* () {
    const context: ProjectMemberRpc.MemberRpcContext = {
      member: () =>
        Effect.succeed(
          Option.some({
            name: "Ana",
            createdAt: "2026-12-15T00:00:00.000Z",
            roles: new Map([[projectId, "editor" as const]]),
          }),
        ),
      threadProjects: () => Effect.succeed(new Map()),
    };
    for (const method of [
      WS_METHODS.projectBotsCreate,
      WS_METHODS.projectBotsUpdate,
      WS_METHODS.projectBotsSetStatus,
    ]) {
      const error = yield* ProjectMemberRpc.authorizeMemberRpc(context, method, { projectId }, [
        AuthOrchestrationReadScope,
        AuthOrchestrationOperateScope,
      ]).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "EnvironmentAuthorizationError" });
    }
    yield* ProjectMemberRpc.authorizeMemberRpc(
      context,
      WS_METHODS.projectBotsSubscribe,
      { projectId },
      [AuthOrchestrationReadScope],
    );
  }),
);
