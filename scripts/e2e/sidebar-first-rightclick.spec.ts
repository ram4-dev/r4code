import { expect, test } from "./fixtures.ts";
import { runServerCli } from "./server-api.ts";

test("opens the thread context menu on the first right click without hover", async ({
  page,
  e2e,
  project,
}) => {
  const title = "First right click thread";
  runServerCli(e2e.home, [
    "thread",
    "start",
    project.id,
    title,
    "--title",
    title,
    "--provider",
    "devReplay",
    "--model",
    "showcase",
    "--base-dir",
    e2e.home,
  ]);

  await page.goto("/");
  await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });

  const threadRow = page.getByRole("button", { name: new RegExp(`^${title}`) }).first();
  await expect(threadRow).toBeVisible({ timeout: 30_000 });

  const box = await threadRow.boundingBox();
  expect(box).not.toBeNull();
  if (!box) {
    throw new Error("Expected thread row to have a bounding box");
  }
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ button: "right" });
  await page.mouse.up({ button: "right" });

  await expect(page.getByRole("menuitem", { name: "Rename thread" })).toBeVisible();
});
