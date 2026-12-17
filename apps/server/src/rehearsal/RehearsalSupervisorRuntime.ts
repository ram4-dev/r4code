// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { rehearsalWritableDirectories } from "./RehearsalBoundaries.ts";
import {
  handleRehearsalSupervisorMessage,
  REHEARSAL_SUPERVISOR_LIMITS,
  rehearsalChildEnv,
  rehearsalSandboxNodeArgs,
} from "./RehearsalSandbox.ts";

export interface RehearsalSupervisorProcessInput {
  readonly homeDir: string;
  readonly host: string;
  readonly port: number;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly argv?: ReadonlyArray<string>;
  readonly executable?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const resolveSupervisorGitExecutable = (env: NodeJS.ProcessEnv): string | undefined => {
  const pathValue = env.PATH ?? "";
  const extensions =
    HostProcess.Platform.defaultValue() === "win32"
      ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";")
      : [""];
  for (const directory of pathValue.split(NodePath.delimiter)) {
    if (directory.length === 0) continue;
    const resolvedDirectory = NodePath.resolve(directory);
    for (const extension of extensions) {
      const candidate = NodePath.join(resolvedDirectory, `git${extension}`);
      try {
        if (!NodeFS.statSync(candidate).isFile()) continue;
        NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
        return candidate;
      } catch {
        // Try the next PATH entry.
      }
    }
  }
  return undefined;
};

export const runRehearsalSupervisorProcess = (
  input: RehearsalSupervisorProcessInput,
): Promise<number> =>
  new Promise((resolve, reject) => {
    const gitExecutable = resolveSupervisorGitExecutable(input.env ?? process.env);
    if (gitExecutable === undefined) {
      reject(new Error("Rehearsal mode requires a git executable on PATH."));
      return;
    }
    for (const directory of [input.homeDir, ...rehearsalWritableDirectories(input.homeDir)]) {
      NodeFS.mkdirSync(directory, { recursive: true });
    }
    const siblingArgs = input.argv ?? process.argv.slice(1);
    const supervisorArgs = [
      ...rehearsalSandboxNodeArgs({
        homeDir: input.homeDir,
        host: input.host,
        port: input.port,
      }),
      ...siblingArgs,
    ];
    const child = NodeChildProcess.spawn(input.executable ?? process.execPath, supervisorArgs, {
      cwd: input.cwd ?? process.cwd(),
      env: rehearsalChildEnv({
        env: input.env ?? process.env,
        homeDir: input.homeDir,
        host: input.host,
        port: input.port,
      }),
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });

    const forwardSignal = (signal: NodeJS.Signals) => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill(signal);
      }
    };
    const onSigint = () => forwardSignal("SIGINT");
    const onSigterm = () => forwardSignal("SIGTERM");
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    const cleanup = () => {
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
    };

    child.on("message", (raw: unknown) => {
      if (!isRecord(raw)) return;
      const requestId = raw.requestId;
      if (typeof requestId !== "number") return;
      const request = {
        type: raw.type,
        operation: raw.operation,
        cwd: raw.cwd,
        timeoutMs: raw.timeoutMs,
        maxOutputBytes: raw.maxOutputBytes,
      };
      void handleRehearsalSupervisorMessage(request, {
        homeDir: input.homeDir,
        maxOutputBytes: REHEARSAL_SUPERVISOR_LIMITS.maxOutputBytes,
        timeoutMs: REHEARSAL_SUPERVISOR_LIMITS.timeoutMs,
        gitExecutable,
      }).then(
        (result) => {
          if (child.connected) {
            child.send({ requestId, result });
          }
        },
        (error: unknown) => {
          if (child.connected) {
            child.send({
              requestId,
              result: {
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              },
            });
          }
        },
      );
    });
    child.once("error", (error) => {
      cleanup();
      reject(error);
    });
    child.once("exit", (code, signal) => {
      cleanup();
      resolve(code ?? (signal === null ? 1 : 1));
    });
  });
