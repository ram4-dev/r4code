import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  AuthSessionId,
  CALM_HOST_PRESSURE,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  NotchDisplayPreference,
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
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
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
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as NotchAccessibilityRegistry from "./NotchAccessibilityRegistry.ts";
import * as NotchDisplayRegistry from "./NotchDisplayRegistry.ts";

const at = DateTime.makeUnsafe("2026-12-15T00:00:00.000Z");
const isNotchDisplayPreference = Schema.is(NotchDisplayPreference);
const environmentId = EnvironmentId.make("environment:notch-display");

const grantsLayer = (members: ReadonlyArray<string> = ["ana", "beto"]) =>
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
  });

const registryLayer = (members: ReadonlyArray<string> = ["ana", "beto"]) =>
  Layer.mergeAll(NotchDisplayRegistry.layer, NotchAccessibilityRegistry.layer).pipe(
    Layer.provide(grantsLayer(members)),
  );

const report = (
  registry: NotchDisplayRegistry.NotchDisplayRegistry["Service"],
  subject: string,
  clientId: string,
  display: "main" | "automatic",
  clientNumber: number,
) =>
  registry.report({
    sessionId: AuthSessionId.make(`session:${subject}`),
    rpcClientId: RpcClientId.make(clientNumber),
    subject,
    clientId,
    display,
    observedAt: at,
  });

it.effect("keeps display reports in memory, clears them on disconnect, and scopes reads", () =>
  Effect.gen(function* () {
    const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
    yield* report(registry, "owner-session", "owner-mac", "main", 1);
    yield* report(registry, "member:ana", "ana-mac", "automatic", 2);
    yield* report(registry, "member:beto", "beto-mac", "main", 3);

    expect((yield* registry.read({ kind: "owner" })).map((device) => device.clientId)).toEqual([
      "ana-mac",
      "beto-mac",
      "owner-mac",
    ]);
    expect(yield* registry.read({ kind: "member", memberId: "ana" })).toEqual([
      expect.objectContaining({
        clientId: "ana-mac",
        display: "automatic",
        attribution: { kind: "member", memberId: "ana" },
      }),
    ]);
    expect(
      Exit.isFailure(yield* Effect.exit(registry.read({ kind: "member", memberId: "carla" }))),
    ).toBe(true);
    expect(Exit.isFailure(yield* Effect.exit(registry.read({ kind: "unattributable" })))).toBe(
      true,
    );

    yield* registry.removeRpcClient(AuthSessionId.make("session:member:ana"), RpcClientId.make(2));
    expect((yield* registry.read({ kind: "owner" })).map((device) => device.clientId)).toEqual([
      "beto-mac",
      "owner-mac",
    ]);
  }).pipe(Effect.provide(registryLayer())),
);

it.effect("owner MCP writes reach the connected device and member writes are refused", () =>
  Effect.gen(function* () {
    const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
    yield* report(registry, "owner-session", "owner-mac", "main", 1);
    yield* report(registry, "member:ana", "ana-mac", "main", 2);

    const owner = yield* registry.set(
      { kind: "owner" },
      { clientId: "ana-mac", display: "automatic" },
    );
    expect(owner).toMatchObject({
      clientId: "ana-mac",
      display: "automatic",
      attribution: { kind: "member", memberId: "ana" },
    });
    expect((yield* registry.read({ kind: "member", memberId: "ana" }))[0]?.display).toBe(
      "automatic",
    );

    const pending = yield* registry.subscribe("ana-mac").pipe(Stream.take(1), Stream.runCollect);
    expect([...pending]).toEqual([
      {
        clientId: "ana-mac",
        display: "automatic",
        revision: 1,
        attribution: { kind: "member", memberId: "ana" },
      },
    ]);

    const refused = yield* Effect.exit(
      registry.set({ kind: "member", memberId: "ana" }, { clientId: "ana-mac", display: "main" }),
    );
    expect(Exit.isFailure(refused)).toBe(true);

    yield* report(registry, "member:ana", "ana-mac", "automatic", 2);
    expect(
      (yield* registry.read({ kind: "owner" })).find((device) => device.clientId === "ana-mac")
        ?.display,
    ).toBe("automatic");
  }).pipe(Effect.provide(registryLayer())),
);

it.effect("set requires an unambiguous connected device and validates the display values", () =>
  Effect.gen(function* () {
    const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
    expect(
      Exit.isFailure(yield* Effect.exit(registry.set({ kind: "owner" }, { display: "automatic" }))),
    ).toBe(true);

    yield* report(registry, "owner-session", "owner-mac", "main", 1);
    yield* report(registry, "member:ana", "ana-mac", "main", 2);
    expect(
      Exit.isFailure(yield* Effect.exit(registry.set({ kind: "owner" }, { display: "automatic" }))),
    ).toBe(true);
    expect(
      (yield* registry.set({ kind: "owner" }, { clientId: "owner-mac", display: "automatic" }))
        .display,
    ).toBe("automatic");

    expect(isNotchDisplayPreference("main")).toBe(true);
    expect(isNotchDisplayPreference("automatic")).toBe(true);
    for (const invalid of ["pointer", "all", "primary"]) {
      expect(isNotchDisplayPreference(invalid)).toBe(false);
    }
  }).pipe(Effect.provide(registryLayer())),
);

it.effect(
  "a stale report keeps the pending display until the client acknowledges its revision",
  () =>
    Effect.gen(function* () {
      const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
      yield* report(registry, "member:ana", "ana-mac", "main", 1);
      yield* registry.set({ kind: "owner" }, { clientId: "ana-mac", display: "automatic" });

      yield* report(registry, "member:ana", "ana-mac", "main", 1);
      expect((yield* registry.read({ kind: "owner" }))[0]?.display).toBe("automatic");

      yield* registry.report({
        sessionId: AuthSessionId.make("session:member:ana"),
        rpcClientId: RpcClientId.make(1),
        subject: "member:ana",
        clientId: "ana-mac",
        display: "main",
        revision: 1,
        observedAt: at,
      });
      expect((yield* registry.read({ kind: "owner" }))[0]?.display).toBe("main");
    }).pipe(Effect.provide(registryLayer())),
);

it.effect("live subscriptions deliver a newer owner display change to the connected device", () =>
  Effect.gen(function* () {
    const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
    yield* report(registry, "member:ana", "ana-mac", "main", 1);
    const next = yield* Stream.runHead(registry.subscribe("ana-mac")).pipe(Effect.forkChild);
    yield* Effect.yieldNow;
    yield* registry.set({ kind: "owner" }, { clientId: "ana-mac", display: "automatic" });
    expect(Option.getOrThrow(yield* Fiber.join(next))).toMatchObject({
      clientId: "ana-mac",
      display: "automatic",
    });
  }).pipe(Effect.provide(registryLayer())),
);

const ownerThread = ThreadId.make("thread:notch-display-owner");
const memberThread = ThreadId.make("thread:notch-display-member");
const unattributableThread = ThreadId.make("thread:notch-display-unattributable");
const unreadableThread = ThreadId.make("thread:notch-display-unreadable");
const linkedThread = ThreadId.make("thread:notch-display-linked");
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
  client: { sessionId: "session", label: "Claude Code", access: "full-access", ...overrides },
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "notch-display-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "notch-display-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const serverLayer = (members: ReadonlyArray<string> = ["ana", "beto"]) =>
  McpHttpServer.toolkitRegistration(EnvironmentToolkit, EnvironmentHandlers.layer).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(registryLayer(members)),
    Layer.provide(
      Layer.mergeAll(
        ThreadCommandExecutor.layer,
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
        Layer.mock(Projects.ProjectService)({ getById: () => Effect.succeedNone }),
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

const callTool = (
  scope: McpInvocationContext.McpInvocationScope,
  name: "t3_notch_display_read" | "t3_notch_display_set",
  args: Readonly<Record<string, unknown>> = {},
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
  });

const failureCode = (result: McpSchema.CallToolResult): string | undefined => {
  const part = result.content[0];
  if (result.isError !== true || part?.type !== "text") return undefined;
  try {
    const parsed = JSON.parse(part.text) as { code?: string };
    return parsed.code;
  } catch {
    return part.text;
  }
};

it.effect(
  "t3_notch_display_read lets the owner run and owner client read every device while a member reads only their own",
  () =>
    Effect.gen(function* () {
      const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
      yield* report(registry, "owner-session", "owner-mac", "main", 1);
      yield* report(registry, "member:ana", "ana-mac", "automatic", 2);

      for (const scope of [threadScope(ownerThread), clientScope()]) {
        const result = yield* callTool(scope, "t3_notch_display_read");
        expect(result.isError).not.toBe(true);
        expect(result.structuredContent).toMatchObject({
          devices: [
            { clientId: "ana-mac", display: "automatic" },
            { clientId: "owner-mac", display: "main" },
          ],
        });
      }

      const member = yield* callTool(threadScope(memberThread), "t3_notch_display_read");
      expect(member.isError).not.toBe(true);
      expect(member.structuredContent).toMatchObject({
        devices: [
          {
            clientId: "ana-mac",
            display: "automatic",
            attribution: { kind: "member", memberId: "ana" },
          },
        ],
      });
    }).pipe(Effect.provide(serverLayer())),
);

it.effect("t3_notch_display_set is owner-only and updates the registry", () =>
  Effect.gen(function* () {
    const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
    yield* report(registry, "owner-session", "owner-mac", "main", 1);
    yield* report(registry, "member:ana", "ana-mac", "main", 2);

    const set = yield* callTool(threadScope(ownerThread), "t3_notch_display_set", {
      clientId: "ana-mac",
      display: "automatic",
    });
    expect(set.isError).not.toBe(true);
    expect(set.structuredContent).toMatchObject({
      device: {
        clientId: "ana-mac",
        display: "automatic",
        attribution: { kind: "member", memberId: "ana" },
      },
    });

    const member = yield* callTool(threadScope(memberThread), "t3_notch_display_set", {
      clientId: "ana-mac",
      display: "main",
    });
    expect(failureCode(member)).toBe("capability_denied");

    const invalid = yield* Effect.exit(
      callTool(threadScope(ownerThread), "t3_notch_display_set", {
        clientId: "owner-mac",
        display: "pointer",
      }),
    );
    expect(Exit.isFailure(invalid)).toBe(true);

    const readOnly = yield* callTool(clientScope({ access: "read-only" }), "t3_notch_display_set", {
      clientId: "owner-mac",
      display: "automatic",
    });
    expect(readOnly.isError).toBe(true);

    for (const scope of [
      () => threadScope(unattributableThread),
      () => threadScope(unreadableThread),
      () => threadScope(linkedThread),
      () => clientScope({ linked: true }),
      () =>
        clientScope({
          linked: true,
          senderThread: {
            environmentId: EnvironmentId.make("environment:peer"),
            threadId: ThreadId.make("thread:peer"),
            title: "Peer",
          },
        }),
    ]) {
      const read = yield* callTool(scope(), "t3_notch_display_read");
      expect(failureCode(read)).toBe("capability_denied");
    }
  }).pipe(Effect.provide(serverLayer())),
);
