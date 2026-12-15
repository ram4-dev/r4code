import { expect, test } from "./fixtures.ts";
import { runServerCli } from "./server-api.ts";

test("discovers an empty project's board and shows read-only copy to viewers", async ({
  page,
  e2e,
  emptyProject,
  memberPage,
}) => {
  runServerCli(e2e.home, [
    "thread",
    "start",
    emptyProject.id,
    "Board entry thread",
    "--title",
    "Board entry thread",
    "--provider",
    "devReplay",
    "--model",
    "showcase",
    "--base-dir",
    e2e.home,
  ]);

  await page.goto("/");
  await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Showcase|Replay \(dev\)/).first()).toBeVisible({
    timeout: 30_000,
  });

  const threadButton = page.getByRole("button", { name: /^Board entry thread, Done/ }).first();
  await expect(threadButton).toBeVisible({ timeout: 30_000 });

  const boardUrl = new RegExp(`/board\\?(?:.*&)?project=${emptyProject.id}(?:&|$)`);
  const ownerBots = page.getByRole("region", { name: "Bots" });

  const openThreadMenu = async () => {
    await threadButton.hover();
    await expect(
      page.locator('[data-slot="tooltip-popup"]').filter({ hasText: emptyProject.title }),
    ).toBeVisible();
    await threadButton.click({ button: "right" });
  };

  await openThreadMenu();
  const openBoardItem = page.getByRole("menuitem", { name: "Open board" });
  await expect(openBoardItem).toBeVisible();
  await openBoardItem.click();
  await expect(page).toHaveURL(boardUrl);
  await expect(page.getByRole("heading", { name: emptyProject.title })).toBeVisible();
  await expect(ownerBots.getByText(/Choose New bot to create one/)).toBeVisible();
  await expect(ownerBots.getByRole("button", { name: "New bot" })).toBeVisible();
  await expect(
    page.getByText(/Nothing here yet\. Post to the people on this project/),
  ).toBeVisible();

  await page.goto("/");
  await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("combobox", { name: "Projects" }).click();
  const openBoard = page.getByRole("button", { name: `Open board for ${emptyProject.title}` });
  await expect(openBoard).toBeVisible();
  await openBoard.click();
  await expect(page).toHaveURL(boardUrl);
  await expect(page.getByRole("heading", { name: emptyProject.title })).toBeVisible();
  await expect(ownerBots.getByText(/Choose New bot to create one/)).toBeVisible();
  await expect(ownerBots.getByRole("button", { name: "New bot" })).toBeVisible();
  await expect(
    page.getByText(/Nothing here yet\. Post to the people on this project/),
  ).toBeVisible();

  const viewer = await memberPage("viewer");
  await viewer.goto(`/board?env=${e2e.environmentId}&project=${emptyProject.id}`);
  await expect(viewer.getByRole("heading", { name: emptyProject.title })).toBeVisible();
  const viewerBots = viewer.getByRole("region", { name: "Bots" });
  await expect(
    viewerBots.getByText(/an editor can mention it on the board with @name to run it\./),
  ).toBeVisible();
  await expect(viewerBots.getByRole("button", { name: "New bot" })).toHaveCount(0);
  await expect(
    viewer.getByText("Nothing here yet. You can read this board but not post on it."),
  ).toBeVisible();
  await expect(viewer.getByLabel("Post to the board")).toBeDisabled();

  await ownerBots.getByRole("button", { name: "New bot" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Discovery Bot");
  await dialog.getByLabel("Instructions").fill("Answer board mentions briefly.");
  await dialog.getByRole("button", { name: "Create bot" }).click();
  await expect(ownerBots.getByText("Discovery Bot").first()).toBeVisible({ timeout: 15_000 });

  const discoveryRow = ownerBots.getByRole("listitem").filter({ hasText: "Discovery Bot" });
  await discoveryRow.getByRole("button", { name: "Archive" }).click();
  await openThreadMenu();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(threadButton).toHaveCount(0);
});
