import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  AuthSessionId,
  CALM_HOST_PRESSURE,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  NotchAccessibilityState,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  ProviderInstanceId,
  RpcClientId,
  RunId,
  ThreadId,
  UNATTRIBUTABLE_MEMBER_ID,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer } from "effect/ai";

import * as Environment from "../environment/ServerEnvironment.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpSignIn from "../mcpApps/McpSignIn.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as Projects from "../project/ProjectService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as Settings from "../serverSettings.ts";
import * as ProjectMemberGrants from "../auth/ProjectMemberGrants.ts";
import * as EnvironmentHandlers from "../mcp/toolkits/environment/handlers.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import {
  liveThreadShell,
  noBotThreadsLayer,
  noSharedProjectsLayer,
} from "../mcp/McpToolAccess.testkit.ts";
import * as NotchAccessibilityRegistry from "./NotchAccessibilityRegistry.ts";

const at = DateTime.makeUnsafe("2026-12-15T00:00:00.000Z");
const environmentId = EnvironmentId.make("environment:notch-access");

const layerTest = (members: ReadonlyArray<string> = ["ana", "beto"]) =>
  NotchAccessibilityRegistry.layer.pipe(
    Layer.provide(
      Layer.mock(ProjectMemberGrants.ProjectMemberGrants)({
        member: (memberId) =>
          Effect.succeed(
            members.includes(memberId)
              ? Option.some({
                  name: memberId,
                  createdAt: at.epochMilliseconds.toString(),
                  roles: new Map(),
                })
              : Option.none(),
          ),
      }),
    ),
  );

it.effect("keeps reports in memory per client and clears them when the RPC connection closes", () =>
  Effect.gen(function* () {
    const registry = yield* NotchAccessibilityRegistry.NotchAccessibilityRegistry;
    const sessionId = AuthSessionId.make("session:owner");
    const rpcClientId = RpcClientId.make(1);

    yield* registry.report({
      sessionId,
      rpcClientId,
      subject: "owner-session",
      clientId: "owner-mac",
      state: "not-requested",
      observedAt: at,
    });
    yield* registry.report({
      sessionId,
      rpcClientId,
      subject: "owner-session",
      clientId: "owner-mac",
      state: "granted",
      observedAt: at,
    });

    const ownerView = yield* registry.read({ kind: "owner" });
    expect(ownerView).toHaveLength(1);
    expect(ownerView[0]).toMatchObject({
      clientId: "owner-mac",
      state: "granted",
      attribution: { kind: "owner" },
    });

    yield* registry.removeRpcClient(sessionId, rpcClientId);
    expect(yield* registry.read({ kind: "owner" })).toEqual([]);
  }).pipe(Effect.provide(layerTest())),
);

it.effect("lets the owner read every device while a member reads only their own", () =>
  Effect.gen(function* () {
    const registry = yield* NotchAccessibilityRegistry.NotchAccessibilityRegistry;
    const report = (
      subject: string,
      clientId: string,
      state: "granted" | "not-granted" | "not-requested",
      client: number,
    ) =>
      registry.report({
        sessionId: AuthSessionId.make(`session:${subject}`),
        rpcClientId: RpcClientId.make(client),
        subject,
        clientId,
        state,
        observedAt: at,
      });

    yield* report("owner-session", "owner-mac", "granted", 1);
    yield* report("member:ana", "ana-mac", "not-granted", 2);
    yield* report("member:beto", "beto-mac", "not-requested", 3);

    const ownerView = yield* registry.read({ kind: "owner" });
    expect(ownerView.map((entry) => entry.clientId).toSorted()).toEqual([
      "ana-mac",
      "beto-mac",
      "owner-mac",
    ]);

    const anaView = yield* registry.read({ kind: "member", memberId: "ana" });
    expect(anaView).toEqual([
      expect.objectContaining({
        clientId: "ana-mac",
        state: "not-granted",
        attribution: { kind: "member", memberId: "ana" },
      }),
    ]);

    const betoView = yield* registry.read({ kind: "member", memberId: "beto" });
    expect(betoView.map((entry) => entry.clientId)).toEqual(["beto-mac"]);

    const removed = yield* Effect.exit(registry.read({ kind: "member", memberId: "carla" }));
    expect(Exit.isFailure(removed)).toBe(true);
  }).pipe(Effect.provide(layerTest())),
);

it.effect("refuses unattributable callers and rejects the denied state name", () =>
  Effect.gen(function* () {
    const registry = yield* NotchAccessibilityRegistry.NotchAccessibilityRegistry;

    const unattributable = yield* Effect.exit(registry.read({ kind: "unattributable" }));
    expect(Exit.isFailure(unattributable)).toBe(true);

    const decode = Schema.decodeUnknownOption(NotchAccessibilityState);
    expect(Option.isNone(decode("denied"))).toBe(true);
    for (const state of ["granted", "not-granted", "not-requested", "unknown"]) {
      expect(Option.isSome(decode(state))).toBe(true);
    }
  }).pipe(Effect.provide(layerTest())),
);

const ownerThread = ThreadId.make("thread:notch-owner");
const memberThread = ThreadId.make("thread:notch-member");
const unattributableThread = ThreadId.make("thread:notch-unattributable");
const unreadableThread = ThreadId.make("thread:notch-unreadable");
const linkedThread = ThreadId.make("thread:notch-linked");
const runId = (threadId: ThreadId) => RunId.make(`run:${threadId}`);

const shells = new Map<ThreadId, OrchestrationV2ThreadShell>(
  (
    [
      [ownerThread, liveThreadShell(ownerThread, { activeRunId: runId(ownerThread) })],
      [memberThread, liveThreadShell(memberThread, { activeRunId: runId(memberThread) })],
      [
        unattributableThread,
        liveThreadShell(unattributableThread, { activeRunId: runId(unattributableThread) }),
      ],
      [
        unreadableThread,
        liveThreadShell(unreadableThread, { activeRunId: runId(unreadableThread) }),
      ],
      [
        linkedThread,
        {
          ...liveThreadShell(linkedThread, { activeRunId: runId(linkedThread) }),
          linkOrigin: {
            sessionId: "client:linked",
            label: "Linked environment",
            access: "full-access",
          },
        },
      ],
    ] as const
  ).map(([threadId, shell]) => [threadId, shell] as const),
);

const projectionRuns = new Map<
  ThreadId,
  ReadonlyArray<{ id: RunId; requestedByMemberId?: string }>
>([
  [ownerThread, [{ id: runId(ownerThread) }]],
  [memberThread, [{ id: runId(memberThread), requestedByMemberId: "ana" }]],
  [
    unattributableThread,
    [{ id: runId(unattributableThread), requestedByMemberId: UNATTRIBUTABLE_MEMBER_ID }],
  ],
  [unreadableThread, []],
  [linkedThread, [{ id: runId(linkedThread) }]],
]);

const threadScope = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: `provider:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider:${threadId}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

const clientScope = (
  overrides: Partial<NonNullable<McpInvocationContext.McpInvocationScope["client"]>> = {},
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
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

const anonymousScope = (): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "anonymous",
  thread: undefined,
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "notch-access-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "notch-access-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const serverLayer = (members: ReadonlyArray<string> = ["ana", "beto"]) =>
  McpHttpServer.toolkitRegistration(EnvironmentToolkit, EnvironmentHandlers.layer).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(layerTest(members)),
    Layer.provide(
      Layer.mergeAll(
        ThreadCommandExecutor.layer,
        noBotThreadsLayer,
        noSharedProjectsLayer,
        Layer.mock(McpSignIn.McpSignIn)({}),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (threadId) => Effect.succeed(shells.get(threadId) ?? null),
          getProjectThreadRecords: ({ threadId }) =>
            Effect.succeed({
              runs: projectionRuns.get(threadId) ?? [],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
        Layer.mock(Environment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId,
            label: "Test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "0.0.0",
            capabilities: { repositoryIdentity: false },
          }),
        }),
        Layer.mock(Settings.ServerSettingsService)({
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        }),
        Layer.mock(Projects.ProjectService)({
          getById: () => Effect.succeedNone,
        }),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(HostResources.HostResources)({
          read: Effect.succeed({
            sampledAt: 0,
            cpuUtilization: 0.934,
            cpuCount: 16,
            availableMemoryBytes: 3.26e9,
            totalMemoryBytes: 64e9,
            diskFreeBytes: 812e9,
            diskTotalBytes: 2e12,
          }),
          readPressure: Effect.succeed({ ...CALM_HOST_PRESSURE }),
        }),
      ),
    ),
  );

const seedDevices = (registry: NotchAccessibilityRegistry.NotchAccessibilityRegistry["Service"]) =>
  Effect.gen(function* () {
    const report = (
      subject: string,
      clientId: string,
      state: "granted" | "not-granted" | "not-requested",
      client: number,
    ) =>
      registry.report({
        sessionId: AuthSessionId.make(`session:${subject}`),
        rpcClientId: RpcClientId.make(client),
        subject,
        clientId,
        state,
        observedAt: at,
      });

    yield* report("owner-session", "owner-mac", "granted", 1);
    yield* report("member:ana", "ana-mac", "not-granted", 2);
    yield* report("member:beto", "beto-mac", "not-requested", 3);
  });

const callTool = (scope: McpInvocationContext.McpInvocationScope) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name: "t3_notch_accessibility_read", arguments: {} })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
  });

const failureCode = (result: McpSchema.CallToolResult): string | undefined => {
  const part = result.content[0];
  if (result.isError !== true || part?.type !== "text") return undefined;
  const parsed = JSON.parse(part.text) as { code?: string };
  return parsed.code;
};

const deviceIds = (result: McpSchema.CallToolResult): ReadonlyArray<string> =>
  (
    result.structuredContent as {
      readonly devices?: ReadonlyArray<{ readonly clientId: string }>;
    }
  ).devices
    ?.map((device) => device.clientId)
    .toSorted() ?? [];

it.effect(
  "t3_notch_accessibility_read lets the owner run and an approved owner client see every device",
  () =>
    Effect.gen(function* () {
      const registry = yield* NotchAccessibilityRegistry.NotchAccessibilityRegistry;
      yield* seedDevices(registry);

      for (const scope of [threadScope(ownerThread), clientScope()]) {
        const result = yield* callTool(scope);
        expect(result.isError).not.toBe(true);
        expect(deviceIds(result)).toEqual(["ana-mac", "beto-mac", "owner-mac"]);
      }
    }).pipe(Effect.provide(serverLayer())),
);

it.effect("t3_notch_accessibility_read shows a member run only its own device", () =>
  Effect.gen(function* () {
    const registry = yield* NotchAccessibilityRegistry.NotchAccessibilityRegistry;
    yield* seedDevices(registry);

    const result = yield* callTool(threadScope(memberThread));
    expect(result.isError).not.toBe(true);
    expect(deviceIds(result)).toEqual(["ana-mac"]);
    expect(result.structuredContent).toMatchObject({
      devices: [
        {
          clientId: "ana-mac",
          state: "not-granted",
          attribution: { kind: "member", memberId: "ana" },
        },
      ],
    });
  }).pipe(Effect.provide(serverLayer())),
);

it.effect.each([
  ["an unattributable run", () => threadScope(unattributableThread)],
  ["a run whose provenance cannot be read", () => threadScope(unreadableThread)],
  ["a thread started by a linked environment", () => threadScope(linkedThread)],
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
  ["a caller with neither thread nor client", anonymousScope],
] as const)("t3_notch_accessibility_read refuses %s with capability_denied", ([, scope]) =>
  Effect.gen(function* () {
    const registry = yield* NotchAccessibilityRegistry.NotchAccessibilityRegistry;
    yield* seedDevices(registry);

    const result = yield* callTool(scope());
    expect(failureCode(result)).toBe("capability_denied");
  }).pipe(Effect.provide(serverLayer())),
);

it.effect(
  "t3_notch_accessibility_read refuses a member removed from the server with capability_denied",
  () =>
    Effect.gen(function* () {
      const registry = yield* NotchAccessibilityRegistry.NotchAccessibilityRegistry;
      yield* seedDevices(registry);

      const result = yield* callTool(threadScope(memberThread));
      expect(failureCode(result)).toBe("capability_denied");
    }).pipe(Effect.provide(serverLayer(["beto"]))),
);
