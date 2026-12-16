// @effect-diagnostics nodeBuiltinImport:off
import { chromium } from "@playwright/test";
import JSZip from "jszip";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, test } from "./fixtures.ts";
import { sanitizeTestResults } from "./redact.ts";
import { E2E_DIR } from "./state.ts";

test.use({ trace: "off" });

async function readSlots(filePath: string): Promise<Array<string>> {
  const zip = await JSZip.loadAsync(await NodeFS.promises.readFile(filePath));
  const texts: Array<string> = [];
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) {
      continue;
    }
    const buffer = await entry.async("nodebuffer");
    if (buffer.includes(0)) {
      continue;
    }
    const text = buffer.toString("utf8");
    if (Buffer.from(text, "utf8").equals(buffer)) {
      texts.push(text);
    }
  }
  return texts;
}

test("traces of failures redact pairing tokens and session cookies", async ({
  e2e,
  pairingUrl,
}) => {
  const traceDir = NodePath.join(E2E_DIR, "trace-redaction", NodeCrypto.randomUUID());
  const tracePath = NodePath.join(traceDir, "trace.zip");
  NodeFS.mkdirSync(traceDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ baseURL: e2e.origin });
  try {
    await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    const page = await context.newPage();
    await page.goto(pairingUrl);
    await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });

    const token = new URLSearchParams(new URL(pairingUrl).hash.slice(1)).get("token");
    expect(token).toBeTruthy();
    const sessionCookie = (await context.cookies()).find((cookie) =>
      cookie.name.startsWith("t3_session"),
    );
    expect(sessionCookie).toBeDefined();
    const cookieValue = sessionCookie?.value ?? "";

    await expect(page.getByTestId("trace-redaction-missing"))
      .toBeVisible({ timeout: 100 })
      .catch(() => undefined);
    await context.tracing.stop({ path: tracePath });

    const before = await readSlots(tracePath);
    expect(before.some((text) => text.includes(token ?? ""))).toBe(true);
    expect(before.some((text) => text.includes(cookieValue))).toBe(true);

    await sanitizeTestResults(traceDir);

    const after = await readSlots(tracePath);
    expect(after.length).toBeGreaterThan(0);
    expect(after.some((text) => text.includes(token ?? ""))).toBe(false);
    expect(after.some((text) => text.includes(cookieValue))).toBe(false);
    expect(after.some((text) => text.includes("<redacted>"))).toBe(true);
  } finally {
    await context.close();
    await browser.close();
    NodeFS.rmSync(NodePath.join(E2E_DIR, "trace-redaction"), { recursive: true, force: true });
  }
});
