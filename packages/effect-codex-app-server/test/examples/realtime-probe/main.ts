// @effect-diagnostics nodeBuiltinImport:off - node:http feeds NodeHttpServer.make and node:os has the OS release.
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { chromium } from "playwright-core";

import * as CodexClient from "../../../src/client.ts";
import { startMock } from "./mock.ts";
import {
  countAudioSections,
  PageEvent,
  type ProbeAttempt,
  type ProbeRun,
  RealtimeProbeReport,
  sanitizeMessage,
  THRESHOLDS,
  toReport,
  type Verdict,
} from "./report.ts";

const USAGE =
  "uso: vp run probe:realtime (--codex-home <dir> | --mock ok|denied) --out <archivo> [--codex-bin <ruta>] [--expect-version <v>]";
const SIGNAL_TIMEOUT = "20 seconds";
const PAGE_OFFER_TIMEOUT = "60 seconds";
const TEXT_TURN_TIMEOUT = "2 minutes";
const CALL_CEILING = "30 minutes";
const TEXT_TURN_PROMPT = "Respondé solo: OK";
const TOOL_ITEM_TYPES: ReadonlySet<string> = new Set([
  "commandExecution",
  "mcpToolCall",
  "dynamicToolCall",
  "fileChange",
  "webSearch",
  "collabAgentToolCall",
]);
const THRESHOLDS_JSON = JSON.stringify(THRESHOLDS);
const REPO_ROOT = "../../../../..";

export class ProbeUsageError extends Schema.TaggedError<ProbeUsageError>()("ProbeUsageError", {
  message: Schema.String,
}) {}

export class ProbeVersionMismatch extends Schema.TaggedError<ProbeVersionMismatch>()(
  "ProbeVersionMismatch",
  { expected: Schema.String, found: Schema.String },
) {
  override get message(): string {
    return `se esperaba codex ${this.expected} y se encontró ${this.found}`;
  }
}

export class ProbePageError extends Schema.TaggedError<ProbePageError>()("ProbePageError", {
  message: Schema.String,
}) {}

export interface ProbeOptions {
  readonly codexHome: Option.Option<string>;
  readonly mock: Option.Option<"ok" | "denied">;
  readonly out: string;
  readonly codexBin: string;
  readonly expectVersion: string;
}

type Target =
  | { readonly mode: "mock"; readonly scenario: "ok" | "denied" }
  | { readonly mode: "live"; readonly codexHome: string };

const resolveTarget = Effect.fn("RealtimeProbe.resolveTarget")(function* (options: ProbeOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* Config.String("HOME");
  const usage = (message: string) =>
    Console.error(USAGE).pipe(Effect.andThen(Effect.fail(new ProbeUsageError({ message }))));

  const target: Target | null = Option.isSome(options.mock)
    ? Option.isSome(options.codexHome)
      ? null
      : { mode: "mock", scenario: options.mock.value }
    : Option.isSome(options.codexHome)
      ? { mode: "live", codexHome: path.resolve(options.codexHome.value) }
      : null;
  if (target === null) {
    return yield* usage("indicá exactamente uno de --codex-home o --mock");
  }
  if (target.mode === "live" && target.codexHome === path.resolve(home, ".codex")) {
    return yield* new ProbeUsageError({
      message: "--codex-home no puede ser ~/.codex; usá un CODEX_HOME dedicado al ensayo",
    });
  }
  const out = path.resolve(options.out);
  const fromRepo = path.relative(path.resolve(import.meta.dirname, REPO_ROOT), out);
  if (!fromRepo.startsWith("..") && !path.isAbsolute(fromRepo)) {
    return yield* new ProbeUsageError({ message: "--out tiene que quedar fuera del repo" });
  }
  const outInfo = yield* fs.stat(out).pipe(Effect.option);
  if (Option.isSome(outInfo) && outInfo.value.type === "Directory") {
    return yield* new ProbeUsageError({
      message: `--out tiene que ser un archivo, no una carpeta: ${out}`,
    });
  }
  const outDir = path.dirname(out);
  if (Result.isFailure(yield* fs.access(outDir, { writable: true }).pipe(Effect.result))) {
    return yield* new ProbeUsageError({
      message: `la carpeta de --out no existe o no se puede escribir: ${outDir}`,
    });
  }
  return { target, out };
});

const InitializeVersion = /\d+\.\d+\.\d+/;

const AccountRead = Schema.Struct({
  account: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        type: Schema.Literals(["chatgpt", "apiKey"]),
        planType: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});
const ThreadStarted = Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) });
const RealtimeStartParams = Schema.Struct({
  threadId: Schema.String,
  outputModality: Schema.Literal("audio"),
  transport: Schema.optionalKey(
    Schema.Struct({ type: Schema.Literal("webrtc"), sdp: Schema.String }),
  ),
});
const RealtimeStarted = Schema.Struct({ version: Schema.Literals(["v1", "v2", "v3"]) });
const RealtimeSdp = Schema.Struct({ sdp: Schema.String });
const RealtimeError = Schema.Struct({ message: Schema.String });
const RealtimeClosed = Schema.Struct({ reason: Schema.optional(Schema.NullOr(Schema.String)) });
const RealtimeSessionClosed = Schema.Struct({
  item: Schema.Struct({
    type: Schema.Literal("realtimeSessionClosed"),
    outcome: Schema.Literals(["ended", "failed"]),
  }),
});
const ItemStarted = Schema.Struct({ item: Schema.Struct({ type: Schema.String }) });
const TurnStarted = Schema.Struct({ turn: Schema.Struct({ id: Schema.String }) });
const TurnCompleted = Schema.Struct({
  turn: Schema.Struct({ id: Schema.String, status: Schema.String }),
});
const ThreadRead = Schema.Struct({
  thread: Schema.Struct({
    turns: Schema.optional(
      Schema.Array(Schema.Struct({ items: Schema.Array(Schema.Struct({ type: Schema.String })) })),
    ),
  }),
});
const OfferBody = Schema.Struct({ sdp: Schema.String });
const encodeRealtimeStartParams = Schema.encodeEffect(RealtimeStartParams);
const encodeReport = Schema.encodeEffect(Schema.fromJsonString(RealtimeProbeReport));
const EventsBody = Schema.Struct({ events: Schema.Array(PageEvent) });

/** Per-attempt rendezvous between the notification fiber and the attempt that waits on it. */
interface RealtimeSignals {
  readonly started: Deferred.Deferred<void>;
  readonly sdp: Deferred.Deferred<string>;
  readonly closed: Deferred.Deferred<string | null>;
  readonly failed: Deferred.Deferred<void>;
  readonly startedInfo: Ref.Ref<{
    readonly version: "v1" | "v2" | "v3";
    readonly at: number;
  } | null>;
  readonly sdpAt: Ref.Ref<number | null>;
  readonly error: Ref.Ref<string | null>;
  readonly sessionOutcome: Ref.Ref<"ended" | "failed" | null>;
}

const makeSignals = Effect.gen(function* () {
  return {
    started: yield* Deferred.make<void>(),
    sdp: yield* Deferred.make<string>(),
    closed: yield* Deferred.make<string | null>(),
    failed: yield* Deferred.make<void>(),
    startedInfo: yield* Ref.make<{
      readonly version: "v1" | "v2" | "v3";
      readonly at: number;
    } | null>(null),
    sdpAt: yield* Ref.make<number | null>(null),
    error: yield* Ref.make<string | null>(null),
    sessionOutcome: yield* Ref.make<"ended" | "failed" | null>(null),
  } satisfies RealtimeSignals;
});

const decodeOption = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, input: unknown) =>
  Schema.decodeUnknownOption(schema)(input);

const whenDecoded = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  input: unknown,
  f: (value: S["Type"]) => Effect.Effect<unknown>,
) => Option.match(decodeOption(schema, input), { onNone: () => Effect.void, onSome: f });

interface AttemptResult {
  readonly signals: RealtimeSignals;
  readonly answer: string | null;
  readonly attempt: ProbeAttempt;
}

export const runProbe = Effect.fn("RealtimeProbe.run")(function* (options: ProbeOptions) {
  const { target, out } = yield* resolveTarget(options);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const startedAt = DateTime.formatIso(yield* DateTime.now);

  const workspaceDir = yield* fs.makeTempDirectoryScoped({ prefix: "r4code-realtime-workspace-" });
  yield* fs.writeFileString(
    path.join(workspaceDir, "README.txt"),
    "Carpeta de prueba del probe realtime.\n",
  );
  yield* fs.writeFileString(path.join(workspaceDir, "notas.txt"), "Dos archivos de muestra.\n");

  const codexHome =
    target.mode === "mock"
      ? yield* fs.makeTempDirectoryScoped({ prefix: "r4code-realtime-codex-home-" })
      : target.codexHome;
  if (target.mode === "mock") {
    yield* Console.log(`CODEX_HOME temporal: ${codexHome}`);
  }
  const mockArgs =
    target.mode === "mock"
      ? yield* startMock(target.scenario).pipe(
          Effect.map((port) => [
            "-c",
            `experimental_realtime_webrtc_call_base_url="http://127.0.0.1:${port}/v1"`,
            "-c",
            `experimental_realtime_ws_base_url="ws://127.0.0.1:${port}/v1"`,
          ]),
        )
      : [];

  const handle = yield* spawner.spawn(
    ChildProcess.make(
      options.codexBin,
      ["app-server", "-c", "thread_unload_delay_secs=0", ...mockArgs],
      {
        cwd: workspaceDir,
        shell: false,
        // Replaces the inherited environment, so OPENAI_API_KEY never reaches the app-server.
        env: {
          PATH: yield* Config.String("PATH"),
          HOME: yield* Config.String("HOME"),
          CODEX_HOME: codexHome,
        },
      },
    ),
  );

  return yield* Effect.gen(function* () {
    const client = yield* CodexClient.CodexAppServerClient;
    const initialized = yield* client.request("initialize", {
      clientInfo: {
        name: "r4code-realtime-probe",
        title: "R4Code Realtime Probe",
        version: "0.0.0",
      },
      capabilities: { experimentalApi: true, optOutNotificationMethods: null },
    });
    const codexVersion =
      InitializeVersion.exec(initialized.userAgent)?.[0] ?? initialized.userAgent;
    if (!initialized.userAgent.includes(options.expectVersion)) {
      return yield* new ProbeVersionMismatch({
        expected: options.expectVersion,
        found: codexVersion,
      });
    }
    yield* client.notify("initialized", undefined);

    const accountRead = yield* client.raw
      .request("account/read", {})
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(AccountRead)));
    const runRef = yield* Ref.make<ProbeRun>({
      mode: target.mode,
      mockScenario: target.mode === "mock" ? target.scenario : null,
      startedAt,
      environment: {
        codexVersion,
        userAgent: initialized.userAgent,
        os: `${NodeOS.type()} ${NodeOS.release()} ${NodeOS.machine()}`,
      },
      account: {
        authMode: accountRead.account?.type ?? "none",
        planType: accountRead.account?.planType ?? null,
      },
      attempts: [],
      pageEvents: [],
      continuity: {
        textTurnBefore: "not-run",
        toolTurnDuringCall: "not-run",
        toolItemTypes: [],
        approvalRequestsDeclined: 0,
        textTurnAfterHangup: "not-run",
        threadItemTypes: [],
        transcriptItemsInThread: null,
      },
    });
    const recordAttempt = (attempt: ProbeAttempt) =>
      Ref.update(runRef, (run) => ({ ...run, attempts: [...run.attempts, attempt] }));
    const updateWebrtc = (patch: Partial<ProbeAttempt>) =>
      Ref.update(runRef, (run) => ({
        ...run,
        attempts: run.attempts.map((attempt) =>
          attempt.transport === "webrtc" ? { ...attempt, ...patch } : attempt,
        ),
      }));
    const updateContinuity = (
      patch: (continuity: ProbeRun["continuity"]) => Partial<ProbeRun["continuity"]>,
    ) =>
      Ref.update(runRef, (run) => ({
        ...run,
        continuity: { ...run.continuity, ...patch(run.continuity) },
      }));

    const decline = <A>(response: A) =>
      updateContinuity((continuity) => ({
        approvalRequestsDeclined: continuity.approvalRequestsDeclined + 1,
      })).pipe(Effect.as(response));
    yield* client.handleServerRequest("item/commandExecution/requestApproval", () =>
      decline({ decision: "decline" as const }),
    );
    yield* client.handleServerRequest("item/fileChange/requestApproval", () =>
      decline({ decision: "decline" as const }),
    );
    yield* client.handleServerRequest("item/permissions/requestApproval", () =>
      decline({ permissions: {}, scope: "turn" as const }),
    );
    yield* client.handleServerRequest("execCommandApproval", () =>
      decline({ decision: { denied: { rejection: "El probe rechaza las aprobaciones." } } }),
    );
    yield* client.handleServerRequest("applyPatchApproval", () =>
      decline({ decision: { denied: { rejection: "El probe rechaza las aprobaciones." } } }),
    );

    const callActive = yield* Ref.make(false);
    const turnsCompleted = yield* Queue.unbounded<{
      readonly id: string;
      readonly status: string;
    }>();

    const currentSignals = yield* Ref.make(yield* makeSignals);
    // Read raw frames: the generated decoders are pinned to 0.159 and may drop 0.174 payloads.
    yield* client.raw.notifications.pipe(
      Stream.runForEach(({ method, params }) =>
        Effect.gen(function* () {
          const signals = yield* Ref.get(currentSignals);
          const now = yield* Clock.currentTimeMillis;
          switch (method) {
            case "thread/realtime/started":
              yield* Ref.set(
                signals.startedInfo,
                Option.match(decodeOption(RealtimeStarted, params), {
                  onNone: () => null,
                  onSome: ({ version }) => ({ version, at: now }),
                }),
              );
              yield* Deferred.succeed(signals.started, undefined);
              return;
            case "thread/realtime/sdp":
              yield* whenDecoded(RealtimeSdp, params, ({ sdp }) =>
                Ref.set(signals.sdpAt, now).pipe(
                  Effect.andThen(Deferred.succeed(signals.sdp, sdp)),
                ),
              );
              return;
            case "thread/realtime/error":
              yield* whenDecoded(RealtimeError, params, ({ message }) =>
                Ref.set(signals.error, message),
              );
              yield* Deferred.succeed(signals.failed, undefined);
              return;
            case "thread/realtime/closed":
              yield* Deferred.succeed(
                signals.closed,
                Option.match(decodeOption(RealtimeClosed, params), {
                  onNone: () => null,
                  onSome: ({ reason }) => reason ?? null,
                }),
              );
              return;
            case "item/started":
              if (target.mode === "live" && (yield* Ref.get(callActive))) {
                yield* whenDecoded(ItemStarted, params, ({ item }) =>
                  TOOL_ITEM_TYPES.has(item.type)
                    ? updateContinuity((continuity) => ({
                        toolTurnDuringCall: "observed",
                        toolItemTypes: continuity.toolItemTypes.includes(item.type)
                          ? continuity.toolItemTypes
                          : [...continuity.toolItemTypes, item.type],
                      }))
                    : Effect.void,
                );
              }
              return;
            case "turn/completed":
              yield* whenDecoded(TurnCompleted, params, ({ turn }) =>
                Queue.offer(turnsCompleted, turn),
              );
              return;
            default:
              if (method.startsWith("thread/realtime/")) {
                yield* whenDecoded(RealtimeSessionClosed, params, ({ item }) =>
                  Ref.set(signals.sessionOutcome, item.outcome),
                );
              }
          }
        }),
      ),
      Effect.forkScoped,
    );

    const threadId = yield* client.raw
      .request("thread/start", { cwd: workspaceDir, sandbox: "read-only", approvalPolicy: "never" })
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(ThreadStarted)),
        Effect.map(({ thread }) => thread.id),
      );

    const runTextTurn = Effect.gen(function* () {
      const { turn } = yield* client.raw
        .request("turn/start", {
          threadId,
          input: [{ type: "text", text: TEXT_TURN_PROMPT, text_elements: [] }],
        })
        .pipe(Effect.flatMap(Schema.decodeUnknownEffect(TurnStarted)));
      while (true) {
        const completed = yield* Queue.take(turnsCompleted);
        if (completed.id === turn.id) {
          return completed.status === "completed" ? "pass" : "fail";
        }
      }
    }).pipe(
      Effect.timeoutOption(TEXT_TURN_TIMEOUT),
      Effect.map(Option.getOrElse((): Verdict => "fail")),
      Effect.orElseSucceed((): Verdict => "fail"),
    );

    if (target.mode === "live") {
      const textTurnBefore = yield* runTextTurn;
      yield* updateContinuity(() => ({ textTurnBefore }));
    }

    /** Starts a realtime attempt and waits for `waitFor` or `closed`; `start` replies `{}` even on failure. */
    const startRealtime = Effect.fn("RealtimeProbe.startRealtime")(function* (
      sdp: string | null,
    ): Effect.fn.Return<AttemptResult, Schema.SchemaError> {
      const signals = yield* makeSignals;
      yield* Ref.set(currentSignals, signals);
      const startedAtMs = yield* Clock.currentTimeMillis;
      const base: Omit<ProbeAttempt, "outcome"> = {
        transport: sdp === null ? "websocket" : "webrtc",
        offerAudioSections: sdp === null ? null : countAudioSections(sdp),
        negotiatedVersion: null,
        message: null,
        startToStartedMs: null,
        startToSdpMs: null,
        closedReason: null,
        sessionOutcome: null,
      };
      const params = yield* encodeRealtimeStartParams({
        threadId,
        outputModality: "audio",
        ...(sdp === null ? {} : { transport: { type: "webrtc" as const, sdp } }),
      });
      const started = yield* client.raw
        .request("thread/realtime/start", params)
        .pipe(Effect.result);
      if (Result.isFailure(started)) {
        return {
          signals,
          answer: null,
          attempt: { ...base, outcome: "rpc-error", message: started.failure.message },
        };
      }

      const waitFor: Effect.Effect<string | null> =
        sdp === null
          ? Deferred.await(signals.started).pipe(Effect.as(null))
          : Deferred.await(signals.sdp);
      const first = yield* Effect.raceAll([
        waitFor.pipe(Effect.map((answer) => ({ kind: "started" as const, answer }))),
        Deferred.await(signals.closed).pipe(
          Effect.map((reason) => ({ kind: "closed" as const, reason })),
        ),
        // A failed start reports `error` and only sends `closed` once `stop` is requested.
        Deferred.await(signals.failed).pipe(Effect.as({ kind: "closed" as const, reason: null })),
      ]).pipe(Effect.timeoutOption(SIGNAL_TIMEOUT));
      const startedInfo = yield* Ref.get(signals.startedInfo);
      const sdpAt = yield* Ref.get(signals.sdpAt);
      const timing = {
        negotiatedVersion: startedInfo?.version ?? null,
        startToStartedMs: startedInfo === null ? null : startedInfo.at - startedAtMs,
        startToSdpMs: sdpAt === null ? null : sdpAt - startedAtMs,
        message: yield* Ref.get(signals.error),
        sessionOutcome: yield* Ref.get(signals.sessionOutcome),
      };
      if (Option.isNone(first)) {
        return { signals, answer: null, attempt: { ...base, ...timing, outcome: "timeout" } };
      }
      if (first.value.kind === "closed") {
        return {
          signals,
          answer: null,
          attempt: {
            ...base,
            ...timing,
            outcome: "realtime-error",
            closedReason: first.value.reason,
          },
        };
      }
      return {
        signals,
        answer: first.value.answer,
        attempt: { ...base, ...timing, outcome: "started" },
      };
    });

    /** Stops the session and records how it closed. */
    const stopRealtime = Effect.fn("RealtimeProbe.stopRealtime")(function* (
      signals: RealtimeSignals,
    ) {
      yield* client.raw.request("thread/realtime/stop", { threadId }).pipe(Effect.ignore);
      const reason = yield* Deferred.await(signals.closed).pipe(
        Effect.timeoutOption(SIGNAL_TIMEOUT),
      );
      return {
        closedReason: Option.getOrNull(reason),
        sessionOutcome: yield* Ref.get(signals.sessionOutcome),
      };
    });

    const websocket = yield* startRealtime(null);
    if (websocket.attempt.outcome === "started") {
      yield* recordAttempt({ ...websocket.attempt, ...(yield* stopRealtime(websocket.signals)) });
    } else {
      yield* recordAttempt(websocket.attempt);
    }

    const offerTaken = yield* Ref.make(false);
    const offerHandled = yield* Deferred.make<void>();
    const hangupRequested = yield* Deferred.make<void>();
    const reportWritten = yield* Deferred.make<void>();
    const webrtcSignals = yield* Ref.make<RealtimeSignals | null>(null);

    const handleOffer = Effect.gen(function* () {
      const body = yield* HttpServerRequest.schemaBodyJson(OfferBody).pipe(Effect.option);
      if (Option.isNone(body)) {
        return HttpServerResponse.jsonUnsafe({ error: "oferta inválida" }, { status: 400 });
      }
      if (yield* Ref.getAndSet(offerTaken, true)) {
        return HttpServerResponse.jsonUnsafe({ error: "ya hay una llamada" }, { status: 409 });
      }
      return yield* Effect.gen(function* () {
        const result = yield* startRealtime(body.value.sdp);
        yield* recordAttempt(result.attempt);
        if (result.answer !== null) {
          yield* Ref.set(webrtcSignals, result.signals);
          yield* Ref.set(callActive, true);
          if (target.mode === "live") {
            yield* updateContinuity(() => ({ toolTurnDuringCall: "not-observed" }));
          }
        }
        if (result.answer === null) {
          return HttpServerResponse.jsonUnsafe(
            { error: sanitizeMessage(result.attempt.message ?? result.attempt.outcome) },
            { status: 502 },
          );
        }
        return HttpServerResponse.jsonUnsafe({ sdp: result.answer });
      }).pipe(Effect.ensuring(Deferred.succeed(offerHandled, undefined)));
    });

    const handleEvents = HttpServerRequest.schemaBodyJson(EventsBody).pipe(
      Effect.flatMap(({ events }) =>
        Ref.update(runRef, (run) => ({ ...run, pageEvents: [...run.pageEvents, ...events] })),
      ),
      Effect.as(HttpServerResponse.empty({ status: 204 })),
      Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 400 })),
    );

    const handleHangup = Deferred.succeed(hangupRequested, undefined).pipe(
      Effect.andThen(Deferred.await(reportWritten)),
      Effect.as(HttpServerResponse.jsonUnsafe({ done: true })),
    );

    const pageHtml = (yield* fs.readFileString(
      path.join(import.meta.dirname, "page.html"),
    )).replace("__THRESHOLDS__", THRESHOLDS_JSON);
    const server = yield* NodeHttpServer.make(() => NodeHttp.createServer(), {
      host: "127.0.0.1",
      port: 0,
    });
    if (server.address._tag === "UnixPathAddress") {
      return yield* Effect.die("the probe page must listen on TCP");
    }
    const pageHost = `127.0.0.1:${server.address.port}`;
    const pageUrl = `http://${pageHost}/`;
    const router = yield* HttpRouter.toHttpEffect(
      Layer.mergeAll(
        HttpRouter.add(
          "GET",
          "/",
          Effect.succeed(
            HttpServerResponse.text(pageHtml, { contentType: "text/html; charset=utf-8" }),
          ),
        ),
        // A closed tab must not cut a claimed negotiation short: the hangup awaits `offerHandled`.
        HttpRouter.add("POST", "/offer", handleOffer, { uninterruptible: true }),
        HttpRouter.add("POST", "/events", handleEvents),
        HttpRouter.add("POST", "/hangup", handleHangup),
      ),
    );
    // Any site open in the owner's browser can POST text/plain here; DNS rebinding changes Host.
    yield* server.serve(
      Effect.gen(function* () {
        const { headers } = yield* HttpServerRequest.HttpServerRequest;
        const origin = headers["origin"];
        if (
          headers["host"] !== pageHost ||
          (origin !== undefined && origin !== `http://${pageHost}`)
        ) {
          return HttpServerResponse.empty({ status: 403 });
        }
        return yield* router;
      }),
    );

    if (target.mode === "mock") {
      const browser = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            chromium.launch({
              args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
            }),
          catch: (cause) =>
            new ProbePageError({ message: `no se pudo abrir Chromium: ${String(cause)}` }),
        }),
        (browser) => Effect.promise(() => browser.close()),
      );
      yield* Effect.tryPromise({
        try: async () => (await browser.newPage()).goto(`${pageUrl}?auto=1`),
        catch: (cause) =>
          new ProbePageError({ message: `no se pudo abrir la página: ${String(cause)}` }),
      });
      yield* Deferred.await(offerHandled).pipe(
        Effect.timeoutOption(PAGE_OFFER_TIMEOUT),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(new ProbePageError({ message: "la página no envió la oferta a tiempo" })),
            onSome: Effect.succeed,
          }),
        ),
      );
    } else {
      yield* Console.log(`Abrí en Chrome: ${pageUrl}`);
      const hungUp = yield* Deferred.await(hangupRequested).pipe(
        Effect.timeoutOption(CALL_CEILING),
      );
      if (Option.isNone(hungUp)) {
        yield* Console.log("30 minutos sin colgar: el probe cuelga solo.");
      }
    }

    // Claiming the offer slot turns away late offers; a claimed one may still be negotiating.
    if (yield* Ref.getAndSet(offerTaken, true)) {
      yield* Deferred.await(offerHandled);
    }
    const signals = yield* Ref.get(webrtcSignals);
    if (signals !== null) {
      yield* updateWebrtc(yield* stopRealtime(signals));
      yield* Ref.set(callActive, false);
    }

    if (target.mode === "live") {
      const textTurnAfterHangup = yield* runTextTurn;
      yield* updateContinuity(() => ({ textTurnAfterHangup }));
      yield* client.raw.request("thread/read", { threadId, includeTurns: true }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(ThreadRead)),
        Effect.flatMap(({ thread }) => {
          const types = [
            ...new Set((thread.turns ?? []).flatMap((turn) => turn.items.map((item) => item.type))),
          ];
          return updateContinuity(() => ({
            threadItemTypes: types,
            transcriptItemsInThread: types.some((type) => /realtime|transcript/i.test(type)),
          }));
        }),
        Effect.ignore,
      );
    }

    const report = toReport(yield* Ref.get(runRef));
    const encoded = yield* encodeReport(report);
    yield* fs.writeFileString(out, `${encoded}\n`);
    yield* Deferred.succeed(reportWritten, undefined);
    yield* Console.log(`Reporte escrito en ${out}`);
    for (const [operation, verdict] of Object.entries(report.verdicts)) {
      yield* Console.log(`  ${operation}: ${verdict}`);
    }
    if (target.mode === "live") {
      yield* Console.log(
        `Cerrá la sesión del ensayo: CODEX_HOME=${target.codexHome} ${options.codexBin} logout`,
      );
      yield* Console.log("No adjuntes ni commitees ese directorio; publicá solo el reporte.");
    }
  }).pipe(Effect.provide(CodexClient.layerChildProcess(handle)));
});

const command = Command.make(
  "probe-realtime",
  {
    codexHome: Flag.String("codex-home").pipe(
      Flag.withDescription("CODEX_HOME dedicado al ensayo (modo live). Nunca ~/.codex."),
      Flag.optional,
    ),
    mock: Flag.Literals("mock", ["ok", "denied"] as const).pipe(
      Flag.withDescription("Corre contra el mock local, con un CODEX_HOME temporal vacío."),
      Flag.optional,
    ),
    out: Flag.String("out").pipe(Flag.withDescription("Archivo del reporte JSON, fuera del repo.")),
    codexBin: Flag.String("codex-bin").pipe(
      Flag.withDescription("Binario de codex."),
      Flag.withDefault("codex"),
    ),
    expectVersion: Flag.String("expect-version").pipe(
      Flag.withDescription("Versión de codex esperada en el userAgent de initialize."),
      Flag.withDefault("0.174.0"),
    ),
  },
  (options) => runProbe(options).pipe(Effect.scoped),
).pipe(
  Command.withDescription("Prueba una llamada realtime de Codex y escribe un reporte redactado."),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
