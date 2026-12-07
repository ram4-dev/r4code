import { describe, expect, it } from "@effect/vitest";

import {
  deriveMeasurements,
  deriveVerdicts,
  type PageEvent,
  type ProbeAttempt,
  type ProbeRun,
  sanitizeMessage,
  toReport,
} from "./report.ts";

describe("sanitizeMessage", () => {
  it.each([
    [
      "bearer token",
      "auth failed: Bearer abc.def-123 rejected",
      "auth failed: <redacted> rejected",
    ],
    ["api key", "invalid key sk-live-AbC_123-x", "invalid key <redacted>"],
    ["jwt", "token eyJhbGciOi.eyJzdWIi.sig-_x expired", "token <redacted> expired"],
    ["request id", "see req_abc123 for details", "see <redacted> for details"],
    [
      "realtime id",
      "rtc_mock123 and call_A1 and sess_9Zx and thread_B2 and resp_77",
      "<redacted> and <redacted> and <redacted> and <redacted> and <redacted>",
    ],
    [
      "uuid",
      "thread not found: 0199a2b4-1c2d-7e3f-8a9b-0c1d2e3f4a5b",
      "thread not found: <redacted>",
    ],
    ["email", "account owner@example.com has no plan", "account <redacted> has no plan"],
    ["cf-ray header", "blocked cf-ray: 8f00test-EZE upstream", "blocked <redacted> upstream"],
    ["linux path", "cannot read /home/someone/.codex/auth.json", "cannot read <redacted>"],
    ["mac path", "cannot read /Users/someone/r4code-v1/codex-home", "cannot read <redacted>"],
  ])("redacts a %s", (_label, raw, expected) => {
    expect(sanitizeMessage(raw)).toBe(expected);
  });

  it("keeps at most 300 characters", () => {
    expect(sanitizeMessage("x".repeat(400))).toHaveLength(300);
  });
});

const round = (t: number, name: "ask" | "barge-in" | "tool-task" | "hangup"): PageEvent => ({
  kind: "round",
  t,
  round: name,
});
const at = (
  t: number,
  kind: "mic-speech-start" | "mic-speech-end" | "remote-audio-start" | "remote-audio-silence",
): PageEvent => ({ kind, t });

describe("deriveMeasurements", () => {
  it.each<[string, ReadonlyArray<PageEvent>, ReadonlyArray<number>, ReadonlyArray<number>]>([
    [
      "an ask sample from the last speech end to the first remote audio",
      [
        round(0, "ask"),
        at(100, "mic-speech-start"),
        at(900, "mic-speech-end"),
        at(1000, "mic-speech-start"),
        at(1500, "mic-speech-end"),
        at(2250, "remote-audio-start"),
        at(3000, "remote-audio-silence"),
        at(3100, "remote-audio-start"),
      ],
      [750],
      [],
    ],
    [
      "a barge-in sample from speaking over remote audio to its silence",
      [
        round(0, "barge-in"),
        at(500, "remote-audio-start"),
        at(1200, "mic-speech-start"),
        at(1300, "mic-speech-start"),
        at(1620, "remote-audio-silence"),
        at(2000, "mic-speech-end"),
      ],
      [],
      [420],
    ],
    [
      "only the first ask sample of a round",
      [
        round(0, "ask"),
        at(100, "mic-speech-end"),
        at(400, "remote-audio-start"),
        at(900, "remote-audio-silence"),
        at(1000, "mic-speech-start"),
        at(1200, "mic-speech-end"),
        at(1300, "remote-audio-start"),
      ],
      [300],
      [],
    ],
    [
      "only the first barge-in sample of a round",
      [
        round(0, "barge-in"),
        at(100, "remote-audio-start"),
        at(200, "mic-speech-start"),
        at(500, "remote-audio-silence"),
        at(600, "remote-audio-start"),
        at(700, "mic-speech-start"),
        at(750, "remote-audio-silence"),
      ],
      [],
      [300],
    ],
    [
      "no sample for an unpaired event",
      [
        round(0, "ask"),
        at(100, "remote-audio-start"),
        round(200, "barge-in"),
        at(300, "mic-speech-start"),
      ],
      [],
      [],
    ],
    [
      "no sample for a pair split across rounds",
      [
        round(0, "ask"),
        at(400, "mic-speech-end"),
        round(500, "ask"),
        at(900, "remote-audio-start"),
        round(1000, "barge-in"),
        at(1100, "mic-speech-start"),
        round(1200, "tool-task"),
        at(1300, "remote-audio-silence"),
      ],
      [],
      [],
    ],
    [
      "no sample for events before any round",
      [at(100, "mic-speech-end"), at(300, "remote-audio-start")],
      [],
      [],
    ],
  ])("derives %s", (_label, events, endOfSpeech, bargeIn) => {
    const measurements = deriveMeasurements(events);
    expect(measurements.endOfSpeechToFirstAudioMs).toEqual(endOfSpeech);
    expect(measurements.bargeInToSilenceMs).toEqual(bargeIn);
  });

  it("summarizes an empty series as n 0 with null statistics", () => {
    const measurements = deriveMeasurements([]);
    expect(measurements.endOfSpeechSummary).toEqual({ n: 0, medianMs: null, p95Ms: null });
    expect(measurements.bargeInSummary).toEqual({ n: 0, medianMs: null, p95Ms: null });
  });

  it("summarizes with the median and the nearest-rank p95", () => {
    const latencies = [900, 100, 500, 300, 700, 200];
    const events = latencies.flatMap((latency, index): ReadonlyArray<PageEvent> => {
      const base = index * 10_000;
      return [
        round(base, "ask"),
        at(base + 1000, "mic-speech-end"),
        at(base + 1000 + latency, "remote-audio-start"),
      ];
    });
    expect(deriveMeasurements(events).endOfSpeechSummary).toEqual({
      n: 6,
      medianMs: 400,
      p95Ms: 900,
    });
  });
});

const webrtcAttempt = (overrides: Partial<ProbeAttempt> = {}): ProbeAttempt => ({
  transport: "webrtc",
  offerAudioSections: 1,
  outcome: "started",
  negotiatedVersion: "v1",
  message: null,
  startToStartedMs: 40,
  startToSdpMs: 80,
  closedReason: "requested",
  sessionOutcome: "ended",
  ...overrides,
});

const makeRun = (overrides: Partial<ProbeRun> = {}): ProbeRun => ({
  mode: "live",
  mockScenario: null,
  startedAt: "2026-12-06T00:00:00.000Z",
  environment: { codexVersion: "0.174.0", userAgent: "codex/0.174.0", os: "darwin 25.0.0 arm64" },
  account: { authMode: "chatgpt", planType: "plus" },
  attempts: [webrtcAttempt()],
  pageEvents: [],
  continuity: {
    textTurnBefore: "pass",
    toolTurnDuringCall: "not-observed",
    toolItemTypes: [],
    approvalRequestsDeclined: 0,
    textTurnAfterHangup: "pass",
    threadItemTypes: [],
    transcriptItemsInThread: null,
  },
  ...overrides,
});

describe("deriveVerdicts", () => {
  it.each<[string, Partial<ProbeRun>, ReturnType<typeof deriveVerdicts>]>([
    [
      "a mock call that negotiated and hung up",
      { mode: "mock", mockScenario: "ok" },
      {
        negotiate: "pass",
        speak: "not-run",
        interrupt: "not-run",
        "tool-task": "not-run",
        hangup: "pass",
        "continue-text": "not-run",
      },
    ],
    [
      "a denied call",
      {
        mode: "mock",
        mockScenario: "denied",
        attempts: [
          webrtcAttempt({
            outcome: "realtime-error",
            negotiatedVersion: null,
            startToStartedMs: null,
            startToSdpMs: null,
            closedReason: null,
            sessionOutcome: null,
          }),
        ],
      },
      {
        negotiate: "fail",
        speak: "blocked",
        interrupt: "blocked",
        "tool-task": "blocked",
        hangup: "blocked",
        "continue-text": "not-run",
      },
    ],
    [
      "a live call missing samples and the tool turn",
      {
        pageEvents: [
          round(0, "ask"),
          at(100, "mic-speech-end"),
          at(400, "remote-audio-start"),
          round(1000, "ask"),
          round(2000, "barge-in"),
          at(2100, "remote-audio-start"),
          at(2200, "mic-speech-start"),
          at(2500, "remote-audio-silence"),
          round(3000, "tool-task"),
        ],
        continuity: { ...makeRun().continuity, textTurnAfterHangup: "fail" },
      },
      {
        negotiate: "pass",
        speak: "fail",
        interrupt: "pass",
        "tool-task": "fail",
        hangup: "pass",
        "continue-text": "fail",
      },
    ],
    [
      "a live call whose samples pile up in one round each",
      {
        pageEvents: [
          round(0, "ask"),
          ...[100, 1100, 2100].flatMap((t) => [
            at(t, "mic-speech-end"),
            at(t + 300, "remote-audio-start"),
          ]),
          round(5000, "ask"),
          round(6000, "ask"),
          round(7000, "barge-in"),
          ...[7100, 8100, 9100].flatMap((t) => [
            at(t, "remote-audio-start"),
            at(t + 100, "mic-speech-start"),
            at(t + 110, "remote-audio-silence"),
          ]),
          round(10_000, "barge-in"),
          round(11_000, "barge-in"),
        ],
      },
      {
        negotiate: "pass",
        speak: "fail",
        interrupt: "fail",
        "tool-task": "not-run",
        hangup: "pass",
        "continue-text": "pass",
      },
    ],
    [
      "a call that closed for another reason",
      {
        attempts: [webrtcAttempt({ closedReason: "error" })],
        continuity: { ...makeRun().continuity, toolTurnDuringCall: "observed" },
      },
      {
        negotiate: "pass",
        speak: "not-run",
        interrupt: "not-run",
        "tool-task": "pass",
        hangup: "fail",
        "continue-text": "pass",
      },
    ],
    [
      "a run without an offer",
      { attempts: [], continuity: { ...makeRun().continuity, textTurnAfterHangup: "not-run" } },
      {
        negotiate: "not-run",
        speak: "blocked",
        interrupt: "blocked",
        "tool-task": "blocked",
        hangup: "blocked",
        "continue-text": "not-run",
      },
    ],
  ])("judges %s", (_label, overrides, expected) => {
    expect(deriveVerdicts(makeRun(overrides))).toEqual(expected);
  });
});

describe("toReport", () => {
  it("sanitizes attempt messages and takes the browser from the page", () => {
    const report = toReport(
      makeRun({
        attempts: [
          webrtcAttempt({
            outcome: "realtime-error",
            message: "denied for owner@example.com Bearer sk-x",
          }),
        ],
        pageEvents: [{ kind: "browser", t: 1, userAgent: "Mozilla/5.0 HeadlessChrome/148" }],
      }),
    );
    expect(report.attempts[0]?.message).toBe("denied for <redacted> <redacted>");
    expect(report.environment.browser).toBe("Mozilla/5.0 HeadlessChrome/148");
    expect(report.schemaVersion).toBe(1);
  });
});
