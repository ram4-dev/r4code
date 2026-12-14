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

describe("NotchDecisionCoordinator", () => {
  it("sends only the first answer when two arrive back-to-back for one decision", async () => {
    state.answer.mockReset();
    state.answer.mockResolvedValue({ _tag: "Success" });

    let lock: Promise<boolean> = Promise.resolve(false);
    const bridge = {
      showNotchPanel: (visible: boolean) => Promise.resolve(visible ? "coord-token" : null),
      setNotchPanel: () => Promise.resolve(),
      getNotchLocked: vi.fn(() => lock),
      onNotchLockChange: () => () => {},
      getNotchLayout: () => Promise.resolve({ menuBarHeight: 38, width: 220 }),
    };
    using _bridge = stubGlobal("desktopBridge", bridge);
    await using _screen = await render(<NotchDecisionCoordinator />);
    using link = openChannel("coord-token");

    await vi.waitFor(() => {
      link.post({ type: "ready" });
      expect(
        link.received.some((message) => message.type === "view" && message.view.locked === false),
      ).toBe(true);
    });

    const lockCallsBefore = bridge.getNotchLocked.mock.calls.length;
    let releaseLock!: (locked: boolean) => void;
    lock = new Promise<boolean>((resolve) => {
      releaseLock = resolve;
    });

    const viewsBefore = link.received.filter((message) => message.type === "view").length;
    link.post({
      type: "interaction",
      interaction: { type: "answer", key: state.decision.key, choice: "Ship", reason: "" },
    });
    link.post({
      type: "interaction",
      interaction: { type: "answer", key: state.decision.key, choice: "Hold", reason: "" },
    });
    link.post({ type: "ready" });
    await vi.waitFor(() =>
      expect(link.received.filter((message) => message.type === "view").length).toBeGreaterThan(
        viewsBefore,
      ),
    );

    expect(state.answer).not.toHaveBeenCalled();
    expect(bridge.getNotchLocked).toHaveBeenCalledTimes(lockCallsBefore + 1);

    releaseLock(false);
    await vi.waitFor(() => {
      expect(state.answer).toHaveBeenCalledTimes(1);
      expect(
        link.received.some((message) => message.type === "view" && message.view.decision === null),
      ).toBe(true);
    });

    expect(state.answer).toHaveBeenCalledTimes(1);
    expect(state.answer).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ choice: "Ship" }),
      }),
    );
  });
});
