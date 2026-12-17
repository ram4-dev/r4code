// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  rehearsalWritableDirectories,
  runRehearsalGitOperation,
  validateRehearsalGitOperation,
} from "./RehearsalBoundaries.ts";

const REHEARSAL_PRELOAD_SENTINEL_KEY = "r4code.rehearsal.preload.sentinel";

const resolvePreloadPath = (): string => {
  const candidates = [
    NodeURL.fileURLToPath(new URL("../rehearsal-preload.mjs", import.meta.url)),
    NodeURL.fileURLToPath(new URL("./rehearsal-preload.mjs", import.meta.url)),
    NodeURL.fileURLToPath(new URL("../../rehearsal-preload.mjs", import.meta.url)),
  ];
  for (const candidate of candidates) {
    try {
      if (NodeFS.statSync(candidate).isFile()) return candidate;
    } catch {
      // Try the next location.
    }
  }
  return candidates[0]!;
};

export const REHEARSAL_PRELOAD_PATH = resolvePreloadPath();

const rehearsalPreloadUrl = () => NodeURL.pathToFileURL(REHEARSAL_PRELOAD_PATH).href;

export interface RehearsalSandboxNodeArgsInput {
  readonly homeDir: string;
  readonly host: string;
  readonly port: number;
}

export const rehearsalSandboxNodeArgs = (
  input: RehearsalSandboxNodeArgsInput,
): ReadonlyArray<string> => [
  "--permission",
  "--allow-fs-read=*",
  ...rehearsalWritableDirectories(input.homeDir).map((dir) => `--allow-fs-write=${dir}`),
  "--allow-net",
  "--import",
  rehearsalPreloadUrl(),
];

export const REHEARSAL_OS_SANDBOX_LINUX = "linux-bwrap" as const;
export const REHEARSAL_OS_SANDBOX_DARWIN = "darwin-sandbox-exec" as const;
export type RehearsalOsSandboxKind =
  | typeof REHEARSAL_OS_SANDBOX_LINUX
  | typeof REHEARSAL_OS_SANDBOX_DARWIN;

const REHEARSAL_HTTP_SOCKET_FILENAME = "rehearsal-http.sock";
const REHEARSAL_CONTROL_SOCKET_FILENAME = "rehearsal-control.sock";

export const rehearsalHttpSocketPath = (homeDir: string): string =>
  NodePath.join(NodePath.resolve(homeDir), "tmp", REHEARSAL_HTTP_SOCKET_FILENAME);

export const rehearsalControlSocketPath = (homeDir: string): string =>
  NodePath.join(NodePath.resolve(homeDir), "tmp", REHEARSAL_CONTROL_SOCKET_FILENAME);

export interface RehearsalChildEnvInput {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly host: string;
  readonly port: number;
  readonly osSandbox?: RehearsalOsSandboxKind | undefined;
}

export const rehearsalChildEnv = (input: RehearsalChildEnvInput): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(input.env)) {
    if (value === undefined) continue;
    if (key.startsWith("NODE_")) continue;
    env[key] = value;
  }
  env.R4CODE_REHEARSAL_SANDBOX_CHILD = "1";
  env.R4CODE_REHEARSAL_HOME = input.homeDir;
  env.R4CODE_REHEARSAL_LISTEN = `${input.host}:${input.port}`;
  env.R4CODE_REHEARSAL_HTTP_SOCKET = rehearsalHttpSocketPath(input.homeDir);
  env.R4CODE_REHEARSAL_CONTROL_SOCKET = rehearsalControlSocketPath(input.homeDir);
  if (input.osSandbox !== undefined) {
    env.R4CODE_REHEARSAL_OS_SANDBOX = input.osSandbox;
  }
  env.TMPDIR = NodePath.join(input.homeDir, "tmp");
  return env;
};

export const rehearsalRuntimeSupportError = (version: string): string | undefined => {
  const major = Number.parseInt(version.split(".")[0] ?? "0", 10);
  if (!Number.isFinite(major) || major < 25) {
    return `Rehearsal mode requires Node 25 or newer for --allow-net permission grants; found Node ${version}.`;
  }
  return undefined;
};

export interface RehearsalPermissionLike {
  readonly has: (scope: string, resource?: string) => boolean;
}

export interface RehearsalSelfCheckInput {
  readonly env?: NodeJS.ProcessEnv;
  readonly execArgv?: ReadonlyArray<string>;
  readonly version?: string;
  readonly permission?: RehearsalPermissionLike | undefined;
  readonly homeDir?: string;
  readonly preloadUrl?: string;
  readonly hasSentinel?: boolean;
  readonly platform?: NodeJS.Platform;
}

const hasPreloadSentinel = (): boolean => {
  const descriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    Symbol.for(REHEARSAL_PRELOAD_SENTINEL_KEY),
  );
  return descriptor !== undefined && descriptor.value === true && descriptor.enumerable === false;
};

const ancestorsOf = (target: string, platform: NodeJS.Platform): string[] => {
  const ancestors: string[] = [];
  let current = NodePath.dirname(target);
  for (;;) {
    ancestors.push(current);
    const parent = NodePath.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const root = platform === "win32" ? NodePath.parse(target).root : "/";
  if (!ancestors.includes(root)) ancestors.push(root);
  return [...new Set(ancestors)];
};

export const rehearsalSelfCheckError = (
  input: RehearsalSelfCheckInput = {},
): string | undefined => {
  const env = input.env ?? process.env;
  const execArgv = input.execArgv ?? process.execArgv;
  const version = input.version ?? process.versions.node;
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Preflight runs before any Effect service exists.
  const platform = input.platform ?? process.platform;
  const preloadUrl = input.preloadUrl ?? rehearsalPreloadUrl();
  const supportError = rehearsalRuntimeSupportError(version);
  if (supportError !== undefined) return supportError;

  const nodeVariables = Object.keys(env).filter((key) => key.startsWith("NODE_"));
  if (nodeVariables.length > 0) {
    return `Rehearsal mode refuses NODE_* environment variables (${nodeVariables.sort().join(", ")}).`;
  }

  const homeDir = input.homeDir ?? env.R4CODE_REHEARSAL_HOME;
  if (homeDir === undefined || homeDir.length === 0) {
    return "Rehearsal mode requires R4CODE_REHEARSAL_HOME from the supervisor.";
  }

  const httpSocket = env.R4CODE_REHEARSAL_HTTP_SOCKET;
  const controlSocket = env.R4CODE_REHEARSAL_CONTROL_SOCKET;
  const osSandbox = env.R4CODE_REHEARSAL_OS_SANDBOX;
  if (httpSocket !== undefined || controlSocket !== undefined || osSandbox !== undefined) {
    if (httpSocket !== rehearsalHttpSocketPath(homeDir)) {
      return "Rehearsal mode requires the supervisor's HTTP socket path inside the rehearsal tmp directory.";
    }
    if (controlSocket !== rehearsalControlSocketPath(homeDir)) {
      return "Rehearsal mode requires the supervisor's control socket path inside the rehearsal tmp directory.";
    }
    const expectedSandbox =
      platform === "darwin" ? REHEARSAL_OS_SANDBOX_DARWIN : REHEARSAL_OS_SANDBOX_LINUX;
    if (osSandbox !== expectedSandbox) {
      return `Rehearsal mode requires the ${expectedSandbox} OS sandbox marker from the supervisor.`;
    }
  }

  const permission = input.permission ?? process.permission;
  if (permission === undefined) {
    return "Rehearsal mode requires the Node permission model before any layer starts.";
  }
  for (const scope of ["child", "worker", "addon", "wasi", "inspector"]) {
    if (permission.has(scope)) {
      return `Rehearsal mode refuses the ${scope} permission grant.`;
    }
  }
  if (!permission.has("net")) {
    return "Rehearsal mode requires the net permission for its own listener.";
  }
  const writableDirectories = rehearsalWritableDirectories(homeDir);
  for (const directory of writableDirectories) {
    if (!permission.has("fs.write", directory)) {
      return `Rehearsal mode requires a write grant for its state directory (${directory}).`;
    }
  }
  for (const ancestor of ancestorsOf(homeDir, platform)) {
    if (permission.has("fs.write", ancestor)) {
      return `Rehearsal mode refuses an extra fs.write grant outside the home (${ancestor}).`;
    }
  }
  if (permission.has("fs.write", homeDir)) {
    return "Rehearsal mode refuses a write grant for the rehearsal home itself.";
  }

  const expectedExecArgv = [
    "--permission",
    "--allow-fs-read=*",
    ...writableDirectories.map((directory) => `--allow-fs-write=${directory}`),
    "--allow-net",
    "--import",
    preloadUrl,
  ];
  if (
    execArgv.length !== expectedExecArgv.length ||
    execArgv.some((arg, index) => arg !== expectedExecArgv[index])
  ) {
    return "Rehearsal mode requires process.execArgv to match the supervisor sandbox flags exactly.";
  }

  const sentinel = input.hasSentinel ?? hasPreloadSentinel();
  if (!sentinel) {
    return "Rehearsal mode requires the preload guard sentinel; refusing to start without it.";
  }
  return undefined;
};

export const REHEARSAL_SUPERVISOR_LIMITS = {
  maxOutputBytes: 1_000_000,
  timeoutMs: 30_000,
} as const;

export interface RehearsalSupervisorOptions {
  readonly maxOutputBytes?: number;
  readonly timeoutMs?: number;
  readonly homeDir?: string;
  readonly gitExecutable?: string;
}

export interface RehearsalSupervisorResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly exitCode?: number;
  readonly stdout?: string;
  readonly stderr?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const handleRehearsalSupervisorMessage = async (
  message: unknown,
  options: RehearsalSupervisorOptions = {},
): Promise<RehearsalSupervisorResult> => {
  if (!isRecord(message) || message.type !== "git") {
    return { ok: false, error: "Unsupported rehearsal supervisor message: only git is allowed." };
  }
  if (!isRecord(message.operation) || typeof message.cwd !== "string") {
    return { ok: false, error: "Invalid git message: operation and cwd are required." };
  }
  const cwd = message.cwd;
  if (cwd.length === 0) {
    return { ok: false, error: "Invalid git cwd: must exist and be a directory." };
  }
  let isDirectory = false;
  try {
    isDirectory = NodeFS.statSync(cwd).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) {
    return { ok: false, error: `Invalid git cwd: ${cwd} must exist and be a directory.` };
  }
  const operation = validateRehearsalGitOperation(message.operation);
  if (operation === undefined) {
    return { ok: false, error: "Git command rejected by the rehearsal allowlist." };
  }
  const homeDir =
    options.homeDir ??
    process.env.R4CODE_REHEARSAL_HOME ??
    NodePath.join(NodeOS.tmpdir(), "r4code-rehearsal");
  const maxOutputBytesLimit = options.maxOutputBytes ?? REHEARSAL_SUPERVISOR_LIMITS.maxOutputBytes;
  const timeoutMsLimit = options.timeoutMs ?? REHEARSAL_SUPERVISOR_LIMITS.timeoutMs;
  const requestedMaxOutputBytes = message.maxOutputBytes;
  const requestedTimeoutMs = message.timeoutMs;
  const maxOutputBytes =
    typeof requestedMaxOutputBytes === "number" &&
    Number.isFinite(requestedMaxOutputBytes) &&
    requestedMaxOutputBytes > 0
      ? Math.min(Math.floor(requestedMaxOutputBytes), maxOutputBytesLimit)
      : maxOutputBytesLimit;
  const timeoutMs =
    typeof requestedTimeoutMs === "number" &&
    Number.isFinite(requestedTimeoutMs) &&
    requestedTimeoutMs > 0
      ? Math.min(Math.floor(requestedTimeoutMs), timeoutMsLimit)
      : timeoutMsLimit;
  const result = await runRehearsalGitOperation({
    cwd,
    operation,
    homeDir,
    maxOutputBytes,
    timeoutMs,
    ...(options.gitExecutable === undefined ? {} : { gitExecutable: options.gitExecutable }),
  });
  if (result.error !== undefined) {
    return { ok: false, error: result.error };
  }
  return {
    ok: true,
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
  };
};
