import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  AuthSessionId,
  CALM_HOST_PRESSURE,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  NotchDecisionExpiryMinutes,
  NotchDecisionSettings,
  NotchDecisionSurface,
  type NotchSettingsRevision,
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
import { ProjectBotRegistry } from "../bots/ProjectBotRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as Projects from "../project/ProjectService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as Settings from "../serverSettings.ts";
import * as ProjectMemberGrants from "../auth/ProjectMemberGrants.ts";
import * as EnvironmentHandlers from "../mcp/toolkits/environment/handlers.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import { liveThreadShell, noSharedProjectsLayer } from "../mcp/McpToolAccess.testkit.ts";
import * as NotchAccessibilityRegistry from "./NotchAccessibilityRegistry.ts";
import * as NotchSettingsRegistry from "./NotchSettingsRegistry.ts";

const at = DateTime.makeUnsafe("2026-12-15T00:00:00.000Z");
const isNotchDecisionSettings = Schema.is(NotchDecisionSettings);
const isNotchDecisionSurface = Schema.is(NotchDecisionSurface);
const isNotchDecisionExpiryMinutes = Schema.is(NotchDecisionExpiryMinutes);
const environmentId = EnvironmentId.make("environment:notch-settings");

const defaults: NotchDecisionSettings = {
  enabled: true,
  surface: "notch",
  silent: false,
  expiryMinutes: 30,
};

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
  Layer.mergeAll(NotchSettingsRegistry.layer, NotchAccessibilityRegistry.layer).pipe(
    Layer.provide(grantsLayer(members)),
    Layer.provide(NodeCrypto.layer),
  );

const report = (
  registry: NotchSettingsRegistry.NotchSettingsRegistry["Service"],
  subject: string,
  clientId: string,
  settings: NotchDecisionSettings,
  clientNumber: number,
  revision?: NotchSettingsRevision,
) =>
  registry.report({
    sessionId: AuthSessionId.make(`session:${subject}`),
    rpcClientId: RpcClientId.make(clientNumber),
    subject,
    clientId,
    settings,
    ...(revision === undefined ? {} : { revision }),
    observedAt: at,
  });

it.effect("keeps settings reports in memory, clears them on disconnect, and scopes reads", () =>
  Effect.gen(function* () {
    const registry = yield* NotchSettingsRegistry.NotchSettingsRegistry;
    yield* report(registry, "owner-session", "owner-mac", defaults, 1);
    yield* report(registry, "member:ana", "ana-mac", { ...defaults, surface: "both" }, 2);
    yield* report(registry, "member:beto", "beto-mac", { ...defaults, silent: true }, 3);

    expect((yield* registry.read({ kind: "owner" })).map((device) => device.clientId)).toEqual([
      "ana-mac",
      "beto-mac",
      "owner-mac",
    ]);
    expect(yield* registry.read({ kind: "member", memberId: "ana" })).toEqual([
      expect.objectContaining({
        clientId: "ana-mac",
        settings: { enabled: true, surface: "both", silent: false, expiryMinutes: 30 },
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

it.effect(
  "set merges a partial patch on only the caller's own device and fails closed cross-user",
  () =>
    Effect.gen(function* () {
      const registry = yield* NotchSettingsRegistry.NotchSettingsRegistry;
      yield* report(registry, "owner-session", "owner-mac", defaults, 1);
      yield* report(registry, "member:ana", "ana-mac", defaults, 2);
      yield* report(registry, "member:beto", "beto-mac", defaults, 3);

      const refused = yield* Effect.all([
        Effect.exit(
          registry.set(
            { kind: "owner" },
            { clientId: "ana-mac", patch: { surface: "notifications" } },
          ),
        ),
        Effect.exit(
          registry.set(
            { kind: "owner" },
            { clientId: "beto-mac", patch: { surface: "notifications" } },
          ),
        ),
        Effect.exit(
          registry.set(
            { kind: "member", memberId: "ana" },
            { clientId: "beto-mac", patch: { surface: "notifications" } },
          ),
        ),
        Effect.exit(
          registry.set(
            { kind: "member", memberId: "ana" },
            { clientId: "owner-mac", patch: { surface: "notifications" } },
          ),
        ),
        Effect.exit(
          registry.set(
            { kind: "member", memberId: "carla" },
            { clientId: "ana-mac", patch: { silent: true } },
          ),
        ),
        Effect.exit(registry.set({ kind: "unattributable" }, { patch: { enabled: false } })),
      ]);
      expect(refused.every(Exit.isFailure)).toBe(true);

      const member = yield* registry.set(
        { kind: "member", memberId: "ana" },
        { clientId: "ana-mac", patch: { surface: "both", silent: true } },
      );
      expect(member).toMatchObject({
        clientId: "ana-mac",
        settings: { enabled: true, surface: "both", silent: true, expiryMinutes: 30 },
        attribution: { kind: "member", memberId: "ana" },
      });
      expect((yield* registry.read({ kind: "member", memberId: "ana" }))[0]?.settings).toEqual({
        enabled: true,
        surface: "both",
        silent: true,
        expiryMinutes: 30,
      });

      const otherMember = yield* registry.set(
        { kind: "member", memberId: "beto" },
        { patch: { enabled: false } },
      );
      expect(otherMember).toMatchObject({
        clientId: "beto-mac",
        settings: { enabled: false, surface: "notch", silent: false, expiryMinutes: 30 },
      });

      const owner = yield* registry.set(
        { kind: "owner" },
        { clientId: "owner-mac", patch: { expiryMinutes: 15 } },
      );
      expect(owner).toMatchObject({
        clientId: "owner-mac",
        settings: { enabled: true, surface: "notch", silent: false, expiryMinutes: 15 },
      });
    }).pipe(Effect.provide(registryLayer())),
);

it.effect(
  "set fails closed for an ambiguous clientId, an unknown device, no own device, several own devices, and an empty patch",
  () =>
    Effect.gen(function* () {
      const registry = yield* NotchSettingsRegistry.NotchSettingsRegistry;
      yield* report(registry, "owner-session", "shared-mac", defaults, 1);
      yield* report(registry, "member:ana", "shared-mac", defaults, 2);

      for (const view of [
        { kind: "owner" as const },
        { kind: "member" as const, memberId: "ana" },
      ]) {
        const result = yield* Effect.exit(
          registry.set(view, { clientId: "shared-mac", patch: { silent: true } }),
        );
        expect(Exit.isFailure(result)).toBe(true);
      }
      expect(
        (yield* registry.read({ kind: "owner" })).map(
          (device) => `${device.clientId}:${device.settings.silent}`,
        ),
      ).toEqual(["shared-mac:false", "shared-mac:false"]);

      const unknown = yield* Effect.exit(
        registry.set({ kind: "owner" }, { clientId: "unknown-mac", patch: { silent: true } }),
      );
      expect(Exit.isFailure(unknown)).toBe(true);

      yield* report(
        registry,
        "member:ana",
        "ana-ipad",
        { ...defaults, surface: "notifications" },
        3,
      );
      const noOwn = yield* Effect.exit(
        registry.set({ kind: "member", memberId: "beto" }, { patch: { silent: true } }),
      );
      expect(Exit.isFailure(noOwn)).toBe(true);

      yield* report(registry, "owner-session", "owner-mac", defaults, 4);
      const several = yield* Effect.exit(
        registry.set({ kind: "owner" }, { patch: { silent: true } }),
      );
      expect(Exit.isFailure(several)).toBe(true);
      expect(
        (yield* registry.set({ kind: "owner" }, { clientId: "owner-mac", patch: { silent: true } }))
          .clientId,
      ).toBe("owner-mac");

      const empty = yield* registry
        .set({ kind: "member", memberId: "ana" }, { clientId: "ana-ipad", patch: {} })
        .pipe(Effect.flip);
      expect(empty.code).toBe("invalid_request");

      expect(isNotchDecisionSettings(defaults)).toBe(true);
      for (const invalid of [
        { ...defaults, surface: "pointer" },
        { ...defaults, expiryMinutes: 0 },
        { ...defaults, expiryMinutes: 1441 },
        { ...defaults, expiryMinutes: 1.5 },
        { ...defaults, enabled: "yes" },
      ]) {
        expect(isNotchDecisionSettings(invalid)).toBe(false);
      }
      expect(isNotchDecisionSurface("both")).toBe(true);
      expect(isNotchDecisionExpiryMinutes(1440)).toBe(true);
    }).pipe(Effect.provide(registryLayer())),
);

it.effect(
  "a stale report keeps the pending settings until the client acknowledges its revision",
  () =>
    Effect.gen(function* () {
      const registry = yield* NotchSettingsRegistry.NotchSettingsRegistry;
      yield* report(registry, "member:ana", "ana-mac", defaults, 1);
      yield* registry.set(
        { kind: "member", memberId: "ana" },
        { clientId: "ana-mac", patch: { surface: "both" } },
      );
      yield* registry.set(
        { kind: "member", memberId: "ana" },
        { clientId: "ana-mac", patch: { silent: true } },
      );
      const pending = Option.getOrThrow(yield* Stream.runHead(registry.subscribe("ana-mac")));
      expect(pending.settings).toEqual({
        enabled: true,
        surface: "both",
        silent: true,
        expiryMinutes: 30,
      });
      expect(pending.changed).toEqual(["surface", "silent"]);
      const revision = pending.revision;

      yield* report(registry, "member:ana", "ana-mac", defaults, 1);
      expect((yield* registry.read({ kind: "owner" }))[0]?.settings).toEqual({
        enabled: true,
        surface: "both",
        silent: true,
        expiryMinutes: 30,
      });

      yield* report(registry, "member:ana", "ana-mac", defaults, 1, "other-boot:1");
      expect((yield* registry.read({ kind: "owner" }))[0]?.settings.surface).toBe("both");

      yield* report(registry, "member:ana", "ana-mac", defaults, 1, revision);
      expect((yield* registry.read({ kind: "owner" }))[0]?.settings).toEqual(defaults);
    }).pipe(Effect.provide(registryLayer())),
);

it.effect("an older acknowledged revision does not clear a newer pending change", () =>
  Effect.gen(function* () {
    const registry = yield* NotchSettingsRegistry.NotchSettingsRegistry;
    yield* report(registry, "member:ana", "ana-mac", defaults, 1);
    yield* registry.set(
      { kind: "member", memberId: "ana" },
      { clientId: "ana-mac", patch: { surface: "both" } },
    );
    const first = Option.getOrThrow(yield* Stream.runHead(registry.subscribe("ana-mac"))).revision;
    yield* report(registry, "member:ana", "ana-mac", { ...defaults, surface: "both" }, 1, first);

    yield* registry.set(
      { kind: "member", memberId: "ana" },
      { clientId: "ana-mac", patch: { expiryMinutes: 15 } },
    );
    const second = Option.getOrThrow(yield* Stream.runHead(registry.subscribe("ana-mac"))).revision;
    expect(second).not.toBe(first);
    expect((yield* registry.read({ kind: "owner" }))[0]?.settings).toEqual({
      ...defaults,
      surface: "both",
      expiryMinutes: 15,
    });

    yield* report(registry, "member:ana", "ana-mac", { ...defaults, surface: "both" }, 1, first);
    expect((yield* registry.read({ kind: "owner" }))[0]?.settings).toEqual({
      ...defaults,
      surface: "both",
      expiryMinutes: 15,
    });

    yield* report(
      registry,
      "member:ana",
      "ana-mac",
      { ...defaults, surface: "both", expiryMinutes: 15 },
      1,
      second,
    );
    yield* report(registry, "member:ana", "ana-mac", defaults, 1);
    expect((yield* registry.read({ kind: "owner" }))[0]?.settings).toEqual(defaults);
  }).pipe(Effect.provide(registryLayer())),
);

it.effect(
  "a revision from a previous server boot never acknowledges a pending change after restart",
  () =>
    Effect.gen(function* () {
      const firstRegistry = Context.get(
        yield* Layer.build(Layer.fresh(registryLayer())),
        NotchSettingsRegistry.NotchSettingsRegistry,
      );
      yield* report(firstRegistry, "member:ana", "ana-mac", defaults, 1);
      yield* firstRegistry.set(
        { kind: "member", memberId: "ana" },
        { clientId: "ana-mac", patch: { silent: true } },
      );
      const oldRevision = Option.getOrThrow(
        yield* Stream.runHead(firstRegistry.subscribe("ana-mac")),
      ).revision;

      const restarted = Context.get(
        yield* Layer.build(Layer.fresh(registryLayer())),
        NotchSettingsRegistry.NotchSettingsRegistry,
      );
      yield* report(restarted, "member:ana", "ana-mac", defaults, 1);
      yield* restarted.set(
        { kind: "member", memberId: "ana" },
        { clientId: "ana-mac", patch: { silent: true } },
      );
      const newRevision = Option.getOrThrow(
        yield* Stream.runHead(restarted.subscribe("ana-mac")),
      ).revision;
      expect(newRevision).not.toBe(oldRevision);

      yield* report(restarted, "member:ana", "ana-mac", defaults, 1, oldRevision);
      expect((yield* restarted.read({ kind: "owner" }))[0]?.settings.silent).toBe(true);

      yield* report(restarted, "member:ana", "ana-mac", defaults, 1, newRevision);
      expect((yield* restarted.read({ kind: "owner" }))[0]?.settings.silent).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(registryLayer())),
);

it.effect("live subscriptions deliver a newer own settings change to the connected device", () =>
  Effect.gen(function* () {
    const registry = yield* NotchSettingsRegistry.NotchSettingsRegistry;
    yield* report(registry, "member:ana", "ana-mac", defaults, 1);
    const next = yield* Stream.runHead(registry.subscribe("ana-mac")).pipe(Effect.forkChild);
    yield* Effect.yieldNow;
    yield* registry.set(
      { kind: "member", memberId: "ana" },
      { clientId: "ana-mac", patch: { surface: "notifications", silent: true } },
    );
    expect(Option.getOrThrow(yield* Fiber.join(next))).toMatchObject({
      clientId: "ana-mac",
      settings: { ...defaults, surface: "notifications", silent: true },
      changed: ["surface", "silent"],
      attribution: { kind: "member", memberId: "ana" },
    });
  }).pipe(Effect.provide(registryLayer())),
);

it.effect(
  "live subscriptions report only the fields each set changes on top of pending settings",
  () =>
    Effect.gen(function* () {
      const registry = yield* NotchSettingsRegistry.NotchSettingsRegistry;
      yield* report(registry, "member:ana", "ana-mac", defaults, 1);
      const updates = yield* registry
        .subscribe("ana-mac")
        .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild({ startImmediately: true }));
      yield* Effect.yieldNow;
      yield* registry.set(
        { kind: "member", memberId: "ana" },
        { clientId: "ana-mac", patch: { surface: "notifications", silent: true } },
      );
      yield* registry.set(
        { kind: "member", memberId: "ana" },
        { clientId: "ana-mac", patch: { expiryMinutes: 15 } },
      );
      const delivered = yield* Fiber.join(updates);
      expect([...delivered]).toMatchObject([
        {
          settings: { ...defaults, surface: "notifications", silent: true },
          changed: ["surface", "silent"],
        },
        {
          settings: { ...defaults, surface: "notifications", silent: true, expiryMinutes: 15 },
          changed: ["surface", "silent", "expiryMinutes"],
        },
      ]);
      const pending = Option.getOrThrow(yield* Stream.runHead(registry.subscribe("ana-mac")));
      expect(pending.changed).toEqual(["surface", "silent", "expiryMinutes"]);
    }).pipe(Effect.provide(registryLayer())),
);

it.effect("reverting a pending setting before ack republishes the reverted field", () =>
  Effect.gen(function* () {
    const registry = yield* NotchSettingsRegistry.NotchSettingsRegistry;
    yield* report(registry, "member:ana", "ana-mac", defaults, 1);
    const updates = yield* registry
      .subscribe("ana-mac")
      .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild({ startImmediately: true }));
    yield* Effect.yieldNow;
    yield* registry.set(
      { kind: "member", memberId: "ana" },
      { clientId: "ana-mac", patch: { surface: "both" } },
    );
    yield* registry.set(
      { kind: "member", memberId: "ana" },
      { clientId: "ana-mac", patch: { surface: "notch" } },
    );
    const delivered = yield* Fiber.join(updates);
    expect([...delivered]).toMatchObject([
      {
        settings: { ...defaults, surface: "both" },
        changed: ["surface"],
      },
      {
        settings: defaults,
        changed: ["surface"],
      },
    ]);
    expect((yield* registry.read({ kind: "owner" }))[0]?.settings).toEqual(defaults);
  }).pipe(Effect.provide(registryLayer())),
);

it.effect(
  "reverting one of several pending settings republishes both the reverted and new fields",
  () =>
    Effect.gen(function* () {
      const registry = yield* NotchSettingsRegistry.NotchSettingsRegistry;
      yield* report(registry, "member:ana", "ana-mac", defaults, 1);
      const updates = yield* registry
        .subscribe("ana-mac")
        .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild({ startImmediately: true }));
      yield* Effect.yieldNow;
      yield* registry.set(
        { kind: "member", memberId: "ana" },
        { clientId: "ana-mac", patch: { surface: "notifications", silent: true } },
      );
      yield* registry.set(
        { kind: "member", memberId: "ana" },
        { clientId: "ana-mac", patch: { silent: false } },
      );
      const delivered = yield* Fiber.join(updates);
      expect([...delivered]).toMatchObject([
        {
          settings: { ...defaults, surface: "notifications", silent: true },
          changed: ["surface", "silent"],
        },
        {
          settings: { ...defaults, surface: "notifications" },
          changed: ["surface", "silent"],
        },
      ]);
    }).pipe(Effect.provide(registryLayer())),
);

it.effect("serializes concurrent settings writes into monotonic published revisions", () =>
  Effect.gen(function* () {
    const registry = yield* NotchSettingsRegistry.NotchSettingsRegistry;
    yield* report(registry, "member:ana", "ana-mac", defaults, 1);
    const writes = 24;
    const collected = yield* registry
      .subscribe("ana-mac")
      .pipe(Stream.take(writes), Stream.runCollect, Effect.forkChild({ startImmediately: true }));
    yield* Effect.yieldNow;
    const fibers = yield* Effect.forEach(
      Array.from({ length: writes }, () => "both" as const),
      (surface) =>
        registry
          .set({ kind: "member", memberId: "ana" }, { clientId: "ana-mac", patch: { surface } })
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
    expect((yield* registry.read({ kind: "owner" }))[0]?.settings).toEqual(last.settings);
    yield* report(registry, "member:ana", "ana-mac", last.settings, 1, last.revision);
    expect((yield* registry.read({ kind: "owner" }))[0]?.settings).toEqual(last.settings);
  }).pipe(Effect.provide(registryLayer())),
);

const ownerThread = ThreadId.make("thread:notch-settings-owner");
const memberThread = ThreadId.make("thread:notch-settings-member");
const unattributableThread = ThreadId.make("thread:notch-settings-unattributable");
const unreadableThread = ThreadId.make("thread:notch-settings-unreadable");
const linkedThread = ThreadId.make("thread:notch-settings-linked");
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
  clientInfo: { name: "notch-settings-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "notch-settings-test", version: "1" },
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
  name: "t3_notch_settings_read" | "t3_notch_settings_set",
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
  "t3_notch_settings_read lets the owner run and owner client read every device while a member reads only their own",
  () =>
    Effect.gen(function* () {
      const registry = yield* NotchSettingsRegistry.NotchSettingsRegistry;
      yield* report(registry, "owner-session", "owner-mac", defaults, 1);
      yield* report(registry, "member:ana", "ana-mac", { ...defaults, surface: "both" }, 2);

      for (const scope of [threadScope(ownerThread), clientScope()]) {
        const result = yield* callTool(scope, "t3_notch_settings_read");
        expect(result.isError).not.toBe(true);
        expect(result.structuredContent).toMatchObject({
          devices: [
            { clientId: "ana-mac", settings: { surface: "both" } },
            { clientId: "owner-mac", settings: defaults },
          ],
        });
      }

      const member = yield* callTool(threadScope(memberThread), "t3_notch_settings_read");
      expect(member.isError).not.toBe(true);
      expect(member.structuredContent).toMatchObject({
        devices: [
          {
            clientId: "ana-mac",
            settings: { surface: "both" },
            attribution: { kind: "member", memberId: "ana" },
          },
        ],
      });
    }).pipe(Effect.provide(serverLayer())),
);

it.effect("t3_notch_settings_set changes only the caller's own device through MCP", () =>
  Effect.gen(function* () {
    const registry = yield* NotchSettingsRegistry.NotchSettingsRegistry;
    yield* report(registry, "owner-session", "owner-mac", defaults, 1);
    yield* report(registry, "member:ana", "ana-mac", defaults, 2);

    const crossUser = yield* callTool(threadScope(ownerThread), "t3_notch_settings_set", {
      clientId: "ana-mac",
      surface: "both",
    });
    expect(failureCode(crossUser)).toBe("capability_denied");

    const member = yield* callTool(threadScope(memberThread), "t3_notch_settings_set", {
      clientId: "ana-mac",
      surface: "notifications",
      silent: true,
    });
    expect(member.isError).not.toBe(true);
    expect(member.structuredContent).toMatchObject({
      device: {
        clientId: "ana-mac",
        settings: { enabled: true, surface: "notifications", silent: true, expiryMinutes: 30 },
        attribution: { kind: "member", memberId: "ana" },
      },
    });

    const memberCrossUser = yield* callTool(threadScope(memberThread), "t3_notch_settings_set", {
      clientId: "owner-mac",
      silent: true,
    });
    expect(failureCode(memberCrossUser)).toBe("capability_denied");

    const owner = yield* callTool(threadScope(ownerThread), "t3_notch_settings_set", {
      clientId: "owner-mac",
      expiryMinutes: 15,
    });
    expect(owner.isError).not.toBe(true);
    expect(owner.structuredContent).toMatchObject({
      device: {
        clientId: "owner-mac",
        settings: { enabled: true, surface: "notch", silent: false, expiryMinutes: 15 },
        attribution: { kind: "owner" },
      },
    });

    const ownerClient = yield* callTool(clientScope(), "t3_notch_settings_set", {
      clientId: "owner-mac",
      enabled: false,
    });
    expect(ownerClient.isError).not.toBe(true);

    const empty = yield* callTool(threadScope(ownerThread), "t3_notch_settings_set", {
      clientId: "owner-mac",
    });
    expect(failureCode(empty)).toBe("invalid_request");

    for (const args of [
      { clientId: "owner-mac", surface: "pointer" },
      { clientId: "owner-mac", expiryMinutes: 0 },
      { clientId: "owner-mac", expiryMinutes: 1441 },
      { clientId: "owner-mac", expiryMinutes: 1.5 },
    ]) {
      const invalid = yield* Effect.exit(
        callTool(threadScope(ownerThread), "t3_notch_settings_set", args),
      );
      expect(Exit.isFailure(invalid)).toBe(true);
    }

    const readOnly = yield* callTool(
      clientScope({ access: "read-only" }),
      "t3_notch_settings_set",
      {
        clientId: "owner-mac",
        enabled: true,
      },
    );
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
      const read = yield* callTool(scope(), "t3_notch_settings_read");
      expect(failureCode(read)).toBe("capability_denied");
      const write = yield* callTool(scope(), "t3_notch_settings_set", {
        clientId: "owner-mac",
        silent: true,
      });
      expect(failureCode(write)).toBe("capability_denied");
    }
  }).pipe(Effect.provide(serverLayer())),
);

it.effect("t3_notch_settings tools refuse a removed member", () =>
  Effect.gen(function* () {
    const registry = yield* NotchSettingsRegistry.NotchSettingsRegistry;
    yield* report(registry, "member:ana", "ana-mac", defaults, 2);
    const read = yield* callTool(threadScope(memberThread), "t3_notch_settings_read");
    expect(failureCode(read)).toBe("capability_denied");
    const write = yield* callTool(threadScope(memberThread), "t3_notch_settings_set", {
      clientId: "ana-mac",
      silent: true,
    });
    expect(failureCode(write)).toBe("capability_denied");
  }).pipe(Effect.provide(serverLayer(["beto"]))),
);
