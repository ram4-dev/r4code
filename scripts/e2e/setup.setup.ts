import { expect, test } from "@playwright/test";
import { OWNER_STORAGE_PATH, readE2eState } from "./state.ts";
import { mintOwnerPairingUrl } from "./server-api.ts";

test("pairs the owner browser", async ({ browser }) => {
  const e2e = await readE2eState();
  const pairingUrl = await mintOwnerPairingUrl(e2e.home, e2e.origin);
  const context = await browser.newContext({ baseURL: e2e.origin });
  try {
    const page = await context.newPage();
    await page.goto(pairingUrl);
    await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
    await expect(page).not.toHaveURL(/\/pair(?:\?|$)/);
    await expect(page.getByText(e2e.project.title, { exact: true }).first()).toBeVisible({
      timeout: 30_000,
    });
    await context.storageState({ path: OWNER_STORAGE_PATH });
  } finally {
    await context.close();
  }
});
