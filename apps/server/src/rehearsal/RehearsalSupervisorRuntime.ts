// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { rehearsalWritableDirectories } from "./RehearsalBoundaries.ts";
import {
  buildRehearsalOsSandboxCommand,
  resolveRehearsalOsSandbox,
  verifyRehearsalOsSandbox,
} from "./RehearsalOsSandbox.ts";
import {
  handleRehearsalSupervisorMessage,
  REHEARSAL_SUPERVISOR_LIMITS,
  rehearsalChildEnv,
  rehearsalControlSocketPath,
  rehearsalHttpSocketPath,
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

const listenUnixServer = (server: NodeNet.Server, socketPath: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(socketPath);
  });

const listenTcpServer = (server: NodeNet.Server, host: string, port: number): Promise<void> =>
  new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ host, port });
  });

const closeNodeServer = (server: NodeNet.Server | undefined): Promise<void> =>
  new Promise((resolve) => {
    if (server === undefined) {
      resolve();
      return;
    }
    try {
      server.close(() => resolve());
    } catch {
      resolve();
    }
  });

const sendSupervisorResponse = (
  socket: NodeNet.Socket,
  requestId: number,
  result: unknown,
): void => {
  if (socket.destroyed || !socket.writable) return;
  try {
    socket.write(`${JSON.stringify({ requestId, result })}\n`);
  } catch {
    socket.destroy();
  }
};

export const runRehearsalSupervisorProcess = async (
  input: RehearsalSupervisorProcessInput,
): Promise<number> => {
  const env = input.env ?? process.env;
  const platform = HostProcess.Platform.defaultValue();
  const gitExecutable = resolveSupervisorGitExecutable(env);
  if (gitExecutable === undefined) {
    throw new Error("Rehearsal mode requires a git executable on PATH.");
  }
  for (const directory of [input.homeDir, ...rehearsalWritableDirectories(input.homeDir)]) {
    NodeFS.mkdirSync(directory, { recursive: true });
  }
  const homeDir = NodeFS.realpathSync(input.homeDir);
  const resolution = resolveRehearsalOsSandbox(platform, env);
  if ("error" in resolution) {
    throw new Error(resolution.error);
  }
  const nodeExecutable = input.executable ?? process.execPath;
  const siblingArgs = input.argv ?? process.argv.slice(1);
  const nodeArgs = [
    ...rehearsalSandboxNodeArgs({ homeDir, host: input.host, port: input.port }),
    ...siblingArgs,
  ];
  const childEnv = rehearsalChildEnv({
    env,
    homeDir,
    host: input.host,
    port: input.port,
    osSandbox: resolution.sandbox.kind,
  });
  await verifyRehearsalOsSandbox({
    sandbox: resolution.sandbox,
    nodeExecutable,
    homeDir,
    env,
  });

  const controlSocketPath = rehearsalControlSocketPath(homeDir);
  const httpSocketPath = rehearsalHttpSocketPath(homeDir);
  const sockets = new Set<NodeNet.Socket>();
  const trackSocket = (socket: NodeNet.Socket): NodeNet.Socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    return socket;
  };
  let controlServer: NodeNet.Server | undefined;
  let proxyServer: NodeNet.Server | undefined;
  let forwardSignal: ((signal: NodeJS.Signals) => void) | undefined;
  let onSigint: (() => void) | undefined;
  let onSigterm: (() => void) | undefined;
  const cleanup = async () => {
    if (onSigint !== undefined) process.off("SIGINT", onSigint);
    if (onSigterm !== undefined) process.off("SIGTERM", onSigterm);
    for (const socket of sockets) {
      try {
        socket.destroy();
      } catch {
        // Best-effort cleanup of an already closed connection.
      }
    }
    sockets.clear();
    await Promise.all([closeNodeServer(controlServer), closeNodeServer(proxyServer)]);
    NodeFS.rmSync(controlSocketPath, { force: true });
    NodeFS.rmSync(httpSocketPath, { force: true });
  };

  try {
    NodeFS.rmSync(controlSocketPath, { force: true });
    NodeFS.rmSync(httpSocketPath, { force: true });
    controlServer = NodeNet.createServer((socket) => {
      trackSocket(socket);
      let buffer = "";
      socket.setEncoding("utf8");
      socket.on("error", () => socket.destroy());
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        for (;;) {
          const newline = buffer.indexOf("\n");
          if (newline < 0) break;
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line.length === 0) continue;
          let raw: unknown;
          try {
            raw = JSON.parse(line);
          } catch {
            continue;
          }
          if (!isRecord(raw) || typeof raw.requestId !== "number") continue;
          const requestId = raw.requestId;
          const request = {
            type: raw.type,
            operation: raw.operation,
            cwd: raw.cwd,
            timeoutMs: raw.timeoutMs,
            maxOutputBytes: raw.maxOutputBytes,
          };
          void handleRehearsalSupervisorMessage(request, {
            homeDir,
            maxOutputBytes: REHEARSAL_SUPERVISOR_LIMITS.maxOutputBytes,
            timeoutMs: REHEARSAL_SUPERVISOR_LIMITS.timeoutMs,
            gitExecutable,
          }).then(
            (result) => sendSupervisorResponse(socket, requestId, result),
            (error: unknown) =>
              sendSupervisorResponse(socket, requestId, {
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              }),
          );
        }
      });
    });
    await listenUnixServer(controlServer, controlSocketPath);

    proxyServer = NodeNet.createServer((client) => {
      trackSocket(client);
      const upstream = trackSocket(NodeNet.connect(httpSocketPath));
      const closeBoth = () => {
        client.destroy();
        upstream.destroy();
      };
      client.on("error", closeBoth);
      upstream.on("error", closeBoth);
      client.on("close", () => upstream.destroy());
      upstream.on("close", () => client.destroy());
      client.pipe(upstream);
      upstream.pipe(client);
    });
    await listenTcpServer(proxyServer, input.host, input.port);

    const command = buildRehearsalOsSandboxCommand({
      sandbox: resolution.sandbox,
      executable: nodeExecutable,
      args: nodeArgs,
      homeDir,
      env: childEnv,
    });
    const child = NodeChildProcess.spawn(command.executable, command.args, {
      cwd: input.cwd ?? process.cwd(),
      env: command.env,
      stdio: ["inherit", "inherit", "inherit"],
    });
    forwardSignal = (signal: NodeJS.Signals) => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill(signal);
      }
    };
    onSigint = () => forwardSignal?.("SIGINT");
    onSigterm = () => forwardSignal?.("SIGTERM");
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    return await new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        resolve(code ?? (signal === null ? 1 : 1));
      });
    });
  } finally {
    await cleanup();
  }
};
