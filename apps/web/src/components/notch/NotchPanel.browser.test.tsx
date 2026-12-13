import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { NotchPanel } from "./NotchPanel";
import {
  NOTCH_CHANNEL_NAME,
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
function openChannel() {
  const channel = new BroadcastChannel(NOTCH_CHANNEL_NAME);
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

describe("NotchPanel", () => {
  it("draws what the main window decided and reports interactions back", async () => {
    await using screen = await render(<NotchPanel />, {
      // The panel only draws what it is sent; it links and navigates nowhere.
      router: false,
    });
    using link = openChannel();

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
        decision: decision({ title: null, choices: [], canOpenThread: false }),
      }),
    });
    await expect.element(screen.getByRole("status")).toMatchTextContent(/2Decisions hidden/);
    await expect.element(screen.getByText("Deploy to production?")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ship" }).query()).toBeNull();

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
});
