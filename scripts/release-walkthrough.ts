// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off globalTimers:off globalFetch:off preferUnsafeConstructor:off - Release tooling drives real server processes, files, timers and HTTP deliveries.
import * as NodeChildProcess from "node:child_process";
import * as NodeBuffer from "node:buffer";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeNet from "node:net";
import * as NodeUtil from "node:util";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");
const PR_NUMBER = 12;
const PR_REPOSITORY = "ram4-dev/r4code";
const PR_HEAD_SHA = "0123456789abcdef0123456789abcdef01234567";

const isolatedEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  delete env.R4CODE_HOME;
  delete env.T3CODE_HOME;
  delete env.T3CODE_WORKFLOWS;
  return env;
};

type StepResult = {
  name: string;
  ok: boolean;
  ms: number;
  evidence: Record<string, unknown>;
};

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const run = async (
  command: string,
  args: readonly string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv; allowExit?: readonly number[] },
): Promise<{ stdout: string; stderr: string; code: number }> => {
  const allowExit = options?.allowExit ?? [0];
  try {
    const { stdout, stderr } = await execFileAsync(command, [...args], {
      cwd: options?.cwd ?? repoRoot,
      env: options?.env ?? isolatedEnv(),
      maxBuffer: 32 * 1024 * 1024,
    });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };
    const code = typeof failure.code === "number" ? failure.code : 1;
    const stderr = failure.stderr ?? "";
    if (allowExit.includes(code)) {
      return { stdout: failure.stdout ?? "", stderr, code };
    }
    const tail = stderr
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .slice(-20)
      .join("\n");
    throw new Error(
      `${command} ${args.join(" ")} exited with code ${code}${tail ? `\n${tail}` : ""}`,
      { cause: error },
    );
  }
};

const freePort = async (): Promise<number> => {
  const server = NodeNet.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error("could not determine free port");
  }
  const { port } = address;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
};

const uuid = () => NodeCrypto.randomUUID();

type Child = ReturnType<typeof import("node:child_process").spawn>;

const createExclusiveHome = async (requested: string): Promise<string> => {
  const home = NodePath.resolve(requested);
  await NodeFSP.mkdir(NodePath.dirname(home), { recursive: true });
  try {
    await NodeFSP.mkdir(home);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(
        `refusing to use ${home}: it already exists; the walkthrough only runs on a new home it creates itself`,
        { cause: error },
      );
    }
    throw error;
  }
  return home;
};

const prepareHome = async (home: string): Promise<{ workspace: string; projectId: string }> => {
  const existing = await NodeFSP.readdir(home);
  if (existing.length > 0) {
    throw new Error(
      `refusing to use ${home}: it is not empty (${existing.join(", ")}); the walkthrough only runs on a new home`,
    );
  }

  await NodeFSP.mkdir(NodePath.join(home, "userdata"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(home, "workflows"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(home, "workspaces"), { recursive: true });

  await NodeFSP.writeFile(
    NodePath.join(home, "userdata/settings.json"),
    JSON.stringify(
      {
        workflowsEnabled: true,
        providerInstances: {
          replay: {
            driver: "acpRegistry",
            displayName: "Replay",
            config: {
              source: "local",
              commandPath: process.execPath,
              commandArgs: [NodePath.join(repoRoot, "apps/server/scripts/dev-replay-agent.ts")],
            },
          },
        },
        defaultModelSelection: { instanceId: "replay", model: "todo-list" },
      },
      null,
      2,
    ),
  );

  await NodeFSP.writeFile(
    NodePath.join(home, "workflows/release-walkthrough.ts"),
    'const { workflow, ask, stop, title } = T3;\n\nexport default workflow(\n  "release-walkthrough",\n  {\n    version: 1,\n    payload: Schema.Struct({\n      release: Schema.String,\n      pr: Schema.Number,\n      headSha: Schema.String,\n      reviewThreadId: Schema.String,\n      botThreadId: Schema.String,\n    }),\n  },\n  Effect.fn(function* (payload) {\n    yield* title(`Release ${payload.release} for PR #${payload.pr}`);\n    const answer = yield* ask("ship", {\n      title: `Ship ${payload.release} for PR #${payload.pr} (${payload.headSha.slice(0, 12)})?`,\n      choices: ["Ship", "Hold"],\n    });\n    if (Option.isNone(answer) || answer.value.choice !== "Ship") return yield* stop("held back");\n    return {\n      shipped: payload.release,\n      pr: payload.pr,\n      headSha: payload.headSha,\n      reviewThreadId: payload.reviewThreadId,\n      botThreadId: payload.botThreadId,\n    };\n  }),\n);\n',
  );

  const workspace = NodePath.join(home, "workspaces/demo");
  await NodeFSP.mkdir(workspace, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(workspace, "README.md"), "# demo\n");
  await run("git", ["init", "-q", "-b", "main"], { cwd: workspace });
  await run("git", ["add", "-A"], { cwd: workspace });
  await run(
    "git",
    [
      "-c",
      "user.name=R4",
      "-c",
      "user.email=r4@example.invalid",
      "commit",
      "-q",
      "-m",
      "Initial commit",
    ],
    { cwd: workspace },
  );

  const added = await run(process.execPath, [
    options.entry,
    "project",
    "add",
    workspace,
    "--base-dir",
    home,
  ]);
  const projectId = /Added project (\S+)/.exec(added.stdout)?.[1];
  if (projectId === undefined) {
    throw new Error(`Could not read project id from "project add" output: ${added.stdout}`);
  }

  return { workspace, projectId };
};

const startServer = async (
  home: string,
  port: number,
): Promise<{ child: Child; logs: string[] }> => {
  const child = NodeChildProcess.spawn(
    process.execPath,
    [options.entry, "serve", "--base-dir", home, "--port", String(port), "--no-browser"],
    {
      cwd: repoRoot,
      env: { ...isolatedEnv(), T3CODE_DEV_SEED: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  const logs: string[] = [];
  const record = (chunk: Buffer | string) => {
    for (const line of String(chunk).split("\n")) {
      if (line.length === 0) continue;
      logs.push(line);
      while (logs.length > 200) logs.shift();
    }
  };

  child.stdout?.on("data", record);
  child.stderr?.on("data", record);

  return { child, logs };
};

const waitForRuntime = async (
  home: string,
  timeoutMs = 60_000,
  previousPid?: number,
): Promise<{ origin: string; pid: number; startedAt: string }> => {
  const { readFile } = await import("node:fs/promises");
  const file = NodePath.join(home, "userdata/server-runtime.json");
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    try {
      const parsed = JSON.parse(await readFile(file, "utf8")) as {
        origin?: unknown;
        pid?: unknown;
        startedAt?: unknown;
      };
      if (
        typeof parsed.origin === "string" &&
        typeof parsed.pid === "number" &&
        (previousPid === undefined || parsed.pid !== previousPid)
      ) {
        return {
          origin: parsed.origin,
          pid: parsed.pid,
          startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
        };
      }
    } catch {
      // runtime file is not written or still partial
    }

    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs} ms waiting for ${file}`);
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }
};

const stopServer = async (child: Child, pid: number): Promise<void> => {
  if (child.exitCode !== null) return;

  const waitForExit = (timeoutMs: number) =>
    new Promise<boolean>((resolve) => {
      if (child.exitCode !== null) {
        resolve(true);
        return;
      }

      const onExit = () => {
        clearInterval(poll);
        clearTimeout(timer);
        resolve(true);
      };

      const poll = setInterval(() => {
        if (child.exitCode === null) return;
        clearInterval(poll);
        clearTimeout(timer);
        child.off("exit", onExit);
        resolve(true);
      }, 250);

      const timer = setTimeout(() => {
        clearInterval(poll);
        child.off("exit", onExit);
        resolve(false);
      }, timeoutMs);

      child.once("exit", onExit);
    });

  try {
    if (pid > 0) {
      process.kill(pid, "SIGTERM");
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    // already gone
  }

  if (await waitForExit(30_000)) return;

  try {
    if (pid > 0) {
      process.kill(pid, "SIGKILL");
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    // already gone
  }

  await waitForExit(10_000);
};

const cli = (
  home: string,
  args: readonly string[],
  cliOptions?: { allowExit?: readonly number[] },
) => run(process.execPath, [options.entry, ...args, "--base-dir", home], cliOptions);

const gitHead = async (): Promise<string> => {
  const result = await run("git", ["rev-parse", "HEAD"], { cwd: repoRoot });
  return result.stdout.trim();
};

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { ORCHESTRATION_PROTOCOL_VERSION, WsRpcGroup } from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as Schema from "effect/Schema";
import { Socket } from "effect/socket";

type Client = Awaited<ReturnType<typeof makeClient>>;

const sessionIdFromToken = (token: string): string => {
  const [payload] = token.split(".");
  if (payload === undefined || payload.length === 0) {
    throw new Error("issued session token has no payload");
  }
  const claims = JSON.parse(NodeBuffer.Buffer.from(payload, "base64url").toString("utf8")) as {
    sid?: unknown;
  };
  if (typeof claims.sid !== "string" || claims.sid.length === 0) {
    throw new Error("issued session token has no sid claim");
  }
  return claims.sid;
};

const makeClient = async (home: string, origin: string, label: string) => {
  const issued = await run(process.execPath, [
    options.entry,
    "auth",
    "session",
    "issue",
    "--base-dir",
    home,
    "--token-only",
    "--label",
    label,
  ]);
  const token = issued.stdout.trim();
  const sessionId = sessionIdFromToken(token);

  const ticket = await Effect.runPromise(
    HttpClient.execute(
      HttpClientRequest.post(`${origin}/api/auth/websocket-ticket`).pipe(
        HttpClientRequest.bearerToken(token),
      ),
    ).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Struct({ ticket: Schema.String }))),
      Effect.map((body) => body.ticket),
      Effect.provide(FetchHttpClient.layer),
    ),
  );

  const scope = Scope.makeUnsafe();
  const protocol = RpcClient.layerProtocolSocket().pipe(
    Layer.provide(
      Socket.layerWebSocket(
        `${origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`,
      ),
    ),
    Layer.provide(RpcSerialization.layerJson),
    Layer.provide(NodeWS.layerWebSocketConstructor),
  );
  const context = await Effect.runPromise(
    Layer.buildWithScope(protocol, scope).pipe(Effect.provide(NodeServices.layer)),
  );
  const client = await Effect.runPromise(
    RpcClient.make(WsRpcGroup).pipe(
      Effect.provideContext(context),
      Effect.provideService(Scope.Scope, scope),
    ),
  );

  return {
    client,
    label,
    sessionId,
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
};

const waitFor = async <T>(
  label: string,
  timeoutMs: number,
  check: () => Promise<T | undefined | null | false>,
): Promise<T> => {
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const value = await check();
    if (value !== undefined && value !== null && value !== false) return value;

    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}`);
    }

    await new Promise((resolve) => setTimeout(resolve, 500));
  }
};

type ThreadShow = {
  thread: {
    threadId: string;
    title: string;
    status: string;
    runCount?: number;
    itemCount?: number;
    pullRequests?: ReadonlyArray<{
      repository: string;
      number: number;
      source?: string;
      watch?: { headSha?: string | null; awaitingBaseline?: string } | null;
    }>;
  };
  messages: ReadonlyArray<{ role: string; text: string }>;
};

const showThread = async (home: string, threadId: string): Promise<ThreadShow> =>
  JSON.parse(
    (await cli(home, ["thread", "show", threadId, "--messages", "50", "--json"])).stdout,
  ) as ThreadShow;

const requireThreadContext = (
  shown: ThreadShow,
  required: readonly string[],
  label: string,
): string => {
  const matched = shown.messages.find((message) => {
    const rendered = message.text.replace(/<\/?webhook-data-[^>]*>/g, "");
    return required.every((part) => rendered.includes(part));
  });
  if (matched === undefined) {
    throw new Error(
      `${label} (${shown.thread.threadId}) has no message carrying ${required.map((part) => JSON.stringify(part)).join(", ")}; messages: ${shown.messages
        .map((message) => `${message.role}: ${message.text.slice(0, 120)}`)
        .join(" | ")}`,
    );
  }
  return matched.text;
};

const openReadonlyDb = (home: string) =>
  new NodeSqlite.DatabaseSync(NodePath.join(home, "userdata/statev2.sqlite"), { readOnly: true });

const readRecipeRows = (home: string) => {
  const db = openReadonlyDb(home);
  try {
    return db
      .prepare(
        "SELECT task_id, number, head_sha, state, outcome, thread_id, effect_kind, effect_body, remote_url FROM scheduled_task_github_versions",
      )
      .all() as unknown as Array<{
      task_id: string;
      number: number;
      head_sha: string;
      state: string;
      outcome: string | null;
      thread_id: string | null;
      effect_kind: string | null;
      effect_body: string | null;
      remote_url: string | null;
    }>;
  } finally {
    db.close();
  }
};

const readAnswerReceipt = (home: string, runId: string, name: string, askedAt: string) => {
  const db = openReadonlyDb(home);
  try {
    return db
      .prepare(
        "SELECT session, answered_at, content_sha FROM workflow_answer_receipts WHERE run_id = ? AND name = ? AND asked_at = ?",
      )
      .get(runId, name, askedAt) as unknown as
      | { session: string | null; answered_at: string; content_sha: string }
      | undefined;
  } finally {
    db.close();
  }
};

const parseThreadList = (stdout: string) =>
  JSON.parse(stdout) as Array<{
    threadId: string;
    title: string;
    status: string;
    runCount?: number;
    itemCount?: number;
  }>;

const stepPrReview = async (input: {
  home: string;
  workspace: string;
  projectId: string;
  origin: string;
  owner: Client;
}): Promise<StepResult> => {
  const startedAt = Date.now();
  const secret = uuid();

  const saved = await Effect.runPromise(
    input.owner.client["scheduledTasks.upsert"]({
      title: "PR review",
      prompt:
        "Revisá el PR {{body.pull_request.number}} de {{body.repository.full_name}} en {{body.pull_request.head.sha}}.",
      enabled: true,
      schedule: {
        type: "webhook",
        signature: {
          header: "x-hub-signature-256",
          encoding: "hex",
          prefix: "sha256=",
          secret,
        },
        dedupe: {
          replayKey: "{{headers.x-github-delivery}}",
          coalesceKey: "{{body.pull_request.head.sha}}",
          coalesceWindowSeconds: 10,
        },
      },
      projectId: input.projectId as never,
      threadMode: "new_thread",
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: "replay" as never, model: "todo-list" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      github: {
        repository: "ram4-dev/r4code",
        events: ["opened", "synchronize"],
        permissions: {
          readPullRequest: false,
          publishReview: false,
          createIssue: false,
        },
      },
    }),
  );

  const savedTask = saved as { task: { id: string; webhook?: { path?: string } } };
  const webhookPath = savedTask.task.webhook?.path;
  if (!webhookPath) {
    throw new Error(
      `"scheduledTasks.upsert" did not return a webhook path: ${JSON.stringify(saved)}`,
    );
  }

  const body = JSON.stringify({
    action: "opened",
    installation: { id: 4242 },
    repository: { full_name: "ram4-dev/r4code" },
    pull_request: {
      number: 12,
      head: { sha: "0123456789abcdef0123456789abcdef01234567" },
    },
  });
  const signature = NodeCrypto.createHmac("sha256", secret).update(body).digest("hex");

  const response = await fetch(`${input.origin}${webhookPath}`, {
    method: "POST",
    headers: {
      "x-github-event": "pull_request",
      "x-github-delivery": uuid(),
      "x-github-hook-installation-target-id": "4242",
      "x-hub-signature-256": `sha256=${signature}`,
      "content-type": "application/json",
    },
    body,
  });
  const httpStatus = response.status;
  const webhookOutcome = response.headers.get("x-t3-hook-outcome");
  await response.text();

  if (httpStatus !== 202) {
    throw new Error(`webhook delivery returned HTTP ${httpStatus}, expected 202`);
  }
  if (webhookOutcome !== "accepted") {
    throw new Error(`webhook outcome was "${webhookOutcome}", expected "accepted"`);
  }

  const thread = await waitFor("the PR review thread to complete", 150_000, async () => {
    const listed = await cli(input.home, [
      "thread",
      "list",
      "--project",
      input.workspace,
      "--json",
    ]);
    return parseThreadList(listed.stdout).find(
      (candidate) => candidate.title === "PR review" && candidate.status === "completed",
    );
  });

  const shown = await showThread(input.home, thread.threadId);
  if (shown.thread.status !== "completed") {
    throw new Error(
      `PR review thread ${thread.threadId} is ${shown.thread.status}, expected completed`,
    );
  }
  const promptText = requireThreadContext(
    shown,
    [`Revisá el PR ${PR_NUMBER} de ${PR_REPOSITORY} en ${PR_HEAD_SHA}.`],
    "PR review thread",
  );
  const recipeRows = readRecipeRows(input.home).filter(
    (row) => row.task_id === savedTask.task.id && row.number === PR_NUMBER,
  );
  if (recipeRows.length === 0) {
    throw new Error(`no GitHub recipe delivery recorded for PR ${PR_NUMBER}`);
  }
  const recipe = recipeRows[0]!;
  if (recipe.head_sha !== PR_HEAD_SHA) {
    throw new Error(
      `recipe delivery for PR ${PR_NUMBER} recorded head ${recipe.head_sha}, expected ${PR_HEAD_SHA}`,
    );
  }
  if (recipe.thread_id !== thread.threadId) {
    throw new Error(
      `recipe delivery for PR ${PR_NUMBER} is bound to thread ${JSON.stringify(recipe.thread_id)}, expected ${thread.threadId}`,
    );
  }
  if (recipe.state !== "done" || recipe.outcome !== "kept") {
    throw new Error(
      `recipe delivery for PR ${PR_NUMBER} ended as ${recipe.state}/${recipe.outcome}, expected done/kept`,
    );
  }
  if (recipe.remote_url !== null || recipe.effect_body !== null || recipe.effect_kind !== null) {
    throw new Error(
      `recipe delivery for PR ${PR_NUMBER} staged or published an external effect: ${JSON.stringify(recipe)}`,
    );
  }

  const snapshot = await Effect.runPromise(
    Stream.runHead(Stream.take(input.owner.client["scheduledTasks.subscribe"]({}), 1)),
  );
  if (Option.isNone(snapshot)) {
    throw new Error(`"scheduledTasks.subscribe" returned no snapshot`);
  }
  const task = (
    snapshot.value.tasks as ReadonlyArray<{
      id: string;
      runCount?: number;
      lastRunStatus?: string;
    }>
  ).find((candidate) => candidate.id === savedTask.task.id);
  if (!task) {
    throw new Error(`webhook task ${savedTask.task.id} missing from subscribe snapshot`);
  }

  return {
    name: "pr-review",
    ok: true,
    ms: Date.now() - startedAt,
    evidence: {
      taskId: savedTask.task.id,
      webhookOutcome,
      httpStatus,
      threadId: thread.threadId,
      threadStatus: thread.status,
      runCount: task.runCount,
      lastRunStatus: task.lastRunStatus,
      prNumber: PR_NUMBER,
      repository: PR_REPOSITORY,
      headSha: PR_HEAD_SHA,
      promptText,
      recipeDelivery: {
        threadId: recipe.thread_id,
        number: recipe.number,
        headSha: recipe.head_sha,
        state: recipe.state,
        outcome: recipe.outcome,
        remoteUrl: recipe.remote_url,
        effectBody: recipe.effect_body,
        effectKind: recipe.effect_kind,
      },
      published: false,
    },
  };
};

const stepMention = async (input: {
  home: string;
  workspace: string;
  projectId: string;
  owner: Client;
  second: Client;
  pr: { headSha: string; reviewThreadId: string };
}): Promise<StepResult> => {
  const startedAt = Date.now();
  const text = `@revisor Revisá la revisión del PR #${PR_NUMBER} (${input.pr.headSha}) en ${input.pr.reviewThreadId}: ¿está listo para publicar?`;

  const created = await Effect.runPromise(
    input.owner.client["projectBots.create"]({
      projectId: input.projectId as never,
      name: "Revisor",
      instructions: "Revisá lo que se te pide y contestá.",
      modelSelection: { instanceId: "replay" as never, model: "todo-list" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      toolOverrides: {},
      credentialRefs: [],
      maxConcurrentRuns: 1,
    }),
  );
  const botId = (created as { bot: { botId: string } }).bot.botId;

  const posted = (await Effect.runPromise(
    input.owner.client["projectBoard.post"]({
      projectId: input.projectId as never,
      clientPostId: uuid(),
      text,
      mentions: [`bot:${botId}` as never],
    }),
  )) as { post: { sequence: number; postId: string } };
  const { sequence, postId } = posted.post;

  type BoardPost = {
    sequence: number;
    postId: string;
    text: string;
    deliveries?: ReadonlyArray<{ recipient: string; status: string }>;
  };
  const readBoard = async (client: Client) =>
    (await Effect.runPromise(
      client.client["projectBoard.read"]({ projectId: input.projectId as never }),
    )) as { posts?: ReadonlyArray<BoardPost> };
  const postsOf = (board: { posts?: ReadonlyArray<BoardPost> }) => board.posts ?? [];

  const delivery = await waitFor("the bot delivery to be woken", 150_000, async () => {
    const board = await readBoard(input.owner);
    const post = postsOf(board).find(
      (candidate) => candidate.postId === postId || candidate.sequence === sequence,
    );
    return post?.deliveries?.find(
      (candidate) => candidate.recipient === `bot:${botId}` && candidate.status === "woken",
    );
  });

  const botThread = await waitFor("the Revisor thread to complete", 150_000, async () => {
    const listed = await cli(input.home, [
      "thread",
      "list",
      "--project",
      input.workspace,
      "--json",
    ]);
    return parseThreadList(listed.stdout).find(
      (candidate) => candidate.title.startsWith("Revisor:") && candidate.status === "completed",
    );
  });

  const botShown = await showThread(input.home, botThread.threadId);
  if (botShown.thread.status !== "completed") {
    throw new Error(
      `bot thread ${botThread.threadId} is ${botShown.thread.status}, expected completed`,
    );
  }
  requireThreadContext(botShown, [text], "Revisor thread");

  const secondBoard = await readBoard(input.second);
  const echoed = postsOf(secondBoard).find((candidate) => candidate.sequence === sequence);
  if (!echoed) {
    throw new Error(`second client does not see post ${sequence}`);
  }
  if (echoed.text !== text) {
    throw new Error(`second client sees "${echoed.text}", expected "${text}"`);
  }

  return {
    name: "mention",
    ok: true,
    ms: Date.now() - startedAt,
    evidence: {
      sequence,
      postId,
      text,
      deliveryStatus: delivery.status,
      botId,
      botThreadId: botThread.threadId,
      botThreadStatus: botThread.status,
      secondClientSequence: echoed.sequence,
      botThreadContextMatched: true,
    },
  };
};

type ChainPayload = {
  readonly release: string;
  readonly pr: number;
  readonly headSha: string;
  readonly reviewThreadId: string;
  readonly botThreadId: string;
};

const chainResultMatches = (result: unknown, payload: ChainPayload): boolean => {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return false;
  const record = result as Record<string, unknown>;
  return (
    record.shipped === payload.release &&
    record.pr === payload.pr &&
    record.headSha === payload.headSha &&
    record.reviewThreadId === payload.reviewThreadId &&
    record.botThreadId === payload.botThreadId
  );
};

const questionTitle = (request: unknown): string => {
  const title = (request as { title?: unknown } | null)?.title;
  return typeof title === "string" ? title : "";
};

const requireChainTitle = (
  title: string,
  payload: { readonly pr: number; readonly headSha: string },
  label: string,
) => {
  if (!title.includes(`PR #${payload.pr}`) || !title.includes(payload.headSha.slice(0, 12))) {
    throw new Error(
      `${label} title ${JSON.stringify(title)} does not name PR #${payload.pr} and ${payload.headSha.slice(0, 12)}`,
    );
  }
};

const startChainRun = async (home: string, payload: ChainPayload): Promise<string> => {
  const started = await cli(home, [
    "workflow",
    "start",
    "release-walkthrough",
    "--input",
    JSON.stringify(payload),
    "--key",
    uuid(),
    "--json",
  ]);
  const runId = (JSON.parse(started.stdout) as { run?: { runId?: unknown } }).run?.runId;
  if (typeof runId !== "string" || runId.length === 0) {
    throw new Error(`"workflow start" returned no run id: ${started.stdout}`);
  }
  return runId;
};

const stepDecision = async (input: {
  home: string;
  second: Client;
  expected: ChainPayload;
}): Promise<StepResult> => {
  const startedAt = Date.now();
  const runId = await startChainRun(input.home, input.expected);

  const question = await waitFor(
    "the workflow question in the second session",
    60_000,
    async () => {
      const detail = await Effect.runPromise(input.second.client["workflows.get"]({ runId }));
      return detail.questions?.find((candidate) => candidate.name === "ship");
    },
  );
  const title = questionTitle(question.request);
  requireChainTitle(title, input.expected, "decision question");

  await Effect.runPromise(
    input.second.client["workflows.answer"]({
      runId,
      name: "ship",
      choice: "Ship",
      askedAt: question.askedAt,
    }),
  );

  const finished = await waitFor("the workflow run to finish", 120_000, async () => {
    const detail = await Effect.runPromise(input.second.client["workflows.get"]({ runId }));
    return detail.run.status === "completed" ? detail : undefined;
  });
  if (!chainResultMatches(finished.run.result, input.expected)) {
    throw new Error(
      `workflow result ${JSON.stringify(finished.run.result)} does not carry ${JSON.stringify(input.expected)}`,
    );
  }
  if (
    finished.questions?.some((candidate) => candidate.runId === runId && candidate.name === "ship")
  ) {
    throw new Error(`question for run ${runId} is still open after it was answered`);
  }
  const receipt = readAnswerReceipt(input.home, runId, "ship", question.askedAt);
  if (receipt === undefined) {
    throw new Error(`no answer receipt recorded for run ${runId}`);
  }
  if (receipt.session !== input.second.sessionId) {
    throw new Error(
      `answer receipt for run ${runId} names session ${JSON.stringify(receipt.session)}, expected the second session ${input.second.sessionId}`,
    );
  }
  if (receipt.answered_at.length === 0) {
    throw new Error(`answer receipt for run ${runId} has no answered_at`);
  }

  return {
    name: "decision",
    ok: true,
    ms: Date.now() - startedAt,
    evidence: {
      runId,
      questionTitle: title,
      questionAskedAt: question.askedAt,
      answeredBy: { label: input.second.label, sessionId: input.second.sessionId },
      receiptSession: receipt.session,
      receiptSessionMatches: true,
      receiptAnsweredAt: receipt.answered_at,
      finalStatus: finished.run.status,
      result: finished.run.result,
    },
  };
};

type RunningServer = { child: Child; pid: number };

const stepRestart = async (input: {
  home: string;
  workspace: string;
  projectId: string;
  port: number;
  server: RunningServer;
  owner: Client;
  readonly track?: (server: RunningServer) => void;
  expected: {
    sequence: number;
    postText: string;
    prThreadId: string;
    botThreadId: string;
    answeredRunId: string;
    headSha: string;
  };
}): Promise<{
  step: StepResult;
  server: RunningServer;
  owner: Client;
  second: Client;
  openRunId: string;
}> => {
  const startedAt = Date.now();
  const payload: ChainPayload = {
    release: "r1-restart",
    pr: PR_NUMBER,
    headSha: input.expected.headSha,
    reviewThreadId: input.expected.prThreadId,
    botThreadId: input.expected.botThreadId,
  };
  const openRunId = await startChainRun(input.home, payload);
  const readOpenQuestion = async (client: Client) => {
    const detail = await Effect.runPromise(client.client["workflows.get"]({ runId: openRunId }));
    const asked = detail.questions?.find((candidate) => candidate.name === "ship");
    return asked === undefined ? undefined : { question: asked, status: detail.run.status };
  };
  const beforeRestart = await waitFor("the open question before restart", 60_000, async () =>
    readOpenQuestion(input.owner),
  );
  const openTitle = questionTitle(beforeRestart.question.request);
  requireChainTitle(openTitle, payload, "restart question");
  if (beforeRestart.status !== "waiting") {
    throw new Error(`run ${openRunId} is ${beforeRestart.status} before restart, expected waiting`);
  }

  await stopServer(input.server.child, input.server.pid);
  const restarted = await startServer(input.home, input.port);
  input.track?.({ child: restarted.child, pid: -1 });
  const runtime = await waitForRuntime(input.home, 60_000, input.server.pid);
  const server: RunningServer = { child: restarted.child, pid: runtime.pid };
  input.track?.(server);
  const owner = await makeClient(input.home, runtime.origin, "owner-after-restart");
  const second = await makeClient(input.home, runtime.origin, "second-after-restart");

  try {
    const board = (await Effect.runPromise(
      second.client["projectBoard.read"]({ projectId: input.projectId as never }),
    )) as {
      posts?: ReadonlyArray<{ sequence: number; text: string }>;
    };
    const echo = (board.posts ?? []).find((post) => post.sequence === input.expected.sequence);
    if (!echo || echo.text !== input.expected.postText) {
      throw new Error(`board post ${input.expected.sequence} did not survive restart`);
    }
    const threads = parseThreadList(
      (await cli(input.home, ["thread", "list", "--project", input.workspace, "--json"])).stdout,
    );
    const prThread = threads.find((thread) => thread.threadId === input.expected.prThreadId);
    if (!prThread || prThread.status !== "completed") {
      throw new Error(
        `PR thread ${input.expected.prThreadId} missing or not completed after restart`,
      );
    }
    const botThread = threads.find((thread) => thread.threadId === input.expected.botThreadId);
    if (!botThread || botThread.status !== "completed") {
      throw new Error(
        `bot thread ${input.expected.botThreadId} missing or not completed after restart`,
      );
    }

    const after = await waitFor("the open question after restart", 60_000, async () =>
      readOpenQuestion(second),
    );
    if (after.status !== "waiting") {
      throw new Error(`run ${openRunId} is ${after.status} after restart, expected waiting`);
    }
    if (after.question.askedAt !== beforeRestart.question.askedAt) {
      throw new Error(
        `open question askedAt changed across restart: ${beforeRestart.question.askedAt} -> ${after.question.askedAt}`,
      );
    }
    const afterTitle = questionTitle(after.question.request);
    if (afterTitle !== openTitle) {
      throw new Error(`open question title changed across restart: ${openTitle} -> ${afterTitle}`);
    }
    const previous = await Effect.runPromise(
      owner.client["workflows.get"]({ runId: input.expected.answeredRunId }),
    );
    if (previous.run.status !== "completed") {
      throw new Error(
        `answered run ${input.expected.answeredRunId} did not survive restart: ${previous.run.status}`,
      );
    }

    await Effect.runPromise(
      second.client["workflows.answer"]({
        runId: openRunId,
        name: "ship",
        choice: "Ship",
        askedAt: after.question.askedAt,
      }),
    );
    const finished = await waitFor(
      "the open question after restart to complete",
      60_000,
      async () => {
        const detail = await Effect.runPromise(owner.client["workflows.get"]({ runId: openRunId }));
        return detail.run.status === "completed" ? detail : undefined;
      },
    );
    if (!chainResultMatches(finished.run.result, payload)) {
      throw new Error(
        `restarted workflow result ${JSON.stringify(finished.run.result)} does not carry ${JSON.stringify(payload)}`,
      );
    }
    const receipt = readAnswerReceipt(input.home, openRunId, "ship", after.question.askedAt);
    if (receipt === undefined) {
      throw new Error(`no answer receipt recorded for restarted run ${openRunId}`);
    }
    if (receipt.session !== second.sessionId) {
      throw new Error(
        `answer receipt for run ${openRunId} names session ${JSON.stringify(receipt.session)}, expected the second session ${second.sessionId}`,
      );
    }
    if (receipt.answered_at.length === 0) {
      throw new Error(`answer receipt for run ${openRunId} has no answered_at`);
    }

    const botShown = await showThread(input.home, input.expected.botThreadId);
    if (botShown.thread.status !== "completed") {
      throw new Error(
        `bot thread ${input.expected.botThreadId} is ${botShown.thread.status} after restart`,
      );
    }
    if ((botShown.thread.runCount ?? 0) < 1) {
      throw new Error(
        `bot thread ${input.expected.botThreadId} lost its run activity across restart`,
      );
    }
    if ((botShown.thread.itemCount ?? 0) <= 0) {
      throw new Error(
        `bot thread ${input.expected.botThreadId} lost its item activity across restart`,
      );
    }
    requireThreadContext(botShown, [input.expected.postText], "Revisor thread after restart");

    return {
      step: {
        name: "restart",
        ok: true,
        ms: Date.now() - startedAt,
        evidence: {
          newPid: server.pid,
          boardSequence: input.expected.sequence,
          boardText: input.expected.postText,
          openRunId,
          openRunQuestionTitle: afterTitle,
          openRunQuestionAskedAt: after.question.askedAt,
          openRunStatusAfterRestart: after.status,
          openRunFinalStatus: finished.run.status,
          answeredBy: { label: second.label, sessionId: second.sessionId },
          receiptSession: receipt.session,
          receiptSessionMatches: true,
          receiptAnsweredAt: receipt.answered_at,
          openRunResult: finished.run.result,
          previousRunFinalStatus: previous.run.status,
          botThreadRunCount: botShown.thread.runCount,
          botThreadItemCount: botShown.thread.itemCount,
          botThreadContextMatched: true,
        },
      },
      server,
      owner,
      second,
      openRunId,
    };
  } catch (error) {
    await owner.close().catch(() => {});
    await second.close().catch(() => {});
    throw error;
  }
};

const options = {
  entry: "apps/server/src/bin.ts",
  home: undefined as string | undefined,
  report: undefined as string | undefined,
  keep: false,
};

const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  const next = () => {
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${arg} requires a value`);
    index += 1;
    return value;
  };
  switch (arg) {
    case "--entry":
      options.entry = next();
      break;
    case "--home":
      options.home = next();
      break;
    case "--report":
      options.report = next();
      break;
    case "--keep":
      options.keep = true;
      break;
    default:
      throw new Error(`unknown argument: ${arg}`);
  }
}

const main = async (): Promise<void> => {
  const startedAt = new Date().toISOString();
  const entryPath = NodePath.resolve(repoRoot, options.entry);
  if (
    !(await NodeFSP.access(entryPath).then(
      () => true,
      () => false,
    ))
  ) {
    throw new Error(`--entry ${options.entry} does not exist at ${entryPath}`);
  }
  const home =
    options.home === undefined
      ? await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "r4code-walkthrough-"))
      : await createExclusiveHome(options.home);
  const port = await freePort();
  const steps: StepResult[] = [];
  let server: RunningServer | undefined;
  let owner: Client | undefined;
  let second: Client | undefined;
  let failure: unknown;

  const record = async (name: string, run: () => Promise<StepResult>): Promise<StepResult> => {
    const began = Date.now();
    try {
      const step = await run();
      steps.push(step);
      return step;
    } catch (error) {
      steps.push({ name, ok: false, ms: Date.now() - began, evidence: { error: String(error) } });
      throw error;
    }
  };

  try {
    const prepared = await prepareHome(home);
    const started = await startServer(home, port);
    server = { child: started.child, pid: -1 };
    const runtime = await waitForRuntime(home, 60_000);
    server = { child: started.child, pid: runtime.pid };
    owner = await makeClient(home, runtime.origin, "owner");
    second = await makeClient(home, runtime.origin, "second");

    const prStep = await record("pr-review", () =>
      stepPrReview({
        home,
        workspace: prepared.workspace,
        projectId: prepared.projectId,
        origin: runtime.origin,
        owner: owner!,
      }),
    );
    const mentionStep = await record("mention", () =>
      stepMention({
        home,
        workspace: prepared.workspace,
        projectId: prepared.projectId,
        owner: owner!,
        second: second!,
        pr: {
          headSha: String(prStep.evidence.headSha),
          reviewThreadId: String(prStep.evidence.threadId),
        },
      }),
    );
    const chain = {
      release: "r1",
      pr: Number(prStep.evidence.prNumber),
      headSha: String(prStep.evidence.headSha),
      reviewThreadId: String(prStep.evidence.threadId),
      botThreadId: String(mentionStep.evidence.botThreadId),
    };
    const decisionStep = await record("decision", () =>
      stepDecision({ home, second: second!, expected: chain }),
    );

    const expected = {
      sequence: Number(mentionStep.evidence.sequence),
      postText: String(mentionStep.evidence.text),
      prThreadId: chain.reviewThreadId,
      botThreadId: chain.botThreadId,
      answeredRunId: String(decisionStep.evidence.runId),
      headSha: chain.headSha,
    };
    const restarted = await record("restart", async () => {
      const outcome = await stepRestart({
        home,
        workspace: prepared.workspace,
        projectId: prepared.projectId,
        port,
        server: server!,
        owner: owner!,
        track: (next) => {
          server = next;
        },
        expected,
      });
      server = outcome.server;
      owner = outcome.owner;
      second = outcome.second;
      return outcome.step;
    });
    void restarted;
  } catch (error) {
    failure = error;
  } finally {
    try {
      await owner?.close();
    } catch {}
    try {
      await second?.close();
    } catch {}
    if (server !== undefined) {
      try {
        await stopServer(server.child, server.pid);
      } catch {}
    }
    if (!options.keep && options.home === undefined) {
      try {
        await NodeFSP.rm(home, { recursive: true, force: true });
      } catch {}
    }
  }

  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    entry: options.entry,
    home,
    sha: await gitHead(),
    steps,
    ok: failure === undefined && steps.length > 0 && steps.every((step) => step.ok),
  };
  const text = JSON.stringify(report, null, 2);
  console.log(text);
  if (options.report !== undefined) await NodeFSP.writeFile(options.report, `${text}\n`);
  if (failure !== undefined) console.error(failure);
  process.exit(report.ok ? 0 : 1);
};

if (import.meta.main) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
