// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - the supervisor preflight runs before any Effect service exists.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { rehearsalWritableDirectories } from "./RehearsalBoundaries.ts";
import { REHEARSAL_OS_SANDBOX_LINUX, type RehearsalOsSandboxKind } from "./RehearsalSandbox.ts";

const PROBE_TIMEOUT_MS = 5_000;
const PROBE_OUTPUT_LIMIT = 4_000;

const SYSTEM_READ_ONLY_ROOTS = ["/usr", "/bin", "/lib", "/lib64"] as const;
const SYSTEM_READ_ONLY_ETC_FILES = [
  "/etc/ld.so.cache",
  "/etc/ld.so.conf",
  "/etc/localtime",
  "/etc/timezone",
  "/etc/passwd",
  "/etc/group",
  "/etc/nsswitch.conf",
  "/etc/os-release",
  "/etc/machine-info",
] as const;

const isExecutableFile = (candidate: string): boolean => {
  try {
    if (!NodeFS.statSync(candidate).isFile()) return false;
    NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const resolveRealPath = (target: string): string => {
  try {
    return NodeFS.realpathSync(target);
  } catch {
    return NodePath.resolve(target);
  }
};

const resolveOnPath = (name: string, env: NodeJS.ProcessEnv): string | undefined => {
  for (const directory of (env.PATH ?? "").split(NodePath.delimiter)) {
    if (directory.length === 0) continue;
    const candidate = NodePath.join(NodePath.resolve(directory), name);
    if (isExecutableFile(candidate)) return candidate;
  }
  return undefined;
};

export interface ResolvedRehearsalOsSandbox {
  readonly kind: RehearsalOsSandboxKind;
  readonly executable: string;
}

export type RehearsalOsSandboxResolution =
  | { readonly sandbox: ResolvedRehearsalOsSandbox }
  | { readonly error: string };

export const resolveRehearsalOsSandbox = (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): RehearsalOsSandboxResolution => {
  if (platform === "linux") {
    const executable = resolveOnPath("bwrap", env);
    if (executable === undefined) {
      return {
        error:
          "Rehearsal mode requires bubblewrap (bwrap) on PATH for OS-level write and network confinement.",
      };
    }
    return { sandbox: { kind: REHEARSAL_OS_SANDBOX_LINUX, executable } };
  }
  if (platform === "darwin") {
    return {
      error: "Rehearsal mode is not supported on macOS; run rehearsal on Linux.",
    };
  }
  return {
    error: `Rehearsal mode requires an OS sandbox; platform ${platform} is not supported.`,
  };
};

export interface RehearsalOsSandboxCommandInput {
  readonly sandbox: ResolvedRehearsalOsSandbox;
  readonly executable: string;
  readonly args: ReadonlyArray<string>;
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly readOnlyPaths?: ReadonlyArray<string> | undefined;
  readonly hostEnv?: NodeJS.ProcessEnv | undefined;
}

export interface RehearsalOsSandboxCommand {
  readonly executable: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
}

const isWithinRoot = (target: string, root: string): boolean =>
  target === root || target.startsWith(`${root}${NodePath.sep}`);

const O_CLOEXEC = 0o2000000;

const errorCode = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "code" in error
    ? (error as { readonly code?: unknown }).code
    : undefined;

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const sanitizeRehearsalInheritedFileDescriptors = (): void => {
  let entries: ReadonlyArray<string>;
  try {
    entries = NodeFS.readdirSync("/proc/self/fd");
  } catch (error) {
    throw new Error(
      `Rehearsal mode could not inspect inherited file descriptors: ${describeError(error)}`,
      { cause: error },
    );
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const fd = Number(entry);
    if (fd <= 2) continue;
    let flags: number;
    try {
      const info = NodeFS.readFileSync(`/proc/self/fdinfo/${fd}`, "utf8");
      const match = /^flags:\s+([0-7]+)$/m.exec(info);
      if (match?.[1] === undefined) continue;
      flags = Number.parseInt(match[1], 8);
    } catch {
      continue;
    }
    if ((flags & O_CLOEXEC) !== 0) continue;
    try {
      NodeFS.closeSync(fd);
    } catch {
      // Best-effort close; a transient readdir descriptor may already be gone.
    }
  }
};

const isPermissionError = (error: unknown): boolean => {
  const code = errorCode(error);
  return code === "EACCES" || code === "EPERM";
};

const findRehearsalMountSocket = (root: string, allowUnreadable: boolean): string | undefined => {
  let stats: NodeFS.Stats;
  try {
    stats = NodeFS.lstatSync(root);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw new Error(`Rehearsal mode could not inspect mount ${root}: ${describeError(error)}`, {
      cause: error,
    });
  }
  if (stats.isSocket()) return root;
  if (!stats.isDirectory()) return undefined;
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop();
    if (directory === undefined) continue;
    let entries: ReadonlyArray<NodeFS.Dirent>;
    try {
      entries = NodeFS.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      if (allowUnreadable && isPermissionError(error)) continue;
      throw new Error(
        `Rehearsal mode could not inspect mount ${directory}: ${describeError(error)}`,
        { cause: error },
      );
    }
    for (const entry of entries) {
      const path = NodePath.join(directory, entry.name);
      if (entry.isSocket()) return path;
      if (entry.isDirectory()) pending.push(path);
    }
  }
  return undefined;
};

const assertRehearsalMountsContainNoSockets = (roots: ReadonlyArray<string>): void => {
  const resolvedSystemRoots = SYSTEM_READ_ONLY_ROOTS.map(resolveRealPath);
  const seen = new Set<string>();
  for (const rawRoot of [...SYSTEM_READ_ONLY_ROOTS, ...SYSTEM_READ_ONLY_ETC_FILES, ...roots]) {
    const resolved = resolveRealPath(rawRoot);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    if (
      resolvedSystemRoots.some(
        (systemRoot) => systemRoot !== resolved && isWithinRoot(resolved, systemRoot),
      )
    ) {
      continue;
    }
    const socket = findRehearsalMountSocket(resolved, resolvedSystemRoots.includes(resolved));
    if (socket !== undefined) {
      throw new Error(
        `Rehearsal mode refuses to mount ${rawRoot}: the mount contains a Unix socket at ${socket}.`,
      );
    }
  }
};

const rehearsalMountRootOverlap = (
  mountRoot: string,
  forbiddenRoot: string,
): "equals" | "contains" | "inside" | undefined => {
  if (mountRoot === forbiddenRoot) return "equals";
  if (isWithinRoot(forbiddenRoot, mountRoot)) return "contains";
  if (isWithinRoot(mountRoot, forbiddenRoot)) return "inside";
  return undefined;
};

const assertRehearsalMountRootsAllowed = (
  mountRoots: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv = process.env,
): void => {
  const forbiddenRoots = new Set<string>();
  const addForbidden = (candidate: string | undefined) => {
    if (candidate === undefined || candidate.length === 0) return;
    forbiddenRoots.add(resolveRealPath(candidate));
  };
  addForbidden(env.HOME !== undefined && env.HOME.length > 0 ? env.HOME : NodeOS.homedir());
  addForbidden("/run");
  addForbidden("/var");
  addForbidden(env.XDG_RUNTIME_DIR);
  for (const rawMountRoot of mountRoots) {
    const mountRoot = resolveRealPath(rawMountRoot);
    for (const forbiddenRoot of forbiddenRoots) {
      const overlap = rehearsalMountRootOverlap(mountRoot, forbiddenRoot);
      if (overlap !== undefined) {
        throw new Error(
          `Rehearsal mode refuses to mount ${mountRoot}: it ${overlap} forbidden host path ${forbiddenRoot}.`,
        );
      }
    }
  }
};

const uniqueRealPaths = (
  paths: ReadonlyArray<string>,
  homeDir: string,
  hostEnv: NodeJS.ProcessEnv | undefined,
): string[] => {
  const roots = [...SYSTEM_READ_ONLY_ROOTS];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const rawPath of paths) {
    const resolved = resolveRealPath(rawPath);
    if (resolved === NodePath.parse(resolved).root) {
      throw new Error("Rehearsal mode refuses to mount the host root filesystem.");
    }
    if (resolved === homeDir || seen.has(resolved)) continue;
    if (roots.some((root) => isWithinRoot(resolved, root))) continue;
    if (hostEnv !== undefined) assertRehearsalMountRootsAllowed([resolved], hostEnv);
    seen.add(resolved);
    result.push(resolved);
  }
  return result.sort((left, right) => left.length - right.length);
};

export const buildRehearsalOsSandboxCommand = (
  input: RehearsalOsSandboxCommandInput,
): RehearsalOsSandboxCommand => {
  const homeDir = resolveRealPath(input.homeDir);
  const [userdataDir, tmpDir] = rehearsalWritableDirectories(homeDir);
  if (userdataDir === undefined || tmpDir === undefined) {
    throw new Error("Rehearsal mode could not resolve its writable state directories.");
  }
  if (input.sandbox.kind !== REHEARSAL_OS_SANDBOX_LINUX) {
    throw new Error("Rehearsal mode requires the linux-bwrap OS sandbox.");
  }
  const executable = resolveRealPath(input.executable);
  const readOnlyPaths = uniqueRealPaths(
    [...(input.readOnlyPaths ?? []), executable],
    homeDir,
    input.hostEnv,
  );
  assertRehearsalMountsContainNoSockets([...readOnlyPaths, homeDir]);
  const args: string[] = [
    "--unshare-all",
    "--unshare-user",
    "--die-with-parent",
    "--cap-drop",
    "ALL",
    "--new-session",
    "--disable-userns",
    "--assert-userns-disabled",
  ];
  for (const root of SYSTEM_READ_ONLY_ROOTS) {
    args.push("--ro-bind-try", root, root);
  }
  for (const file of SYSTEM_READ_ONLY_ETC_FILES) {
    args.push("--ro-bind-try", file, file);
  }
  args.push(
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--remount-ro",
    "/dev",
    "--remount-ro",
    "/dev/pts",
    "--remount-ro",
    "/proc",
    "--tmpfs",
    "/tmp",
    "--tmpfs",
    "/run",
    "--tmpfs",
    "/var/tmp",
  );
  for (const path of readOnlyPaths) {
    args.push("--ro-bind", path, path);
  }
  args.push(
    "--ro-bind",
    homeDir,
    homeDir,
    "--bind",
    userdataDir,
    userdataDir,
    "--bind",
    tmpDir,
    tmpDir,
    "--",
    executable,
    ...input.args,
  );
  return {
    executable: input.sandbox.executable,
    args,
    env: input.env,
  };
};

export interface VerifyRehearsalOsSandboxInput {
  readonly sandbox: ResolvedRehearsalOsSandbox;
  readonly nodeExecutable: string;
  readonly homeDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly readOnlyPaths?: ReadonlyArray<string>;
  readonly timeoutMs?: number;
}

const buildProbeScript = (input: {
  readonly homeDir: string;
  readonly port: number;
  readonly outsideUnixSocket: string;
  readonly bwrapExecutable: string;
}): string => {
  const [userdataDir, tmpDir] = rehearsalWritableDirectories(input.homeDir);
  const outside = NodePath.join(input.homeDir, `.r4code-rehearsal-os-probe-outside-${process.pid}`);
  const insideUserdata = NodePath.join(
    userdataDir ?? "",
    `.r4code-rehearsal-os-probe-${process.pid}`,
  );
  const insideTmp = NodePath.join(tmpDir ?? "", `.r4code-rehearsal-os-probe-${process.pid}`);
  return `
const fs = require("node:fs");
const net = require("node:net");
const childProcess = require("node:child_process");
const bwrapExecutable = ${JSON.stringify(input.bwrapExecutable)};
const outside = ${JSON.stringify(outside)};
const insideUserdata = ${JSON.stringify(insideUserdata)};
const insideTmp = ${JSON.stringify(insideTmp)};
const listenSocket = "\\0r4code-rehearsal-os-probe-" + process.pid;
const outsideUnixSocket = ${JSON.stringify(input.outsideUnixSocket)};
const port = ${JSON.stringify(input.port)};
const fail = (code, message) => {
  process.stderr.write("rehearsal OS sandbox probe: " + message + "\\n");
  process.exit(code);
};
const checkInheritedFds = () => {
  let entries;
  try {
    entries = fs.readdirSync("/proc/self/fd");
  } catch {
    fail(19, "could not inspect inherited file descriptors");
  }
  for (const entry of entries) {
    if (!/^[0-9]+$/.test(entry)) continue;
    const fd = Number(entry);
    if (fd <= 2) continue;
    let info;
    try {
      info = fs.readFileSync("/proc/self/fdinfo/" + fd, "utf8");
    } catch {
      continue;
    }
    const match = info.match(/^flags:\\s+([0-7]+)$/m);
    if (!match) fail(19, "could not inspect inherited file descriptor " + fd);
    const flags = parseInt(match[1], 8);
    if ((flags & 524288) === 0) fail(19, "unexpected inherited file descriptor " + fd);
  }
};
checkInheritedFds();
const checkUsernsDisabled = () => {
  const nested = childProcess.spawnSync(
    bwrapExecutable,
    ["--unshare-user", "--ro-bind", "/", "/", "--", "/bin/true"],
    { stdio: "ignore", timeout: 1500 },
  );
  if (nested.error) {
    fail(20, "could not verify nested user namespace denial: " + nested.error.message);
  }
  if (nested.status === 0) {
    fail(20, "nested user namespace creation escaped the sandbox");
  }
};
const timeout = setTimeout(() => fail(15, "Unix socket listener probe timed out"), 3500);
try {
  fs.writeFileSync(outside, "escaped");
  fail(10, "writing outside the rehearsal state directories succeeded");
} catch (error) {
  const code = error && error.code;
  if (code === "ENOENT" || code === "ENOTDIR") {
    fail(17, "the outside-write probe path was missing");
  }
}
for (const target of [insideUserdata, insideTmp]) {
  try {
    fs.writeFileSync(target, "allowed");
    fs.rmSync(target, { force: true });
  } catch {
    fail(11, "writing inside the rehearsal state directories failed");
  }
}
const checkTcp = (next) => {
  const socket = net.connect({ host: "127.0.0.1", port });
  let settled = false;
  const done = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    try { socket.destroy(); } catch {}
    next();
  };
  const timer = setTimeout(() => fail(14, "outbound TCP connectivity probe timed out"), 1500);
  socket.on("connect", () => fail(13, "outbound TCP connectivity escaped the sandbox"));
  socket.on("error", done);
};
const checkUnix = (next) => {
  const socket = net.connect(outsideUnixSocket);
  let settled = false;
  const done = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    try { socket.destroy(); } catch {}
    next();
  };
  const timer = setTimeout(() => fail(18, "outside Unix socket connectivity probe timed out"), 1500);
  socket.on("connect", () => fail(16, "outside Unix socket connectivity escaped the sandbox"));
  socket.on("error", done);
};
const server = net.createServer();
server.on("error", () => fail(12, "listening on a Unix socket failed"));
server.listen(listenSocket, () => {
  server.close(() => {
    checkTcp(() => checkUnix(() => {
      checkUsernsDisabled();
      clearTimeout(timeout);
      process.exit(0);
    }));
  });
});
`;
};

interface ProbeExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly acceptedTcpConnection: boolean;
  readonly acceptedUnixConnection: boolean;
}

const trimProbeOutput = (value: string): string => value.trim().slice(0, PROBE_OUTPUT_LIMIT);

export const verifyRehearsalOsSandbox = async (
  input: VerifyRehearsalOsSandboxInput,
): Promise<void> => {
  const homeDir = resolveRealPath(input.homeDir);
  const [, tmpDir] = rehearsalWritableDirectories(homeDir);
  const outside = NodePath.join(homeDir, `.r4code-rehearsal-os-probe-outside-${process.pid}`);
  NodeFS.rmSync(outside, { force: true });
  let probeDir: string | undefined;
  let probeServer: NodeNet.Server | undefined;
  let unixProbeServer: NodeNet.Server | undefined;
  let acceptedTcpConnection = false;
  let acceptedUnixConnection = false;
  try {
    probeDir = NodeFS.mkdtempSync(NodePath.join("/tmp", "r4code-rehearsal-os-probe-"));
    const outsideUnixSocket = NodePath.join(probeDir, "outside.sock");
    probeServer = NodeNet.createServer((socket) => {
      acceptedTcpConnection = true;
      socket.destroy();
    });
    unixProbeServer = NodeNet.createServer((socket) => {
      acceptedUnixConnection = true;
      socket.destroy();
    });
    await new Promise<void>((resolve, reject) => {
      probeServer!.once("error", reject);
      probeServer!.listen(0, "127.0.0.1", () => resolve());
    });
    await new Promise<void>((resolve, reject) => {
      unixProbeServer!.once("error", reject);
      unixProbeServer!.listen(outsideUnixSocket, () => resolve());
    });
    const address = probeServer.address();
    if (address === null || typeof address === "string") {
      throw new Error("Rehearsal mode OS sandbox probe could not allocate a local TCP listener.");
    }
    const probePort = address.port;
    const probeEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/bin:/bin",
      HOME: homeDir,
      TMPDIR: tmpDir ?? "",
    };
    const probeScript = buildProbeScript({
      homeDir,
      port: probePort,
      outsideUnixSocket,
      bwrapExecutable: resolveRealPath(input.sandbox.executable),
    });
    const command = buildRehearsalOsSandboxCommand({
      sandbox: input.sandbox,
      executable: input.nodeExecutable,
      args: ["-e", probeScript],
      homeDir,
      env: probeEnv,
      readOnlyPaths: input.readOnlyPaths ?? [],
      hostEnv: input.env ?? process.env,
    });
    const timeoutMs = input.timeoutMs ?? PROBE_TIMEOUT_MS;
    const result = await new Promise<ProbeExit>((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let settled = false;
      const child = NodeChildProcess.spawn(command.executable, command.args, {
        cwd: homeDir,
        env: command.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const finish = (
        exit: Omit<ProbeExit, "acceptedTcpConnection" | "acceptedUnixConnection">,
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          ...exit,
          acceptedTcpConnection,
          acceptedUnixConnection,
        });
      };
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, timeoutMs);
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        if (stdout.length < PROBE_OUTPUT_LIMIT) stdout += chunk;
      });
      child.stderr?.on("data", (chunk: string) => {
        if (stderr.length < PROBE_OUTPUT_LIMIT) stderr += chunk;
      });
      child.once("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", (code, signal) => {
        finish({ code, signal, timedOut, stdout, stderr });
      });
    });

    if (result.timedOut) {
      throw new Error(
        "Rehearsal mode OS sandbox probe timed out; refusing to start without verified confinement.",
      );
    }
    if (result.code !== 0 || result.acceptedTcpConnection || result.acceptedUnixConnection) {
      const detail = trimProbeOutput(result.stderr) || trimProbeOutput(result.stdout);
      const reason =
        detail.length > 0
          ? detail
          : result.acceptedUnixConnection
            ? "outbound Unix socket connectivity escaped the sandbox"
            : result.acceptedTcpConnection
              ? "outbound TCP connectivity escaped the sandbox"
              : `probe exited with code ${String(result.code)}`;
      throw new Error(
        `Rehearsal mode OS sandbox probe failed (${reason}); refusing to start without verified write and network confinement.`,
      );
    }
  } finally {
    await Promise.all([
      probeServer !== undefined && probeServer.listening
        ? new Promise<void>((resolve) => probeServer!.close(() => resolve()))
        : Promise.resolve(),
      unixProbeServer !== undefined && unixProbeServer.listening
        ? new Promise<void>((resolve) => unixProbeServer!.close(() => resolve()))
        : Promise.resolve(),
    ]);
    if (probeDir !== undefined) NodeFS.rmSync(probeDir, { recursive: true, force: true });
    NodeFS.rmSync(outside, { force: true });
  }
};
