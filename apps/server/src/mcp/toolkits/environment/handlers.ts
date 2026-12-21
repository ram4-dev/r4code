import {
  isUnattributableMemberId,
  type McpServerConfig,
  type McpServerProjectOverride,
  type McpServerVariable,
  OrchestratorMcpFailure,
  type ProjectId,
  type SecretRef,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpSignIn from "../../../mcpApps/McpSignIn.ts";
import * as NotchAccessibilityRegistry from "../../../notch/NotchAccessibilityRegistry.ts";
import * as NotchDisplayRegistry from "../../../notch/NotchDisplayRegistry.ts";
import * as NotchSettingsRegistry from "../../../notch/NotchSettingsRegistry.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Settings from "../../../serverSettings.ts";
import * as RehearsalPolicy from "../../../rehearsal/RehearsalPolicy.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, unavailable } from "../../threadAccess.ts";
import { EnvironmentToolkit } from "./tools.ts";

export function preferences(settings: ServerSettings) {
  const {
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    enableProviderUpdateChecks,
    backgroundActivity,
    sourceControlWritingStyle,
  } = settings;
  const characters = Array.from(sourceControlWritingStyle.customInstructions);
  return {
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    enableProviderUpdateChecks,
    backgroundActivity: { profile: backgroundActivity.profile },
    sourceControlWritingStyle: {
      ...sourceControlWritingStyle,
      customInstructions: characters.slice(0, 4000).join(""),
      truncated: characters.length > 4000,
    },
  };
}
type McpServerEntry = McpServerConfig | McpServerProjectOverride;

/** MCP servers as `t3_mcp_servers_read` shows them: a secret only as `{ stored }`. */
function mcpServersView(servers: { readonly [name: string]: McpServerEntry }) {
  const values = (variables: ReadonlyArray<McpServerVariable>) =>
    Object.fromEntries(
      variables.map((variable) => [
        variable.name,
        variable.sensitive ? { stored: variable.value !== "" } : variable.value,
      ]),
    );
  return {
    servers: Object.fromEntries(
      Object.entries(servers).map(([name, { enabled, transport }]) => [
        name,
        transport === undefined
          ? { enabled }
          : transport.type === "stdio"
            ? {
                enabled,
                command: transport.command,
                args: transport.args,
                env: values(transport.env),
              }
            : {
                enabled,
                url: transport.url,
                headers: values(transport.headers),
                ...(transport.oauth === undefined
                  ? {}
                  : {
                      oauth: {
                        clientId: transport.oauth.clientId,
                        ...(transport.oauth.clientSecret === undefined
                          ? {}
                          : {
                              clientSecret: transport.oauth.clientSecret.sensitive
                                ? { stored: transport.oauth.clientSecret.value !== "" }
                                : transport.oauth.clientSecret.value,
                            }),
                      },
                    }),
              },
      ]),
    ),
  };
}

type McpValue =
  | string
  | { readonly secretRef: SecretRef; readonly prefix?: string }
  | { readonly stored: true };
interface McpServerInput {
  readonly enabled?: boolean;
  readonly command?: string;
  readonly args?: ReadonlyArray<string>;
  readonly env?: { readonly [name: string]: McpValue };
  readonly url?: string;
  readonly headers?: { readonly [name: string]: McpValue };
  readonly oauth?: { readonly clientId: string; readonly clientSecret?: McpValue };
}
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const mcpServerConfig = Effect.fn("EnvironmentToolkit.mcpServerConfig")(function* (
  server: McpServerInput,
  existing: McpServerEntry | undefined,
  projectId: ProjectId | undefined,
) {
  if ((server.command === undefined) === (server.url === undefined)) {
    return yield* invalid("Give either `command` or `url`.");
  }
  if (server.command !== undefined && server.headers !== undefined) {
    return yield* invalid("`headers` go with `url`.");
  }
  if (server.url !== undefined && (server.args !== undefined || server.env !== undefined)) {
    return yield* invalid("`args` and `env` go with `command`.");
  }
  if (server.command !== undefined && server.oauth !== undefined) {
    return yield* invalid("`oauth` goes with `url`.");
  }
  const entries = Object.entries(
    (server.command === undefined ? server.headers : server.env) ?? {},
  );
  // Keys are stored per transport (env or header), so one survives only on the same transport.
  const transport = existing?.transport;
  const sameTransport =
    transport !== undefined && (server.command !== undefined) === (transport.type === "stdio");
  const stored = new Set(
    (!sameTransport ? [] : transport.type === "stdio" ? transport.env : transport.headers).flatMap(
      (variable) => (variable.sensitive && variable.value !== "" ? [variable.name] : []),
    ),
  );
  // Checked before any secretRef is used: each one is good for a single save.
  for (const [name, value] of entries) {
    if (typeof value === "string") continue;
    if ("stored" in value && !stored.has(name)) {
      return yield* invalid(`No secret is stored for ${name}.`);
    }
    if ("secretRef" in value && projectId === undefined) {
      return yield* invalid("A `secretRef` can only be used from the thread that asked for it.");
    }
  }
  const oauthSecret = server.oauth?.clientSecret;
  const storedOAuthSecret =
    transport?.type === "http" &&
    transport.oauth?.clientSecret?.sensitive === true &&
    transport.oauth.clientSecret.value !== "";
  if (oauthSecret !== undefined && typeof oauthSecret !== "string") {
    if ("stored" in oauthSecret && !storedOAuthSecret) {
      return yield* invalid("No OAuth client secret is stored for this server.");
    }
    if ("secretRef" in oauthSecret && projectId === undefined) {
      return yield* invalid("A `secretRef` can only be used from the thread that asked for it.");
    }
  }
  const secretRequests = yield* SecretRequests.SecretRequests;
  const variables = yield* Effect.forEach(
    entries,
    ([name, value]): Effect.Effect<McpServerVariable, OrchestratorMcpFailure> =>
      typeof value === "string"
        ? Effect.succeed({ name, value, sensitive: false })
        : "stored" in value
          ? Effect.succeed({ name, value: "", sensitive: true, valueRedacted: true })
          : secretRequests.consume({ ref: value.secretRef, projectId: projectId! }).pipe(
              Effect.mapError((error) => invalid(error.message)),
              Effect.map((secret) => ({
                name,
                value: (value.prefix ?? "") + secret,
                sensitive: true,
              })),
            ),
  );
  const clientSecret =
    oauthSecret === undefined
      ? undefined
      : typeof oauthSecret === "string"
        ? { value: oauthSecret, sensitive: false }
        : "stored" in oauthSecret
          ? { value: "", sensitive: true, valueRedacted: true }
          : yield* secretRequests
              .consume({ ref: oauthSecret.secretRef, projectId: projectId! })
              .pipe(
                Effect.mapError((error) => invalid(error.message)),
                Effect.map((secret) => ({
                  value: (oauthSecret.prefix ?? "") + secret,
                  sensitive: true,
                })),
              );
  const oauth =
    server.oauth === undefined
      ? {}
      : {
          oauth: {
            clientId: server.oauth.clientId,
            ...(clientSecret === undefined ? {} : { clientSecret }),
          },
        };
  return {
    enabled: server.enabled ?? true,
    transport:
      server.command === undefined
        ? { type: "http" as const, url: server.url!, headers: variables, ...oauth }
        : {
            type: "stdio" as const,
            command: server.command,
            args: server.args ?? [],
            env: variables,
          },
  } satisfies McpServerConfig;
});

/** A project's entry: its own server, or with only `enabled`, a switch on the environment's. */
const projectServerEntry = Effect.fn("EnvironmentToolkit.projectServerEntry")(function* (
  server: McpServerInput,
  existing: McpServerProjectOverride | undefined,
  inherited: McpServerConfig | undefined,
  projectId: ProjectId | undefined,
) {
  if (server.command !== undefined || server.url !== undefined) {
    return yield* mcpServerConfig(server, existing, projectId);
  }
  if (server.args !== undefined || server.env !== undefined || server.headers !== undefined) {
    return yield* invalid(
      "Give `command` or `url`, or only `enabled` to switch the environment's.",
    );
  }
  if (inherited === undefined) {
    return yield* invalid("The environment has no server by that name to switch.");
  }
  return { enabled: server.enabled ?? true } satisfies McpServerProjectOverride;
});

const requireProject = Effect.fn("EnvironmentToolkit.requireProject")(function* (
  projectId: ProjectId,
) {
  const projects = yield* Project.ProjectService;
  const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(project)) return yield* invalid("The project was not found.");
});

const GB = 1e9;
const gigabytes = (bytes: number) => Math.round((bytes / GB) * 10) / 10;

const machine = Effect.gen(function* () {
  const hostResources = yield* HostResources.HostResources;
  const [snapshot, pressure] = yield* Effect.all([hostResources.read, hostResources.readPressure], {
    concurrency: "unbounded",
  });
  return {
    pressure: {
      memory: pressure.memory,
      cpu: pressure.cpu,
      io: pressure.io,
      disk: pressure.disk,
    },
    cpuCount: snapshot.cpuCount,
    cpuUsedPercent:
      snapshot.cpuUtilization === null ? null : Math.round(snapshot.cpuUtilization * 100),
    memoryAvailableGb: gigabytes(snapshot.availableMemoryBytes),
    memoryTotalGb: gigabytes(snapshot.totalMemoryBytes),
    diskFreeGb:
      snapshot.diskFreeBytes === undefined || snapshot.diskFreeBytes === null
        ? null
        : gigabytes(snapshot.diskFreeBytes),
  };
});

const access = Effect.gen(function* () {
  const context = yield* readCaller();
  const environment = yield* Environment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  if (descriptor.environmentId !== context.scope.environmentId)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential belongs to another environment.",
    });
  return { ...context, descriptor, settings: yield* Settings.ServerSettingsService };
});
const notchAccessibilityDenied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const resolveNotchDeviceView = Effect.fn("EnvironmentToolkit.resolveNotchDeviceView")(function* (
  subject: string,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.capabilities.has("orchestration")) {
    return yield* notchAccessibilityDenied(`This credential cannot read notch ${subject}.`);
  }
  const environment = yield* Environment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  if (descriptor.environmentId !== scope.environmentId) {
    return yield* notchAccessibilityDenied("This credential belongs to another environment.");
  }
  if (scope.client?.linked === true) {
    return yield* notchAccessibilityDenied(`A linked client cannot read notch ${subject}.`);
  }
  if (scope.client?.senderThread !== undefined) {
    return yield* notchAccessibilityDenied(`A forwarded client call cannot read notch ${subject}.`);
  }
  if (scope.thread === undefined) {
    if (scope.client === undefined) {
      return yield* notchAccessibilityDenied(
        "The caller cannot be attributed to an owner or member.",
      );
    }
    return { kind: "owner" as const };
  }
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(scope.thread.threadId)
    .pipe(Effect.catchCause(() => Effect.succeed(null)));
  if (shell === null || shell.deletedAt !== null) {
    return yield* notchAccessibilityDenied("The calling thread could not be read.");
  }
  if (shell.linkOrigin !== undefined && shell.linkOrigin !== null) {
    return yield* notchAccessibilityDenied(
      `A linked-environment thread cannot read notch ${subject}.`,
    );
  }
  const activeRunId = shell.activeRunId;
  if (activeRunId === null || activeRunId === undefined) {
    return yield* notchAccessibilityDenied("The calling thread has no active run.");
  }
  const records = yield* threads
    .getProjectThreadRecords({ projectId: shell.projectId, threadId: scope.thread.threadId }, [
      "runs",
    ])
    .pipe(Effect.catchCause(() => Effect.succeed(null)));
  const runs = (records as { readonly runs?: unknown } | null)?.runs;
  if (!Array.isArray(runs)) {
    return yield* notchAccessibilityDenied("The calling thread's runs could not be read.");
  }
  const run = runs.find(
    (candidate) =>
      typeof candidate === "object" &&
      candidate !== null &&
      (candidate as { readonly id?: unknown }).id === activeRunId,
  ) as { readonly requestedByMemberId?: unknown } | undefined;
  if (run === undefined) {
    return yield* notchAccessibilityDenied("The active run could not be attributed.");
  }
  const memberId = run.requestedByMemberId;
  if (memberId === undefined || memberId === null || memberId === "") {
    return { kind: "owner" as const };
  }
  if (typeof memberId !== "string" || isUnattributableMemberId(memberId)) {
    return yield* notchAccessibilityDenied(
      "The calling run cannot be attributed to an owner or member.",
    );
  }
  return { kind: "member" as const, memberId };
});

export const layer = McpToolAccess.toLayer(
  EnvironmentToolkit,
  Effect.gen(function* () {
    const notchAccessibility = yield* Effect.serviceOption(
      NotchAccessibilityRegistry.NotchAccessibilityRegistry,
    );
    const notchDisplay = yield* Effect.serviceOption(NotchDisplayRegistry.NotchDisplayRegistry);
    const notchSettings = yield* Effect.serviceOption(NotchSettingsRegistry.NotchSettingsRegistry);
    return {
      t3_notch_accessibility_read: McpToolAccess.reads(({ clientId }) =>
        Effect.gen(function* () {
          const view = yield* resolveNotchDeviceView("Accessibility states");
          if (Option.isNone(notchAccessibility)) {
            return yield* notchAccessibilityDenied("Notch Accessibility states are unavailable.");
          }
          const devices = yield* notchAccessibility.value
            .read(view)
            .pipe(
              Effect.catchCause(() =>
                Effect.fail(
                  notchAccessibilityDenied(
                    "Notch Accessibility states are unavailable to this caller.",
                  ),
                ),
              ),
            );
          return {
            devices:
              clientId === undefined
                ? devices
                : devices.filter((device) => device.clientId === clientId),
          };
        }),
      ),
      t3_notch_display_read: McpToolAccess.reads(({ clientId }) =>
        Effect.gen(function* () {
          const view = yield* resolveNotchDeviceView("display settings");
          if (Option.isNone(notchDisplay)) {
            return yield* notchAccessibilityDenied("Notch display settings are unavailable.");
          }
          const devices = yield* notchDisplay.value
            .read(view)
            .pipe(
              Effect.catchCause(() =>
                Effect.fail(
                  notchAccessibilityDenied(
                    "Notch display settings are unavailable to this caller.",
                  ),
                ),
              ),
            );
          return {
            devices:
              clientId === undefined
                ? devices
                : devices.filter((device) => device.clientId === clientId),
          };
        }),
      ),
      t3_notch_display_set: McpToolAccess.writes(
        ({ clientId, display }) =>
          Effect.gen(function* () {
            const view = yield* resolveNotchDeviceView("display settings");
            if (Option.isNone(notchDisplay)) {
              return yield* notchAccessibilityDenied("Notch display settings are unavailable.");
            }
            const device = yield* notchDisplay.value.set(view, { clientId, display });
            return { device };
          }),
        { what: "change the macOS notch display" },
      ),
      t3_notch_settings_read: McpToolAccess.reads(({ clientId }) =>
        Effect.gen(function* () {
          const view = yield* resolveNotchDeviceView("decision settings");
          if (Option.isNone(notchSettings)) {
            return yield* notchAccessibilityDenied("Notch decision settings are unavailable.");
          }
          const devices = yield* notchSettings.value
            .read(view)
            .pipe(
              Effect.catchCause(() =>
                Effect.fail(
                  notchAccessibilityDenied(
                    "Notch decision settings are unavailable to this caller.",
                  ),
                ),
              ),
            );
          return {
            devices:
              clientId === undefined
                ? devices
                : devices.filter((device) => device.clientId === clientId),
          };
        }),
      ),
      t3_notch_settings_set: McpToolAccess.writes(
        ({ clientId, enabled, surface, silent, expiryMinutes }) =>
          Effect.gen(function* () {
            const view = yield* resolveNotchDeviceView("decision settings");
            if (Option.isNone(notchSettings)) {
              return yield* notchAccessibilityDenied("Notch decision settings are unavailable.");
            }
            const patch: NotchSettingsRegistry.NotchSettingsPatch = {
              ...(enabled === undefined ? {} : { enabled }),
              ...(surface === undefined ? {} : { surface }),
              ...(silent === undefined ? {} : { silent }),
              ...(expiryMinutes === undefined ? {} : { expiryMinutes }),
            };
            const device = yield* notchSettings.value.set(view, { clientId, patch });
            return { device };
          }),
        { what: "change the macOS notch decision settings" },
      ),
      t3_environment_read: McpToolAccess.reads(() =>
        Effect.gen(function* () {
          const { descriptor, settings } = yield* access;
          const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
          const rehearsal = yield* RehearsalPolicy.isRehearsalActive;
          return {
            environmentId: descriptor.environmentId,
            label: descriptor.label,
            serverVersion: descriptor.serverVersion,
            platform: descriptor.platform,
            preferences: preferences(current),
            rehearsal,
            machine: yield* machine,
          };
        }),
      ),
      t3_environment_preferences_update: McpToolAccess.writesEnvironment((patch, check) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
          const update = Effect.gen(function* () {
            // The turn may have ended, or the thread's modes changed, while this waited for the lock.
            yield* check;
            const { settings } = yield* access;
            return preferences(
              yield* settings.updateSettings(patch).pipe(Effect.mapError(unavailable)),
            );
          });
          return yield* scope.thread === undefined
            ? update
            : executor.withLock(scope.thread.threadId, update);
        }),
      ),
      t3_mcp_servers_read: McpToolAccess.reads(({ projectId }) =>
        Effect.gen(function* () {
          const { settings } = yield* access;
          const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
          if (projectId === undefined) return mcpServersView(current.mcpServers);
          yield* requireProject(projectId);
          return mcpServersView(current.projectSettingsOverrides[projectId]?.mcpServers ?? {});
        }),
      ),
      t3_mcp_server_update: McpToolAccess.writesEnvironment(({ projectId, name, server }, check) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
          const update = Effect.gen(function* () {
            const { caller } = yield* check;
            const { settings } = yield* access;
            const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
            if (projectId !== undefined) {
              yield* requireProject(projectId);
              const entry =
                server === null
                  ? null
                  : yield* projectServerEntry(
                      server,
                      current.projectSettingsOverrides[projectId]?.mcpServers?.[name],
                      current.mcpServers[name],
                      caller?.projectId,
                    );
              const saved = yield* settings
                .updateProjectMcpServer(projectId, name, entry)
                .pipe(Effect.mapError(unavailable));
              return mcpServersView(saved.projectSettingsOverrides[projectId]?.mcpServers ?? {});
            }
            const config =
              server === null
                ? null
                : yield* mcpServerConfig(server, current.mcpServers[name], caller?.projectId);
            const saved = yield* (yield* McpSignIn.McpSignIn)
              .saveServer({ threadId: scope.thread?.threadId, name, config })
              .pipe(
                Effect.mapError((error) =>
                  error._tag === "ProviderMcpSignInError"
                    ? new OrchestratorMcpFailure({
                        code: "orchestration_error",
                        message: error.detail,
                      })
                    : unavailable(),
                ),
              );
            return mcpServersView(saved.mcpServers);
          });
          return yield* scope.thread === undefined
            ? update
            : executor.withLock(scope.thread.threadId, update);
        }),
      ),
    };
  }),
);
