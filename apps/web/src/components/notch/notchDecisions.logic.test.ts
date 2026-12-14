import { EnvironmentId, ThreadId, type WorkflowQuestion } from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  notchAnswerBlocked,
  type NotchDecision,
  notchDecisionExpiresAt,
  notchDecisionSourceFromQuestion,
  notchDecisionSourceFromThread,
  type NotchDecisionChoice,
  type NotchDecisionSource,
  notchDecisionTitle,
  notchDecisionsFingerprint,
  notchNextDecision,
  notchNotificationContent,
  notchTimestampMs,
  visibleNotchDecisions,
} from "./notchDecisions.logic";

const ENV = EnvironmentId.make("env-1");
const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const askedAt = (minutesAfterMidnight: number) =>
  new Date(Date.parse("2026-12-01T00:00:00.000Z") + minutesAfterMidnight * 60_000).toISOString();

const choice = (value: string): NotchDecisionChoice => ({
  value,
  description: null,
  requireReason: false,
});

const question = (runId: string, when: string, name = "ask"): WorkflowQuestion => ({
  runId,
  name,
  request: { title: "Ship it?" },
  kind: "merge",
  askedAt: when,
  thread: null,
});

const workflowSource = (
  runId: string,
  when: string,
  environmentId: EnvironmentId = ENV,
  name = "ask",
): NotchDecisionSource => {
  const source = notchDecisionSourceFromQuestion(environmentId, question(runId, when, name), {
    title: `Ship ${runId}?`,
    choices: [choice("yes"), choice("no")],
  });
  if (source === null) throw new Error("expected a readable question");
  return source;
};

const threadSource = (
  threadId: string,
  when: string,
  environmentId: EnvironmentId = ENV,
): NotchDecisionSource =>
  notchDecisionSourceFromThread(environmentId, {
    threadId: ThreadId.make(threadId),
    kind: "question",
    title: `Thread ${threadId}`,
    askedAt: when,
  });

const visible = (sources: ReadonlyArray<NotchDecisionSource>, now = NOW, expiryMinutes = 24 * 60) =>
  visibleNotchDecisions(sources, { enabled: true, expiryMinutes, now });

const keys = (decisions: ReadonlyArray<NotchDecision>) => decisions.map((it) => it.key);

describe("visible notch decisions", () => {
  it("lists nothing without opt-in, even when the inbox has decisions", () => {
    const sources = [workflowSource("run-1", askedAt(600)), threadSource("thread-1", askedAt(600))];
    expect(visibleNotchDecisions(sources, { enabled: false, expiryMinutes: 60, now: NOW })).toEqual(
      [],
    );
  });

  it("keeps a decision right up to the expiry minute and drops it at the limit", () => {
    const source = threadSource("thread-1", askedAt(600));
    const expiry = Date.parse(askedAt(600)) + 30 * 60_000;
    expect(visible([source], expiry - 1, 30)).toHaveLength(1);
    expect(visible([source], expiry, 30)).toEqual([]);
    expect(visible([source], expiry + 1, 30)).toEqual([]);
  });

  it("never expires a decision whose askedAt is not a date", () => {
    const source = threadSource("thread-1", "sometime yesterday");
    expect(notchDecisionExpiresAt({ askedAt: source.askedAt }, 30)).toBeNull();
    expect(visible([source], Date.parse("2030-01-01T00:00:00.000Z"), 30)).toHaveLength(1);
  });

  it("orders newest first", () => {
    const sources = [
      threadSource("older", askedAt(600)),
      workflowSource("newest", askedAt(720)),
      threadSource("middle", askedAt(660)),
    ];
    expect(visible(sources).map((it) => it.title)).toEqual([
      "Ship newest?",
      "Thread middle",
      "Thread older",
    ]);
  });

  it("breaks ties by key ascending so the order is stable", () => {
    const when = askedAt(600);
    const forward = [threadSource("a", when), threadSource("b", when)];
    const backward = [threadSource("a", when), threadSource("b", when)].reverse();
    expect(keys(visible(forward))).toEqual(["thread:env-1:a", "thread:env-1:b"]);
    expect(keys(visible(backward))).toEqual(keys(visible(forward)));
  });

  it("keys a workflow question by environment, run, name and askedAt", () => {
    const source = workflowSource("run-1", askedAt(600));
    expect(keys(visible([source]))).toEqual([`workflow:env-1:run-1:ask:${askedAt(600)}`]);
  });

  it("keeps the same run in two environments apart", () => {
    const here = workflowSource("run-1", askedAt(600), ENV);
    const there = workflowSource("run-1", askedAt(600), EnvironmentId.make("env-2"));
    expect(keys(visible([here, there]))).toEqual([
      `workflow:env-1:run-1:ask:${askedAt(600)}`,
      `workflow:env-2:run-1:ask:${askedAt(600)}`,
    ]);
  });

  it("keys a thread row by environment and thread", () => {
    const source = threadSource("thread-1", askedAt(600));
    expect(keys(visible([source]))).toEqual(["thread:env-1:thread-1"]);
  });
});

describe("notch decision source", () => {
  it("reads a workflow question with its run, name and choices", () => {
    const source = workflowSource("run-1", askedAt(600));
    expect(source.kind).toBe("workflow-question");
    expect(source.title).toBe("Ship run-1?");
    expect(source.answer).toEqual({
      runId: "run-1",
      name: "ask",
      askedAt: askedAt(600),
      choices: [choice("yes"), choice("no")],
    });
  });

  it("has no answer for a thread row, only the thread to open", () => {
    const source = notchDecisionSourceFromThread(ENV, {
      threadId: ThreadId.make("thread-1"),
      kind: "authorization",
      title: "Run the tests",
      askedAt: askedAt(600),
    });
    expect(source.kind).toBe("authorization");
    expect(source.answer).toBeNull();
    expect(source.threadId).toBe("thread-1");
  });

  it("reads nothing from a question whose askedAt is not a date", () => {
    expect(
      notchDecisionSourceFromQuestion(ENV, question("run-1", "later"), {
        title: "Ship it?",
        choices: [choice("yes")],
      }),
    ).toBeNull();
  });
});

describe("blocked notch answers", () => {
  const decision = visible([workflowSource("run-1", askedAt(600))], NOW, 24 * 60)[0]!;
  const open = new Set([decision.key]);
  const base = {
    decision,
    now: NOW,
    expiryMinutes: 24 * 60,
    locked: false,
    canAnswer: true,
    openKeys: open,
  };

  it("lets an open, permitted, unexpired decision answer", () => {
    expect(notchAnswerBlocked(base)).toBeNull();
  });

  it("refuses a question with no answer before anything else", () => {
    const closed = visible([threadSource("thread-1", askedAt(600))], NOW, 24 * 60)[0]!;
    expect(
      notchAnswerBlocked({
        ...base,
        decision: closed,
        locked: true,
        canAnswer: false,
        openKeys: new Set(),
        expiryMinutes: 1,
      }),
    ).toBe("disabled");
  });

  it("reports locked before permission, closure and expiry", () => {
    expect(
      notchAnswerBlocked({
        ...base,
        locked: true,
        canAnswer: false,
        openKeys: new Set(),
        expiryMinutes: 1,
      }),
    ).toBe("locked");
  });

  it("reports missing permission before closure and expiry", () => {
    expect(
      notchAnswerBlocked({ ...base, canAnswer: false, openKeys: new Set(), expiryMinutes: 1 }),
    ).toBe("denied");
  });

  it("reports a decision closed in the inbox before expiry", () => {
    expect(notchAnswerBlocked({ ...base, openKeys: new Set(), expiryMinutes: 1 })).toBe("closed");
  });

  it("reports expiry last, at the limit and after it", () => {
    const expiresAt = Date.parse(askedAt(600)) + 30 * 60_000;
    expect(notchAnswerBlocked({ ...base, expiryMinutes: 30, now: expiresAt })).toBe("expired");
    expect(notchAnswerBlocked({ ...base, expiryMinutes: 30, now: expiresAt - 1 })).toBeNull();
  });

  it("hides the title and options while the screen is locked", () => {
    expect(notchDecisionTitle(decision, true)).toBeNull();
    expect(notchDecisionTitle(decision, false)).toBe("Ship run-1?");
  });
});

describe("next notch decision", () => {
  const decisions = visible([
    threadSource("a", askedAt(600)),
    threadSource("b", askedAt(660)),
    threadSource("c", askedAt(720)),
  ]);
  const [newest, middle, oldest] = keys(decisions) as [string, string, string];

  it("starts at the first decision when nothing is selected", () => {
    expect(notchNextDecision(decisions, null)?.key).toBe(newest);
  });

  it("steps to the decision after the current one", () => {
    expect(notchNextDecision(decisions, newest)?.key).toBe(middle);
    expect(notchNextDecision(decisions, middle)?.key).toBe(oldest);
  });

  it("falls back to the first decision when the current one is gone", () => {
    expect(notchNextDecision(decisions, "thread:env-1:gone")?.key).toBe(newest);
  });

  it("stops at the last decision instead of wrapping around", () => {
    expect(notchNextDecision(decisions, oldest)).toBeNull();
  });

  it("has nowhere to go when nothing is visible", () => {
    expect(notchNextDecision([], null)).toBeNull();
  });
});

describe("notch decisions fingerprint", () => {
  const decisions = visible([threadSource("a", askedAt(600)), threadSource("b", askedAt(660))]);

  it("is the same for equal lists", () => {
    expect(notchDecisionsFingerprint(decisions)).toBe(notchDecisionsFingerprint([...decisions]));
  });

  it("changes when the order changes", () => {
    expect(notchDecisionsFingerprint([...decisions].reverse())).not.toBe(
      notchDecisionsFingerprint(decisions),
    );
  });

  it("changes when a key changes", () => {
    const renamed = [{ ...decisions[0]!, key: "thread:env-1:other" }, ...decisions.slice(1)];
    expect(notchDecisionsFingerprint(renamed)).not.toBe(notchDecisionsFingerprint(decisions));
  });

  it("changes when a title changes", () => {
    const retitled = [{ ...decisions[0]!, title: "Something else" }, ...decisions.slice(1)];
    expect(notchDecisionsFingerprint(retitled)).not.toBe(notchDecisionsFingerprint(decisions));
  });
});

describe("notch timestamps across time zones", () => {
  const originalTimeZone = process.env.TZ;
  afterEach(() => {
    process.env.TZ = originalTimeZone;
  });

  /** The minute clock must read as UTC whatever zone the host is in. */
  const readsMinuteClockAsUtc = () => {
    const askedAtValue = "2026-12-13T23:59:00.000Z";
    const now = notchTimestampMs("2026-12-14T00:00");
    expect(now).toBe(Date.parse("2026-12-14T00:00:00.000Z"));
    const decisions = visible([workflowSource("run-1", askedAtValue)], now ?? 0, 30);
    expect(keys(decisions)).toHaveLength(1);
    const old = visible([workflowSource("run-2", "2026-12-13T22:59:00.000Z")], now ?? 0, 30);
    expect(keys(old)).toHaveLength(0);
  };

  it("reads the minute clock as UTC in UTC", () => {
    process.env.TZ = "UTC";
    readsMinuteClockAsUtc();
  });

  it("reads the minute clock as UTC in America/Buenos_Aires", () => {
    process.env.TZ = "America/Buenos_Aires";
    readsMinuteClockAsUtc();
  });

  it("reads the minute clock as UTC in Asia/Tokyo", () => {
    process.env.TZ = "Asia/Tokyo";
    readsMinuteClockAsUtc();
  });

  it("reads a zoneless askedAt as UTC and a zoned one as written", () => {
    expect(notchTimestampMs("2026-12-14T00:00")).toBe(Date.parse("2026-12-14T00:00:00.000Z"));
    expect(notchTimestampMs("2026-12-13T21:00:00-03:00")).toBe(
      Date.parse("2026-12-14T00:00:00.000Z"),
    );
    expect(notchTimestampMs("2026-12-14 00:00:00")).toBe(Date.parse("2026-12-14T00:00:00.000Z"));
    expect(notchTimestampMs("not a date")).toBeNull();
  });
});

describe("notch notification content", () => {
  it("shows the decision only when the lock is known to be off", () => {
    const target = visible([workflowSource("run-1", askedAt(720))], NOW, 60)[0]!;
    expect(
      notchNotificationContent(target, { locked: false, neutralTitle: "Decision needed" }),
    ).toEqual({
      title: target.title,
      body: "Decision needed",
      opensThread: true,
    });
    expect(
      notchNotificationContent(target, { locked: true, neutralTitle: "Decision needed" }),
    ).toEqual({
      title: "Decision needed",
      body: null,
      opensThread: false,
    });
  });
});
