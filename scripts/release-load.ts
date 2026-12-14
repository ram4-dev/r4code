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
  "baseline-origin",
  "baseline-home",
  "baseline-project",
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
  readonly baselineOrigin: string | undefined;
  readonly baselineHome: string | undefined;
  readonly baselineProject: string | undefined;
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
  const baselineOrigin = values.get("baseline-origin");
  const baselineHome = values.get("baseline-home");
  const baselineProject = values.get("baseline-project");
  const paired = [baselineOrigin, baselineHome, baselineProject];
  if (paired.some((value) => value !== undefined) && paired.some((value) => value === undefined)) {
    throw new Error(
      "--baseline-origin, --baseline-home and --baseline-project must be given together",
    );
  }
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
    baselineOrigin,
    baselineHome,
    baselineProject,
  };
}

function expandPath(target: string): string {
  const expanded = target.startsWith("~/")
    ? NodePath.join(NodeOS.homedir(), target.slice(2))
    : target;
  return NodePath.resolve(process.cwd(), expanded);
}

const normalizeOrigin = (value: string): string => value.replace(/\/+$/, "");

async function assertLocalRuntimeOrigin(home: string, origin: string): Promise<void> {
  const runtimeFile = NodePath.join(home, "userdata/server-runtime.json");
  let runtimeOrigin: string | undefined;
  try {
    const parsed = JSON.parse(await NodeFS.promises.readFile(runtimeFile, "utf8")) as {
      origin?: unknown;
    };
    if (typeof parsed.origin === "string" && parsed.origin.length > 0) {
      runtimeOrigin = parsed.origin;
    }
  } catch {
    runtimeOrigin = undefined;
  }
  if (runtimeOrigin === undefined) {
    throw new Error(
      `refusing to issue a session for ${home}: ${runtimeFile} has no running server origin`,
    );
  }
  if (normalizeOrigin(origin) !== normalizeOrigin(runtimeOrigin)) {
    throw new Error(
      `refusing to send a session issued for ${home} to --origin ${origin}: its running server is at ${runtimeOrigin}`,
    );
  }
  const hostname = new URL(origin).hostname;
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostname)) {
    throw new Error(`refusing to send a session to non-local --origin ${origin}`);
  }
}

async function makeClient(home: string, origin: string, label: string) {
  await assertLocalRuntimeOrigin(home, origin);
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

async function measurePair(
  first: () => Promise<unknown>,
  second: () => Promise<unknown>,
  requests: number,
  concurrency: number,
): Promise<{
  first: { latencies: number[]; errors: { message: string }[] };
  second: { latencies: number[]; errors: { message: string }[] };
}> {
  const firstSamples = { latencies: [] as number[], errors: [] as { message: string }[] };
  const secondSamples = { latencies: [] as number[], errors: [] as { message: string }[] };
  let next = 0;
  const timed = async (
    call: () => Promise<unknown>,
    target: { latencies: number[]; errors: { message: string }[] },
  ) => {
    const started = performance.now();
    try {
      await call();
      target.latencies.push(performance.now() - started);
    } catch (cause) {
      target.errors.push({ message: cause instanceof Error ? cause.message : String(cause) });
    }
  };
  const worker = async (): Promise<void> => {
    for (let index = next++; index < requests; index = next++) {
      if (index % 2 === 0) {
        await timed(first, firstSamples);
        await timed(second, secondSamples);
      } else {
        await timed(second, secondSamples);
        await timed(first, firstSamples);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, requests) }, worker));
  return { first: firstSamples, second: secondSamples };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const repeatIndex = argv.indexOf("--repeat");
  const repeat = repeatIndex === -1 ? 3 : positiveInteger("repeat", argv[repeatIndex + 1] ?? "");
  if (repeatIndex !== -1) argv.splice(repeatIndex, 2);
  const flags = parseFlags(argv);
  options.entry = flags.entry;
  const candidate = await makeClient(flags.home, flags.origin, "release-load");
  const paired =
    flags.baselineOrigin !== undefined &&
    flags.baselineHome !== undefined &&
    flags.baselineProject !== undefined;
  const baselineClient =
    paired && flags.baselineHome !== undefined && flags.baselineOrigin !== undefined
      ? await makeClient(flags.baselineHome, flags.baselineOrigin, "release-load-baseline")
      : undefined;
  const closeAll = async () => {
    await baselineClient?.close().catch(() => {});
    await candidate.close().catch(() => {});
  };

  type LoadClient = Awaited<ReturnType<typeof makeClient>>;
  const tasksFor = (client: LoadClient, projectId: string) => [
    {
      name: "board.read",
      call: () =>
        Effect.runPromise(client.client["projectBoard.read"]({ projectId: projectId as never })),
    },
    {
      name: "board.post",
      call: () =>
        Effect.runPromise(
          client.client["projectBoard.post"]({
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
        Effect.runPromise(
          client.client["projectBoard.participants"]({ projectId: projectId as never }),
        ),
    },
  ];
  const candidateTasks = tasksFor(candidate, flags.project);
  const baselineTasks =
    baselineClient === undefined || flags.baselineProject === undefined
      ? undefined
      : tasksFor(baselineClient, flags.baselineProject);
  const names = candidateTasks.map((task) => task.name);

  const median = (values: readonly number[]): number => {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((left, right) => left - right);
    return sorted[Math.floor((sorted.length - 1) / 2)]!;
  };
  const startedAt = new Date().toISOString();

  type Sample = { latencies: number[]; errors: { message: string }[] };
  type Round = { candidate: Record<string, Sample>; baseline: Record<string, Sample> };
  for (const task of [...candidateTasks, ...(baselineTasks ?? [])]) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await task.call();
      } catch {
        // warmups are best effort
      }
    }
  }

  const rounds: Round[] = [];
  const measuredRounds = paired ? repeat + 1 : repeat;
  for (let roundIndex = 0; roundIndex < measuredRounds; roundIndex += 1) {
    const samples: Round = { candidate: {}, baseline: {} };
    for (let taskIndex = 0; taskIndex < names.length; taskIndex += 1) {
      const name = names[taskIndex]!;
      const candidateTask = candidateTasks[taskIndex]!;
      const baselineTask = baselineTasks?.[taskIndex];
      if (baselineTask === undefined) {
        samples.candidate[name] = await measure(
          () => candidateTask.call(),
          flags.requests,
          flags.concurrency,
        );
        continue;
      }
      const pairedSamples = await measurePair(
        () => baselineTask.call(),
        () => candidateTask.call(),
        flags.requests,
        flags.concurrency,
      );
      samples.baseline[name] = pairedSamples.first;
      samples.candidate[name] = pairedSamples.second;
    }
    if (!paired || roundIndex > 0) rounds.push(samples);
  }

  const summarizeSide = (side: "candidate" | "baseline") => {
    const ops: Record<
      string,
      ReturnType<typeof summarize> & { rounds: { p95Ms: number; errorRate: number }[] }
    > = {};
    const allLatencies: number[] = [];
    const allErrors: { message: string }[] = [];
    for (const name of names) {
      const samples = rounds.map((entry) => entry[side][name]!);
      const roundSummaries = samples.map((sample) => summarize(sample.latencies, sample.errors));
      const opLatencies = samples.flatMap((sample) => sample.latencies);
      const opErrors = samples.flatMap((sample) => sample.errors);
      const roundValue = (pick: (summary: ReturnType<typeof summarize>) => number): number =>
        median(roundSummaries.map(pick));
      ops[name] = {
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
    const totalSummary = summarize(allLatencies, allErrors);
    return {
      ops,
      total: {
        count: totalSummary.count,
        errors: totalSummary.errors,
        errorRate: totalSummary.errorRate,
        p95Ms: totalSummary.p95Ms,
      },
    };
  };
  const candidateSummary = summarizeSide("candidate");
  const baselineSummary = baselineTasks === undefined ? undefined : summarizeSide("baseline");
  const pairedRoundP95 = (side: "candidate" | "baseline") =>
    rounds.map((entry) => {
      const pool = names
        .flatMap((name) => entry[side][name]!.latencies)
        .sort((left, right) => left - right);
      return round(quantile(pool, 0.95), 1);
    });
  const finishedAt = new Date().toISOString();

  const report = {
    origin: flags.origin,
    entry: options.entry,
    sha: (await run("git", ["rev-parse", "HEAD"])).trim(),
    startedAt,
    finishedAt,
    requests: flags.requests,
    concurrency: flags.concurrency,
    repeat,
    ops: candidateSummary.ops,
    total: {
      ...candidateSummary.total,
      rounds: pairedRoundP95("candidate"),
    },
    ...(baselineSummary === undefined
      ? {}
      : {
          pairedBaseline: {
            origin: flags.baselineOrigin,
            home: flags.baselineHome,
            project: flags.baselineProject,
            ops: baselineSummary.ops,
            total: {
              ...baselineSummary.total,
              rounds: pairedRoundP95("baseline"),
            },
          },
        }),
  };
  const serialized = JSON.stringify(report, null, 2);
  console.log(serialized);
  if (flags.report !== undefined) {
    const target = expandPath(flags.report);
    await NodeFS.promises.mkdir(NodePath.dirname(target), { recursive: true });
    await NodeFS.promises.writeFile(target, `${serialized}\n`, "utf8");
  }

  const failures: string[] = [];
  const notes: string[] = [];
  if (
    candidateSummary.total.errorRate > 0 ||
    Object.values(candidateSummary.ops).some((op) => op.errors > 0)
  ) {
    failures.push(`errors: candidate had ${candidateSummary.total.errors} failures`);
  }
  const regressed = (current: number, reference: number): boolean =>
    current - reference >= 3 && current > reference * 1.2;
  if (paired && baselineSummary !== undefined) {
    for (const name of names) {
      const baselineErrors = baselineSummary.ops[name]?.errors ?? 0;
      if (baselineErrors > 0) {
        failures.push(`errors: baseline ${name} had ${baselineErrors} failures`);
      }
    }
    const roundP95s = (side: "candidate" | "baseline", name: string) =>
      rounds.map(
        (entry) => summarize(entry[side][name]!.latencies, entry[side][name]!.errors).p95Ms,
      );
    const candidateTotalP95 = candidateSummary.total.p95Ms;
    const baselineTotalP95 = baselineSummary.total.p95Ms;
    const candidateTotalRounds = pairedRoundP95("candidate");
    const baselineTotalRounds = pairedRoundP95("baseline");
    console.error(
      `paired total p95 candidate ${candidateTotalP95} ms vs baseline ${baselineTotalP95} ms (${round(candidateTotalP95 / baselineTotalP95, 2)}x pooled over ${repeat} rounds paired request by request; per-round candidate ${candidateTotalRounds.join("/")} vs baseline ${baselineTotalRounds.join("/")})`,
    );
    if (regressed(candidateTotalP95, baselineTotalP95)) {
      failures.push(
        `regression: paired total p95 ${candidateTotalP95} ms vs ${baselineTotalP95} ms pooled over ${repeat} rounds paired request by request`,
      );
    }
    for (const name of names) {
      const candidateOp = candidateSummary.ops[name]!;
      const baselineOp = baselineSummary.ops[name]!;
      const candidateRounds = roundP95s("candidate", name);
      const baselineRounds = roundP95s("baseline", name);
      console.error(
        `paired ${name} p95 candidate ${candidateOp.p95Ms} ms vs baseline ${baselineOp.p95Ms} ms (${round(candidateOp.p95Ms / baselineOp.p95Ms, 2)}x pooled; per-round candidate ${candidateRounds.map((value) => round(value, 1)).join("/")} vs baseline ${baselineRounds.map((value) => round(value, 1)).join("/")})`,
      );
      if (regressed(candidateOp.p95Ms, baselineOp.p95Ms)) {
        notes.push(
          `paired ${name} p95 ${candidateOp.p95Ms} ms vs ${baselineOp.p95Ms} ms exceeds the per-operation threshold; the gate is the paired total p95`,
        );
      }
    }
  }
  const baselinePath = flags.baseline;
  if (baselinePath !== undefined) {
    const parsed = JSON.parse(await NodeFS.promises.readFile(expandPath(baselinePath), "utf8")) as {
      requests?: number;
      concurrency?: number;
      repeat?: number;
      total?: { p95Ms?: number };
      ops: Record<string, { p95Ms: number; rounds?: { p95Ms: number }[] }>;
    };
    if (
      parsed.requests !== flags.requests ||
      parsed.concurrency !== flags.concurrency ||
      parsed.repeat !== repeat
    ) {
      failures.push(
        `baseline parameters differ: baseline requests=${String(parsed.requests)} concurrency=${String(parsed.concurrency)} repeat=${String(parsed.repeat)}, current requests=${flags.requests} concurrency=${flags.concurrency} repeat=${repeat}`,
      );
    }
    const baselineTotal = parsed.total?.p95Ms;
    if (typeof baselineTotal !== "number") {
      failures.push("baseline has no total.p95Ms");
    } else {
      console.error(
        `saved baseline: total p95 ${report.total.p95Ms} ms vs ${baselineTotal} ms (${round(report.total.p95Ms / baselineTotal, 2)}x, sequential comparison, advisory only)`,
      );
      if (regressed(report.total.p95Ms, baselineTotal)) {
        notes.push(
          `saved baseline sequentially shows total p95 ${report.total.p95Ms} ms vs ${baselineTotal} ms; use --baseline-origin/--baseline-home/--baseline-project for the paired check`,
        );
      }
    }
    for (const [name, current] of Object.entries(report.ops)) {
      const reference = parsed.ops[name];
      if (reference === undefined) {
        failures.push(`baseline has no measurement for ${name}`);
        continue;
      }
      console.error(
        `saved baseline: ${name} p95 ${current.p95Ms} ms vs ${reference.p95Ms} ms (${round(current.p95Ms / reference.p95Ms, 2)}x, sequential comparison, advisory only)`,
      );
      if (regressed(current.p95Ms, reference.p95Ms)) {
        notes.push(
          `saved baseline sequentially shows ${name} p95 ${current.p95Ms} ms vs ${reference.p95Ms} ms; use --baseline-origin/--baseline-home/--baseline-project for the paired check`,
        );
      }
    }
  }

  await closeAll();
  for (const note of notes) console.error(`note: ${note}`);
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
