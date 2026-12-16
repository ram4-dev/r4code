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
    const exitCode = yield* Effect.promise(() =>
      runRehearsalSupervisorProcess({
        homeDir,
        host: config.host ?? "127.0.0.1",
        port: config.port,
        cwd: process.cwd(),
        argv: [...process.argv.slice(1), ...portArgs],
      }),
    );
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
