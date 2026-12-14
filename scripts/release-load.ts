// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off globalTimers:off globalFetch:off preferUnsafeConstructor:off - Release tooling drives real server processes, files, timers and HTTP deliveries.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { ORCHESTRATION_PROTOCOL_VERSION, WsRpcGroup } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as Schema from "effect/Schema";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");
const options = {
  entry: "apps/server/src/bin.ts",
};
const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile) as unknown as (
  file: string,
  args: readonly string[],
  options: { cwd: string; maxBuffer: number },
) => Promise<{ stdout: string; stderr: string }>;

async function run(
  command: string,
  args: readonly string[],
  options: { allowExit?: readonly number[] } = {},
): Promise<string> {
  try {
    const { stdout } = await execFileAsync(command, [...args], {
      cwd: repoRoot,
      maxBuffer: 32 * 1024 * 1024,
    });
    return stdout;
  } catch (cause) {
    const error = cause as { code?: unknown; stderr?: unknown };
    const code = typeof error.code === "number" ? error.code : 1;
    const stderr = typeof error.stderr === "string" ? error.stderr : "";
    if (options.allowExit?.includes(code)) return stderr;
    const tail = stderr.trim().slice(-800);
    throw new Error(
      `command failed: ${command} ${args.join(" ")} (exit ${code})${tail ? `\n${tail}` : ""}`,
      { cause: cause },
    );
  }
}
const uuid = (): string => NodeCrypto.randomUUID();
const round = (value: number, places: number): number => {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
};
function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[index]!;
}
function summarize(latencies: readonly number[], errors: readonly { message: string }[]) {
  const sorted = [...latencies].sort((left, right) => left - right);
  const count = sorted.length + errors.length;
  return {
    count,
    errors: errors.length,
    errorRate: count === 0 ? 0 : round(errors.length / count, 4),
    p50Ms: round(quantile(sorted, 0.5), 1),
    p95Ms: round(quantile(sorted, 0.95), 1),
    p99Ms: round(quantile(sorted, 0.99), 1),
    maxMs: round(sorted.at(-1) ?? 0, 1),
  };
}

const flagNames = [
  "origin",
  "home",
  "project",
  "entry",
  "requests",
  "concurrency",
  "report",
  "baseline",
];

interface Flags {
  readonly origin: string;
  readonly home: string;
  readonly project: string;
  readonly entry: string;
  readonly requests: number;
  readonly concurrency: number;
  readonly report: string | undefined;
  readonly baseline: string | undefined;
}

function positiveInteger(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`invalid --${name}: expected a positive integer, got ${raw}`);
  }
  return value;
}

function parseFlags(argv: readonly string[]): Flags {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index]!;
    const value = argv[index + 1];
    if (!flag.startsWith("--")) throw new Error(`unexpected argument: ${flag}`);
    const name = flag.slice(2);
    if (!flagNames.includes(name)) throw new Error(`unknown flag: ${flag}`);
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`missing value for ${flag}`);
    }
    values.set(name, value);
  }
  const required = (name: string): string => {
    const value = values.get(name);
    if (value === undefined) throw new Error(`missing required flag: --${name}`);
    return value;
  };
  return {
    origin: required("origin"),
    home: required("home"),
    project: required("project"),
    entry: values.get("entry") ?? "apps/server/src/bin.ts",
    requests: values.has("requests") ? positiveInteger("requests", values.get("requests")!) : 1000,
    concurrency: values.has("concurrency")
      ? positiveInteger("concurrency", values.get("concurrency")!)
      : 4,
    report: values.get("report"),
    baseline: values.get("baseline"),
  };
}

function expandPath(target: string): string {
  const expanded = target.startsWith("~/")
    ? NodePath.join(NodeOS.homedir(), target.slice(2))
    : target;
  return NodePath.resolve(process.cwd(), expanded);
}

async function makeClient(home: string, origin: string, label: string) {
  const token = (
    await run(process.execPath, [
      options.entry,
      "auth",
      "session",
      "issue",
      "--base-dir",
      home,
      "--token-only",
      "--label",
      label,
    ])
  ).trim();
  const ticket = await Effect.runPromise(
    HttpClient.execute(
      HttpClientRequest.post(`${origin}/api/auth/websocket-ticket`).pipe(
        HttpClientRequest.bearerToken(token),
      ),
    ).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Struct({ ticket: Schema.String }))),
      Effect.map((value) => value.ticket),
      Effect.provide(FetchHttpClient.layer),
    ),
  );
  const scope = Scope.makeUnsafe();
  const layer = RpcClient.layerProtocolSocket().pipe(
    Layer.provide(
      Socket.layerWebSocket(
        `${origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`,
      ),
    ),
    Layer.provide(RpcSerialization.layerJson),
    Layer.provide(NodeWS.layerWebSocketConstructor),
  );
  const context = await Effect.runPromise(
    Layer.buildWithScope(layer, scope).pipe(Effect.provide(NodeServices.layer)),
  );
  const client = await Effect.runPromise(
    RpcClient.make(WsRpcGroup).pipe(
      Effect.provideContext(context),
      Effect.provideService(Scope.Scope, scope),
    ),
  );
  return {
    client,
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

async function measure(
  call: () => Promise<unknown>,
  requests: number,
  concurrency: number,
): Promise<{ latencies: number[]; errors: { message: string }[] }> {
  const latencies: number[] = [];
  const errors: { message: string }[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < requests; index = next++) {
      const started = performance.now();
      try {
        await call();
        latencies.push(performance.now() - started);
      } catch (cause) {
        errors.push({ message: cause instanceof Error ? cause.message : String(cause) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, requests) }, worker));
  return { latencies, errors };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const repeatIndex = argv.indexOf("--repeat");
  const repeat = repeatIndex === -1 ? 3 : positiveInteger("repeat", argv[repeatIndex + 1] ?? "");
  if (repeatIndex !== -1) argv.splice(repeatIndex, 2);
  const flags = parseFlags(argv);
  options.entry = flags.entry;
  const { client, close } = await makeClient(flags.home, flags.origin, "release-load");
  const projectId = flags.project;
  const tasks: readonly {
    readonly name: string;
    readonly call: () => Promise<unknown>;
  }[] = [
    {
      name: "board.read",
      call: () => Effect.runPromise(client["projectBoard.read"]({ projectId: projectId as never })),
    },
    {
      name: "board.post",
      call: () =>
        Effect.runPromise(
          client["projectBoard.post"]({
            projectId: projectId as never,
            clientPostId: uuid(),
            text: "load",
            mentions: [],
          }),
        ),
    },
    {
      name: "board.participants",
      call: () =>
        Effect.runPromise(client["projectBoard.participants"]({ projectId: projectId as never })),
    },
  ];

  const median = (values: readonly number[]): number => {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((left, right) => left - right);
    return sorted[Math.floor((sorted.length - 1) / 2)]!;
  };
  const startedAt = new Date().toISOString();
  const ops: Record<
    string,
    ReturnType<typeof summarize> & { rounds: { p95Ms: number; errorRate: number }[] }
  > = {};
  const allLatencies: number[] = [];
  const allErrors: { message: string }[] = [];
  for (const task of tasks) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await task.call();
      } catch {
        // warmups are best effort
      }
    }
    const roundSummaries: ReturnType<typeof summarize>[] = [];
    const opLatencies: number[] = [];
    const opErrors: { message: string }[] = [];
    for (let roundIndex = 0; roundIndex < repeat; roundIndex += 1) {
      const { latencies, errors } = await measure(
        () => task.call(),
        flags.requests,
        flags.concurrency,
      );
      roundSummaries.push(summarize(latencies, errors));
      opLatencies.push(...latencies);
      opErrors.push(...errors);
    }
    const roundValue = (pick: (summary: ReturnType<typeof summarize>) => number): number =>
      median(roundSummaries.map(pick));
    ops[task.name] = {
      count: opLatencies.length + opErrors.length,
      errors: opErrors.length,
      errorRate: round(
        roundValue((summary) => summary.errorRate),
        4,
      ),
      p50Ms: round(
        roundValue((summary) => summary.p50Ms),
        1,
      ),
      p95Ms: round(
        roundValue((summary) => summary.p95Ms),
        1,
      ),
      p99Ms: round(
        roundValue((summary) => summary.p99Ms),
        1,
      ),
      maxMs: round(
        roundValue((summary) => summary.maxMs),
        1,
      ),
      rounds: roundSummaries.map((summary) => ({
        p95Ms: summary.p95Ms,
        errorRate: summary.errorRate,
      })),
    };
    allLatencies.push(...opLatencies);
    allErrors.push(...opErrors);
  }
  const finishedAt = new Date().toISOString();
  const total = summarize(allLatencies, allErrors);

  const report = {
    origin: flags.origin,
    sha: (await run("git", ["rev-parse", "HEAD"])).trim(),
    startedAt,
    finishedAt,
    requests: flags.requests,
    concurrency: flags.concurrency,
    repeat,
    ops,
    total: {
      count: total.count,
      errors: total.errors,
      errorRate: total.errorRate,
      p95Ms: total.p95Ms,
    },
  };
  const serialized = JSON.stringify(report, null, 2);
  console.log(serialized);
  if (flags.report !== undefined) {
    const target = expandPath(flags.report);
    await NodeFS.promises.mkdir(NodePath.dirname(target), { recursive: true });
    await NodeFS.promises.writeFile(target, `${serialized}\n`, "utf8");
  }

  const failures: string[] = [];
  const baselinePath = flags.baseline;
  if (baselinePath !== undefined) {
    const parsed = JSON.parse(await NodeFS.promises.readFile(expandPath(baselinePath), "utf8")) as {
      ops: Record<string, { p95Ms: number }>;
    };
    for (const [name, current] of Object.entries(report.ops)) {
      const reference = parsed.ops[name];
      if (reference === undefined) continue;
      const increase = current.p95Ms - reference.p95Ms;
      if (increase < 3) continue;
      if (current.p95Ms > reference.p95Ms * 1.2) {
        failures.push(`regression: ${name} p95 ${current.p95Ms} ms vs ${reference.p95Ms} ms`);
      }
    }
    for (const [name, current] of Object.entries(report.ops)) {
      const reference = parsed.ops[name];
      if (reference === undefined) continue;
      console.error(
        `compare: ${name} p95 ${current.p95Ms} ms vs ${reference.p95Ms} ms (${round(current.p95Ms / reference.p95Ms, 2)}x)`,
      );
    }
    for (const [name, current] of Object.entries(report.ops)) {
      if (current.errors > 0) failures.push(`errors: ${name} had ${current.errors} failures`);
    }
  } else if (report.total.errorRate > 0) {
    failures.push(`errors: total error rate ${report.total.errorRate} exceeds 0`);
  }

  await close();
  for (const failure of failures) console.error(failure);
  if (failures.length > 0) {
    console.error(`FAIL: ${failures.length} issue${failures.length === 1 ? "" : "s"}`);
    process.exit(1);
  }
  console.log("OK");
  process.exit(0);
}

if (import.meta.main) {
  await main();
}
