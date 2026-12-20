import type { Locator, Page, TestInfo } from "@playwright/test";
import { ProjectBotResult, ProjectBotsSnapshot } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { expect, test } from "./fixtures.ts";
import { callMcpTool, type McpToolCallResult } from "./mcp.ts";

const SUFFIXES = ["Alpha", "Beta", "Gamma", "Delta"] as const;
const suffixFor = (testInfo: TestInfo) => SUFFIXES[testInfo.retry] ?? `Retry ${testInfo.retry}`;

const boardHandle = (name: string) =>
  name
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 32)
    .replaceAll(/-+$/g, "");

const decodeBotResult = Schema.decodeUnknownSync(ProjectBotResult);
const decodeBotsSnapshot = Schema.decodeUnknownSync(ProjectBotsSnapshot);

function sidebarBots(page: Page): Locator {
  return page.getByRole("region", { name: "Bots" });
}

async function expandProjectBots(page: Page, projectTitle: string): Promise<Locator> {
  const bots = sidebarBots(page);
  const header = bots.getByRole("button", { name: projectTitle });
  await expect(header).toBeVisible({ timeout: 30_000 });
  if ((await header.getAttribute("aria-expanded")) !== "true") {
    await header.click();
  }
  await expect(header).toHaveAttribute("aria-expanded", "true");
  return bots;
}

function botRow(bots: Locator, botName: string): Locator {
  return bots.getByText(botName, { exact: true }).locator("xpath=ancestor::li[1]");
}

function expectMcpSuccess(result: McpToolCallResult): void {
  if (!result.isError) return;
  const detail = result.content
    .map((part) => part.text)
    .filter((text): text is string => text !== undefined)
    .join(" ");
  throw new Error(`MCP tool failed: ${detail || "no content"}`);
}

function mcpToolText(result: McpToolCallResult): string {
  return result.content
    .map((part) => part.text)
    .filter((text): text is string => text !== undefined)
    .join(" ");
}

test("owner manages sidebar bots, mentions one to open its thread, and viewers see read-only rows", async ({
  page,
  project,
  e2e,
  memberPage,
}, testInfo) => {
  const suffix = suffixFor(testInfo);
  const createdName = `Sidebar Bot ${suffix}`;
  const botName = `Sidebar Bot Edited ${suffix}`;
  const botHandle = boardHandle(botName);

  await page.goto("/");
  await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(project.title, { exact: true }).first()).toBeVisible({
    timeout: 30_000,
  });

  const bots = await expandProjectBots(page, project.title);
  const newBot = bots.getByRole("button", { name: "New bot", exact: true });
  await expect(newBot).toBeVisible({ timeout: 30_000 });
  await newBot.click();

  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(createdName);
  await dialog.getByLabel("Instructions").fill("Answer sidebar mentions briefly.");
  await dialog.getByRole("button", { name: "Create bot", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const row = botRow(bots, createdName);
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "Archive", exact: true })).toBeVisible();

  await row.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(row.getByText("Paused", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(row.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
  await row.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(row.getByText("Active", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(row.getByRole("button", { name: "Pause", exact: true })).toBeVisible();

  await row.getByRole("button", { name: "Edit", exact: true }).click();
  const editDialog = page.getByRole("dialog");
  await expect(editDialog.getByRole("heading", { name: `Edit ${createdName}` })).toBeVisible();
  await editDialog.getByLabel("Name").fill(botName);
  await editDialog.getByLabel("Instructions").fill("Answer edited sidebar mentions briefly.");
  await editDialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editDialog).toHaveCount(0);
  const editedRow = botRow(bots, botName);
  await expect(editedRow).toBeVisible({ timeout: 15_000 });
  await expect(botRow(bots, createdName)).toHaveCount(0);

  await editedRow.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(botRow(bots, botName)).toHaveCount(0, { timeout: 15_000 });
  const showArchived = bots.getByRole("button", { name: /^Show archived \(\d+\)$/ });
  await expect(showArchived).toBeVisible();
  await showArchived.click();
  const archivedRow = botRow(bots, botName);
  await expect(archivedRow).toBeVisible({ timeout: 15_000 });
  await expect(archivedRow.getByText("Archived", { exact: true })).toBeVisible();
  await expect(archivedRow.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  await expect(archivedRow.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
  await archivedRow.getByRole("button", { name: "Restore", exact: true }).click();
  const restoredRow = botRow(bots, botName);
  await expect(restoredRow.getByText("Active", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(restoredRow.getByRole("button", { name: "Edit", exact: true })).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByTestId("command-palette");
  await expect(palette).toBeVisible();
  await page.keyboard.insertText("Open project board");
  await palette.getByText("Open project board", { exact: true }).click();
  await expect(page).toHaveURL(/\/board(?:\?|$)/);
  await expect(page.getByRole("heading", { name: project.title })).toBeVisible();

  const composer = page.getByLabel("Post to the board");
  await composer.click();
  await page.keyboard.insertText("@");
  const suggestion = page.getByRole("option", { name: new RegExp(`@${botHandle}`) }).first();
  await expect(suggestion).toBeVisible({ timeout: 15_000 });
  await suggestion.click();
  const postText = `Sidebar mention check ${suffix}`;
  await page.keyboard.insertText(postText);
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.getByText(postText).first()).toBeVisible();

  await page.goto("/");
  await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
  const botsAfterRun = await expandProjectBots(page, project.title);
  const rowAfterRun = botRow(botsAfterRun, botName);
  await expect(rowAfterRun).toBeVisible({ timeout: 15_000 });
  const runLink = rowAfterRun.getByRole("link", { name: "Open thread" });
  await expect(runLink).toBeVisible({ timeout: 30_000 });

  const href = await runLink.getAttribute("href");
  expect(href).not.toBeNull();
  const threadUrl = new URL(href!, e2e.origin);
  const segments = threadUrl.pathname.split("/");
  expect(segments).toHaveLength(3);
  expect(decodeURIComponent(segments[1]!)).toBe(e2e.environmentId);

  await runLink.click();
  await expect(page).toHaveURL(threadUrl.href);
  await expect(page.getByText(/This is a bot's thread\./)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("composer-editor")).toHaveCount(0);

  const viewerPage = await memberPage("viewer");
  await viewerPage.goto("/");
  await expect(viewerPage.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
  const viewerBots = await expandProjectBots(viewerPage, project.title);
  const viewerRow = botRow(viewerBots, botName);
  await expect(viewerRow).toBeVisible({ timeout: 15_000 });
  await expect(viewerRow.getByRole("link", { name: "Open thread" })).toBeVisible({
    timeout: 30_000,
  });
  for (const name of ["New bot", "Create bot", "Edit", "Pause", "Resume", "Archive", "Restore"]) {
    await expect(viewerBots.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
});

test("MCP bot tools create, list, update and pause a bot that the sidebar reflects", async ({
  page,
  project,
  e2e,
}, testInfo) => {
  const suffix = suffixFor(testInfo);
  const originalName = `Mcp Bot ${suffix}`;
  const renamedName = `Mcp Bot Renamed ${suffix}`;
  const settings = {
    modelSelection: { instanceId: "devReplay", model: "showcase" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    toolOverrides: { mcpServers: {} },
    credentialRefs: [],
    maxConcurrentRuns: 1,
  };

  const createResult = await callMcpTool({
    home: e2e.home,
    origin: e2e.origin,
    tool: "t3_bot_create",
    args: {
      projectId: project.id,
      name: originalName,
      instructions: "Answer project questions from the board.",
      ...settings,
    },
  });
  expectMcpSuccess(createResult);
  const created = decodeBotResult(createResult.structuredContent);
  expect(created.bot.name).toBe(originalName);
  expect(created.bot.projectId).toBe(project.id);
  const botId = created.bot.botId;

  const listResult = await callMcpTool({
    home: e2e.home,
    origin: e2e.origin,
    tool: "t3_bot_list",
    args: { projectId: project.id, environmentId: e2e.environmentId },
  });
  expectMcpSuccess(listResult);
  const listed = decodeBotsSnapshot(listResult.structuredContent);
  expect(listed.bots.some((bot) => bot.botId === botId && bot.name === originalName)).toBe(true);

  const updateResult = await callMcpTool({
    home: e2e.home,
    origin: e2e.origin,
    tool: "t3_bot_update",
    args: {
      projectId: project.id,
      botId,
      name: renamedName,
      instructions: "Updated instructions for the MCP bot.",
      ...settings,
    },
  });
  expectMcpSuccess(updateResult);
  const updated = decodeBotResult(updateResult.structuredContent);
  expect(updated.bot.name).toBe(renamedName);
  expect(updated.bot.instructions).toBe("Updated instructions for the MCP bot.");

  const refusal = await callMcpTool({
    home: e2e.home,
    origin: e2e.origin,
    tool: "t3_bot_set_status",
    args: { projectId: project.id, botId: "missing-bot", status: "active" },
  });
  expect(refusal.isError).toBe(true);
  expect(mcpToolText(refusal)).toContain("not part of this project");

  const pauseResult = await callMcpTool({
    home: e2e.home,
    origin: e2e.origin,
    tool: "t3_bot_set_status",
    args: { projectId: project.id, botId, status: "paused" },
  });
  expectMcpSuccess(pauseResult);
  const paused = decodeBotResult(pauseResult.structuredContent);
  expect(paused.bot.status).toBe("paused");

  const finalListResult = await callMcpTool({
    home: e2e.home,
    origin: e2e.origin,
    tool: "t3_bot_list",
    args: { projectId: project.id },
  });
  expectMcpSuccess(finalListResult);
  const finalList = decodeBotsSnapshot(finalListResult.structuredContent);
  const listedBot = finalList.bots.find((bot) => bot.botId === botId);
  expect(listedBot?.name).toBe(renamedName);
  expect(listedBot?.status).toBe("paused");

  await page.goto("/");
  await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
  const bots = await expandProjectBots(page, project.title);
  const row = botRow(bots, renamedName);
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row.getByText("Paused", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(row.getByRole("button", { name: "Resume", exact: true })).toBeVisible();

  const archiveResult = await callMcpTool({
    home: e2e.home,
    origin: e2e.origin,
    tool: "t3_bot_set_status",
    args: { projectId: project.id, botId, status: "archived" },
  });
  expectMcpSuccess(archiveResult);
  const archived = decodeBotResult(archiveResult.structuredContent);
  expect(archived.bot.status).toBe("archived");

  const archivedListResult = await callMcpTool({
    home: e2e.home,
    origin: e2e.origin,
    tool: "t3_bot_list",
    args: { projectId: project.id },
  });
  expectMcpSuccess(archivedListResult);
  const archivedList = decodeBotsSnapshot(archivedListResult.structuredContent);
  expect(archivedList.bots.find((bot) => bot.botId === botId)?.status).toBe("archived");

  await expect(botRow(bots, renamedName)).toHaveCount(0, { timeout: 15_000 });
  await bots.getByRole("button", { name: /^Show archived \(\d+\)$/ }).click();
  const archivedRow = botRow(bots, renamedName);
  await expect(archivedRow).toBeVisible({ timeout: 15_000 });
  await expect(archivedRow.getByText("Archived", { exact: true })).toBeVisible();
  await expect(archivedRow.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
});
