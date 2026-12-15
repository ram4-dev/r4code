import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

const boardHandle = (name: string) =>
  name
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 32)
    .replaceAll(/-+$/g, "");

async function openBoard(page: Page, projectTitle: string) {
  await page.goto("/");
  await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(projectTitle, { exact: true }).first()).toBeVisible({
    timeout: 30_000,
  });
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByTestId("command-palette");
  await expect(palette).toBeVisible();
  await page.keyboard.insertText("Open project board");
  await palette.getByText("Open project board", { exact: true }).click();
  await expect(page).toHaveURL(/\/board(?:\?|$)/);
  await expect(page.getByRole("heading", { name: projectTitle })).toBeVisible();
}

test("an editor's bot mention is attributed to the editor and a viewer cannot wake bots", async ({
  page,
  project,
  members,
  memberPage,
}, testInfo) => {
  const editor = members.find((member) => member.role === "editor")!;
  const viewer = members.find((member) => member.role === "viewer")!;
  const suffix = ["Alpha", "Beta", "Gamma"][testInfo.retry] ?? `Retry ${testInfo.retry}`;
  const botName = `Provenance Bot ${suffix}`;
  const botHandle = boardHandle(botName);

  await openBoard(page, project.title);
  const bots = page.getByRole("region", { name: "Bots" });
  await bots.getByRole("button", { name: "New bot" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(botName);
  await dialog.getByLabel("Instructions").fill("Answer board mentions briefly.");
  await dialog.getByRole("button", { name: "Create bot" }).click();
  await expect(bots.getByText(botName).first()).toBeVisible({ timeout: 15_000 });

  const editorPage = await memberPage("editor");
  await openBoard(editorPage, project.title);
  const editorComposer = editorPage.getByLabel("Post to the board");
  await expect(editorComposer).toBeEnabled();
  await editorComposer.click();
  await editorPage.keyboard.insertText("@");
  const suggestion = editorPage.getByRole("option", { name: new RegExp(`@${botHandle}`) }).first();
  await expect(suggestion).toBeVisible({ timeout: 15_000 });
  await suggestion.click();
  const postText = `Editor provenance check ${suffix}`;
  await editorPage.keyboard.insertText(postText);
  await editorPage.getByRole("button", { name: "Post", exact: true }).click();
  await expect(editorPage.getByText(postText).first()).toBeVisible();

  const editorBots = editorPage.getByRole("region", { name: "Bots" });
  const editorBotRow = editorBots.getByRole("listitem").filter({ hasText: botName });
  await expect(editorBotRow).toBeVisible({ timeout: 15_000 });
  await editorBotRow.getByRole("button", { name: "Activity" }).click();
  await expect(editorBotRow.getByText(`${editor.name} mentioned ${botName}`)).toBeVisible({
    timeout: 30_000,
  });
  await expect(editorBotRow.getByText(`${botName} started a run for ${editor.name}`)).toBeVisible({
    timeout: 30_000,
  });

  const viewerPage = await memberPage("viewer");
  await openBoard(viewerPage, project.title);
  const viewerComposer = viewerPage.getByLabel("Post to the board");
  await expect(viewerComposer).toBeDisabled();
  await expect(viewerComposer).toHaveAttribute(
    "placeholder",
    "You can read this board but not post on it.",
  );
  await expect(viewerPage.getByRole("button", { name: "Post", exact: true })).toBeDisabled();
  const viewerBots = viewerPage.getByRole("region", { name: "Bots" });
  await expect(viewerBots.getByRole("button", { name: "New bot" })).toHaveCount(0);
  const viewerBotRow = viewerBots.getByRole("listitem").filter({ hasText: botName });
  await expect(viewerBotRow).toBeVisible({ timeout: 15_000 });
  await viewerBotRow.getByRole("button", { name: "Activity" }).click();
  await expect(viewerBotRow.getByText(`${botName} started a run for ${editor.name}`)).toBeVisible({
    timeout: 30_000,
  });
  await expect(viewerBotRow.getByText(`${viewer.name} mentioned ${botName}`)).toHaveCount(0);
  await expect(viewerBotRow.getByText(new RegExp(`started a run for ${viewer.name}`))).toHaveCount(
    0,
  );

  const ownerBotRow = bots.getByRole("listitem").filter({ hasText: botName });
  await ownerBotRow.getByRole("button", { name: "Archive" }).click();
  await expect(ownerBotRow).toHaveCount(0, { timeout: 15_000 });
});
