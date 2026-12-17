// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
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
  REHEARSAL_PRELOAD_PATH,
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

const resolveRealPath = (target: string): string => {
  try {
    return NodeFS.realpathSync(target);
  } catch {
    return NodePath.resolve(target);
  }
};

const isWithinRoot = (target: string, root: string): boolean =>
  target === root || target.startsWith(`${root}${NodePath.sep}`);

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

const serverHandleFd = (server: NodeNet.Server): number => {
  const handle = (server as unknown as { _handle?: { fd?: unknown } })._handle;
  if (handle === null || typeof handle !== "object" || typeof handle.fd !== "number") {
    throw new Error("Rehearsal mode could not obtain the supervisor listener file descriptor.");
  }
  return handle.fd;
};

const socketHandleFd = (socket: NodeNet.Socket): number => {
  const handle = (socket as unknown as { _handle?: { fd?: unknown } })._handle;
  if (handle === null || typeof handle !== "object" || typeof handle.fd !== "number") {
    throw new Error("Rehearsal mode could not obtain the supervisor control file descriptor.");
  }
  return handle.fd;
};

const uniqueAbstractSocketName = (kind: string): string =>
  `\0r4code-rehearsal-${kind}-${process.pid}-${NodeCrypto.randomUUID()}`;

const createControlSocketPair = async (): Promise<{
  readonly supervisor: NodeNet.Socket;
  readonly child: NodeNet.Socket;
}> => {
  const name = uniqueAbstractSocketName("control");
  const listener = NodeNet.createServer();
  await listenUnixServer(listener, name);
  const child = NodeNet.connect(name);
  try {
    const [supervisor] = await Promise.all([
      new Promise<NodeNet.Socket>((resolve, reject) => {
        listener.once("connection", resolve);
        listener.once("error", reject);
      }),
      new Promise<NodeNet.Socket>((resolve, reject) => {
        child.once("connect", () => resolve(child));
        child.once("error", reject);
      }),
    ]);
    listener.close();
    return { supervisor, child };
  } catch (error) {
    child.destroy();
    listener.close();
    throw error;
  }
};

const findWorkspaceRoot = (startDir: string): string | undefined => {
  let current = resolveRealPath(startDir);
  for (;;) {
    try {
      if (NodeFS.statSync(NodePath.join(current, "pnpm-workspace.yaml")).isFile()) {
        return current;
      }
    } catch {
      // Keep walking toward the filesystem root.
    }
    const parent = NodePath.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
};

const findEntryScript = (args: ReadonlyArray<string>, cwd: string): string | undefined => {
  for (const arg of args) {
    if (arg.startsWith("-")) continue;
    const candidate = NodePath.isAbsolute(arg) ? arg : NodePath.resolve(cwd, arg);
    try {
      if (NodeFS.statSync(candidate).isFile()) return resolveRealPath(candidate);
    } catch {
      // Skip arguments that are not existing files.
    }
  }
  return undefined;
};

const resolveRehearsalMounts = (
  input: RehearsalSupervisorProcessInput,
  homeDir: string,
  executable: string,
  argv: ReadonlyArray<string>,
): { readonly readOnlyPaths: ReadonlyArray<string>; readonly childCwd: string } => {
  const mounts = new Set<string>();
  const addMount = (target: string) => {
    const resolved = resolveRealPath(target);
    if (resolved === NodePath.parse(resolved).root) return;
    mounts.add(resolved);
  };
  const cwd = resolveRealPath(input.cwd ?? process.cwd());
  const scriptPath = findEntryScript(argv, cwd);
  if (scriptPath !== undefined) {
    const workspaceRoot = findWorkspaceRoot(NodePath.dirname(scriptPath));
    if (workspaceRoot !== undefined) {
      addMount(workspaceRoot);
    } else {
      const scriptDir = NodePath.dirname(scriptPath);
      if (scriptDir !== NodePath.parse(scriptDir).root) addMount(scriptDir);
      else addMount(scriptPath);
    }
  }
  const preloadPath = resolveRealPath(REHEARSAL_PRELOAD_PATH);
  if (![...mounts].some((mount) => isWithinRoot(preloadPath, mount))) {
    addMount(preloadPath);
  }
  if (![...mounts].some((mount) => isWithinRoot(executable, mount))) {
    addMount(executable);
  }
  const roots = [...mounts];
  const childCwd = [homeDir, ...roots].some((root) => isWithinRoot(cwd, root)) ? cwd : homeDir;
  return { readOnlyPaths: roots, childCwd };
};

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

const handleControlChannel = (
  socket: NodeNet.Socket,
  input: {
    readonly homeDir: string;
    readonly gitExecutable: string;
  },
): void => {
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
        homeDir: input.homeDir,
        maxOutputBytes: REHEARSAL_SUPERVISOR_LIMITS.maxOutputBytes,
        timeoutMs: REHEARSAL_SUPERVISOR_LIMITS.timeoutMs,
        gitExecutable: input.gitExecutable,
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
  const homeDir = resolveRealPath(input.homeDir);
  const resolution = resolveRehearsalOsSandbox(platform, env);
  if ("error" in resolution) {
    throw new Error(resolution.error);
  }
  const nodeExecutable = resolveRealPath(input.executable ?? process.execPath);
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

  const sockets = new Set<NodeNet.Socket>();
  const trackSocket = (socket: NodeNet.Socket): NodeNet.Socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    return socket;
  };
  let httpListener: NodeNet.Server | undefined;
  let proxyServer: NodeNet.Server | undefined;
  let supervisorControl: NodeNet.Socket | undefined;
  let childControl: NodeNet.Socket | undefined;
  let child: ReturnType<typeof NodeChildProcess.spawn> | undefined;
  let forwardSignal: ((signal: NodeJS.Signals) => void) | undefined;
  let onSigint: (() => void) | undefined;
  let onSigterm: (() => void) | undefined;
  const cleanup = async () => {
    if (onSigint !== undefined) process.off("SIGINT", onSigint);
    if (onSigterm !== undefined) process.off("SIGTERM", onSigterm);
    if (child !== undefined && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Best-effort cleanup of a child that did not finish startup.
      }
    }
    for (const socket of sockets) {
      try {
        socket.destroy();
      } catch {
        // Best-effort cleanup of an already closed connection.
      }
    }
    sockets.clear();
    try {
      childControl?.destroy();
    } catch {
      // Best-effort cleanup of the parent's copy of the control fd.
    }
    await Promise.all([closeNodeServer(proxyServer), closeNodeServer(httpListener)]);
  };

  try {
    const httpAbstractName = uniqueAbstractSocketName("http");
    httpListener = NodeNet.createServer();
    await listenUnixServer(httpListener, httpAbstractName);
    const httpFd = serverHandleFd(httpListener);

    const control = await createControlSocketPair();
    supervisorControl = trackSocket(control.supervisor);
    childControl = control.child;
    const controlFd = socketHandleFd(childControl);
    handleControlChannel(supervisorControl, { homeDir, gitExecutable });

    const { readOnlyPaths, childCwd } = resolveRehearsalMounts(
      input,
      homeDir,
      nodeExecutable,
      siblingArgs,
    );
    const command = buildRehearsalOsSandboxCommand({
      sandbox: resolution.sandbox,
      executable: nodeExecutable,
      args: nodeArgs,
      homeDir,
      env: childEnv,
      readOnlyPaths,
    });
    const runningChild = NodeChildProcess.spawn(command.executable, command.args, {
      cwd: childCwd,
      env: command.env,
      stdio: ["inherit", "inherit", "inherit", httpFd, controlFd],
    });
    child = runningChild;
    await closeNodeServer(httpListener);
    httpListener = undefined;
    try {
      childControl.destroy();
    } catch {
      // Best-effort cleanup; the child holds the duplicated control fd.
    }
    childControl = undefined;
    proxyServer = NodeNet.createServer((client) => {
      trackSocket(client);
      const upstream = trackSocket(NodeNet.connect(httpAbstractName));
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
    forwardSignal = (signal: NodeJS.Signals) => {
      if (runningChild.exitCode === null && runningChild.signalCode === null) {
        runningChild.kill(signal);
      }
    };
    onSigint = () => forwardSignal?.("SIGINT");
    onSigterm = () => forwardSignal?.("SIGTERM");
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    return await new Promise<number>((resolve, reject) => {
      runningChild.once("error", reject);
      runningChild.once("exit", (code, signal) => {
        resolve(code ?? (signal === null ? 1 : 1));
      });
    });
  } finally {
    await cleanup();
  }
};
