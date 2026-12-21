import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type ProjectBot,
  ProjectBotId,
  type ProjectBotsSnapshot,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { liveThreadsLayer, noSharedProjectsLayer } from "../mcp/McpToolAccess.testkit.ts";
import * as BotsHandlers from "../mcp/toolkits/bots/handlers.ts";
import { BotToolkit } from "../mcp/toolkits/bots/tools.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as ProjectBotRegistry from "./ProjectBotRegistry.ts";
import * as ProjectBots from "./ProjectBots.ts";

const projectId = ProjectId.make("project:bot-list");
const botId = ProjectBotId.make("bot-list");
const instanceId = ProviderInstanceId.make("codex");
const now = DateTime.makeUnsafe("2026-12-15T00:00:00.000Z");
const ownEnvironment = EnvironmentId.make("environment:bot-list");
const linkedEnvironment = EnvironmentId.make("environment:linked");
const threadId = ThreadId.make("thread:bot-list");

const bot: ProjectBot = {
  botId,
  projectId,
  name: "Listed Bot",
  instructions: "List me.",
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

const settingsArgs = {
  name: "Listed Bot",
  instructions: "List me.",
  modelSelection: { instanceId, model: "gpt-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  toolOverrides: { mcpServers: {} },
  credentialRefs: [],
  maxConcurrentRuns: 1,
};

const writeArgsByTool: Record<string, Record<string, unknown>> = {
  t3_bot_create: { projectId, ...settingsArgs },
  t3_bot_update: { projectId, botId, ...settingsArgs },
  t3_bot_set_status: { projectId, botId, status: "paused" },
};

interface Calls {
  readonly forwarded: Array<{
    readonly tool: string;
    readonly environmentId: EnvironmentId;
    readonly params: unknown;
  }>;
  readonly writes: Array<unknown>;
}

const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: ownEnvironment,
  requestNamespace: `provider:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider:${threadId}`,
    providerInstanceId: instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
};

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "bot-list-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bot-list-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const serverLayer = (calls: Calls) =>
  McpHttpServer.toolkitRegistration(BotToolkit, BotsHandlers.layer).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(liveThreadsLayer),
    Layer.provide(noSharedProjectsLayer),
    Layer.provide(
      Layer.mock(ProjectBots.ProjectBots)({
        snapshot: (id) => Effect.succeed({ ...snapshot, projectId: id }),
        create: (actor, input) =>
          Effect.sync(() => {
            calls.writes.push({ tool: "t3_bot_create", actor, input });
            return { ...bot, ...input };
          }),
        update: (actor, input) =>
          Effect.sync(() => {
            calls.writes.push({ tool: "t3_bot_update", actor, input });
            return bot;
          }),
        setStatus: (actor, input) =>
          Effect.sync(() => {
            calls.writes.push({ tool: "t3_bot_set_status", actor, input });
            return { ...bot, status: input.status };
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectBotRegistry.ProjectBotRegistry)({
        isBotThread: () => Effect.succeed(false),
      }),
    ),
    Layer.provide(
      Layer.mock(PeerForwarding.PeerForwarding)({
        call: (_scope, tool, environmentId, params) =>
          Effect.sync(() => {
            calls.forwarded.push({ tool: tool.name, environmentId, params });
            return snapshot as never;
          }),
      }),
    ),
  );

const callTool = (name: string, args: Record<string, unknown>, calls: Calls) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
  }).pipe(Effect.provide(serverLayer(calls)));

it.effect("lists a linked environment's bots through environmentId and keeps writes local", () =>
  Effect.gen(function* () {
    const calls: Calls = { forwarded: [], writes: [] };
    const forwarded = yield* callTool(
      "t3_bot_list",
      { projectId, environmentId: linkedEnvironment },
      calls,
    );
    expect(forwarded.isError).not.toBe(true);
    expect(forwarded.structuredContent).toMatchObject({ projectId, bots: [{ botId }] });
    expect(calls.forwarded).toEqual([
      {
        tool: "t3_bot_list",
        environmentId: linkedEnvironment,
        params: { projectId, environmentId: linkedEnvironment },
      },
    ]);

    calls.forwarded.length = 0;
    const local = yield* callTool(
      "t3_bot_list",
      { projectId, environmentId: ownEnvironment },
      calls,
    );
    expect(local.isError).not.toBe(true);
    expect(local.structuredContent).toMatchObject({ projectId, bots: [{ botId }] });
    expect(calls.forwarded).toEqual([]);

    for (const tool of ["t3_bot_create", "t3_bot_update", "t3_bot_set_status"] as const) {
      const exit = yield* callTool(
        tool,
        { ...writeArgsByTool[tool], environmentId: linkedEnvironment },
        calls,
      ).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      expect(Exit.isFailure(exit) ? String(exit.cause) : "").toContain(
        'Unknown argument "environmentId"',
      );
    }
    expect(calls.forwarded).toEqual([]);
    expect(calls.writes).toEqual([]);
  }),
);
