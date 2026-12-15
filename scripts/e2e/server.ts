// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off globalFetch:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { E2eState } from "./state.ts";
import { E2E_DIR, REPLAY_AGENT, REPO_ROOT, SERVER_BIN, STATE_PATH, WEB_INDEX } from "./state.ts";
import { cliEnv, runServerCli, seedMembers } from "./server-api.ts";

const LOG_LIMIT = 200_000;
const port = Number(process.env.E2E_PORT);
if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
  console.error(`Invalid E2E_PORT: ${process.env.E2E_PORT ?? "<unset>"}`);
  process.exit(1);
}
const origin = `http://127.0.0.1:${port}`;

let rawLog = "";
let child: NodeChildProcess.ChildProcess | undefined;
let childExited = false;
let stopping = false;
let cleanupPromise: Promise<never> | undefined;

function appendLog(chunk: Buffer | string): void {
  rawLog += chunk.toString();
  if (rawLog.length > LOG_LIMIT) {
    rawLog = rawLog.slice(-LOG_LIMIT);
  }
}

function redact(text: string): string {
  return text
    .replace(/(Pairing URL:\s*)\S+/g, "$1<redacted>")
    .replace(/(App link:\s*)\S+/g, "$1<redacted>")
    .replace(/(Token:\s*)\S+/g, "$1<redacted>")
    .replace(/(pair#token=)\S+/g, "$1<redacted>")
    .replace(/(pair%23token%3D)\S+/g, "$1<redacted>")
    .replace(/([?&]token=)[^&\s]+/g, "$1<redacted>");
}

function logTail(limit = 4000): string {
  return redact(rawLog.slice(-limit));
}

async function waitForChildExit(
  proc: NodeChildProcess.ChildProcess,
  timeoutMs: number,
): Promise<boolean> {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return true;
  }
  return await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      proc.off("exit", handleExit);
      resolve(false);
    }, timeoutMs);
    const handleExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    proc.once("exit", handleExit);
  });
}

async function stop(code: number): Promise<never> {
  if (cleanupPromise) {
    return cleanupPromise;
  }
  stopping = true;
  cleanupPromise = (async () => {
    const proc = child;
    if (proc && !childExited) {
      proc.kill("SIGTERM");
      const exited = await waitForChildExit(proc, 5_000);
      if (!exited) {
        proc.kill("SIGKILL");
        await waitForChildExit(proc, 2_000);
      }
    }
    try {
      const resultsDir = NodePath.join(REPO_ROOT, "test-results");
      NodeFS.mkdirSync(resultsDir, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(resultsDir, "server.log"), redact(rawLog));
    } catch (error) {
      console.error(`Failed to write E2E server log: ${String(error)}`);
    }
    try {
      NodeFS.rmSync(E2E_DIR, { recursive: true, force: true });
    } catch (error) {
      console.error(`Failed to remove E2E directory: ${String(error)}`);
    }
    process.exit(code);
  })();
  return cleanupPromise;
}

process.once("SIGTERM", () => {
  void stop(0);
});
process.once("SIGINT", () => {
  void stop(0);
});

function runGit(workspace: string, env: NodeJS.ProcessEnv, args: ReadonlyArray<string>): void {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd: workspace,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (status ${result.status ?? "null"}):\n${result.stderr ?? ""}`,
    );
  }
}

async function waitForServer(): Promise<void> {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (childExited) {
      throw new Error(`E2E server exited before becoming ready:\n${logTail()}`);
    }
    try {
      const response = await fetch(`${origin}/`);
      if (response.ok) {
        const html = await response.text();
        if (html.includes('id="root"')) {
          return;
        }
      }
    } catch {
      // The server may not be listening yet.
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 200);
    });
  }
  throw new Error(`Timed out waiting for the E2E server at ${origin}:\n${logTail()}`);
}

async function main(): Promise<void> {
  if (!NodeFS.existsSync(SERVER_BIN) || !NodeFS.existsSync(WEB_INDEX)) {
    throw new Error("Missing server or web build artifacts. Run `vp run --filter t3 build` first.");
  }

  NodeFS.rmSync(E2E_DIR, { recursive: true, force: true });
  NodeFS.mkdirSync(E2E_DIR, { recursive: true });

  const home = NodePath.join(E2E_DIR, "home");
  const userHome = NodePath.join(E2E_DIR, "user-home");
  const workspace = NodePath.join(E2E_DIR, "workspace", "e2e-project");
  NodeFS.mkdirSync(NodePath.join(home, "userdata"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(home, "bin"), { recursive: true });
  NodeFS.mkdirSync(userHome, { recursive: true });
  NodeFS.mkdirSync(workspace, { recursive: true });

  NodeFS.writeFileSync(NodePath.join(workspace, "README.md"), "# E2E Project\n");
  const env = cliEnv(home);
  runGit(workspace, env, [
    "-c",
    "user.name=E2E",
    "-c",
    "user.email=e2e@example.invalid",
    "init",
    "-q",
    "-b",
    "main",
  ]);
  runGit(workspace, env, ["add", "-A"]);
  runGit(workspace, env, [
    "-c",
    "user.name=E2E",
    "-c",
    "user.email=e2e@example.invalid",
    "commit",
    "-q",
    "-m",
    "Initial commit",
  ]);

  const noModelPath = NodePath.join(home, "bin", "no-model");
  NodeFS.writeFileSync(noModelPath, "#!/bin/sh\nexit 1\n");
  NodeFS.chmodSync(noModelPath, 0o755);

  const settings = {
    defaultModelSelection: { instanceId: "devReplay", model: "showcase" },
    providerInstances: {
      devReplay: {
        displayName: "Replay (dev)",
        driver: "acpRegistry",
        config: {
          source: "local",
          commandPath: process.execPath,
          commandArgs: [REPLAY_AGENT],
        },
      },
      codex: { driver: "codex", enabled: false, config: { binaryPath: noModelPath } },
      claudeAgent: { driver: "claudeAgent", enabled: false },
      cursor: { driver: "cursor", enabled: false },
      muse: { driver: "muse", enabled: false },
      pi: { driver: "pi", enabled: false },
      opencode: { driver: "opencode", enabled: false },
      antigravity: { driver: "antigravity", enabled: false },
    },
  };
  NodeFS.writeFileSync(
    NodePath.join(home, "userdata", "settings.json"),
    JSON.stringify(settings, null, 2),
  );

  const projectOutput = runServerCli(home, [
    "project",
    "add",
    workspace,
    "--base-dir",
    home,
    "--title",
    "E2E Project",
  ]);
  const projectMatch = /Added project (\S+)/.exec(projectOutput);
  const projectId = projectMatch?.[1];
  if (!projectId) {
    throw new Error(`Could not determine project id from project add output:\n${projectOutput}`);
  }

  const proc = NodeChildProcess.spawn(
    process.execPath,
    [SERVER_BIN, "serve", "--host", "127.0.0.1", "--port", String(port), "--base-dir", home],
    {
      cwd: REPO_ROOT,
      env: { ...cliEnv(home), T3CODE_NO_BROWSER: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child = proc;
  proc.stdout?.on("data", (chunk: Buffer | string) => {
    appendLog(chunk);
  });
  proc.stderr?.on("data", (chunk: Buffer | string) => {
    appendLog(chunk);
  });
  proc.once("exit", (exitCode, signal) => {
    childExited = true;
    if (stopping) {
      return;
    }
    console.error(
      redact(
        `E2E server exited unexpectedly (code=${exitCode ?? "null"}, signal=${signal ?? "null"}):\n${rawLog.slice(-4000)}`,
      ),
    );
    void stop(1);
  });

  await waitForServer();
  const members = await seedMembers(home, origin, projectId);

  const state: E2eState = {
    origin,
    home,
    project: { id: projectId, title: "E2E Project", workspaceRoot: workspace },
    members,
  };
  const tmpStatePath = `${STATE_PATH}.tmp`;
  NodeFS.writeFileSync(tmpStatePath, JSON.stringify(state, null, 2));
  NodeFS.renameSync(tmpStatePath, STATE_PATH);
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  console.error(redact(message));
  void stop(1);
});
