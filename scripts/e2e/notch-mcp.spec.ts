// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures.ts";
import { connectE2eMcpClient, type E2eMcpClient } from "./mcp.ts";
import { installFakeDesktopBridge, type FakeDesktopBridgeControl } from "./notchBridge.ts";

const uniqueId = (base: string) => `${base}-${NodeCrypto.randomUUID()}`;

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
  const clientId = uniqueId("e2e-notch-accessibility");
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

const readNotchDisplay = async (mcp: E2eMcpClient, clientId: string): Promise<string> => {
  const result = await mcp.callTool("t3_notch_display_read", { clientId });
  if (result.isError) return `error:${result.text}`;
  const structured = result.structuredContent as {
    readonly devices: ReadonlyArray<{
      readonly clientId: string;
      readonly display: string;
      readonly attribution: { readonly kind: string };
    }>;
  };
  const device = structured.devices.find((entry) => entry.clientId === clientId);
  return device === undefined ? "missing" : `${device.display}:${device.attribution.kind}`;
};

const readNotchSettings = async (mcp: E2eMcpClient, clientId: string): Promise<string> => {
  const result = await mcp.callTool("t3_notch_settings_read", { clientId });
  if (result.isError) return `error:${result.text}`;
  const structured = result.structuredContent as {
    readonly devices: ReadonlyArray<{
      readonly clientId: string;
      readonly settings: {
        readonly enabled: boolean;
        readonly surface: string;
        readonly silent: boolean;
        readonly expiryMinutes: number;
      };
      readonly attribution: { readonly kind: string };
    }>;
  };
  const device = structured.devices.find((entry) => entry.clientId === clientId);
  return device === undefined
    ? "missing"
    : `${device.settings.enabled}:${device.settings.surface}:${device.settings.silent}:${device.settings.expiryMinutes}:${device.attribution.kind}`;
};

const lastPanelNotchDisplay = (page: Page) =>
  page.evaluate(
    () =>
      (
        globalThis as unknown as { __t3E2eBridge?: FakeDesktopBridgeControl }
      ).__t3E2eBridge?.panelStates.at(-1)?.notchDisplay ?? "none",
  );

test("notch display changes through MCP reach the desktop app and UI changes return through MCP", async ({
  page,
  e2e,
}) => {
  const clientId = uniqueId("e2e-notch-display");
  await page.addInitScript(installFakeDesktopBridge, { clientId, layout });
  await page.goto(`${e2e.origin}/#/settings/general`);

  const row = page.locator("#notch-display");
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText("Main display");

  const mcp = await connectE2eMcpClient(e2e.home, e2e.origin);
  await expect
    .poll(async () => readNotchDisplay(mcp, clientId), { timeout: 20_000 })
    .toBe("main:owner");

  const set = await mcp.callTool("t3_notch_display_set", {
    clientId,
    display: "automatic",
  });
  expect(set.isError).toBe(false);
  expect(set.structuredContent).toMatchObject({
    device: { clientId, display: "automatic" },
  });

  await expect(row).toContainText("Automatic");
  await expect.poll(() => lastPanelNotchDisplay(page)).toBe("automatic");

  await row.getByRole("combobox", { name: "Notch display" }).click();
  await page.getByRole("option", { name: "Main display" }).click();
  await expect(row).toContainText("Main display");
  await expect.poll(() => lastPanelNotchDisplay(page)).toBe("main");

  await expect
    .poll(async () => readNotchDisplay(mcp, clientId), { timeout: 20_000 })
    .toBe("main:owner");
});

test("notch settings changes through MCP reach Settings and UI changes return through MCP", async ({
  page,
  e2e,
}) => {
  const clientId = uniqueId("e2e-notch-settings");
  await page.addInitScript(installFakeDesktopBridge, { clientId, layout });
  await page.goto(`${e2e.origin}/#/settings/general`);

  const enabledRow = page.locator("#notch-decisions");
  const surfaceRow = page.locator("#notch-decision-surface");
  const silentRow = page.locator("#notch-decision-silence");
  const expiryRow = page.locator("#notch-decision-expiry");
  await expect(surfaceRow).toBeVisible({ timeout: 30_000 });
  await expect(surfaceRow).toContainText("Notch panel");
  await expect(enabledRow.getByRole("switch", { name: "Notch decisions" })).toBeChecked();
  await expect(silentRow.getByRole("switch", { name: "Keep decisions quiet" })).not.toBeChecked();
  await expect(expiryRow).toContainText("1 hour");

  const mcp = await connectE2eMcpClient(e2e.home, e2e.origin);
  await expect
    .poll(async () => readNotchSettings(mcp, clientId), { timeout: 20_000 })
    .toBe("true:notch:false:60:owner");

  const set = await mcp.callTool("t3_notch_settings_set", {
    clientId,
    surface: "both",
    silent: true,
    expiryMinutes: 15,
  });
  expect(set.isError).toBe(false);
  expect(set.structuredContent).toMatchObject({
    device: {
      clientId,
      settings: { enabled: true, surface: "both", silent: true, expiryMinutes: 15 },
    },
  });

  await expect(surfaceRow).toContainText("Both");
  await expect(silentRow.getByRole("switch", { name: "Keep decisions quiet" })).toBeChecked();
  await expect(expiryRow).toContainText("15 minutes");

  await surfaceRow.getByRole("combobox", { name: "Where decisions appear" }).click();
  await page.getByRole("option", { name: "System notifications" }).click();
  await expect(surfaceRow).toContainText("System notifications");
  await expect
    .poll(async () => readNotchSettings(mcp, clientId), { timeout: 20_000 })
    .toBe("true:notifications:true:15:owner");

  await enabledRow.getByRole("switch", { name: "Notch decisions" }).click();
  await expect(enabledRow.getByRole("switch", { name: "Notch decisions" })).not.toBeChecked();
  await expect
    .poll(async () => readNotchSettings(mcp, clientId), { timeout: 20_000 })
    .toBe("false:notifications:true:15:owner");
});

test("a read-only MCP client can read the notch display but cannot change it", async ({
  page,
  e2e,
}) => {
  const clientId = uniqueId("e2e-notch-display-permission");
  await page.addInitScript(installFakeDesktopBridge, { clientId, layout });
  await page.goto(`${e2e.origin}/#/settings/general`);

  const row = page.locator("#notch-display");
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText("Main display");

  const owner = await connectE2eMcpClient(e2e.home, e2e.origin);
  await expect
    .poll(async () => readNotchDisplay(owner, clientId), { timeout: 20_000 })
    .toBe("main:owner");

  const reader = await connectE2eMcpClient(e2e.home, e2e.origin, {
    access: "read-only",
    clientName: "E2E notch reader",
  });
  await expect
    .poll(async () => readNotchDisplay(reader, clientId), { timeout: 20_000 })
    .toBe("main:owner");

  const denied = await reader.callTool("t3_notch_display_set", {
    clientId,
    display: "automatic",
  });
  expect(denied.isError).toBe(true);
  expect(denied.text).toContain("read-only");
  await expect(row).toContainText("Main display");
  await expect
    .poll(async () => readNotchDisplay(owner, clientId), { timeout: 20_000 })
    .toBe("main:owner");

  await expect
    .poll(async () => readNotchSettings(reader, clientId), { timeout: 20_000 })
    .toBe("true:notch:false:60:owner");
  const deniedSettings = await reader.callTool("t3_notch_settings_set", {
    clientId,
    silent: true,
  });
  expect(deniedSettings.isError).toBe(true);
  expect(deniedSettings.text).toContain("read-only");
  await expect(
    page.locator("#notch-decision-silence").getByRole("switch", { name: "Keep decisions quiet" }),
  ).not.toBeChecked();
  await expect
    .poll(async () => readNotchSettings(owner, clientId), { timeout: 20_000 })
    .toBe("true:notch:false:60:owner");
});

test("the owner MCP client cannot change a member's notch display", async ({
  page,
  memberPage,
  e2e,
}) => {
  const ownerClientId = uniqueId("e2e-notch-owner");
  await page.addInitScript(installFakeDesktopBridge, { clientId: ownerClientId, layout });
  await page.goto(`${e2e.origin}/#/settings/general`);
  await expect(page.locator("#notch-display")).toContainText("Main display");

  const member = await memberPage("editor");
  const memberClientId = uniqueId("e2e-notch-member");
  await member.addInitScript(installFakeDesktopBridge, { clientId: memberClientId, layout });
  await member.goto(`${e2e.origin}/#/settings/general`);
  const memberRow = member.locator("#notch-display");
  await expect(memberRow).toBeVisible({ timeout: 30_000 });
  await expect(memberRow).toContainText("Main display");

  const owner = await connectE2eMcpClient(e2e.home, e2e.origin);
  await expect
    .poll(async () => readNotchDisplay(owner, memberClientId), { timeout: 20_000 })
    .toBe("main:member");

  const denied = await owner.callTool("t3_notch_display_set", {
    clientId: memberClientId,
    display: "automatic",
  });
  expect(denied.isError).toBe(true);
  expect(denied.text).toContain("another user");
  await expect(memberRow).toContainText("Main display");
  await expect
    .poll(async () => readNotchDisplay(owner, memberClientId), { timeout: 20_000 })
    .toBe("main:member");

  await expect
    .poll(async () => readNotchSettings(owner, memberClientId), { timeout: 20_000 })
    .toBe("true:notch:false:60:member");
  const deniedSettings = await owner.callTool("t3_notch_settings_set", {
    clientId: memberClientId,
    silent: true,
  });
  expect(deniedSettings.isError).toBe(true);
  expect(deniedSettings.text).toContain("another user");
  await expect(
    member.locator("#notch-decision-silence").getByRole("switch", { name: "Keep decisions quiet" }),
  ).not.toBeChecked();
  await expect
    .poll(async () => readNotchSettings(owner, memberClientId), { timeout: 20_000 })
    .toBe("true:notch:false:60:member");
});
