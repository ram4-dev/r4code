import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";

const environmentId = EnvironmentId.make("environment:bot-answer");
const memberThreadId = ThreadId.make("thread:bot-answer-member");
const ownerThreadId = ThreadId.make("thread:bot-answer-owner");
const botThreadId = ThreadId.make("thread:bot-answer-run");
const requestId = RuntimeRequestId.make("request:bot-answer");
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

const scope = (threadId: ThreadId | undefined): McpInvocationContext.McpInvocationScope => ({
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
  // A threadless session is a client token, approved for the modes the bot thread runs in.
  client:
    threadId === undefined
      ? { sessionId: "client:bot-answer", label: "Session", access: "full-access" }
      : undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

/** A caller thread whose live run asked as `requestedByMemberId`; absent is the owner's run. */
const callerProjection = (threadId: ThreadId, requestedByMemberId?: string) =>
  ({
    ...idleThreadProjection(liveThreadShell(threadId)),
    runs: [{ status: "running", userMessageId: "message:caller" }],
    messages: [{ id: "message:caller", requestedByMemberId }],
  }) as unknown as OrchestrationV2ThreadProjection;

const botProjection = () =>
  ({
    ...idleThreadProjection(liveThreadShell(botThreadId)),
    runtimeRequests: [{ id: requestId, kind: "user_input", status: "pending" }],
    turnItems: [{ type: "user_input_request", requestId }],
  }) as unknown as OrchestrationV2ThreadProjection;

const projections = new Map<ThreadId, OrchestrationV2ThreadProjection>([
  [memberThreadId, callerProjection(memberThreadId, "member:beto")],
  [ownerThreadId, callerProjection(ownerThreadId)],
  [botThreadId, botProjection()],
]);

it.effect("t3_pending_request answers as the member whose turn asks", () => {
  const dispatched: Array<unknown> = [];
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

    const asMember = yield* respond(memberThreadId);
    expect(asMember.structuredContent).toEqual({ sequence: 1 });
    expect(dispatched.at(-1)).toMatchObject({
      type: "runtime-request.respond",
      threadId: botThreadId,
      requestId,
      answers,
      requestedByMemberId: "member:beto",
    });

    // The owner's run asks as no member, so the command carries none.
    yield* respond(ownerThreadId);
    expect(dispatched.at(-1)).toMatchObject({
      type: "runtime-request.respond",
      requestId,
      answers,
    });
    expect(dispatched.at(-1)).not.toHaveProperty("requestedByMemberId");

    // A session with no thread belongs to no member either.
    const asSession = yield* respond(undefined);
    expect(asSession.isError).not.toBe(true);
    expect(dispatched.at(-1)).toMatchObject({
      type: "runtime-request.respond",
      requestId,
      answers,
    });
    expect(dispatched.at(-1)).not.toHaveProperty("requestedByMemberId");

    expect(dispatched).toHaveLength(3);
  }).pipe(
    Effect.provide(
      McpHttpServer.layerThreadToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
        Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
        Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
        Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
        Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
        Layer.provide(
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        ),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (threadId) =>
              Effect.succeed(
                threadId === memberThreadId ||
                  threadId === ownerThreadId ||
                  threadId === botThreadId
                  ? liveThreadShell(threadId)
                  : null,
              ),
            getProjectThreadRecords: ({ projectId: _projectId, threadId }) =>
              Effect.succeed(projections.get(threadId) ?? botProjection()) as never,
            dispatch: (command) =>
              Effect.sync(() => {
                dispatched.push(command);
                return { sequence: 1, storedEvents: [] };
              }),
          }),
        ),
      ),
    ),
  );
});
