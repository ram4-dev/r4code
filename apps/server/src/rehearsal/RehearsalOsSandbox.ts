// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - the supervisor preflight runs before any Effect service exists.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import { rehearsalWritableDirectories } from "./RehearsalBoundaries.ts";
import {
  REHEARSAL_OS_SANDBOX_DARWIN,
  REHEARSAL_OS_SANDBOX_LINUX,
  rehearsalControlSocketPath,
  rehearsalHttpSocketPath,
  type RehearsalOsSandboxKind,
} from "./RehearsalSandbox.ts";

const PROBE_TIMEOUT_MS = 5_000;
const PROBE_OUTPUT_LIMIT = 4_000;

const isExecutableFile = (candidate: string): boolean => {
  try {
    if (!NodeFS.statSync(candidate).isFile()) return false;
    NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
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
    const executable = "/usr/bin/sandbox-exec";
    if (!isExecutableFile(executable)) {
      return {
        error:
          "Rehearsal mode requires /usr/bin/sandbox-exec for OS-level write and network confinement.",
      };
    }
    return { sandbox: { kind: REHEARSAL_OS_SANDBOX_DARWIN, executable } };
  }
  return {
    error: `Rehearsal mode requires an OS sandbox; platform ${platform} is not supported.`,
  };
};

const sbplString = (value: string): string => JSON.stringify(value);

const buildDarwinProfile = (homeDir: string): string => {
  const [userdataDir, tmpDir] = rehearsalWritableDirectories(homeDir);
  const httpSocket = rehearsalHttpSocketPath(homeDir);
  const controlSocket = rehearsalControlSocketPath(homeDir);
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*",
    "  (require-all",
    `    (require-not (subpath ${sbplString(userdataDir ?? "")}))`,
    `    (require-not (subpath ${sbplString(tmpDir ?? "")}))`,
    `    (require-not (literal "/dev/null"))`,
    `    (require-not (literal "/dev/tty"))`,
    "  ))",
    `(deny network-bind (require-not (local unix-socket (path-literal ${sbplString(httpSocket)}))))`,
    `(deny network-outbound (require-not (remote unix-socket (path-literal ${sbplString(controlSocket)}))))`,
    "(allow system-socket (socket-domain AF_UNIX))",
  ].join("\n");
};

export interface RehearsalOsSandboxCommandInput {
  readonly sandbox: ResolvedRehearsalOsSandbox;
  readonly executable: string;
  readonly args: ReadonlyArray<string>;
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
}

export interface RehearsalOsSandboxCommand {
  readonly executable: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
}

export const buildRehearsalOsSandboxCommand = (
  input: RehearsalOsSandboxCommandInput,
): RehearsalOsSandboxCommand => {
  const homeDir = NodePath.resolve(input.homeDir);
  const [userdataDir, tmpDir] = rehearsalWritableDirectories(homeDir);
  if (userdataDir === undefined || tmpDir === undefined) {
    throw new Error("Rehearsal mode could not resolve its writable state directories.");
  }
  if (input.sandbox.kind === REHEARSAL_OS_SANDBOX_LINUX) {
    return {
      executable: input.sandbox.executable,
      args: [
        "--unshare-all",
        "--die-with-parent",
        "--cap-drop",
        "ALL",
        "--ro-bind",
        "/",
        "/",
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
        "--bind",
        userdataDir,
        userdataDir,
        "--bind",
        tmpDir,
        tmpDir,
        "--",
        input.executable,
        ...input.args,
      ],
      env: input.env,
    };
  }
  return {
    executable: input.sandbox.executable,
    args: ["-p", buildDarwinProfile(homeDir), input.executable, ...input.args],
    env: input.env,
  };
};

export interface VerifyRehearsalOsSandboxInput {
  readonly sandbox: ResolvedRehearsalOsSandbox;
  readonly nodeExecutable: string;
  readonly homeDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}

const buildProbeScript = (input: { readonly homeDir: string; readonly port: number }): string => {
  const [userdataDir, tmpDir] = rehearsalWritableDirectories(input.homeDir);
  const outside = NodePath.join(input.homeDir, `.r4code-rehearsal-os-probe-outside-${process.pid}`);
  const insideUserdata = NodePath.join(
    userdataDir ?? "",
    `.r4code-rehearsal-os-probe-${process.pid}`,
  );
  const insideTmp = NodePath.join(tmpDir ?? "", `.r4code-rehearsal-os-probe-${process.pid}`);
  const httpSocket = rehearsalHttpSocketPath(input.homeDir);
  return `
const fs = require("node:fs");
const net = require("node:net");
const outside = ${JSON.stringify(outside)};
const insideUserdata = ${JSON.stringify(insideUserdata)};
const insideTmp = ${JSON.stringify(insideTmp)};
const httpSocket = ${JSON.stringify(httpSocket)};
const port = ${JSON.stringify(input.port)};
const fail = (code, message) => {
  process.stderr.write("rehearsal OS sandbox probe: " + message + "\\n");
  process.exit(code);
};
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
const server = net.createServer();
server.on("error", () => fail(12, "listening on the rehearsal Unix socket failed"));
server.listen(httpSocket, () => {
  server.close(() => {
    try { fs.rmSync(httpSocket, { force: true }); } catch {}
    const socket = net.connect({ host: "127.0.0.1", port });
    let settled = false;
    const done = (code) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch {}
      process.exit(code);
    };
    socket.on("connect", () => fail(13, "outbound TCP connectivity escaped the sandbox"));
    socket.on("error", () => done(0));
    setTimeout(() => fail(14, "outbound TCP connectivity probe timed out"), 1500);
  });
});
setTimeout(() => fail(15, "Unix socket listener probe timed out"), 3000);
`;
};

interface ProbeExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly acceptedConnection: boolean;
}

const trimProbeOutput = (value: string): string => value.trim().slice(0, PROBE_OUTPUT_LIMIT);

export const verifyRehearsalOsSandbox = async (
  input: VerifyRehearsalOsSandboxInput,
): Promise<void> => {
  const homeDir = NodePath.resolve(input.homeDir);
  const outside = NodePath.join(homeDir, `.r4code-rehearsal-os-probe-outside-${process.pid}`);
  const httpSocket = rehearsalHttpSocketPath(homeDir);
  NodeFS.rmSync(outside, { force: true });
  NodeFS.rmSync(httpSocket, { force: true });

  let acceptedConnection = false;
  const probeServer = NodeNet.createServer((socket) => {
    acceptedConnection = true;
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    probeServer.once("error", reject);
    probeServer.listen(0, "127.0.0.1", () => resolve());
  });
  const address = probeServer.address();
  if (address === null || typeof address === "string") {
    await new Promise<void>((resolve) => probeServer.close(() => resolve()));
    throw new Error("Rehearsal mode OS sandbox probe could not allocate a local TCP listener.");
  }
  const probePort = address.port;
  const probeEnv: NodeJS.ProcessEnv = {
    PATH: input.env?.PATH ?? "/usr/bin:/bin",
    HOME: homeDir,
    TMPDIR: NodePath.join(homeDir, "tmp"),
  };
  const probeScript = buildProbeScript({ homeDir, port: probePort });
  const command = buildRehearsalOsSandboxCommand({
    sandbox: input.sandbox,
    executable: input.nodeExecutable,
    args: ["-e", probeScript],
    homeDir,
    env: probeEnv,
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
    const finish = (exit: ProbeExit) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...exit, acceptedConnection });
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
      finish({ code, signal, timedOut, stdout, stderr, acceptedConnection });
    });
  }).finally(async () => {
    await new Promise<void>((resolve) => probeServer.close(() => resolve()));
    NodeFS.rmSync(outside, { force: true });
    NodeFS.rmSync(httpSocket, { force: true });
  });

  if (result.timedOut) {
    throw new Error(
      "Rehearsal mode OS sandbox probe timed out; refusing to start without verified confinement.",
    );
  }
  if (result.code !== 0 || result.acceptedConnection) {
    const detail = trimProbeOutput(result.stderr) || trimProbeOutput(result.stdout);
    const reason =
      detail.length > 0
        ? detail
        : result.acceptedConnection
          ? "outbound TCP connectivity escaped the sandbox"
          : `probe exited with code ${String(result.code)}`;
    throw new Error(
      `Rehearsal mode OS sandbox probe failed (${reason}); refusing to start without verified write and network confinement.`,
    );
  }
};
