import { expect, test } from "./fixtures.ts";

test("pairing opens the app, creates a thread and sends a message", async ({
  browser,
  e2e,
  project,
  pairingUrl,
}) => {
  const context = await browser.newContext({
    baseURL: e2e.origin,
    viewport: { width: 1280, height: 800 },
  });
  try {
    const page = await context.newPage();
    await page.goto(pairingUrl);
    await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
    await expect(page).not.toHaveURL(/\/pair(?:\?|$)/);
    await expect(page.getByText(project.title, { exact: true }).first()).toBeVisible({
      timeout: 30_000,
    });

    await page.getByTestId("composer-editor").click();
    await page.keyboard.insertText("Hello from the E2E smoke test");
    await page.keyboard.press("Enter");

    await expect(page.getByText(/I added/).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText(/Hello from the E2E smoke test/).first()).toBeVisible();

    await expect(page).not.toHaveURL(/\/pair(?:\?|$)/);
    await expect.poll(() => new URL(page.url()).pathname).not.toBe("/");
    expect(new URL(page.url()).pathname.length).toBeGreaterThan(1);

    await page.reload();
    await expect(page.getByText(/Hello from the E2E smoke test/).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText(/I added/).first()).toBeVisible({
      timeout: 30_000,
    });
  } finally {
    await context.close();
  }
});
