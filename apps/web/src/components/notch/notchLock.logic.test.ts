import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  notchAnswerBlocked,
  type NotchDecision,
  notchDecisionTitle,
  notchNotificationContent,
} from "./notchDecisions.logic";
import { notchView, redactNotchDecision } from "./notchView.logic";

const ENV = EnvironmentId.make("env-lock");
const ASKED_AT = "2026-12-01T12:00:00.000Z";
const NOW = Date.parse(ASKED_AT);
const current: NotchDecision = {
  key: "deploy",
  environmentId: ENV,
  kind: "workflow-question",
  title: "Deploy to production?",
  askedAt: ASKED_AT,
  answer: {
    runId: "run-1",
    name: "deploy",
    askedAt: ASKED_AT,
    choices: [
      { value: "Ship", description: null, requireReason: false },
      { value: "Hold", description: "Tell the agent why", requireReason: true },
    ],
  },
  threadId: ThreadId.make("thread-1"),
};

describe("notch lock hides decision text and refuses answers", () => {
  it("hides the title, choices, thread link, and next action while locked", () => {
    const locked = notchView({
      decisions: [current, { ...current, key: "other" }],
      current,
      locked: true,
      expanded: true,
      pending: null,
      problem: null,
      menuBarHeight: 38,
    });
    expect(locked.locked).toBe(true);
    expect(locked.count).toBe(2);
    expect(locked.decision).toMatchObject({
      key: "deploy",
      title: null,
      choices: [],
      canOpenThread: false,
      canNext: false,
    });
    const unlocked = notchView({
      decisions: [current, { ...current, key: "other" }],
      current,
      locked: false,
      expanded: true,
      pending: null,
      problem: null,
      menuBarHeight: 38,
    });
    expect(unlocked.decision).toMatchObject({
      title: "Deploy to production?",
      choices: current.answer!.choices,
      canOpenThread: true,
      canNext: true,
    });
  });

  it("redacts every field a locked screen must not show", () => {
    const drawn = notchView({
      decisions: [current, { ...current, key: "other" }],
      current,
      locked: false,
      expanded: true,
      pending: null,
      problem: null,
      menuBarHeight: 38,
    }).decision!;
    expect(redactNotchDecision(drawn)).toEqual({
      ...drawn,
      title: null,
      choices: [],
      canOpenThread: false,
      canNext: false,
    });
  });

  it("refuses answers while locked before permission, closure, or expiry", () => {
    expect(
      notchAnswerBlocked({
        decision: current,
        now: NOW,
        expiryMinutes: 1,
        locked: true,
        canAnswer: false,
        openKeys: new Set(),
      }),
    ).toBe("locked");
    expect(
      notchAnswerBlocked({
        decision: { ...current, answer: null },
        now: NOW,
        expiryMinutes: 1,
        locked: true,
        canAnswer: false,
        openKeys: new Set(),
      }),
    ).toBe("disabled");
    expect(
      notchAnswerBlocked({
        decision: current,
        now: NOW,
        expiryMinutes: 24 * 60,
        locked: false,
        canAnswer: true,
        openKeys: new Set([current.key]),
      }),
    ).toBeNull();
  });

  it("hides the title while locked", () => {
    expect(notchDecisionTitle(current, true)).toBeNull();
    expect(notchDecisionTitle(current, false)).toBe("Deploy to production?");
  });

  it("notifications carry no decision text and open no thread while locked", () => {
    expect(
      notchNotificationContent(current, { locked: true, neutralTitle: "Decision needed" }),
    ).toEqual({ title: "Decision needed", body: null, opensThread: false });
    expect(
      notchNotificationContent(current, { locked: false, neutralTitle: "Decision needed" }),
    ).toEqual({
      title: "Deploy to production?",
      body: "Decision needed",
      opensThread: true,
    });
  });
});
