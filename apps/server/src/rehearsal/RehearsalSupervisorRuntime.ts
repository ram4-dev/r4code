// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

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

export const runRehearsalSupervisorProcess = (
  input: RehearsalSupervisorProcessInput,
): Promise<number> =>
  new Promise((resolve, reject) => {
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
        args: raw.args,
        cwd: raw.cwd,
        timeoutMs: raw.timeoutMs,
        maxOutputBytes: raw.maxOutputBytes,
      };
      void handleRehearsalSupervisorMessage(request, {
        homeDir: input.homeDir,
        maxOutputBytes: REHEARSAL_SUPERVISOR_LIMITS.maxOutputBytes,
        timeoutMs: REHEARSAL_SUPERVISOR_LIMITS.timeoutMs,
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
