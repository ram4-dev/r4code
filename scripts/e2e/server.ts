// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off globalFetch:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { FakeRealtimeProvider } from "./fake-realtime.ts";
import { startFakeRealtimeProvider } from "./fake-realtime.ts";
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
const realRealtime = process.env.E2E_REALTIME_REAL === "1";
const realApiKey = process.env.OPENAI_REALTIME_API_KEY?.trim();

let rawLog = "";
let child: NodeChildProcess.ChildProcess | undefined;
let fakeRealtime: FakeRealtimeProvider | undefined;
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
    .replace(/([?&]token=)[^&\s]+/g, "$1<redacted>")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "<redacted>");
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
    if (fakeRealtime !== undefined) {
      try {
        await fakeRealtime.close();
      } catch (error) {
        console.error(`Failed to close fake realtime provider: ${String(error)}`);
      }
      fakeRealtime = undefined;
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
  if (realRealtime && !realApiKey) {
    throw new Error(
      "Real Realtime E2E requires the OPENAI_REALTIME_API_KEY secret/environment variable",
    );
  }
  if (!NodeFS.existsSync(SERVER_BIN) || !NodeFS.existsSync(WEB_INDEX)) {
    throw new Error("Missing server or web build artifacts. Run `vp run --filter t3 build` first.");
  }

  NodeFS.rmSync(E2E_DIR, { recursive: true, force: true });
  NodeFS.mkdirSync(E2E_DIR, { recursive: true });

  const home = NodePath.join(E2E_DIR, "home");
  const userHome = NodePath.join(E2E_DIR, "user-home");
  const workspace = NodePath.join(E2E_DIR, "workspace", "e2e-project");
  const emptyWorkspace = NodePath.join(E2E_DIR, "workspace", "e2e-empty-project");
  NodeFS.mkdirSync(NodePath.join(home, "userdata"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(home, "bin"), { recursive: true });
  const workflowsDir = NodePath.join(home, "workflows");
  NodeFS.mkdirSync(workflowsDir, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(workflowsDir, "e2e-hook.ts"),
    `const { workflow } = T3;
workflow(
  "e2e-hook",
  {
    version: 1,
    payload: T3.WebhookRequest,
    returns: Schema.String,
    triggers: [T3.webhook("incoming")],
  },
  (request) => Effect.succeed(request.body),
);
`,
  );
  NodeFS.mkdirSync(userHome, { recursive: true });
  NodeFS.mkdirSync(workspace, { recursive: true });
  NodeFS.mkdirSync(emptyWorkspace, { recursive: true });

  let realtimeUrl: string | null = null;
  if (!realRealtime) {
    const realtime = await startFakeRealtimeProvider();
    fakeRealtime = realtime;
    realtimeUrl = realtime.url;
  }

  NodeFS.writeFileSync(NodePath.join(workspace, "README.md"), "# E2E Project\n");
  NodeFS.writeFileSync(NodePath.join(emptyWorkspace, "README.md"), "# E2E Empty Project\n");
  NodeFS.writeFileSync(
    NodePath.join(home, "workflows", "e2e-answer.ts"),
    'const { workflow, ask } = T3;\n\nexport default workflow(\n  "e2e-answer",\n  { version: 1, payload: Schema.Struct({}), returns: Schema.String },\n  Effect.fn(function* () {\n    const answer = yield* ask("ship", {\n      title: "Ship E2E?",\n      choices: ["Ship", "Hold"],\n    });\n    return Option.isNone(answer) ? "nobody answered" : answer.value.choice;\n  }),\n);\n',
  );
  NodeFS.writeFileSync(
    NodePath.join(home, "workflows", "e2e-channel.ts"),
    `const { workflow, subject, wait } = T3;
export default workflow(
  "e2e-channel",
  {
    version: 1,
    payload: Schema.Struct({ projectId: Schema.String, key: Schema.String }),
    returns: Schema.String,
  },
  Effect.fn(function* (payload) {
    yield* subject({
      projectId: payload.projectId,
      tracker: "github",
      host: "github.com",
      scope: "e2e/app",
      key: payload.key,
    });
    const value = yield* wait("go", { returns: Schema.String, channel: "shared" });
    return Option.isNone(value) ? "none" : value.value;
  }),
);
`,
  );
  const env = cliEnv(home);
  for (const directory of [workspace, emptyWorkspace]) {
    runGit(directory, env, [
      "-c",
      "user.name=E2E",
      "-c",
      "user.email=e2e@example.invalid",
      "init",
      "-q",
      "-b",
      "main",
    ]);
    runGit(directory, env, ["add", "-A"]);
    runGit(directory, env, [
      "-c",
      "user.name=E2E",
      "-c",
      "user.email=e2e@example.invalid",
      "commit",
      "-q",
      "-m",
      "Initial commit",
    ]);
  }

  const noModelPath = NodePath.join(home, "bin", "no-model");
  NodeFS.writeFileSync(noModelPath, "#!/bin/sh\nexit 1\n");
  NodeFS.chmodSync(noModelPath, 0o755);

  const workflowDefinitions = NodePath.join(home, "workflows");
  NodeFS.mkdirSync(workflowDefinitions, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(workflowDefinitions, "notch-decision.ts"),
    `const { workflow, ask } = T3;
export default workflow(
  "notch-decision",
  { version: 1, payload: Schema.Struct({ title: Schema.String }), returns: Schema.String },
  Effect.fn(function* (payload) {
    const answer = yield* ask("choose", {
      title: payload.title,
      choices: ["Ship", "Hold"],
    });
    return Option.match(answer, {
      onNone: () => "withdrawn",
      onSome: (it) => it.choice,
    });
  }),
);
`,
  );

  const settings = {
    defaultModelSelection: { instanceId: "devReplay", model: "showcase" },
    linkedEnvironmentsEnabled: true,
    workflowsEnabled: true,
    cloudSpeechCredentials: {
      openai: realRealtime ? (realApiKey ?? "") : "sk-e2e-fake-key",
      xai: "",
      openrouter: "",
    },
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

  const emptyProjectOutput = runServerCli(home, [
    "project",
    "add",
    emptyWorkspace,
    "--base-dir",
    home,
    "--title",
    "E2E Empty Project",
  ]);
  const emptyProjectMatch = /Added project (\S+)/.exec(emptyProjectOutput);
  const emptyProjectId = emptyProjectMatch?.[1];
  if (!emptyProjectId) {
    throw new Error(
      `Could not determine empty project id from project add output:\n${emptyProjectOutput}`,
    );
  }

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
      env: {
        ...cliEnv(home),
        T3CODE_NO_BROWSER: "1",
        ...(realtimeUrl !== null ? { OPENAI_BASE_URL: `${realtimeUrl}/v1` } : {}),
      },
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
  const members = await seedMembers(home, origin, [projectId, emptyProjectId]);
  const environmentIdPath = NodePath.join(home, "userdata", "environment-id");
  if (!NodeFS.existsSync(environmentIdPath)) {
    throw new Error(`Missing environment id file at ${environmentIdPath}`);
  }
  const environmentId = NodeFS.readFileSync(environmentIdPath, "utf8").trim();
  if (!environmentId) {
    throw new Error(`Empty environment id at ${environmentIdPath}`);
  }

  const state: E2eState = {
    origin,
    home,
    realtimeUrl,
    environmentId,
    project: { id: projectId, title: "E2E Project", workspaceRoot: workspace },
    emptyProject: {
      id: emptyProjectId,
      title: "E2E Empty Project",
      workspaceRoot: emptyWorkspace,
    },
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
