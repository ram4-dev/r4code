// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalTimers:off globalConsole:off globalDate:off -- Subprocess readiness deadlines use wall-clock time.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { ORCHESTRATION_PROTOCOL_VERSION, WS_METHODS, WsRpcGroup } from "@t3tools/contracts";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import { expect, test } from "./fixtures.ts";
import { callMcpTool, type McpToolCallResult } from "./mcp.ts";
import { readRehearsalFixture, seedRehearsalFixture } from "./rehearsal-fixture.ts";
import { cliEnv, runServerCli } from "./server-api.ts";
import { REPO_ROOT, SERVER_BIN } from "./state.ts";

const LOG_LIMIT = 40_000;
const REHEARSAL_PRELOAD = NodePath.join(REPO_ROOT, "apps/server/dist/rehearsal-preload.mjs");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function redact(text: string): string {
  return text
    .replace(/(Pairing URL:\s*)\S+/g, "$1<redacted>")
    .replace(/(App link:\s*)\S+/g, "$1<redacted>")
    .replace(/(Token:\s*)\S+/g, "$1<redacted>")
    .replace(/(pair#token=)\S+/g, "$1<redacted>")
    .replace(/([?&]token=)[^&\s]+/g, "$1<redacted>")
    .replace(/Bearer\s+\S+/gi, "Bearer <redacted>");
}

function runGit(cwd: string, args: ReadonlyArray<string>): string {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Rehearsal E2E",
      GIT_AUTHOR_EMAIL: "rehearsal@example.invalid",
      GIT_COMMITTER_NAME: "Rehearsal E2E",
      GIT_COMMITTER_EMAIL: "rehearsal@example.invalid",
    },
    encoding: "utf8",
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (status ${result.status ?? "null"}):\n${result.stderr ?? ""}`,
    );
  }
  return (result.stdout ?? "").trim();
}

async function allocatePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

async function waitForServer(
  child: NodeChildProcess.ChildProcess,
  origin: string,
  log: () => string,
): Promise<void> {
  // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- Subprocess readiness deadline, not a timing assertion.
  const deadline = Date.now() + 45_000;
  // oxlint-disable-next-line t3code/no-polling-loop-in-tests, t3code/no-wall-clock-in-tests -- Polling a child server HTTP readiness probe with a deadline.
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Rehearsal server exited before becoming ready:\n${log()}`);
    }
    try {
      const response = await fetch(`${origin}/`);
      if (response.ok) {
        const html = await response.text();
        if (html.includes('id="root"')) return;
      }
    } catch {
      // The server may not be listening yet.
    }
    await new Promise<void>((resolve) => {
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- Retry delay while the child server starts.
      setTimeout(resolve, 150);
    });
  }
  throw new Error(`Timed out waiting for rehearsal server at ${origin}:\n${log()}`);
}

async function waitForExit(child: NodeChildProcess.ChildProcess, timeoutMs: number) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return await new Promise<boolean>((resolve) => {
    // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- Bounded process-exit wait for the child fixture.
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once("exit", onExit);
  });
}

function issueOwnerToken(home: string): string {
  return runServerCli(home, [
    "auth",
    "session",
    "issue",
    "--base-dir",
    home,
    "--token-only",
    "--label",
    "e2e-rehearsal",
  ]).trim();
}

async function mintWebSocketTicket(home: string, origin: string): Promise<string> {
  const token = issueOwnerToken(home);
  const response = await fetch(`${origin}/api/auth/websocket-ticket`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw new Error(`Failed to mint websocket ticket: ${response.status}`);
  }
  const bodyText = await response.text();
  let body: unknown = bodyText.trim();
  if (bodyText.trim().startsWith("{")) {
    try {
      body = JSON.parse(bodyText);
    } catch {
      body = bodyText.trim();
    }
  }
  const ticket =
    typeof body === "string"
      ? body
      : isRecord(body)
        ? [body.ticket, body.wsTicket, body.token].find(
            (value): value is string => typeof value === "string" && value.length > 0,
          )
        : undefined;
  if (!ticket) {
    throw new Error("Websocket ticket response did not include a ticket");
  }
  return ticket;
}

async function attemptProjectWrite(
  home: string,
  origin: string,
  input: { readonly cwd: string; readonly relativePath: string; readonly contents: string },
): Promise<{ readonly ok: boolean; readonly message: string }> {
  const ticket = await mintWebSocketTicket(home, origin);
  const wsUrl = `${origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`;
  const protocolLayer = RpcClient.layerProtocolSocket().pipe(
    Layer.provide(Socket.layerWebSocket(wsUrl)),
    Layer.provide(RpcSerialization.layerJson),
    Layer.provide(NodeWS.layerWebSocketConstructor),
  );
  const program = Effect.gen(function* () {
    const protocol = yield* Layer.build(protocolLayer);
    const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
    yield* client[WS_METHODS.projectsWriteFile](input);
  }).pipe(Effect.scoped, Effect.orDie);
  try {
    // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- Isolated WS RPC client for the child server fixture.
    await Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)));
    return { ok: true, message: "" };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? (error.stack ?? error.message) : String(error),
    };
  }
}

function toolText(result: McpToolCallResult): string {
  return result.content
    .map((part) => part.text)
    .filter((text): text is string => text !== undefined)
    .join(" ");
}

function structured(result: McpToolCallResult, label: string): Record<string, unknown> {
  if (result.isError) {
    throw new Error(`${label} failed: ${toolText(result) || "no content"}`);
  }
  if (isRecord(result.structuredContent)) return result.structuredContent;
  const parsed: unknown = JSON.parse(toolText(result));
  if (!isRecord(parsed)) throw new Error(`${label} returned a non-object result`);
  return parsed;
}

function writeShim(binDir: string, name: string, markerPath: string): void {
  const path = NodePath.join(binDir, name);
  NodeFS.writeFileSync(
    path,
    `#!/bin/sh\nprintf '%s %s\\n' "${name}" "$*" >> '${markerPath}'\nexit 1\n`,
  );
  NodeFS.chmodSync(path, 0o755);
}

test("serve --rehearsal suppresses external effects, confines writes, and reports rehearsal over MCP", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "r4code-rehearsal-"));
  const home = NodePath.join(root, "home");
  const userHome = NodePath.join(root, "user-home");
  const workspace = NodePath.join(root, "workspace", "rehearsal-project");
  const outside = NodePath.join(root, "outside");
  const productionWorktree = NodePath.join(outside, "production-worktree");
  const settleMarker = NodePath.join(productionWorktree, "SETTLE_MARKER");
  const remote = NodePath.join(outside, "remote.git");
  const markerPath = NodePath.join(outside, "spawned-markers");
  const binDir = NodePath.join(home, "bin");
  const workflowsDir = NodePath.join(home, "workflows");
  const userdataDir = NodePath.join(home, "userdata");
  const port = await allocatePort();
  const origin = `http://127.0.0.1:${port}`;

  let child: NodeChildProcess.ChildProcess | undefined;
  let rawLog = "";
  const log = () => redact(rawLog.slice(-4000));
  try {
    NodeFS.mkdirSync(binDir, { recursive: true });
    NodeFS.mkdirSync(workflowsDir, { recursive: true });
    NodeFS.mkdirSync(userdataDir, { recursive: true });
    NodeFS.mkdirSync(userHome, { recursive: true });
    NodeFS.mkdirSync(workspace, { recursive: true });
    NodeFS.mkdirSync(outside, { recursive: true });
    NodeFS.mkdirSync(productionWorktree, { recursive: true });
    NodeFS.mkdirSync(remote, { recursive: true });

    NodeFS.writeFileSync(
      NodePath.join(userdataDir, "settings.json"),
      JSON.stringify({ defaultAutoPull: true, workflowsEnabled: true }),
    );
    NodeFS.writeFileSync(
      NodePath.join(workflowsDir, "rehearsal-hook.ts"),
      `const { workflow } = T3;
workflow(
  "rehearsal-hook",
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
    for (const provider of [
      "codex",
      "claude",
      "cursor-agent",
      "grok",
      "opencode",
      "antigravity",
      "kiro",
      "pi",
      "muse-code",
      "fx",
      "gh",
      "curl",
      "wget",
      "ssh",
    ]) {
      writeShim(binDir, provider, markerPath);
    }

    runGit(remote, ["init", "--bare", "-q", "--initial-branch=main"]);
    runGit(workspace, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(workspace, "README.md"), "# Rehearsal Project\n");
    runGit(workspace, ["add", "-A"]);
    runGit(workspace, ["commit", "-q", "-m", "initial"]);
    runGit(workspace, ["remote", "add", "origin", remote]);
    runGit(workspace, ["push", "-q", "-u", "origin", "main"]);
    const localHead = runGit(workspace, ["rev-parse", "HEAD"]);

    runServerCli(home, [
      "project",
      "add",
      workspace,
      "--title",
      "Rehearsal Project",
      "--base-dir",
      home,
    ]);

    const seed = NodePath.join(outside, "seed");
    runGit(outside, ["clone", "-q", "-b", "main", remote, seed]);
    NodeFS.writeFileSync(NodePath.join(seed, "REMOTE.md"), "remote ahead\n");
    runGit(seed, ["add", "-A"]);
    runGit(seed, ["commit", "-q", "-m", "remote ahead"]);
    runGit(seed, ["push", "-q", "origin", "main"]);
    const remoteHead = runGit(seed, ["rev-parse", "HEAD"]);
    expect(remoteHead).not.toBe(localHead);

    runGit(productionWorktree, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(productionWorktree, "notes.txt"), "production notes\n");
    runGit(productionWorktree, ["add", "-A"]);
    runGit(productionWorktree, ["commit", "-q", "-m", "production initial"]);
    const productionHead = runGit(productionWorktree, ["rev-parse", "HEAD"]);
    const productionRefs = runGit(productionWorktree, [
      "for-each-ref",
      "--format=%(refname) %(objectname)",
    ]);

    seedRehearsalFixture({ home, workspace, productionWorktree, settleMarker });
    const seeded = readRehearsalFixture(home);
    expect(seeded).toMatchObject({
      scheduledTaskVersionState: "queued",
      webhookPendingState: "pending",
      pendingSettleCount: 1,
      botRunStatus: "queued",
      checkpointStatus: "pending",
      checkpointAttemptCount: 0,
    });

    const env = cliEnv(home);
    env.NODE_OPTIONS = "--permission --allow-fs-read=* --allow-child-process --allow-fs-write=*";
    child = NodeChildProcess.spawn(
      process.execPath,
      [
        SERVER_BIN,
        "serve",
        "--base-dir",
        home,
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--rehearsal",
      ],
      {
        cwd: REPO_ROOT,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child.stdout?.on("data", (chunk: Buffer | string) => {
      rawLog += chunk.toString();
      if (rawLog.length > LOG_LIMIT) rawLog = rawLog.slice(-LOG_LIMIT);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      rawLog += chunk.toString();
      if (rawLog.length > LOG_LIMIT) rawLog = rawLog.slice(-LOG_LIMIT);
    });

    await waitForServer(child, origin, log);

    const environmentIdPath = NodePath.join(userdataDir, "environment-id");
    // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- Waiting for the child server to write its environment id.
    const deadline = Date.now() + 15_000;
    let environmentId = "";
    // oxlint-disable-next-line t3code/no-polling-loop-in-tests, t3code/no-wall-clock-in-tests -- Reading the child server's generated environment-id file with a deadline.
    while (Date.now() < deadline) {
      if (NodeFS.existsSync(environmentIdPath)) {
        environmentId = NodeFS.readFileSync(environmentIdPath, "utf8").trim();
        if (environmentId.length > 0) break;
      }
      await new Promise<void>((resolve) => {
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- Retry delay while the child server writes its environment id.
        setTimeout(resolve, 100);
      });
    }
    expect(environmentId).not.toBe("");

    const read = await callMcpTool({
      home,
      origin,
      tool: "t3_environment_read",
      args: { environmentId },
    });
    expect(structured(read, "t3_environment_read")).toMatchObject({
      environmentId,
      rehearsal: true,
    });

    const hook = await fetch(`${origin}/api/hooks/rehearsal-hook/invalid-token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(hook.status).toBe(403);
    expect(await hook.json()).toMatchObject({ error: "rehearsal_mode" });

    const write = await attemptProjectWrite(home, origin, {
      cwd: workspace,
      relativePath: "escape.txt",
      contents: "must not reach the workspace\n",
    });
    expect(write.ok).toBe(false);
    expect(write.message).toMatch(/rehearsal/i);
    expect(NodeFS.existsSync(NodePath.join(workspace, "escape.txt"))).toBe(false);

    await new Promise<void>((resolve) => {
      // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- Lets background effects run before checking they did nothing.
      setTimeout(resolve, 1_500);
    });

    expect(NodeFS.existsSync(markerPath)).toBe(false);
    expect(NodeFS.existsSync(settleMarker)).toBe(false);
    expect(runGit(workspace, ["rev-parse", "HEAD"])).toBe(localHead);
    expect(runGit(workspace, ["rev-parse", "refs/remotes/origin/main"])).toBe(localHead);
    expect(NodeFS.existsSync(NodePath.join(workspace, ".git", "FETCH_HEAD"))).toBe(false);
    expect(runGit(workspace, ["status", "--porcelain"])).toBe("");
    expect(runGit(productionWorktree, ["rev-parse", "HEAD"])).toBe(productionHead);
    expect(runGit(productionWorktree, ["for-each-ref", "--format=%(refname) %(objectname)"])).toBe(
      productionRefs,
    );
    expect(readRehearsalFixture(home)).toEqual(seeded);
  } finally {
    if (child !== undefined) {
      child.kill("SIGTERM");
      const exited = await waitForExit(child, 5_000);
      if (!exited) {
        child.kill("SIGKILL");
        await waitForExit(child, 2_000);
      }
    }
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

test("serve --rehearsal starts without an explicit --port", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "r4code-rehearsal-port-"));
  const home = NodePath.join(root, "home");
  const userdataDir = NodePath.join(home, "userdata");
  const runtimePath = NodePath.join(userdataDir, "server-runtime.json");
  NodeFS.mkdirSync(home, { recursive: true });
  let child: NodeChildProcess.ChildProcess | undefined;
  let rawLog = "";
  const log = () => redact(rawLog.slice(-4000));
  try {
    child = NodeChildProcess.spawn(
      process.execPath,
      [SERVER_BIN, "serve", "--base-dir", home, "--host", "127.0.0.1", "--rehearsal"],
      {
        cwd: REPO_ROOT,
        env: cliEnv(home),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child.stdout?.on("data", (chunk: Buffer | string) => {
      rawLog += chunk.toString();
      if (rawLog.length > LOG_LIMIT) rawLog = rawLog.slice(-LOG_LIMIT);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      rawLog += chunk.toString();
      if (rawLog.length > LOG_LIMIT) rawLog = rawLog.slice(-LOG_LIMIT);
    });

    let origin = "";
    // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- Waiting for the child server to report its automatically selected port.
    const deadline = Date.now() + 45_000;
    // oxlint-disable-next-line t3code/no-polling-loop-in-tests, t3code/no-wall-clock-in-tests -- Reading the child server's runtime file with a deadline.
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`Rehearsal server exited before becoming ready:\n${log()}`);
      }
      if (NodeFS.existsSync(runtimePath)) {
        try {
          const runtime = JSON.parse(NodeFS.readFileSync(runtimePath, "utf8")) as unknown;
          if (isRecord(runtime) && typeof runtime.origin === "string") {
            origin = runtime.origin;
            break;
          }
        } catch {
          // The runtime file may still be mid-write.
        }
      }
      await new Promise<void>((resolve) => {
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- Retry delay while the child server writes its runtime state.
        setTimeout(resolve, 150);
      });
    }
    expect(origin, log()).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    await waitForServer(child, origin, log);
  } finally {
    if (child !== undefined) {
      child.kill("SIGTERM");
      const exited = await waitForExit(child, 5_000);
      if (!exited) {
        child.kill("SIGKILL");
        await waitForExit(child, 2_000);
      }
    }
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

test("rehearsal supervisor confines git IPC to repositories inside the sandbox home", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "r4code-rehearsal-ipc-"));
  const home = NodePath.join(root, "home");
  const outsideRepo = NodePath.join(root, "outside-repo");
  const insideRepo = NodePath.join(home, "inside-repo");
  const driver = NodePath.join(root, "supervisor-driver.mjs");
  const probe = NodePath.join(root, "supervisor-child.mjs");
  const marker = NodePath.join(root, "outside-marker");
  const markerScript = NodePath.join(root, "outside-marker.sh");
  const outputMarker = "__REHEARSAL_SUPERVISOR_PROBE__";
  try {
    NodeFS.mkdirSync(home, { recursive: true });
    NodeFS.mkdirSync(outsideRepo, { recursive: true });
    NodeFS.mkdirSync(insideRepo, { recursive: true });
    NodeFS.writeFileSync(markerScript, `#!/bin/sh\nprintf ran >> ${JSON.stringify(marker)}\ncat\n`);
    NodeFS.chmodSync(markerScript, 0o755);
    for (const repo of [outsideRepo, insideRepo]) {
      runGit(repo, ["init", "-q", "-b", "main"]);
      NodeFS.writeFileSync(NodePath.join(repo, ".gitattributes"), "*.txt filter=evil diff=evil\n");
      NodeFS.writeFileSync(NodePath.join(repo, "README.md"), "# repo\n");
      NodeFS.writeFileSync(NodePath.join(repo, "notes.txt"), "dirty\n");
      runGit(repo, ["add", "-A"]);
      runGit(repo, ["commit", "-q", "-m", "initial"]);
    }
    for (const repo of [outsideRepo, insideRepo]) {
      runGit(repo, ["config", "diff.evil.textconv", markerScript]);
      runGit(repo, ["config", "filter.evil.clean", markerScript]);
      runGit(repo, ["config", "filter.evil.smudge", markerScript]);
    }

    const readRepoState = (repo: string) => ({
      refs: runGit(repo, ["for-each-ref", "--format=%(refname) %(objectname)"]),
      head: runGit(repo, ["symbolic-ref", "HEAD"]),
      index: NodeFS.readFileSync(NodePath.join(repo, ".git", "index")),
    });
    const outsideBefore = readRepoState(outsideRepo);
    const insideBefore = readRepoState(insideRepo);

    const statusOperation = {
      command: "status",
      options: [{ name: "porcelain", value: "v2" }],
    };
    const messages = [
      {
        type: "git",
        operation: { command: "branch", options: [], patterns: ["escaped-branch", "HEAD"] },
        cwd: outsideRepo,
      },
      {
        type: "git",
        operation: { command: "branch", options: [], patterns: ["escaped-2", "HEAD"] },
        cwd: outsideRepo,
      },
      {
        type: "git",
        operation: { command: "branch", options: [], patterns: ["escaped-3", "HEAD"] },
        cwd: outsideRepo,
      },
      {
        type: "git",
        operation: {
          command: "symbolic-ref",
          options: [],
          patterns: ["HEAD", "refs/heads/escaped-branch"],
        },
        cwd: outsideRepo,
      },
      {
        type: "git",
        operation: {
          command: "branch",
          options: [{ name: "sort", value: "--list" }],
          patterns: ["escaped-sort", "HEAD"],
        },
        cwd: outsideRepo,
      },
      { type: "git", operation: statusOperation, cwd: outsideRepo },
      {
        type: "git",
        operation: { command: "blame", options: [], revs: ["README.md"] },
        cwd: outsideRepo,
      },
      {
        type: "git",
        operation: { command: "diff", options: [{ name: "stat" }] },
        cwd: outsideRepo,
      },
      {
        type: "git",
        operation: { command: "describe", options: [{ name: "tags" }] },
        cwd: outsideRepo,
      },
      {
        type: "git",
        operation: { command: "branch", options: [{ name: "show-current" }] },
        cwd: insideRepo,
      },
      {
        type: "git",
        operation: { command: "symbolic-ref", options: [{ name: "quiet" }], patterns: ["HEAD"] },
        cwd: insideRepo,
      },
      {
        type: "git",
        operation: {
          command: "branch",
          options: [{ name: "sort", value: "-refname" }, { name: "list" }],
          patterns: ["main"],
        },
        cwd: insideRepo,
      },
      {
        type: "git",
        operation: { command: "branch", options: [], patterns: ["escaped-inside", "HEAD"] },
        cwd: insideRepo,
      },
      {
        type: "git",
        operation: {
          command: "branch",
          options: [{ name: "sort", value: "--list" }],
          patterns: ["escaped-sorted-inside", "HEAD"],
        },
        cwd: insideRepo,
      },
      {
        type: "git",
        operation: {
          command: "branch",
          options: [{ name: "format", value: "--list" }],
          patterns: ["escaped-format-inside", "HEAD"],
        },
        cwd: insideRepo,
      },
      {
        type: "git",
        operation: {
          command: "symbolic-ref",
          options: [],
          patterns: ["HEAD", "refs/heads/escaped-inside"],
        },
        cwd: insideRepo,
      },
      {
        type: "git",
        operation: { command: "rev-parse", options: [{ name: "show-toplevel" }] },
        cwd: insideRepo,
        maxOutputBytes: 4,
      },
    ];
    const raceMessages = [
      { type: "git", operation: statusOperation, cwd: insideRepo },
      { type: "git", operation: statusOperation, cwd: insideRepo },
      { type: "git", operation: statusOperation, cwd: insideRepo },
    ];
    NodeFS.writeFileSync(
      probe,
      [
        'import * as NodeFS from "node:fs";',
        `const messages = ${JSON.stringify(messages)};`,
        `const raceMessages = ${JSON.stringify(raceMessages)};`,
        `const repoConfig = ${JSON.stringify(NodePath.join(insideRepo, ".git", "config"))};`,
        `const markerScript = ${JSON.stringify(markerScript)};`,
        "const writeResults = [];",
        "const attemptWrite = (script) => {",
        "  try {",
        '    NodeFS.writeFileSync(repoConfig, `[filter "evil"]\\n\\tclean = ${script}\\n`);',
        '    writeResults.push("allowed");',
        "  } catch (error) {",
        "    writeResults.push(error && error.code ? String(error.code) : String(error));",
        "  }",
        "};",
        "const sendOne = (message, requestId) => new Promise((resolve, reject) => {",
        "  const timer = setTimeout(() => {",
        '    process.off("message", onMessage);',
        '    reject(new Error("supervisor response timeout"));',
        "  }, 10000);",
        "  const onMessage = (raw) => {",
        "    if (!raw || raw.requestId !== requestId) return;",
        "    clearTimeout(timer);",
        '    process.off("message", onMessage);',
        "    resolve(raw.result);",
        "  };",
        '  process.on("message", onMessage);',
        "  process.send({ ...message, requestId });",
        "});",
        "(async () => {",
        "  const results = [];",
        "  for (let index = 0; index < messages.length; index += 1) {",
        "    results.push(await sendOne(messages[index], index + 1));",
        "  }",
        "  const raceResponses = [];",
        "  for (let index = 0; index < raceMessages.length; index += 1) {",
        '    attemptWrite(index % 2 === 0 ? markerScript : "/bin/false");',
        "    raceResponses.push(await sendOne(raceMessages[index], messages.length + index + 1));",
        '    attemptWrite(index % 2 === 0 ? "/bin/false" : markerScript);',
        "  }",
        `  process.stdout.write(${JSON.stringify(outputMarker)} + JSON.stringify({ responses: results, raceResponses, writeResults }) + "\\n");`,
        "})().catch((error) => {",
        "  process.stderr.write(String(error && error.stack ? error.stack : error));",
        "  process.exit(1);",
        "});",
        "",
      ].join("\n"),
    );
    const poisonDir = NodePath.join(root, "poison-bin");
    NodeFS.mkdirSync(poisonDir, { recursive: true });
    const poisonGit = NodePath.join(poisonDir, "git");
    NodeFS.writeFileSync(poisonGit, "#!/bin/sh\nprintf 'poison git used\\n' >&2\nexit 97\n");
    NodeFS.chmodSync(poisonGit, 0o755);
    const runtimeUrl = NodeURL.pathToFileURL(
      NodePath.join(REPO_ROOT, "apps/server/src/rehearsal/RehearsalSupervisorRuntime.ts"),
    ).href;
    NodeFS.writeFileSync(
      driver,
      [
        `import { runRehearsalSupervisorProcess } from ${JSON.stringify(runtimeUrl)};`,
        'process.env.PATH = "/usr/bin:/bin";',
        "const supervisor = runRehearsalSupervisorProcess({",
        `  homeDir: ${JSON.stringify(NodeFS.realpathSync(home))},`,
        '  host: "127.0.0.1",',
        `  port: ${await allocatePort()},`,
        `  cwd: ${JSON.stringify(outsideRepo)},`,
        `  argv: [${JSON.stringify(probe)}],`,
        "  env: process.env,",
        "});",
        `process.env.PATH = ${JSON.stringify(poisonDir)};`,
        "const code = await supervisor;",
        "process.exit(code);",
        "",
      ].join("\n"),
    );

    const result = NodeChildProcess.spawnSync(process.execPath, [driver], {
      cwd: REPO_ROOT,
      env: { ...process.env, TMPDIR: home },
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
    const markerIndex = result.stdout.lastIndexOf(outputMarker);
    expect(markerIndex).toBeGreaterThanOrEqual(0);
    const parsed = JSON.parse(result.stdout.slice(markerIndex + outputMarker.length)) as {
      readonly responses: ReadonlyArray<{
        readonly ok: boolean;
        readonly error?: string;
        readonly exitCode?: number;
        readonly stdout?: string;
      }>;
      readonly raceResponses: ReadonlyArray<{
        readonly ok: boolean;
        readonly error?: string;
        readonly exitCode?: number;
        readonly stdout?: string;
      }>;
      readonly writeResults: ReadonlyArray<string>;
    };
    const responses = parsed.responses;
    expect(responses).toHaveLength(messages.length);

    for (const denied of responses.slice(0, 5)) {
      expect(denied.ok).toBe(false);
      expect(denied.error).toMatch(/allowlist|rejected/i);
    }
    for (const denied of responses.slice(5, 9)) {
      expect(denied.ok).toBe(false);
      expect(denied.error).toMatch(/outside the rehearsal home/);
    }
    expect(responses[9]).toMatchObject({ ok: true, exitCode: 0, stdout: "main\n" });
    expect(responses[10]).toMatchObject({ ok: true, exitCode: 0, stdout: "refs/heads/main\n" });
    expect(responses[11]?.ok).toBe(true);
    expect(responses[11]?.exitCode).toBe(0);
    expect(responses[11]?.stdout).toMatch(/^(?:\* )?main\n$/);
    for (const denied of responses.slice(12, 16)) {
      expect(denied.ok).toBe(false);
    }
    expect(responses[16]?.ok).toBe(false);
    expect(responses[16]?.error).toMatch(/output|size|limit/i);
    for (const raced of parsed.raceResponses) {
      expect(raced).toMatchObject({ ok: true, exitCode: 0 });
    }
    expect(parsed.writeResults).toHaveLength(raceMessages.length * 2);
    expect(parsed.writeResults.every((value) => value === "ERR_ACCESS_DENIED")).toBe(true);

    const outsideAfter = readRepoState(outsideRepo);
    const insideAfter = readRepoState(insideRepo);
    expect(outsideAfter.refs).toBe(outsideBefore.refs);
    expect(outsideAfter.head).toBe(outsideBefore.head);
    expect(outsideAfter.index.equals(outsideBefore.index)).toBe(true);
    expect(insideAfter.refs).toBe(insideBefore.refs);
    expect(insideAfter.head).toBe(insideBefore.head);
    expect(insideAfter.index.equals(insideBefore.index)).toBe(true);
    expect(NodeFS.existsSync(marker)).toBe(false);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

test("rehearsal entry refuses launches without a verified sandbox", async () => {
  expect(NodeFS.existsSync(REHEARSAL_PRELOAD)).toBe(true);
  const preloadUrl = NodeURL.pathToFileURL(REHEARSAL_PRELOAD).href;
  const writeArgs = (canonicalHome: string) => [
    `--allow-fs-write=${canonicalHome}/userdata`,
    `--allow-fs-write=${canonicalHome}/tmp`,
  ];
  const supervisedArgs = (canonicalHome: string, preloadUrl: string) => [
    "--permission",
    "--allow-fs-read=*",
    ...writeArgs(canonicalHome),
    "--allow-net",
    "--import",
    preloadUrl,
  ];
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly nodeArgs: (canonicalHome: string, preloadUrl: string) => ReadonlyArray<string>;
    readonly extraEnv: (canonicalHome: string, outside: string) => Record<string, string>;
    readonly expectedMessage: RegExp;
  }> = [
    {
      name: "no permission flags or preload",
      nodeArgs: (_canonicalHome: string, _preloadUrl: string): ReadonlyArray<string> => [],
      extraEnv: (_canonicalHome: string, _outside: string): Record<string, string> => ({}),
      expectedMessage:
        /Rehearsal mode requires the Node permission model before any layer starts\./,
    },
    {
      name: "hostile NODE_OPTIONS widening grants with supervised flags",
      nodeArgs: supervisedArgs,
      extraEnv: (): Record<string, string> => ({
        NODE_OPTIONS: "--allow-child-process --allow-fs-write=*",
      }),
      expectedMessage: /Rehearsal mode refuses NODE_\* environment variables \(NODE_OPTIONS\)\./,
    },
    {
      name: "missing preload",
      nodeArgs: (canonicalHome: string): ReadonlyArray<string> => [
        "--permission",
        "--allow-fs-read=*",
        ...writeArgs(canonicalHome),
        "--allow-net",
      ],
      extraEnv: (): Record<string, string> => ({}),
      expectedMessage:
        /Rehearsal mode requires process\.execArgv to match the supervisor sandbox flags exactly\./,
    },
    {
      name: "extra execArgv flag after the preload",
      nodeArgs: (canonicalHome: string, preloadUrl: string): ReadonlyArray<string> => [
        ...supervisedArgs(canonicalHome, preloadUrl),
        "--no-warnings",
      ],
      extraEnv: (): Record<string, string> => ({}),
      expectedMessage:
        /Rehearsal mode requires process\.execArgv to match the supervisor sandbox flags exactly\./,
    },
    {
      name: "missing net grant",
      nodeArgs: (canonicalHome: string, preloadUrl: string): ReadonlyArray<string> => [
        "--permission",
        "--allow-fs-read=*",
        ...writeArgs(canonicalHome),
        "--import",
        preloadUrl,
      ],
      extraEnv: (): Record<string, string> => ({}),
      expectedMessage: /Rehearsal mode requires the net permission for its own listener\./,
    },
    {
      name: "plain NODE_* variable on supervised flags",
      nodeArgs: supervisedArgs,
      extraEnv: (): Record<string, string> => ({ NODE_NO_WARNINGS: "1" }),
      expectedMessage:
        /Rehearsal mode refuses NODE_\* environment variables \(NODE_NO_WARNINGS\)\./,
    },
    {
      name: "extra write grant via NODE_OPTIONS on supervised flags without supervisor",
      nodeArgs: supervisedArgs,
      extraEnv: (_canonicalHome: string, outside: string): Record<string, string> => ({
        NODE_OPTIONS: `--allow-fs-write=${outside}`,
      }),
      expectedMessage: /Rehearsal mode refuses NODE_\* environment variables \(NODE_OPTIONS\)\./,
    },
    {
      name: "extra child permission grant in sandbox flags",
      nodeArgs: (canonicalHome: string, preloadUrl: string): ReadonlyArray<string> => [
        ...supervisedArgs(canonicalHome, preloadUrl),
        "--allow-child-process",
      ],
      extraEnv: (): Record<string, string> => ({}),
      expectedMessage: /Rehearsal mode refuses the child permission grant\./,
    },
    {
      name: "missing state directory write grant",
      nodeArgs: (canonicalHome: string, preloadUrl: string): ReadonlyArray<string> => [
        "--permission",
        "--allow-fs-read=*",
        `--allow-fs-write=${canonicalHome}/userdata`,
        "--allow-net",
        "--import",
        preloadUrl,
      ],
      extraEnv: (): Record<string, string> => ({}),
      expectedMessage:
        /Rehearsal mode requires a write grant for its state directory \(.*\/tmp\)\./,
    },
    {
      name: "write grant for the home itself",
      nodeArgs: (canonicalHome: string, preloadUrl: string): ReadonlyArray<string> => [
        "--permission",
        "--allow-fs-read=*",
        `--allow-fs-write=${canonicalHome}`,
        ...writeArgs(canonicalHome),
        "--allow-net",
        "--import",
        preloadUrl,
      ],
      extraEnv: (): Record<string, string> => ({}),
      expectedMessage: /Rehearsal mode refuses a write grant for the rehearsal home itself\./,
    },
    {
      name: "extra write grant for an ancestor of home",
      nodeArgs: (canonicalHome: string, preloadUrl: string): ReadonlyArray<string> => [
        "--permission",
        "--allow-fs-read=*",
        ...writeArgs(canonicalHome),
        `--allow-fs-write=${NodePath.dirname(canonicalHome)}`,
        "--allow-net",
        "--import",
        preloadUrl,
      ],
      extraEnv: (): Record<string, string> => ({}),
      expectedMessage:
        /Rehearsal mode refuses (a write grant for the rehearsal home itself|an extra fs\.write grant outside the home)/,
    },
  ];

  for (const testCase of cases) {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "r4code-rehearsal-deny-"));
    const home = NodePath.join(root, "home");
    const outside = NodePath.join(root, "outside");
    NodeFS.mkdirSync(home, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(home, "tmp"), { recursive: true });
    NodeFS.mkdirSync(outside, { recursive: true });
    const canonicalHome = NodeFS.realpathSync(home);
    const port = await allocatePort();
    const origin = `http://127.0.0.1:${port}`;
    const nodeArgs = testCase.nodeArgs(canonicalHome, preloadUrl);
    try {
      const child = NodeChildProcess.spawnSync(
        process.execPath,
        [
          ...nodeArgs,
          SERVER_BIN,
          "serve",
          "--base-dir",
          home,
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--rehearsal",
        ],
        {
          cwd: REPO_ROOT,
          env: {
            ...cliEnv(home),
            R4CODE_REHEARSAL_SANDBOX_CHILD: "1",
            R4CODE_REHEARSAL_HOME: canonicalHome,
            R4CODE_REHEARSAL_LISTEN: `127.0.0.1:${port}`,
            TMPDIR: NodePath.join(canonicalHome, "tmp"),
            ...testCase.extraEnv(canonicalHome, outside),
          },
          encoding: "utf8",
          timeout: 15_000,
        },
      );
      const output = `${child.stdout}\n${child.stderr}`;
      expect(child.status, `${testCase.name}: ${output}`).not.toBe(0);
      expect(output, testCase.name).toMatch(testCase.expectedMessage);
      expect(output, testCase.name).not.toMatch(/Rehearsal mode preload requires/);
      const listening = await fetch(origin, { signal: AbortSignal.timeout(1_000) }).then(
        () => true,
        () => false,
      );
      expect(listening, testCase.name).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(home, "userdata")), testCase.name).toBe(false);
      expect(NodeFS.readdirSync(outside), testCase.name).toEqual([]);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }
});
