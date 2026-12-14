import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { NotchDecision } from "./notchDecisions.logic";
import { notchAnswerBlocked } from "./notchDecisions.logic";
import {
  nextNotchKey,
  notchInteractionTarget,
  notchView,
  redactNotchDecision,
  type NotchViewInput,
} from "./notchView.logic";

const ENV = EnvironmentId.make("env-1");
const ASKED_AT = "2026-12-01T12:00:00.000Z";

const decision = (key: string, overrides: Partial<NotchDecision> = {}): NotchDecision => ({
  key,
  environmentId: ENV,
  kind: "workflow-question",
  title: `Ship ${key}?`,
  askedAt: ASKED_AT,
  answer: {
    runId: `run-${key}`,
    name: "ask",
    askedAt: ASKED_AT,
    choices: [
      { value: "yes", description: null, requireReason: false },
      { value: "no", description: "Tell the agent why", requireReason: true },
    ],
  },
  threadId: null,
  ...overrides,
});

const input = (overrides: Partial<NotchViewInput> = {}): NotchViewInput => {
  const decisions = overrides.decisions ?? [];
  return {
    decisions,
    current: overrides.current ?? decisions[0] ?? null,
    locked: false,
    expanded: true,
    pending: null,
    problem: null,
    menuBarHeight: 24,
    ...overrides,
  };
};

describe("notch view", () => {
  it("draws no decision when the main window has none current", () => {
    expect(notchView(input())).toEqual({
      expanded: true,
      locked: false,
      count: 0,
      decision: null,
      pending: null,
      problem: null,
      menuBarHeight: 24,
    });
  });

  it("draws the current decision with its choices and where it sits", () => {
    const decisions = [decision("a"), decision("b")];
    expect(notchView(input({ decisions, current: decisions[1]! }))).toEqual({
      expanded: true,
      locked: false,
      count: 2,
      decision: {
        key: "b",
        title: "Ship b?",
        position: 2,
        total: 2,
        choices: decisions[1]!.answer!.choices,
        canOpenThread: false,
        canNext: true,
      },
      pending: null,
      problem: null,
      menuBarHeight: 24,
    });
  });

  it("keeps the count but hides the title, the choices and the thread while locked", () => {
    const decisions = [decision("a", { threadId: ThreadId.make("thread-1") })];
    expect(notchView(input({ decisions, locked: true }))).toEqual({
      expanded: true,
      locked: true,
      count: 1,
      decision: {
        key: "a",
        title: null,
        position: 1,
        total: 1,
        choices: [],
        canOpenThread: false,
        canNext: false,
      },
      pending: null,
      problem: null,
      menuBarHeight: 24,
    });
  });

  it("hides the title and the choices while locked and refuses the answer", () => {
    const current = decision("a", { threadId: ThreadId.make("thread-1") });
    const expiryMinutes = 60;
    const now = Date.parse(ASKED_AT);

    const lockedView = notchView(input({ decisions: [current], locked: true }));
    expect(lockedView.decision?.title).toBeNull();
    expect(lockedView.decision?.choices).toEqual([]);
    expect(lockedView.decision?.canOpenThread).toBe(false);
    expect(
      notchAnswerBlocked({
        decision: current,
        locked: true,
        canAnswer: true,
        openKeys: new Set([current.key]),
        now,
        expiryMinutes,
      }),
    ).toBe("locked");

    const unlockedView = notchView(input({ decisions: [current], locked: false }));
    expect(unlockedView.decision?.title).toBe("Ship a?");
    expect(unlockedView.decision?.choices).toEqual(current.answer!.choices);
    expect(
      notchAnswerBlocked({
        decision: current,
        locked: false,
        canAnswer: true,
        openKeys: new Set([current.key]),
        now,
        expiryMinutes,
      }),
    ).toBeNull();
  });

  it("counts every open decision while showing one of them", () => {
    const decisions = [decision("a"), decision("b"), decision("c")];
    const view = notchView(input({ decisions, current: decisions[1]! }));
    expect(view.count).toBe(3);
    expect(view.decision).toMatchObject({ position: 2, total: 3 });
  });

  it("counts a decision that is no longer in the list from zero", () => {
    const gone = decision("gone");
    const view = notchView(input({ decisions: [decision("a")], current: gone }));
    expect(view.decision).toMatchObject({ key: "gone", position: 0, total: 1 });
  });

  it("lets the panel open the thread only when the decision has one", () => {
    const withThread = decision("a", { threadId: ThreadId.make("thread-1") });
    const withoutThread = decision("b");
    expect(notchView(input({ decisions: [withThread] })).decision?.canOpenThread).toBe(true);
    expect(notchView(input({ decisions: [withoutThread] })).decision?.canOpenThread).toBe(false);
  });

  it("has no choices to answer for a decision only its thread can answer", () => {
    const view = notchView(input({ decisions: [decision("a", { answer: null })] }));
    expect(view.decision).toMatchObject({ choices: [], canOpenThread: false });
  });

  it("redacts everything a locked screen must not show", () => {
    const full = decision("a", { threadId: ThreadId.make("thread-1") });
    const view = notchView(input({ decisions: [full, decision("b")] })).decision!;
    expect(redactNotchDecision(view)).toEqual({
      ...view,
      title: null,
      choices: [],
      canOpenThread: false,
      canNext: false,
    });
  });
});

describe("next notch key", () => {
  const decisions = [decision("a"), decision("b"), decision("c")];

  it("starts at the first decision when nothing is selected", () => {
    expect(nextNotchKey(decisions, null)).toBe("a");
  });

  it("steps to the decision after the current one", () => {
    expect(nextNotchKey(decisions, "a")).toBe("b");
    expect(nextNotchKey(decisions, "b")).toBe("c");
  });

  it("falls back to the first decision when the current one is gone", () => {
    expect(nextNotchKey(decisions, "thread:env-1:gone")).toBe("a");
  });

  it("has nowhere to go when nothing is open", () => {
    expect(nextNotchKey([], null)).toBeNull();
    expect(nextNotchKey([], "a")).toBeNull();
  });

  it("advances to the next open decision and wraps to the first", () => {
    const decisions = [decision("a"), decision("b"), decision("c")];
    expect(nextNotchKey(decisions, "a")).toBe("b");
    expect(nextNotchKey(decisions, "c")).toBe("a");
    expect(nextNotchKey(decisions, "missing")).toBe("a");
    expect(nextNotchKey([], "a")).toBeNull();
  });

  it("offers the next decision only when there is another one and the screen is unlocked", () => {
    const decisions = [decision("a"), decision("b")];
    expect(notchView(input({ decisions })).decision?.canNext).toBe(true);
    expect(notchView(input({ decisions: [decisions[0]!] })).decision?.canNext).toBe(false);
    expect(notchView(input({ decisions, locked: true })).decision?.canNext).toBe(false);
  });
});

describe("notch interaction target", () => {
  const decisions = [decision("a"), decision("b"), decision("c")];

  it("applies an answer to the decision the interaction names", () => {
    expect(
      notchInteractionTarget(decisions, { type: "answer", key: "b", choice: "yes", reason: "" }),
    ).toBe(decisions[1]);
  });

  it("applies opening the thread to the decision the interaction names", () => {
    expect(notchInteractionTarget(decisions, { type: "open-thread", key: "c" })).toBe(decisions[2]);
  });

  it("has nothing to apply once the named decision is gone", () => {
    expect(
      notchInteractionTarget(decisions, { type: "answer", key: "gone", choice: "yes", reason: "" }),
    ).toBeNull();
    expect(notchInteractionTarget(decisions, { type: "open-thread", key: "gone" })).toBeNull();
  });

  it("needs no decision to expand or collapse the panel", () => {
    expect(notchInteractionTarget(decisions, { type: "expand" })).toBeNull();
    expect(notchInteractionTarget(decisions, { type: "collapse" })).toBeNull();
  });

  it("has nothing to answer when no decision is open", () => {
    expect(
      notchInteractionTarget([], { type: "answer", key: "a", choice: "yes", reason: "" }),
    ).toBeNull();
    expect(notchInteractionTarget([], { type: "open-thread", key: "a" })).toBeNull();
  });
});
