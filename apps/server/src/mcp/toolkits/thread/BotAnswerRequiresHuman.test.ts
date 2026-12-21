import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import type { OrchestratorV2DispatchOptions } from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as ProjectBotRegistry from "../../../bots/ProjectBotRegistry.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import {
  idleThreadProjection,
  liveThreadShell,
  noSharedProjectsLayer,
} from "../../McpToolAccess.testkit.ts";

const environmentId = EnvironmentId.make("environment:bot-answer");
const memberThreadId = ThreadId.make("thread:bot-answer-member");
const ownerThreadId = ThreadId.make("thread:bot-answer-owner");
const agentThreadId = ThreadId.make("thread:bot-answer-agent");
const botThreadId = ThreadId.make("thread:bot-answer-run");
const requestId = RuntimeRequestId.make("request:bot-answer");
// A bot thread whose modes a clientless threadless caller is admitted to; it holds a ceiling only.
const clientlessBotThreadId = ThreadId.make("thread:bot-answer-run-clientless");
const clientlessRequestId = RuntimeRequestId.make("request:bot-answer-clientless");
const answers = { color: "Blue", sizes: [], note: "" };

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "bot-answer-test", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bot-answer-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

/** The OAuth token or peer link a threadless session calls with; the owner minted it. */
const clientToken = {
  sessionId: "client:bot-answer",
  label: "Session",
  access: "full-access",
} as const;

const scope = (
  threadId: ThreadId | undefined,
  client: McpInvocationContext.McpClientCaller | undefined = threadId === undefined
    ? clientToken
    : undefined,
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "mcp-bot-answer",
  thread:
    threadId === undefined
      ? undefined
      : {
          threadId,
          providerSessionId: "session:bot-answer",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
  client,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

// The clientless thread's modes admit a caller with no client, whose ceiling is approval-required.
const botShell = (threadId: ThreadId) =>
  liveThreadShell(
    threadId,
    threadId === clientlessBotThreadId ? { runtimeMode: "approval-required" } : {},
  );

const botProjection = (threadId: ThreadId = botThreadId, id: RuntimeRequestId = requestId) =>
  ({
    ...idleThreadProjection(botShell(threadId)),
    runtimeRequests: [{ id, kind: "user_input", status: "pending" }],
    turnItems: [{ type: "user_input_request", requestId: id }],
  }) as unknown as OrchestrationV2ThreadProjection;

const projections = new Map<ThreadId, OrchestrationV2ThreadProjection>([
  [botThreadId, botProjection()],
  [clientlessBotThreadId, botProjection(clientlessBotThreadId, clientlessRequestId)],
]);

const callerThreadIds = new Set([
  memberThreadId,
  ownerThreadId,
  agentThreadId,
  botThreadId,
  clientlessBotThreadId,
]);

const layerToolkit = (
  dispatched: Array<OrchestrationV2ServerCommand>,
  dispatchOptions: Array<OrchestratorV2DispatchOptions | undefined>,
) =>
  McpHttpServer.layerThreadToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
    Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
    Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
    Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
    Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
    Layer.provide(
      Layer.mock(ProjectBotRegistry.ProjectBotRegistry)({
        isBotThread: (threadId) =>
          Effect.succeed(threadId === botThreadId || threadId === clientlessBotThreadId),
      }),
    ),
    Layer.provide(
      Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
    ),
    Layer.provide(noSharedProjectsLayer),
    Layer.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Effect.succeed(callerThreadIds.has(threadId) ? botShell(threadId) : null),
        getProjectThreadRecords: ({ projectId: _projectId, threadId }) =>
          Effect.succeed(projections.get(threadId) ?? botProjection()) as never,
        dispatch: (command, options) =>
          Effect.sync(() => {
            dispatched.push(command);
            dispatchOptions.push(options);
            return { sequence: 1, storedEvents: [] };
          }),
      }),
    ),
  );

it.effect("t3_pending_request lets no agent thread answer a run", () => {
  const dispatched: Array<OrchestrationV2ServerCommand> = [];
  const dispatchOptions: Array<OrchestratorV2DispatchOptions | undefined> = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const respond = (callingThreadId: ThreadId | undefined) =>
      server
        .callTool({
          name: "t3_pending_request",
          arguments: { action: "respond", threadId: botThreadId, requestId, answers },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope(callingThreadId)),
          Effect.provideService(McpSchema.McpServerClient, client),
        );

    // Answering a run is a person's act: no agent thread claims it, so on a bot's run each is
    // refused before dispatch. The member's own agent thread is the mention author's when the run
    // is theirs; a thread is still no person, so it claims neither the member nor the owner.
    for (const callingThreadId of [memberThreadId, ownerThreadId, agentThreadId]) {
      const before = dispatched.length;
      const call = yield* respond(callingThreadId);
      expect(call.isError).toBe(true);
      expect(call.content).toEqual([
        {
          type: "text",
          text: expect.stringContaining(ProjectBotRegistry.BOT_ANSWER_OTHER_MEMBER),
        },
      ]);
      expect(dispatched).toHaveLength(before);
      expect(dispatchOptions).toHaveLength(before);
    }

    // A session with no thread is the owner's client token, so it answers as the owner.
    const asSession = yield* respond(undefined);
    expect(asSession.isError).not.toBe(true);
    expect(dispatched.at(-1)).toMatchObject({
      type: "runtime-request.respond",
      requestId,
      answers,
    });
    expect(dispatched.at(-1)).not.toHaveProperty("requestedByMemberId");
    expect(dispatchOptions.at(-1)).toEqual({ ownerAnswer: true });

    expect(dispatched).toHaveLength(1);
  }).pipe(Effect.provide(layerToolkit(dispatched, dispatchOptions)));
});

it.effect("t3_pending_request answers as the owner only for a client token", () => {
  const dispatched: Array<OrchestrationV2ServerCommand> = [];
  const dispatchOptions: Array<OrchestratorV2DispatchOptions | undefined> = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const respond = (
      invocation: McpInvocationContext.McpInvocationScope,
      threadId = botThreadId,
      targetRequestId = requestId,
    ) =>
      server
        .callTool({
          name: "t3_pending_request",
          arguments: {
            action: "respond",
            threadId,
            requestId: targetRequestId,
            answers,
          },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );

    // An OAuth client's token is minted by the owner, so a threadless call answers as the owner.
    const asClientToken = yield* respond(scope(undefined));
    expect(asClientToken.isError).not.toBe(true);
    expect(dispatchOptions.at(-1)).toEqual({ ownerAnswer: true });
    expect(dispatched.at(-1)).not.toHaveProperty("requestedByMemberId");

    // With neither a thread nor a client there is no actor, so a bot's run refuses it before
    // dispatch.
    const nobodyBefore = dispatched.length;
    const asNobody = yield* respond(
      { ...scope(undefined), client: undefined },
      clientlessBotThreadId,
      clientlessRequestId,
    );
    expect(asNobody.isError).toBe(true);
    expect(asNobody.content).toEqual([
      {
        type: "text",
        text: expect.stringContaining(ProjectBotRegistry.BOT_ANSWER_OTHER_MEMBER),
      },
    ]);
    expect(dispatched).toHaveLength(nobodyBefore);
    expect(dispatchOptions).toHaveLength(nobodyBefore);

    // A thread with no client of its own is an agent's, and no agent thread answers a run.
    const agentBefore = dispatched.length;
    const asAgentThread = yield* respond(scope(agentThreadId));
    expect(asAgentThread.isError).toBe(true);
    expect(asAgentThread.content).toEqual([
      {
        type: "text",
        text: expect.stringContaining(ProjectBotRegistry.BOT_ANSWER_OTHER_MEMBER),
      },
    ]);
    expect(dispatched).toHaveLength(agentBefore);
    expect(dispatchOptions).toHaveLength(agentBefore);

    expect(dispatched).toHaveLength(1);
  }).pipe(Effect.provide(layerToolkit(dispatched, dispatchOptions)));
});

it.effect("t3_pending_request refuses linked clients on a bot run before dispatch", () => {
  const dispatched: Array<OrchestrationV2ServerCommand> = [];
  const dispatchOptions: Array<OrchestratorV2DispatchOptions | undefined> = [];
  const senderThread = {
    environmentId: EnvironmentId.make("environment:peer"),
    threadId: ThreadId.make("thread:peer"),
    title: "Peer thread",
  } as const;
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const respond = (invocation: McpInvocationContext.McpInvocationScope) =>
      server
        .callTool({
          name: "t3_pending_request",
          arguments: { action: "respond", threadId: botThreadId, requestId, answers },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );

    const cases: ReadonlyArray<McpInvocationContext.McpInvocationScope> = [
      { ...scope(undefined), client: { ...clientToken, linked: true } },
      { ...scope(undefined), client: { ...clientToken, linked: true, senderThread } },
      { ...scope(undefined), client: { ...clientToken, senderThread } },
    ];
    for (const invocation of cases) {
      const before = dispatched.length;
      const call = yield* respond(invocation);
      expect(call.isError).toBe(true);
      expect(call.content).toEqual([
        {
          type: "text",
          text: expect.stringContaining(ProjectBotRegistry.BOT_ANSWER_OTHER_MEMBER),
        },
      ]);
      expect(dispatched).toHaveLength(before);
      expect(dispatchOptions).toHaveLength(before);
    }
    expect(dispatched).toHaveLength(0);
  }).pipe(Effect.provide(layerToolkit(dispatched, dispatchOptions)));
});
