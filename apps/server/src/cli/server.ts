// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";

import { Distribution } from "@t3tools/shared/distribution";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command, Flag, GlobalFlag } from "effect/cli";
import * as CliError from "effect/cli/CliError";

import { awaitServiceLauncherStop } from "../cloud/serviceLauncherClient.ts";
import * as RehearsalSandbox from "../rehearsal/RehearsalSandbox.ts";
import { runRehearsalSupervisorProcess } from "../rehearsal/RehearsalSupervisorRuntime.ts";
import * as ServerConfig from "../config.ts";
import { stopOnLauncherLoss } from "../launcherWatch.ts";
import * as DatabaseMaintenance from "../persistence/DatabaseMaintenance.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Path from "effect/Path";
import * as AutomaticPort from "./automaticPort.ts";
import {
  type CliServerFlags,
  normalizeServerCwdArgument,
  resolveServerConfig,
  sharedServerCommandFlags,
} from "./config.ts";

const encodeCommand = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

interface CleanRehearsalSupervisorPayload {
  readonly homeDir: string;
  readonly host: string;
  readonly port: number;
  readonly cwd: string;
  readonly argv: ReadonlyArray<string>;
}

const parseCleanRehearsalSupervisorPayload = (
  raw: string,
): CleanRehearsalSupervisorPayload | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.homeDir !== "string" ||
    typeof record.host !== "string" ||
    typeof record.port !== "number" ||
    typeof record.cwd !== "string" ||
    !Array.isArray(record.argv) ||
    !record.argv.every((value) => typeof value === "string")
  ) {
    return undefined;
  }
  return {
    homeDir: record.homeDir,
    host: record.host,
    port: record.port,
    cwd: record.cwd,
    argv: record.argv as ReadonlyArray<string>,
  };
};

const runCleanRehearsalSupervisorProcess = (
  payload: CleanRehearsalSupervisorPayload,
): Promise<number> =>
  new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value === undefined) continue;
      if (key.startsWith("NODE_")) continue;
      if (key === "R4CODE_REHEARSAL_CLEAN_SUPERVISOR") continue;
      env[key] = value;
    }
    env.R4CODE_REHEARSAL_CLEAN_SUPERVISOR = JSON.stringify(payload);
    const child = NodeChildProcess.spawn(process.execPath, process.argv.slice(1), {
      cwd: process.cwd(),
      env,
      stdio: ["inherit", "inherit", "inherit"],
    });
    const forward = (signal: NodeJS.Signals) => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    };
    const onSigint = () => forward("SIGINT");
    const onSigterm = () => forward("SIGTERM");
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    const cleanup = () => {
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
    };
    child.once("error", (error) => {
      cleanup();
      reject(error);
    });
    child.once("exit", (code, signal) => {
      cleanup();
      resolve(code ?? (signal === null ? 1 : 1));
    });
  });

// Untraced: a span that lasts the whole process would parent everything the server does.
const runServerCommand = Effect.fnUntraced(function* (
  flags: CliServerFlags,
  options?: {
    readonly startupPresentation?: ServerConfig.StartupPresentation;
    readonly forceAutoBootstrapProjectFromCwd?: boolean;
    readonly rejectRunningServer?: boolean;
  },
) {
  const rehearsalRequested = Option.getOrElse(flags.rehearsal ?? Option.none(), () => false);
  // @effect-diagnostics-next-line processEnvInEffect:off -- Sandbox preflight runs before any service exists.
  const isSandboxChild = process.env.R4CODE_REHEARSAL_SANDBOX_CHILD === "1";
  // @effect-diagnostics-next-line processEnvInEffect:off -- Clean-supervisor re-exec runs before any service exists.
  const cleanSupervisorRaw = process.env.R4CODE_REHEARSAL_CLEAN_SUPERVISOR;
  if (rehearsalRequested && !isSandboxChild && cleanSupervisorRaw !== undefined) {
    const payload = parseCleanRehearsalSupervisorPayload(cleanSupervisorRaw);
    if (payload === undefined) {
      const message = "Rehearsal mode received an invalid clean-supervisor payload.";
      return yield* new CliError.UserError({ cause: message, userMessage: message });
    }
    const supervisorEnv: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value === undefined) continue;
      if (key.startsWith("NODE_")) continue;
      if (key === "R4CODE_REHEARSAL_CLEAN_SUPERVISOR") continue;
      supervisorEnv[key] = value;
    }
    const exitCode = yield* Effect.tryPromise({
      try: () => runRehearsalSupervisorProcess({ ...payload, env: supervisorEnv }),
      catch: (error) =>
        new CliError.UserError({
          cause: error,
          userMessage: error instanceof Error ? error.message : String(error),
        }),
    });
    if (exitCode !== 0) process.exitCode = exitCode;
    return;
  }
  if (rehearsalRequested && isSandboxChild) {
    const selfCheckError = RehearsalSandbox.rehearsalSelfCheckError();
    if (selfCheckError !== undefined) {
      return yield* new CliError.UserError({
        cause: selfCheckError,
        userMessage: selfCheckError,
      });
    }
  }

  const logLevel = yield* GlobalFlag.LogLevel;
  const selectAutomaticPort = yield* AutomaticPort.make.pipe(Effect.provide(ProcessRunner.layer));
  if (rehearsalRequested && !isSandboxChild) {
    const supportError = RehearsalSandbox.rehearsalRuntimeSupportError(process.versions.node);
    if (supportError !== undefined) {
      return yield* new CliError.UserError({ cause: supportError, userMessage: supportError });
    }
    const config = yield* resolveServerConfig(flags, logLevel, {
      ...options,
      selectAutomaticPort,
      prepareDirectories: false,
    });
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeExists = yield* fs.exists(config.baseDir).pipe(Effect.orElseSucceed(() => false));
    const homeDir = homeExists
      ? yield* fs
          .realPath(config.baseDir)
          .pipe(Effect.orElseSucceed(() => path.resolve(config.baseDir)))
      : path.resolve(config.baseDir);
    const portArgs = Option.isNone(flags.port ?? Option.none())
      ? ["--port", String(config.port)]
      : [];
    const supervisorPayload: CleanRehearsalSupervisorPayload = {
      homeDir,
      host: config.host ?? "127.0.0.1",
      port: config.port,
      cwd: process.cwd(),
      argv: [...process.argv.slice(1), ...portArgs],
    };
    const currentPermission = process.permission;
    const cleanSupervisorNeeded =
      currentPermission !== undefined &&
      (!currentPermission.has("net") ||
        !currentPermission.has("fs.write", homeDir) ||
        !currentPermission.has("fs.write", path.join(homeDir, "tmp")) ||
        !currentPermission.has("fs.write", path.join(homeDir, "userdata")));
    const exitCode = yield* Effect.tryPromise({
      try: () =>
        cleanSupervisorNeeded
          ? runCleanRehearsalSupervisorProcess(supervisorPayload)
          : runRehearsalSupervisorProcess({ ...supervisorPayload, env: process.env }),
      catch: (error) =>
        new CliError.UserError({
          cause: error,
          userMessage: error instanceof Error ? error.message : String(error),
        }),
    });
    if (exitCode !== 0) process.exitCode = exitCode;
    return;
  }

  // Before config resolution, which claims a port and creates directories.
  const { runServer } = yield* Effect.promise(() => import("../server.ts"));
  const config = yield* resolveServerConfig(flags, logLevel, { ...options, selectAutomaticPort });
  const run = Effect.raceFirst(
    runServer.pipe(Effect.provideService(ServerConfig.ServerConfig, config)),
    awaitServiceLauncherStop().pipe(Effect.andThen(Effect.interrupt)),
  ).pipe(
    // Settings' Reclaim stops the server; repair once the database is closed, before the restart.
    Effect.ensuring(
      DatabaseMaintenance.runRequestedReclaim(config.dbPath).pipe(
        Effect.provide(DatabaseMaintenance.layer),
      ),
    ),
  );
  if (config.mode !== "desktop" || config.desktopBootstrapToken === undefined) return yield* run;
  return yield* stopOnLauncherLoss(run);
});

export const runDefaultServerCommand = Effect.fnUntraced(function* (flags: CliServerFlags) {
  if (Option.isSome(flags.cwd)) {
    const cwd = yield* normalizeServerCwdArgument(flags.cwd.value);
    const fs = yield* FileSystem.FileSystem;
    const platform = yield* HostProcess.Platform;
    const explicitPath =
      cwd === "." ||
      cwd === ".." ||
      cwd === "~" ||
      /[/\\]/.test(cwd) ||
      (platform === "win32" && /^[a-z]:/i.test(cwd));
    if (!explicitPath && (!(yield* fs.exists(cwd)) || (yield* fs.stat(cwd)).type !== "Directory")) {
      return yield* new CliError.UserError({
        cause: cwd,
        userMessage: `Unknown command ${yield* encodeCommand(cwd)}. Use "${Distribution.cliCommand} --help" for commands or an explicit path such as "${Distribution.cliCommand} ./my-project" for a new directory.`,
      });
    }
  }
  return yield* runServerCommand(flags, { rejectRunningServer: true });
});

export const startCommand = Command.make("start", { ...sharedServerCommandFlags }).pipe(
  Command.withDescription(`Same as \`${Distribution.cliCommand}\`.`),
  Command.unlisted,
  Command.withHandler((flags) => runServerCommand(flags, { rejectRunningServer: true })),
);

const rehearsalFlag = Flag.Boolean("rehearsal").pipe(
  Flag.withDescription(
    "Run rehearsal mode under the Node permission model with writes confined to --base-dir and external effects off.",
  ),
  Flag.optional,
);

// Serve never bootstraps a project, so it does not offer the flag that asks for one.
const { autoBootstrapProjectFromCwd: _, ...serveCommandFlags } = sharedServerCommandFlags;

export const serveCommand = Command.make("serve", {
  ...serveCommandFlags,
  rehearsal: rehearsalFlag,
}).pipe(
  Command.withShortDescription("Run T3 Code in this terminal, with no browser."),
  Command.withDescription(
    `Run T3 Code in this terminal without opening a browser, and print pairing details. The background service runs this too, without printing them: pair with \`${Distribution.cliCommand} pair\`. To set up access from your other devices, run \`${Distribution.cliCommand} up\`.`,
  ),
  Command.withHandler((flags) =>
    runServerCommand(
      { ...flags, autoBootstrapProjectFromCwd: Option.none() },
      {
        startupPresentation: "headless",
        forceAutoBootstrapProjectFromCwd: false,
      },
    ),
  ),
);
