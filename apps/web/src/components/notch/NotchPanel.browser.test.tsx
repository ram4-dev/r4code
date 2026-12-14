import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { NotchPanel } from "./NotchPanel";
import {
  notchChannelName,
  type NotchChannelMessage,
  type NotchDecisionView,
  type NotchView,
} from "./notchChannel";

const decision = (overrides: Partial<NotchDecisionView> = {}): NotchDecisionView => ({
  key: "deploy",
  title: "Deploy to production?",
  position: 1,
  total: 2,
  choices: [
    { value: "Ship", description: null, requireReason: false },
    { value: "Hold", description: "Tell the agent why", requireReason: true },
  ],
  canOpenThread: true,
  canNext: false,
  ...overrides,
});

const view = (
  overrides: Partial<Omit<NotchView, "decision">> & {
    readonly decision?: NotchDecisionView | null;
  } = {},
): NotchView => ({
  expanded: true,
  locked: false,
  count: 2,
  decision: decision(),
  pending: null,
  problem: null,
  menuBarHeight: 38,
  ...overrides,
});

/** The main window's side of the channel, as the panel's test driver. */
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

/** Loads the panel the way the desktop host does: with its channel token in the window URL. */
async function renderPanel(token: string) {
  const url = window.location.href;
  window.location.hash = `#/notch?channel=${token}`;
  try {
    // The panel only draws what it is sent; it links and navigates nowhere.
    return await render(<NotchPanel />, { router: false });
  } finally {
    // The panel read the token when it mounted, so the window need not keep it.
    window.history.replaceState(null, "", url);
  }
}

describe("NotchPanel", () => {
  it("draws what the main window decided and reports interactions back", async () => {
    const token = "panel-token";
    await using screen = await renderPanel(token);
    using link = openChannel(token);

    link.post({ type: "view", view: view() });
    const region = screen.getByRole("region", { name: "Notch decisions" });
    await expect.element(region.getByText("Deploy to production?")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Ship" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Hold/ })).toBeVisible();
    await expect.element(screen.getByText(/1 of 2/)).toBeVisible();

    await screen.getByRole("button", { name: "Ship" }).click();
    await vi.waitFor(() =>
      expect(link.received).toContainEqual({
        type: "interaction",
        interaction: { type: "answer", key: "deploy", choice: "Ship", reason: "" },
      }),
    );

    // A locked screen keeps the count and drops everything that says what the decision is.
    link.post({
      type: "view",
      view: view({
        locked: true,
        decision: decision({ title: null, choices: [], canOpenThread: false, canNext: false }),
      }),
    });
    await expect.element(screen.getByRole("status")).toMatchTextContent(/2Decisions hidden/);
    await expect.element(screen.getByText("Deploy to production?")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ship" }).query()).toBeNull();
    expect(screen.getByRole("button", { name: "Next" }).query()).toBeNull();
    expect(screen.getByRole("button", { name: "Open thread" }).query()).toBeNull();

    // Collapsed, the pill asks the main window to expand, which only it decides.
    link.post({ type: "view", view: view({ expanded: false }) });
    const pill = screen.getByRole("button", { name: "Show decisions" });
    await expect.element(pill).toBeVisible();
    await expect.element(screen.getByText("Deploy to production?")).not.toBeInTheDocument();
    await pill.click();
    await vi.waitFor(() =>
      expect(link.received).toContainEqual({
        type: "interaction",
        interaction: { type: "expand" },
      }),
    );
  });

  it("asks the main window to advance to the next decision", async () => {
    const token = "next-token";
    await using screen = await renderPanel(token);
    using link = openChannel(token);

    link.post({
      type: "view",
      view: view({ decision: decision({ position: 1, total: 2, canNext: true }) }),
    });
    const next = screen.getByRole("button", { name: "Next" });
    await expect.element(next).toBeVisible();
    await next.click();
    await vi.waitFor(() =>
      expect(link.received).toContainEqual({
        type: "interaction",
        interaction: { type: "next" },
      }),
    );
  });

  it("reserves the menu bar once instead of padding the window and spacing it too", async () => {
    const token = "menu-bar-token";
    await using screen = await renderPanel(token);
    using link = openChannel(token);

    link.post({ type: "view", view: view({ menuBarHeight: 38 }) });
    const region = screen.getByRole("region", { name: "Notch decisions" });
    const title = region.getByText("Deploy to production?");
    await expect.element(title).toBeVisible();

    expect(getComputedStyle(region.element()).paddingTop).toBe("0px");
    const offset =
      title.element().getBoundingClientRect().top - region.element().getBoundingClientRect().top;
    expect(offset).toBeGreaterThanOrEqual(38);
  });

  it("offers no next decision nor thread link while the screen is locked", async () => {
    const token = "locked-token";
    await using screen = await renderPanel(token);
    using link = openChannel(token);

    link.post({
      type: "view",
      view: view({
        locked: true,
        decision: decision({ title: null, choices: [], canOpenThread: false, canNext: false }),
      }),
    });
    await expect.element(screen.getByRole("status")).toBeVisible();
    expect(screen.getByRole("button", { name: "Next" }).query()).toBeNull();
    expect(screen.getByRole("button", { name: "Open thread" }).query()).toBeNull();
  });

  it("follows pushed lock changes and never asks the host, whose guard rejects the panel", async () => {
    const token = "pushed-lock-token";
    const listeners: Array<(locked: boolean) => void> = [];
    const getNotchLocked = vi.fn(() => Promise.reject(new Error("untrusted sender")));
    const bridge = {
      getNotchLocked,
      onNotchLockChange: (listener: (locked: boolean) => void) => {
        listeners.push(listener);
        return () => {};
      },
    };
    Object.defineProperty(window, "desktopBridge", { value: bridge, configurable: true });
    try {
      await using screen = await renderPanel(token);
      using link = openChannel(token);
      link.post({ type: "view", view: view() });
      // An unlocked view draws even though the panel's own query would be rejected.
      await expect.element(screen.getByText("Deploy to production?")).toBeVisible();
      expect(getNotchLocked).not.toHaveBeenCalled();
      listeners[0]!(true);
      await expect.element(screen.getByText("Deploy to production?")).not.toBeInTheDocument();
      await expect.element(screen.getByRole("button", { name: "Ship" })).not.toBeInTheDocument();
      listeners[0]!(false);
      await expect.element(screen.getByText("Deploy to production?")).toBeVisible();
    } finally {
      delete (window as { desktopBridge?: unknown }).desktopBridge;
    }
  });
});
