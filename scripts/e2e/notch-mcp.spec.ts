import { expect, test } from "./fixtures.ts";
import { connectE2eMcpClient } from "./mcp.ts";
import { installFakeDesktopBridge, type FakeDesktopBridgeControl } from "./notchBridge.ts";

const layout = {
  menuBarHeight: 37,
  width: 460,
  accessibility: "not-granted" as const,
  topBand: { x: 110, y: 0, width: 240, height: 37 },
  bounds: { x: 0, y: 0, width: 460, height: 37 },
};

test("notch Accessibility settings request access and the MCP tool reads the reported state", async ({
  page,
  e2e,
}) => {
  const clientId = "e2e-notch-accessibility";
  await page.addInitScript(installFakeDesktopBridge, { clientId, layout });
  await page.goto(`${e2e.origin}/#/settings/general`);

  const row = page.locator("#notch-accessibility");
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText("Not granted");

  await row.getByRole("button", { name: "Request access" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            globalThis as unknown as { __t3E2eBridge?: FakeDesktopBridgeControl }
          ).__t3E2eBridge?.calls.includes("request-accessibility") ?? false,
      ),
    )
    .toBe(true);
  await expect(row).toContainText("Not granted");

  await page.evaluate(() => {
    (
      globalThis as unknown as { __t3E2eBridge?: FakeDesktopBridgeControl }
    ).__t3E2eBridge?.grantAccessibility();
  });
  await expect(row).toContainText("Granted");

  const mcp = await connectE2eMcpClient(e2e.home, e2e.origin);
  await expect
    .poll(
      async () => {
        const result = await mcp.callTool("t3_notch_accessibility_read", { clientId });
        if (result.isError) return `error:${result.text}`;
        const structured = result.structuredContent as {
          readonly devices: ReadonlyArray<{
            readonly clientId: string;
            readonly state: string;
            readonly attribution: { readonly kind: string };
          }>;
        };
        const device = structured.devices.find((entry) => entry.clientId === clientId);
        return device === undefined ? "missing" : `${device.state}:${device.attribution.kind}`;
      },
      { timeout: 20_000 },
    )
    .toBe("granted:owner");
});
