import { expect, test } from "./fixtures.ts";

test("opens the project board from Cmd+K, creates a bot, mentions it and shows Activity", async ({
  page,
  project,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Showcase|Replay \(dev\)/).first()).toBeVisible({
    timeout: 30_000,
  });

  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByTestId("command-palette");
  await expect(palette).toBeVisible();
  await page.keyboard.insertText("Open project board");
  await palette.getByText("Open project board", { exact: true }).click();
  await expect(page).toHaveURL(/\/board(?:\?|$)/);
  await expect(page.getByRole("heading", { name: project.title })).toBeVisible();

  const bots = page.getByRole("region", { name: "Bots" });
  await bots.getByRole("button", { name: "New bot" }).click();

  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Board Buddy");
  await dialog.getByLabel("Instructions").fill("Answer board mentions briefly.");
  await dialog.getByRole("button", { name: "Create bot" }).click();

  await expect(bots.getByText("Board Buddy").first()).toBeVisible({ timeout: 15_000 });

  await page.reload();
  await expect(page.getByRole("heading", { name: project.title })).toBeVisible({ timeout: 30_000 });

  const composer = page.getByLabel("Post to the board");
  await composer.click();
  await page.keyboard.insertText("@");
  const suggestion = page.getByRole("option", { name: /@board-buddy/ }).first();
  await expect(suggestion).toBeVisible({ timeout: 15_000 });
  await suggestion.click();
  await composer.pressSequentially("please check the board");
  await page.getByRole("button", { name: "Post", exact: true }).click();

  await expect(page.getByText(/please check the board/).first()).toBeVisible();

  await page.getByRole("button", { name: "Activity" }).first().click();
  await expect(page.getByText(/mentioned Board Buddy/).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Board Buddy started a run/).first()).toBeVisible({
    timeout: 30_000,
  });
});
