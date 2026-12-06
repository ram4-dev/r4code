import * as Schema from "effect/Schema";

export const PageEvent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals([
      "mic-speech-start",
      "mic-speech-end",
      "remote-audio-start",
      "remote-audio-silence",
    ]),
    t: Schema.Number,
  }),
  Schema.Struct({ kind: Schema.Literal("pc-state"), t: Schema.Number, state: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("round"),
    t: Schema.Number,
    round: Schema.Literals(["ask", "barge-in", "tool-task", "hangup"]),
  }),
  Schema.Struct({ kind: Schema.Literal("browser"), t: Schema.Number, userAgent: Schema.String }),
]);
export type PageEvent = typeof PageEvent.Type;

/** Served into page.html so the page and the report share one copy of the detector constants. */
export const THRESHOLDS = { speechRms: 0.02, silenceRms: 0.01, hangoverMs: 300 } as const;

const Verdict = Schema.Literals(["pass", "fail", "blocked", "not-run"]);
export type Verdict = typeof Verdict.Type;

const Summary = Schema.Struct({
  n: Schema.Number,
  medianMs: Schema.NullOr(Schema.Number),
  p95Ms: Schema.NullOr(Schema.Number),
});
type Summary = typeof Summary.Type;

const Attempt = Schema.Struct({
  transport: Schema.Literals(["websocket", "webrtc"]),
  offerAudioSections: Schema.NullOr(Schema.Number),
  outcome: Schema.Literals(["started", "realtime-error", "rpc-error", "timeout"]),
  negotiatedVersion: Schema.NullOr(Schema.Literals(["v1", "v2", "v3"])),
  message: Schema.NullOr(Schema.String),
  startToStartedMs: Schema.NullOr(Schema.Number),
  startToSdpMs: Schema.NullOr(Schema.Number),
  closedReason: Schema.NullOr(Schema.String),
  sessionOutcome: Schema.NullOr(Schema.Literals(["ended", "failed"])),
});
export type ProbeAttempt = typeof Attempt.Type;

const Measurements = Schema.Struct({
  endOfSpeechToFirstAudioMs: Schema.Array(Schema.Number),
  bargeInToSilenceMs: Schema.Array(Schema.Number),
  endOfSpeechSummary: Summary,
  bargeInSummary: Summary,
  thresholds: Schema.Struct({
    speechRms: Schema.Number,
    silenceRms: Schema.Number,
    hangoverMs: Schema.Number,
  }),
});
type Measurements = typeof Measurements.Type;

const Continuity = Schema.Struct({
  textTurnBefore: Verdict,
  toolTurnDuringCall: Schema.Literals(["observed", "not-observed", "not-run"]),
  toolItemTypes: Schema.Array(Schema.String),
  approvalRequestsDeclined: Schema.Number,
  textTurnAfterHangup: Verdict,
  threadItemTypes: Schema.Array(Schema.String),
  transcriptItemsInThread: Schema.NullOr(Schema.Boolean),
});

const Verdicts = Schema.Struct({
  negotiate: Verdict,
  speak: Verdict,
  interrupt: Verdict,
  "tool-task": Verdict,
  hangup: Verdict,
  "continue-text": Verdict,
});
type Verdicts = typeof Verdicts.Type;

const AuthMode = Schema.Literals(["chatgpt", "apiKey", "none"]);

export const RealtimeProbeReport = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  mode: Schema.Literals(["mock", "live"]),
  mockScenario: Schema.NullOr(Schema.Literals(["ok", "denied"])),
  startedAt: Schema.String,
  environment: Schema.Struct({
    codexVersion: Schema.String,
    userAgent: Schema.String,
    os: Schema.String,
    browser: Schema.NullOr(Schema.String),
  }),
  account: Schema.Struct({ authMode: AuthMode, planType: Schema.NullOr(Schema.String) }),
  attempts: Schema.Array(Attempt),
  measurements: Measurements,
  continuity: Continuity,
  verdicts: Verdicts,
});
export type RealtimeProbeReport = typeof RealtimeProbeReport.Type;

/** Everything the probe accumulates. Never holds SDP, audio or transcript text. */
export interface ProbeRun {
  readonly mode: "mock" | "live";
  readonly mockScenario: "ok" | "denied" | null;
  readonly startedAt: string;
  readonly environment: {
    readonly codexVersion: string;
    readonly userAgent: string;
    readonly os: string;
  };
  readonly account: RealtimeProbeReport["account"];
  readonly attempts: ReadonlyArray<ProbeAttempt>;
  readonly pageEvents: ReadonlyArray<PageEvent>;
  readonly continuity: RealtimeProbeReport["continuity"];
}

const REDACTED = "<redacted>";
const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /Bearer\s+\S+/g,
  /\bsk-[\w-]+/g,
  /\beyJ[\w.-]+/g,
  /\b(?:req|call|rtc|sess|thread|resp)_[A-Za-z0-9]+/g,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
  /cf-ray[:=]?\s*\S+/gi,
  /\/(?:Users|home)\/\S+/g,
];
const MAX_MESSAGE_LENGTH = 300;

export const sanitizeMessage = (raw: string): string =>
  SECRET_PATTERNS.reduce((text, pattern) => text.replace(pattern, REDACTED), raw).slice(
    0,
    MAX_MESSAGE_LENGTH,
  );

export const countAudioSections = (sdp: string): number => sdp.match(/^m=audio/gm)?.length ?? 0;

const summarize = (samples: ReadonlyArray<number>): Summary => {
  const n = samples.length;
  if (n === 0) return { n, medianMs: null, p95Ms: null };
  const sorted = samples.toSorted((a, b) => a - b);
  const middle = Math.floor(n / 2);
  const medianMs = n % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
  return { n, medianMs, p95Ms: sorted[Math.ceil(0.95 * n) - 1]! };
};

export const deriveMeasurements = (events: ReadonlyArray<PageEvent>): Measurements => {
  const endOfSpeechToFirstAudioMs: Array<number> = [];
  const bargeInToSilenceMs: Array<number> = [];
  let currentRound: "ask" | "barge-in" | "tool-task" | "hangup" | null = null;
  let remotePlaying = false;
  let lastSpeechEnd: number | null = null;
  let bargeInStart: number | null = null;
  let roundSampled = false;

  for (const event of events.toSorted((a, b) => a.t - b.t)) {
    switch (event.kind) {
      case "round":
        currentRound = event.round;
        lastSpeechEnd = null;
        bargeInStart = null;
        roundSampled = false;
        break;
      case "mic-speech-start":
        lastSpeechEnd = null;
        if (
          currentRound === "barge-in" &&
          remotePlaying &&
          bargeInStart === null &&
          !roundSampled
        ) {
          bargeInStart = event.t;
        }
        break;
      case "mic-speech-end":
        if (currentRound === "ask") lastSpeechEnd = event.t;
        break;
      case "remote-audio-start":
        remotePlaying = true;
        if (currentRound === "ask" && lastSpeechEnd !== null && !roundSampled) {
          endOfSpeechToFirstAudioMs.push(event.t - lastSpeechEnd);
          lastSpeechEnd = null;
          roundSampled = true;
        }
        break;
      case "remote-audio-silence":
        remotePlaying = false;
        if (bargeInStart !== null) {
          bargeInToSilenceMs.push(event.t - bargeInStart);
          bargeInStart = null;
          roundSampled = true;
        }
        break;
      default:
        break;
    }
  }

  return {
    endOfSpeechToFirstAudioMs,
    bargeInToSilenceMs,
    endOfSpeechSummary: summarize(endOfSpeechToFirstAudioMs),
    bargeInSummary: summarize(bargeInToSilenceMs),
    thresholds: { ...THRESHOLDS },
  };
};

const countRounds = (events: ReadonlyArray<PageEvent>, name: "ask" | "barge-in" | "tool-task") =>
  events.filter((event) => event.kind === "round" && event.round === name).length;

/** Series hold at most one sample per round, so enough samples means every round has one. */
const callVerdict = (rounds: number, samples: number): Verdict =>
  rounds === 0 ? "not-run" : samples >= rounds ? "pass" : "fail";

export const deriveVerdicts = (run: ProbeRun): Verdicts => {
  const webrtc = run.attempts.find((attempt) => attempt.transport === "webrtc");
  const negotiate: Verdict =
    webrtc === undefined
      ? "not-run"
      : webrtc.outcome === "started" && webrtc.startToSdpMs !== null
        ? "pass"
        : "fail";
  const measurements = deriveMeasurements(run.pageEvents);
  const blockedUnlessNegotiated = (verdict: () => Verdict): Verdict =>
    negotiate === "pass" ? verdict() : "blocked";
  const after = run.continuity.textTurnAfterHangup;

  return {
    negotiate,
    speak: blockedUnlessNegotiated(() =>
      callVerdict(
        countRounds(run.pageEvents, "ask"),
        measurements.endOfSpeechToFirstAudioMs.length,
      ),
    ),
    interrupt: blockedUnlessNegotiated(() =>
      callVerdict(countRounds(run.pageEvents, "barge-in"), measurements.bargeInToSilenceMs.length),
    ),
    "tool-task": blockedUnlessNegotiated(() =>
      run.continuity.toolTurnDuringCall === "observed"
        ? "pass"
        : countRounds(run.pageEvents, "tool-task") > 0
          ? "fail"
          : "not-run",
    ),
    hangup: blockedUnlessNegotiated(() => (webrtc?.closedReason === "requested" ? "pass" : "fail")),
    "continue-text":
      run.mode === "mock" || (after !== "pass" && after !== "fail") ? "not-run" : after,
  };
};

export const toReport = (run: ProbeRun): RealtimeProbeReport => {
  const browserEvent = run.pageEvents.find((event) => event.kind === "browser");
  return {
    schemaVersion: 1,
    mode: run.mode,
    mockScenario: run.mockScenario,
    startedAt: run.startedAt,
    environment: {
      codexVersion: run.environment.codexVersion,
      userAgent: sanitizeMessage(run.environment.userAgent),
      os: run.environment.os,
      browser: browserEvent === undefined ? null : sanitizeMessage(browserEvent.userAgent),
    },
    account: { authMode: run.account.authMode, planType: run.account.planType },
    attempts: run.attempts.map((attempt) => ({
      transport: attempt.transport,
      offerAudioSections: attempt.offerAudioSections,
      outcome: attempt.outcome,
      negotiatedVersion: attempt.negotiatedVersion,
      message: attempt.message === null ? null : sanitizeMessage(attempt.message),
      startToStartedMs: attempt.startToStartedMs,
      startToSdpMs: attempt.startToSdpMs,
      closedReason: attempt.closedReason,
      sessionOutcome: attempt.sessionOutcome,
    })),
    measurements: deriveMeasurements(run.pageEvents),
    continuity: {
      textTurnBefore: run.continuity.textTurnBefore,
      toolTurnDuringCall: run.continuity.toolTurnDuringCall,
      toolItemTypes: [...run.continuity.toolItemTypes],
      approvalRequestsDeclined: run.continuity.approvalRequestsDeclined,
      textTurnAfterHangup: run.continuity.textTurnAfterHangup,
      threadItemTypes: [...run.continuity.threadItemTypes],
      transcriptItemsInThread: run.continuity.transcriptItemsInThread,
    },
    verdicts: deriveVerdicts(run),
  };
};
