import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { notchChannelName, type NotchChannelMessage } from "./notchChannel";

const state = vi.hoisted(() => {
  const askedAt = "2026-01-01T00:00:00.000Z";
  return {
    answer: vi.fn(),
    now: 1767225600000,
    decision: {
      key: "deploy",
      environmentId: "laptop",
      kind: "workflow-question",
      title: "Deploy to production?",
      askedAt,
      answer: {
        runId: "run-1",
        name: "deploy",
        askedAt,
        choices: [
          { value: "Ship", description: null, requireReason: false },
          { value: "Hold", description: null, requireReason: false },
        ],
      },
      threadId: null,
    },
    settings: {
      notchDecisionsEnabled: true,
      notchDecisionSurface: "notch",
      notchDecisionSilent: false,
      notchDecisionExpiryMinutes: 1000000,
    },
  };
});

vi.mock("./useNotchDecisions", () => ({
  useNotchDecisions: () => ({ decisions: [state.decision], now: state.now }),
}));
vi.mock("../../hooks/useSettings", () => ({
  useClientSettings: (select: (settings: typeof state.settings) => unknown) =>
    select(state.settings),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => state.answer,
}));
vi.mock("../../rpc/atomRegistry", () => ({
  appAtomRegistry: { get: () => true },
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    answerWorkflowQuestion: { permissionAtom: () => ({}) as never },
  },
}));

import { NotchDecisionCoordinator } from "./NotchDecisionCoordinator";

function openChannel(token: string) {
  const channel = new BroadcastChannel(notchChannelName(token));
  const received: Array<NotchChannelMessage> = [];
  channel.onmessage = (event: MessageEvent<NotchChannelMessage>) => {
    received.push(event.data);
  };
  return {
    channel,
    received,
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel takes no target origin
    post: (message: NotchChannelMessage) => channel.postMessage(message),
    [Symbol.dispose]: () => channel.close(),
  };
}

const bridgeFor = (getNotchLocked: () => Promise<boolean | null>) => ({
  showNotchPanel: (visible: boolean) => Promise.resolve(visible ? "coord-lock-token" : null),
  setNotchPanel: () => Promise.resolve(),
  getNotchLocked: vi.fn(getNotchLocked),
  onNotchLockChange: () => () => {},
  getNotchLayout: () => Promise.resolve({ menuBarHeight: 38, width: 220 }),
  revealWindow: () => Promise.resolve(),
});

describe("NotchDecisionCoordinator lock hiding", () => {
  it("draws a locked view with no decision text or actions until the lock is confirmed off", async () => {
    state.answer.mockReset();
    let resolveLock!: (locked: boolean) => void;
    let lock = new Promise<boolean>((resolve) => {
      resolveLock = resolve;
    });
    const bridge = bridgeFor(() => lock);
    using _bridge = stubGlobal("desktopBridge", bridge);
    await using _screen = await render(<NotchDecisionCoordinator />);
    using link = openChannel("coord-lock-token");

    link.post({ type: "ready" });
    await vi.waitFor(() => {
      const view = link.received.find(
        (message): message is Extract<NotchChannelMessage, { type: "view" }> =>
          message.type === "view",
      )?.view;
      expect(view).toBeDefined();
      expect(view!.locked).toBe(true);
      expect(view!.decision).toMatchObject({
        key: "deploy",
        title: null,
        choices: [],
        canOpenThread: false,
        canNext: false,
      });
    });

    lock = Promise.resolve(false);
    resolveLock(false);
    await vi.waitFor(() => {
      const views = link.received.flatMap((message) =>
        message.type === "view" ? [message.view] : [],
      );
      expect(views.some((view) => view.locked === false && view.decision?.title !== null)).toBe(
        true,
      );
    });
  });

  it.each([
    { name: "locked", recheck: (): Promise<boolean | null> => Promise.resolve(true) },
    { name: "unknown", recheck: (): Promise<boolean | null> => Promise.resolve(null) },
    {
      name: "unreadable",
      recheck: (): Promise<boolean | null> => Promise.reject(new Error("lock state unavailable")),
    },
  ])("refuses an answer when the lock recheck is $name", async ({ recheck }) => {
    state.answer.mockReset();
    state.answer.mockResolvedValue({ _tag: "Success" });
    let current: () => Promise<boolean | null> = () => Promise.resolve(false);
    const bridge = bridgeFor(() => current());
    using _bridge = stubGlobal("desktopBridge", bridge);
    await using _screen = await render(<NotchDecisionCoordinator />);
    using link = openChannel("coord-lock-token");

    await vi.waitFor(() => {
      link.post({ type: "ready" });
      expect(
        link.received.some((message) => message.type === "view" && message.view.locked === false),
      ).toBe(true);
    });
    current = recheck;
    link.post({
      type: "interaction",
      interaction: { type: "answer", key: state.decision.key, choice: "Ship", reason: "" },
    });
    await vi.waitFor(() => {
      const views = link.received.flatMap((message) =>
        message.type === "view" ? [message.view] : [],
      );
      expect(views.some((view) => view.problem === "The screen is locked.")).toBe(true);
    });
    expect(state.answer).not.toHaveBeenCalled();
    expect(
      link.received.some(
        (message) =>
          message.type === "view" &&
          message.view.locked === true &&
          message.view.decision?.title === null,
      ),
    ).toBe(true);
  });
});
