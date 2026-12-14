// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off globalTimers:off globalFetch:off preferUnsafeConstructor:off - Release tooling drives real server processes, files, timers and HTTP deliveries.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeNet from "node:net";
import * as NodeUtil from "node:util";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");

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
      env: options?.env ?? process.env,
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

const prepareHome = async (home: string): Promise<{ workspace: string; projectId: string }> => {
  for (const existing of [
    NodePath.join(home, "userdata/settings.json"),
    NodePath.join(home, "userdata/server-runtime.json"),
  ]) {
    if (
      await NodeFSP.access(existing).then(
        () => true,
        () => false,
      )
    ) {
      throw new Error(
        `refusing to use ${home}: it already has ${NodePath.relative(home, existing)}; the walkthrough only runs on a new home`,
      );
    }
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
    'const { workflow, ask, stop, title } = T3;\n\nexport default workflow(\n  "release-walkthrough",\n  { version: 1, payload: Schema.Struct({ release: Schema.String }) },\n  Effect.fn(function* (payload) {\n    yield* title(`Release ${payload.release}`);\n    const answer = yield* ask("ship", { title: `Ship ${payload.release}?`, choices: ["Ship", "Hold"] });\n    if (Option.isNone(answer) || answer.value.choice !== "Ship") return yield* stop("held back");\n    return { shipped: payload.release };\n  }),\n);\n',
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
      env: { ...process.env, T3CODE_DEV_SEED: "0" },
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
    },
  };
};

const stepMention = async (input: {
  home: string;
  workspace: string;
  projectId: string;
  owner: Client;
  second: Client;
}): Promise<StepResult> => {
  const startedAt = Date.now();
  const text = "@revisor mirá el PR 12";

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
      deliveryStatus: delivery.status,
      botId,
      botThreadId: botThread.threadId,
      botThreadStatus: botThread.status,
      secondClientSequence: echoed.sequence,
    },
  };
};

const stepDecision = async (input: { home: string; second: Client }): Promise<StepResult> => {
  const startedAt = Date.now();

  const started = await cli(input.home, [
    "workflow",
    "start",
    "release-walkthrough",
    "--input",
    '{"release":"r1"}',
    "--key",
    uuid(),
    "--json",
  ]);
  const runId = (JSON.parse(started.stdout) as { run: { runId: string } }).run.runId;

  const question = await waitFor("the workflow question", 60_000, async () => {
    const listed = await cli(input.home, ["workflow", "questions", "--json"]);
    const questions = JSON.parse(listed.stdout) as Array<{
      runId: string;
      name: string;
      request: { title: string };
    }>;
    return questions.find((candidate) => candidate.runId === runId && candidate.name === "ship");
  });

  await cli(input.home, [
    "workflow",
    "signal",
    '{"choice":"Ship"}',
    "--run",
    runId,
    "--wait",
    "ship",
  ]);

  await waitFor("the question to be answered", 120_000, async () => {
    const listed = await cli(input.home, ["workflow", "questions", "--json"]);
    const questions = JSON.parse(listed.stdout) as Array<{ runId: string }>;
    return !questions.some((candidate) => candidate.runId === runId);
  });

  const finished = await waitFor("the workflow run to finish", 120_000, async () => {
    const shown = await cli(input.home, ["workflow", "show", runId, "--json"]);
    const run = (JSON.parse(shown.stdout) as { run: { status: string; result: unknown } }).run;
    return run.status === "completed" ? run : undefined;
  });

  return {
    name: "decision",
    ok: true,
    ms: Date.now() - startedAt,
    evidence: {
      runId,
      questionTitle: question.request.title,
      answeredBy: "second client process",
      finalStatus: finished.status,
      result: finished.result,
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
  readonly track?: (server: RunningServer) => void;
  expected: {
    sequence: number;
    postText: string;
    prThreadId: string;
    botThreadId: string;
    answeredRunId: string;
  };
}): Promise<{
  step: StepResult;
  server: RunningServer;
  owner: Client;
  second: Client;
  openRunId: string;
}> => {
  const startedAt = Date.now();
  const started = await cli(input.home, [
    "workflow",
    "start",
    "release-walkthrough",
    "--input",
    '{"release":"r1-restart"}',
    "--key",
    uuid(),
    "--json",
  ]);
  const openRunId = (JSON.parse(started.stdout) as { run: { runId: string } }).run.runId;
  await waitFor("the open question before restart", 60_000, async () => {
    const listed = await cli(input.home, ["workflow", "questions", "--json"]);
    const questions = JSON.parse(listed.stdout) as Array<{ runId: string; name: string }>;
    return questions.find(
      (candidate) => candidate.runId === openRunId && candidate.name === "ship",
    );
  });
  await stopServer(input.server.child, input.server.pid);
  const restarted = await startServer(input.home, input.port);
  input.track?.({ child: restarted.child, pid: -1 });
  const runtime = await waitForRuntime(input.home, 60_000, input.server.pid);
  const server: RunningServer = { child: restarted.child, pid: runtime.pid };
  input.track?.(server);
  const owner = await makeClient(input.home, runtime.origin, "owner-after-restart");
  const second = await makeClient(input.home, runtime.origin, "second-after-restart");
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
  const questionsAfter = JSON.parse(
    (await cli(input.home, ["workflow", "questions", "--json"])).stdout,
  ) as Array<{ runId: string }>;
  if (!questionsAfter.some((candidate) => candidate.runId === openRunId)) {
    throw new Error(`open question for run ${openRunId} did not survive restart`);
  }
  if (questionsAfter.some((candidate) => candidate.runId === input.expected.answeredRunId)) {
    throw new Error(
      `answered run ${input.expected.answeredRunId} reappeared in questions after restart`,
    );
  }
  const answeredRun = (
    JSON.parse(
      (await cli(input.home, ["workflow", "show", input.expected.answeredRunId, "--json"])).stdout,
    ) as {
      run: { status: string };
    }
  ).run;
  if (answeredRun.status !== "completed") {
    throw new Error(
      `answered run ${input.expected.answeredRunId} did not survive restart: ${answeredRun.status}`,
    );
  }
  await cli(input.home, [
    "workflow",
    "signal",
    '{"choice":"Ship"}',
    "--run",
    openRunId,
    "--wait",
    "ship",
  ]);
  await waitFor("the open question after restart to complete", 60_000, async () => {
    const shown = JSON.parse(
      (await cli(input.home, ["workflow", "show", openRunId, "--json"])).stdout,
    ) as { run: { status: string } };
    return shown.run.status === "completed" ? shown.run : undefined;
  });
  const shown = JSON.parse(
    (await cli(input.home, ["thread", "show", input.expected.botThreadId, "--json"])).stdout,
  ) as {
    thread: { runCount?: number; itemCount?: number; status?: string };
  };
  if ((shown.thread.runCount ?? 0) < 1) {
    throw new Error(
      `bot thread ${input.expected.botThreadId} lost its run activity across restart`,
    );
  }
  if ((shown.thread.itemCount ?? 0) <= 0) {
    throw new Error(
      `bot thread ${input.expected.botThreadId} lost its item activity across restart`,
    );
  }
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
        openRunStatusAfterRestart: "waiting",
        openRunFinalStatus: "completed",
        answeredRunFinalStatus: "completed",
        botThreadRunCount: shown.thread.runCount,
        botThreadItemCount: shown.thread.itemCount,
      },
    },
    server,
    owner,
    second,
    openRunId,
  };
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
  const home =
    options.home ?? (await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "r4code-walkthrough-")));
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
      }),
    );
    const decisionStep = await record("decision", () => stepDecision({ home, second: second! }));

    const expected = {
      sequence: Number(mentionStep.evidence.sequence),
      postText: "@revisor mirá el PR 12",
      prThreadId: String(prStep.evidence.threadId),
      botThreadId: String(mentionStep.evidence.botThreadId),
      answeredRunId: String(decisionStep.evidence.runId),
    };
    const restarted = await record("restart", async () => {
      const outcome = await stepRestart({
        home,
        workspace: prepared.workspace,
        projectId: prepared.projectId,
        port,
        server: server!,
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
