import { expect, it } from "@effect/vitest";
import {
  CALM_HOST_PRESSURE,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Environment from "../environment/ServerEnvironment.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as McpSignIn from "../mcpApps/McpSignIn.ts";
import * as Projects from "../project/ProjectService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as Settings from "../serverSettings.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import {
  liveThreadShell,
  noBotThreadsLayer,
  noSharedProjectsLayer,
} from "../mcp/McpToolAccess.testkit.ts";
import * as EnvironmentHandlers from "../mcp/toolkits/environment/handlers.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import { makeRehearsalPolicy, RehearsalPolicy } from "./RehearsalPolicy.ts";

const environmentId = EnvironmentId.make("environment:rehearsal");
const otherEnvironmentId = EnvironmentId.make("environment:other");
const threadId = ThreadId.make("thread:rehearsal");

interface ReadResult {
  readonly rehearsal?: unknown;
  readonly environmentId?: unknown;
  readonly code?: unknown;
}

function environmentLayer(input: {
  readonly active: boolean;
  readonly descriptorEnvironmentId?: EnvironmentId;
  readonly contextEnvironmentId?: EnvironmentId;
}) {
  const policy = makeRehearsalPolicy({
    active: input.active,
    homeDir: "/tmp/r4code-rehearsal-home",
  });
  return Layer.mergeAll(
    Layer.succeed(RehearsalPolicy, RehearsalPolicy.of(policy)),
    ThreadCommandExecutor.layer,
    noBotThreadsLayer,
    noSharedProjectsLayer,
    Layer.mock(McpSignIn.McpSignIn)({
      saveServer: () => Effect.die("saveServer not used"),
    }),
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: input.contextEnvironmentId ?? environmentId,
      requestNamespace: "provider:rehearsal",
      thread: {
        threadId,
        providerSessionId: "provider:rehearsal",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["orchestration" as const]),
      issuedAt: 0,
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
    }),
    Layer.mock(Environment.ServerEnvironment)({
      getDescriptor: Effect.succeed({
        environmentId: input.descriptorEnvironmentId ?? environmentId,
        label: "Rehearsal Test",
        platform: { os: "linux", arch: "x64" },
        serverVersion: "0.0.0",
        capabilities: { repositoryIdentity: false },
      }),
    }),
    Layer.mock(Settings.ServerSettingsService)({
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
    }),
    Layer.mock(Projects.ProjectService)({}),
    Layer.mock(SecretRequests.SecretRequests)({}),
    Layer.mock(HostResources.HostResources)({
      read: Effect.succeed({
        sampledAt: 0,
        cpuUtilization: 0,
        cpuCount: 8,
        availableMemoryBytes: 8e9,
        totalMemoryBytes: 16e9,
        diskFreeBytes: 100e9,
        diskTotalBytes: 200e9,
      }),
      readPressure: Effect.succeed({ ...CALM_HOST_PRESSURE }),
    }),
  );
}

function readEnvironment(input: {
  readonly active: boolean;
  readonly descriptorEnvironmentId?: EnvironmentId;
  readonly contextEnvironmentId?: EnvironmentId;
}) {
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const results = yield* toolkit
      .handle("t3_environment_read", { environmentId })
      .pipe(Stream.unwrap, Stream.runCollect);
    return results.at(-1)?.result as ReadResult | undefined;
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(environmentLayer(input)),
      ),
    ),
  );
}

it.effect("t3_environment_read reports rehearsal true in rehearsal mode", () =>
  Effect.gen(function* () {
    const result = yield* readEnvironment({ active: true });
    expect(result).toMatchObject({ environmentId, rehearsal: true });
  }),
);

it.effect("t3_environment_read reports rehearsal false in normal mode", () =>
  Effect.gen(function* () {
    const result = yield* readEnvironment({ active: false });
    expect(result).toMatchObject({ environmentId, rehearsal: false });
  }),
);

it.effect("t3_environment_read keeps the environment-scoped read check in rehearsal mode", () =>
  Effect.gen(function* () {
    const result = yield* readEnvironment({
      active: true,
      descriptorEnvironmentId: otherEnvironmentId,
      contextEnvironmentId: environmentId,
    });
    expect(result).toMatchObject({ code: "capability_denied" });
    expect(result?.rehearsal).toBeUndefined();
  }),
);
