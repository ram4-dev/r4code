import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  AuthSessionId,
  CALM_HOST_PRESSURE,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  NotchDisplayPreference,
  type NotchDisplayRevision,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  ProviderInstanceId,
  RpcClientId,
  RunId,
  ThreadId,
  UNATTRIBUTABLE_MEMBER_ID,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/ai";

import { ProjectBotRegistry } from "../bots/ProjectBotRegistry.ts";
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
import { noSharedProjectsLayer } from "../mcp/McpToolAccess.testkit.ts";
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
    Layer.provide(NodeCrypto.layer),
  );

const report = (
  registry: NotchDisplayRegistry.NotchDisplayRegistry["Service"],
  subject: string,
  clientId: string,
  display: "main" | "automatic",
  clientNumber: number,
  revision?: NotchDisplayRevision,
) =>
  registry.report({
    sessionId: AuthSessionId.make(`session:${subject}`),
    rpcClientId: RpcClientId.make(clientNumber),
    subject,
    clientId,
    display,
    ...(revision === undefined ? {} : { revision }),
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

it.effect("set changes only the caller's own device and fails closed cross-user", () =>
  Effect.gen(function* () {
    const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
    yield* report(registry, "owner-session", "owner-mac", "main", 1);
    yield* report(registry, "member:ana", "ana-mac", "main", 2);
    yield* report(registry, "member:beto", "beto-mac", "main", 3);

    const refused = yield* Effect.all([
      Effect.exit(registry.set({ kind: "owner" }, { clientId: "ana-mac", display: "automatic" })),
      Effect.exit(registry.set({ kind: "owner" }, { clientId: "beto-mac", display: "automatic" })),
      Effect.exit(
        registry.set(
          { kind: "member", memberId: "ana" },
          { clientId: "beto-mac", display: "automatic" },
        ),
      ),
      Effect.exit(
        registry.set(
          { kind: "member", memberId: "ana" },
          { clientId: "owner-mac", display: "automatic" },
        ),
      ),
      Effect.exit(
        registry.set(
          { kind: "member", memberId: "carla" },
          { clientId: "ana-mac", display: "main" },
        ),
      ),
      Effect.exit(registry.set({ kind: "unattributable" }, { display: "automatic" })),
    ]);
    expect(refused.every(Exit.isFailure)).toBe(true);

    const member = yield* registry.set(
      { kind: "member", memberId: "ana" },
      { clientId: "ana-mac", display: "automatic" },
    );
    expect(member).toMatchObject({
      clientId: "ana-mac",
      display: "automatic",
      attribution: { kind: "member", memberId: "ana" },
    });
    expect((yield* registry.read({ kind: "member", memberId: "ana" }))[0]?.display).toBe(
      "automatic",
    );

    const otherMember = yield* registry.set(
      { kind: "member", memberId: "beto" },
      { display: "automatic" },
    );
    expect(otherMember).toMatchObject({ clientId: "beto-mac", display: "automatic" });

    const owner = yield* registry.set(
      { kind: "owner" },
      { clientId: "owner-mac", display: "automatic" },
    );
    expect(owner).toMatchObject({ clientId: "owner-mac", display: "automatic" });
  }).pipe(Effect.provide(registryLayer())),
);

it.effect("set fails closed for an ambiguous clientId, an unknown device, and no own device", () =>
  Effect.gen(function* () {
    const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
    yield* report(registry, "owner-session", "shared-mac", "main", 1);
    yield* report(registry, "member:ana", "shared-mac", "main", 2);

    for (const view of [{ kind: "owner" as const }, { kind: "member" as const, memberId: "ana" }]) {
      const result = yield* Effect.exit(
        registry.set(view, { clientId: "shared-mac", display: "automatic" }),
      );
      expect(Exit.isFailure(result)).toBe(true);
    }
    expect(
      (yield* registry.read({ kind: "owner" })).map(
        (device) => `${device.clientId}:${device.display}`,
      ),
    ).toEqual(["shared-mac:main", "shared-mac:main"]);

    const unknown = yield* Effect.exit(
      registry.set({ kind: "owner" }, { clientId: "unknown-mac", display: "automatic" }),
    );
    expect(Exit.isFailure(unknown)).toBe(true);

    yield* report(registry, "member:ana", "ana-ipad", "main", 3);
    const noOwn = yield* Effect.exit(
      registry.set({ kind: "member", memberId: "beto" }, { display: "automatic" }),
    );
    expect(Exit.isFailure(noOwn)).toBe(true);
  }).pipe(Effect.provide(registryLayer())),
);

it.effect("set requires an unambiguous own clientId and validates the display values", () =>
  Effect.gen(function* () {
    const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
    expect(
      Exit.isFailure(yield* Effect.exit(registry.set({ kind: "owner" }, { display: "automatic" }))),
    ).toBe(true);

    yield* report(registry, "owner-session", "owner-mac", "main", 1);
    yield* report(registry, "member:ana", "ana-mac", "main", 2);
    expect((yield* registry.set({ kind: "owner" }, { display: "automatic" })).clientId).toBe(
      "owner-mac",
    );
    expect(
      (yield* registry.read({ kind: "owner" })).find((device) => device.clientId === "ana-mac")
        ?.display,
    ).toBe("main");

    yield* report(registry, "owner-session", "owner-ipad", "main", 4);
    const ambiguous = yield* Effect.exit(registry.set({ kind: "owner" }, { display: "automatic" }));
    expect(Exit.isFailure(ambiguous)).toBe(true);
    expect(
      (yield* registry.set({ kind: "owner" }, { clientId: "owner-ipad", display: "automatic" }))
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
      yield* registry.set(
        { kind: "member", memberId: "ana" },
        { clientId: "ana-mac", display: "automatic" },
      );
      const revision = Option.getOrThrow(
        yield* Stream.runHead(registry.subscribe("ana-mac")),
      ).revision;

      yield* report(registry, "member:ana", "ana-mac", "main", 1);
      expect((yield* registry.read({ kind: "owner" }))[0]?.display).toBe("automatic");

      yield* report(registry, "member:ana", "ana-mac", "main", 1, "other-boot:1");
      expect((yield* registry.read({ kind: "owner" }))[0]?.display).toBe("automatic");

      yield* report(registry, "member:ana", "ana-mac", "main", 1, revision);
      expect((yield* registry.read({ kind: "owner" }))[0]?.display).toBe("main");
    }).pipe(Effect.provide(registryLayer())),
);

it.effect("an older acknowledged revision does not clear a newer pending change", () =>
  Effect.gen(function* () {
    const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
    yield* report(registry, "member:ana", "ana-mac", "main", 1);
    yield* registry.set(
      { kind: "member", memberId: "ana" },
      { clientId: "ana-mac", display: "automatic" },
    );
    const first = Option.getOrThrow(yield* Stream.runHead(registry.subscribe("ana-mac"))).revision;
    yield* report(registry, "member:ana", "ana-mac", "automatic", 1, first);

    yield* registry.set(
      { kind: "member", memberId: "ana" },
      { clientId: "ana-mac", display: "main" },
    );
    const second = Option.getOrThrow(yield* Stream.runHead(registry.subscribe("ana-mac"))).revision;
    expect(second).not.toBe(first);
    expect((yield* registry.read({ kind: "owner" }))[0]?.display).toBe("main");

    yield* report(registry, "member:ana", "ana-mac", "automatic", 1, first);
    expect((yield* registry.read({ kind: "owner" }))[0]?.display).toBe("main");

    yield* report(registry, "member:ana", "ana-mac", "main", 1, second);
    yield* report(registry, "member:ana", "ana-mac", "automatic", 1);
    expect((yield* registry.read({ kind: "owner" }))[0]?.display).toBe("automatic");
  }).pipe(Effect.provide(registryLayer())),
);

it.effect(
  "a revision from a previous server boot never acknowledges a pending change after restart",
  () =>
    Effect.gen(function* () {
      const firstRegistry = Context.get(
        yield* Layer.build(Layer.fresh(registryLayer())),
        NotchDisplayRegistry.NotchDisplayRegistry,
      );
      yield* report(firstRegistry, "member:ana", "ana-mac", "main", 1);
      yield* firstRegistry.set(
        { kind: "member", memberId: "ana" },
        { clientId: "ana-mac", display: "automatic" },
      );
      const oldRevision = Option.getOrThrow(
        yield* Stream.runHead(firstRegistry.subscribe("ana-mac")),
      ).revision;

      const restarted = Context.get(
        yield* Layer.build(Layer.fresh(registryLayer())),
        NotchDisplayRegistry.NotchDisplayRegistry,
      );
      yield* report(restarted, "member:ana", "ana-mac", "main", 1);
      yield* restarted.set(
        { kind: "member", memberId: "ana" },
        { clientId: "ana-mac", display: "automatic" },
      );
      const newRevision = Option.getOrThrow(
        yield* Stream.runHead(restarted.subscribe("ana-mac")),
      ).revision;
      expect(newRevision).not.toBe(oldRevision);

      yield* report(restarted, "member:ana", "ana-mac", "main", 1, oldRevision);
      expect((yield* restarted.read({ kind: "owner" }))[0]?.display).toBe("automatic");

      yield* report(restarted, "member:ana", "ana-mac", "main", 1, newRevision);
      expect((yield* restarted.read({ kind: "owner" }))[0]?.display).toBe("main");
    }).pipe(Effect.scoped, Effect.provide(registryLayer())),
);

it.effect("live subscriptions deliver a newer own display change to the connected device", () =>
  Effect.gen(function* () {
    const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
    yield* report(registry, "member:ana", "ana-mac", "main", 1);
    const next = yield* Stream.runHead(registry.subscribe("ana-mac")).pipe(Effect.forkChild);
    yield* Effect.yieldNow;
    yield* registry.set(
      { kind: "member", memberId: "ana" },
      { clientId: "ana-mac", display: "automatic" },
    );
    expect(Option.getOrThrow(yield* Fiber.join(next))).toMatchObject({
      clientId: "ana-mac",
      display: "automatic",
      attribution: { kind: "member", memberId: "ana" },
    });
  }).pipe(Effect.provide(registryLayer())),
);

it.effect("serializes concurrent display writes into monotonic published revisions", () =>
  Effect.gen(function* () {
    const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
    yield* report(registry, "member:ana", "ana-mac", "main", 1);
    const writes = 24;
    const collected = yield* registry
      .subscribe("ana-mac")
      .pipe(Stream.take(writes), Stream.runCollect, Effect.forkChild({ startImmediately: true }));
    yield* Effect.yieldNow;
    const fibers = yield* Effect.forEach(
      Array.from({ length: writes }, () => "automatic" as const),
      (display) =>
        registry
          .set({ kind: "member", memberId: "ana" }, { clientId: "ana-mac", display })
          .pipe(Effect.forkChild({ startImmediately: true })),
    );
    yield* Effect.forEach(fibers, Fiber.join, { discard: true });
    const updates = yield* Fiber.join(collected);
    expect(updates).toHaveLength(writes);
    const bootId = updates[0]!.revision.split(":")[0];
    expect(
      updates.map((update) => {
        const [boot, counter] = update.revision.split(":");
        expect(boot).toBe(bootId);
        return Number(counter);
      }),
    ).toEqual(Array.from({ length: writes }, (_, index) => index + 1));
    const last = updates.at(-1)!;
    expect((yield* registry.read({ kind: "owner" }))[0]?.display).toBe(last.display);
    yield* report(registry, "member:ana", "ana-mac", last.display, 1, last.revision);
    expect((yield* registry.read({ kind: "owner" }))[0]?.display).toBe(last.display);
  }).pipe(Effect.provide(registryLayer())),
);

it.effect("holds the write lock while a display write awaits member validation", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    const layer = Layer.mergeAll(NotchDisplayRegistry.layer, NotchAccessibilityRegistry.layer).pipe(
      Layer.provide(
        Layer.mock(ProjectMemberGrants.ProjectMemberGrants)({
          member: (memberId) =>
            Effect.gen(function* () {
              if (memberId === "ana") {
                yield* Deferred.succeed(started, undefined);
                yield* Deferred.await(gate);
              }
              return memberId === "ana"
                ? Option.some({
                    name: memberId,
                    createdAt: at.epochMilliseconds.toString(),
                    roles: new Map(),
                  })
                : Option.none();
            }),
        }),
      ),
      Layer.provide(NodeCrypto.layer),
    );
    return yield* Effect.gen(function* () {
      const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
      yield* report(registry, "member:ana", "ana-mac", "main", 1);
      const write = yield* registry
        .set({ kind: "member", memberId: "ana" }, { clientId: "ana-mac", display: "automatic" })
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(started);
      const reported = yield* Deferred.make<void>();
      const removed = yield* Deferred.make<void>();
      const reportFiber = yield* report(registry, "member:ana", "ana-mac", "automatic", 1).pipe(
        Effect.tap(() => Deferred.succeed(reported, undefined)),
        Effect.forkChild({ startImmediately: true }),
      );
      const removeFiber = yield* registry
        .removeRpcClient(AuthSessionId.make("session:member:ana"), RpcClientId.make(1))
        .pipe(
          Effect.tap(() => Deferred.succeed(removed, undefined)),
          Effect.forkChild({ startImmediately: true }),
        );
      yield* Effect.yieldNow;
      expect(yield* Deferred.isDone(reported)).toBe(false);
      expect(yield* Deferred.isDone(removed)).toBe(false);
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(write);
      yield* Fiber.join(reportFiber);
      yield* Fiber.join(removeFiber);
      expect(yield* Deferred.isDone(reported)).toBe(true);
      expect(yield* Deferred.isDone(removed)).toBe(true);
    }).pipe(Effect.provide(layer));
  }),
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
    Layer.provide(noSharedProjectsLayer),
    Layer.provide(registryLayer(members)),
    Layer.provide(
      Layer.mergeAll(
        ThreadCommandExecutor.layer,
        Layer.mock(McpSignIn.McpSignIn)({}),
        Layer.mock(ProjectBotRegistry)({ isBotThread: () => Effect.succeed(false) }),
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

it.effect("t3_notch_display_set changes only the caller's own device through MCP", () =>
  Effect.gen(function* () {
    const registry = yield* NotchDisplayRegistry.NotchDisplayRegistry;
    yield* report(registry, "owner-session", "owner-mac", "main", 1);
    yield* report(registry, "member:ana", "ana-mac", "main", 2);

    const crossUser = yield* callTool(threadScope(ownerThread), "t3_notch_display_set", {
      clientId: "ana-mac",
      display: "automatic",
    });
    expect(failureCode(crossUser)).toBe("capability_denied");

    const member = yield* callTool(threadScope(memberThread), "t3_notch_display_set", {
      clientId: "ana-mac",
      display: "automatic",
    });
    expect(member.isError).not.toBe(true);
    expect(member.structuredContent).toMatchObject({
      device: {
        clientId: "ana-mac",
        display: "automatic",
        attribution: { kind: "member", memberId: "ana" },
      },
    });

    const memberCrossUser = yield* callTool(threadScope(memberThread), "t3_notch_display_set", {
      clientId: "owner-mac",
      display: "automatic",
    });
    expect(failureCode(memberCrossUser)).toBe("capability_denied");

    const owner = yield* callTool(threadScope(ownerThread), "t3_notch_display_set", {
      clientId: "owner-mac",
      display: "automatic",
    });
    expect(owner.isError).not.toBe(true);
    expect(owner.structuredContent).toMatchObject({
      device: { clientId: "owner-mac", display: "automatic", attribution: { kind: "owner" } },
    });

    const ownerClient = yield* callTool(clientScope(), "t3_notch_display_set", {
      clientId: "owner-mac",
      display: "main",
    });
    expect(ownerClient.isError).not.toBe(true);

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
    expect(
      readOnly.content
        .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
        .join(""),
    ).toContain("read-only");

    for (const scope of [
      () => threadScope(unattributableThread),
      () => threadScope(unreadableThread),
      () => threadScope(linkedThread),
      () => clientScope({ linked: true }),
      () =>
        clientScope({
          senderThread: {
            environmentId: EnvironmentId.make("environment:peer"),
            threadId: ThreadId.make("thread:peer"),
            title: "Peer",
          },
        }),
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
      const write = yield* callTool(scope(), "t3_notch_display_set", {
        clientId: "owner-mac",
        display: "automatic",
      });
      expect(failureCode(write)).toBe("capability_denied");
    }
  }).pipe(Effect.provide(serverLayer())),
);
