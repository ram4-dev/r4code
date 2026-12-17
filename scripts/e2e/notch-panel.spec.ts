// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import { expect, test } from "./fixtures.ts";
import { startE2eWorkflow } from "./server-api.ts";
import { installFakeDesktopBridge, type FakeDesktopBridgeControl } from "./notchBridge.ts";

const layout = {
  menuBarHeight: 37,
  width: 460,
  accessibility: "not-granted" as const,
  topBand: { x: 110, y: 0, width: 240, height: 37 },
  bounds: { x: 0, y: 0, width: 460, height: 37 },
};

type BridgeWindow = { readonly __t3E2eBridge?: FakeDesktopBridgeControl };

test("notch panel shows and answers a workflow question, hiding it while locked", async ({
  page,
  e2e,
}) => {
  const context = page.context();
  await context.addInitScript(installFakeDesktopBridge, {
    clientId: "e2e-notch-workflow",
    layout,
    channelToken: "e2e-notch-channel",
  });
  await page.goto(e2e.origin);
  await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });

  const title = "Ship the notch";
  startE2eWorkflow(
    e2e.home,
    "notch-decision",
    { title },
    `e2e-notch-question-${NodeCrypto.randomUUID()}`,
  );

  const panel = await context.newPage();
  await panel.goto(`${e2e.origin}/#/notch?channel=e2e-notch-channel`);
  await expect(panel.getByRole("region", { name: "Notch decisions" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(panel.getByRole("heading", { name: title })).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (globalThis as unknown as BridgeWindow).__t3E2eBridge?.showPanelCalls.includes(true) ??
          false,
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const states = (globalThis as unknown as BridgeWindow).__t3E2eBridge?.panelStates ?? [];
        return states.some((state) => state.visible && state.count >= 1);
      }),
    )
    .toBe(true);
  const countBeforeAnswer = await page.evaluate(
    () => (globalThis as unknown as BridgeWindow).__t3E2eBridge?.panelStates.at(-1)?.count ?? 0,
  );
  expect(countBeforeAnswer).toBeGreaterThanOrEqual(1);

  await page.evaluate(() => {
    (globalThis as unknown as BridgeWindow).__t3E2eBridge?.setLocked(true);
  });
  await expect(panel.getByRole("heading", { name: title })).toBeHidden();
  await page.evaluate(() => {
    (globalThis as unknown as BridgeWindow).__t3E2eBridge?.setLocked(false);
  });
  await expect(panel.getByRole("heading", { name: title })).toBeVisible();

  await panel.getByRole("button", { name: "Ship" }).click();
  await expect(panel.getByRole("heading", { name: title })).toBeHidden({ timeout: 20_000 });
  await expect
    .poll(async () => {
      const state = await page.evaluate(() => {
        const control = (globalThis as unknown as BridgeWindow).__t3E2eBridge;
        const last = control?.panelStates.at(-1);
        return {
          hidden: control?.showPanelCalls.includes(false) === true && last?.visible === false,
          count: last?.count ?? 0,
        };
      });
      return countBeforeAnswer === 1 ? state.hidden : state.count === countBeforeAnswer - 1;
    })
    .toBe(true);
});
