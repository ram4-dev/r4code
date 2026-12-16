import type { Page, TestInfo } from "@playwright/test";
import { ProjectBotResult, ProjectBotsSnapshot } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { expect, test } from "./fixtures.ts";
import { callMcpTool, type McpToolCallResult } from "./mcp.ts";

const SUFFIXES = ["Alpha", "Beta", "Gamma", "Delta"] as const;
const suffixFor = (testInfo: TestInfo) => SUFFIXES[testInfo.retry] ?? `Retry ${testInfo.retry}`;

const BOT_ANSWER_OTHER_MEMBER =
  "Only the person who mentioned the bot or the owner can answer its run.";

const decodeBotResult = Schema.decodeUnknownSync(ProjectBotResult);
const decodeBotsSnapshot = Schema.decodeUnknownSync(ProjectBotsSnapshot);

const boardHandle = (name: string) =>
  name
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 32)
    .replaceAll(/-+$/g, "");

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

function pendingRequestIds(result: McpToolCallResult): ReadonlyArray<string> {
  expectMcpSuccess(result);
  const structured = result.structuredContent as {
    readonly requestIds?: ReadonlyArray<string>;
  } | null;
  return structured?.requestIds ?? [];
}

async function openBoard(page: Page, projectTitle: string): Promise<void> {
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

test("a linked MCP client cannot answer a bot run's question as the owner", async ({
  page,
  project,
  e2e,
}, testInfo) => {
  test.setTimeout(90_000);
  const suffix = suffixFor(testInfo);
  const botName = `Asker Bot ${suffix}`;
  const botHandle = boardHandle(botName);
  const postText = `Ask the owner about the fixture ${suffix}`;
  const answers = { schema_vs_ui_flexibility: "Strict schemas (Recommended)" };

  const createResult = await callMcpTool({
    home: e2e.home,
    origin: e2e.origin,
    tool: "t3_bot_create",
    args: {
      projectId: project.id,
      name: botName,
      instructions: "Ask the board before answering.",
      modelSelection: { instanceId: "devReplay", model: "question" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      toolOverrides: { mcpServers: {} },
      credentialRefs: [],
      maxConcurrentRuns: 1,
    },
  });
  expectMcpSuccess(createResult);
  const bot = decodeBotResult(createResult.structuredContent).bot;

  await openBoard(page, project.title);
  const composer = page.getByLabel("Post to the board");
  await composer.click();
  await page.keyboard.insertText("@");
  const suggestion = page.getByRole("option", { name: new RegExp(`@${botHandle}`) }).first();
  await expect(suggestion).toBeVisible({ timeout: 15_000 });
  await suggestion.click();
  await page.keyboard.insertText(postText);
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.getByText(postText).first()).toBeVisible();

  let threadId: string | null = null;
  await expect
    .poll(
      async () => {
        const list = await callMcpTool({
          home: e2e.home,
          origin: e2e.origin,
          tool: "t3_bot_list",
          args: { projectId: project.id },
        });
        if (list.isError) return null;
        const snapshot = decodeBotsSnapshot(list.structuredContent);
        const run = snapshot.runs.find(
          (candidate) => candidate.botId === bot.botId && candidate.threadId !== null,
        );
        threadId = run?.threadId ?? null;
        return threadId;
      },
      { timeout: 30_000 },
    )
    .not.toBeNull();
  if (threadId === null) throw new Error("The bot run did not start a thread.");

  let requestId: string | null = null;
  await expect
    .poll(
      async () => {
        if (threadId === null) return null;
        const list = await callMcpTool({
          home: e2e.home,
          origin: e2e.origin,
          tool: "t3_pending_request",
          args: { action: "list", threadId },
        });
        requestId = pendingRequestIds(list)[0] ?? null;
        return requestId;
      },
      { timeout: 30_000 },
    )
    .not.toBeNull();
  if (requestId === null) throw new Error("The bot run did not ask a question.");

  const linkedCallers = [
    { linked: true as const },
    {
      linked: true as const,
      senderThread: {
        environmentId: "environment:peer",
        threadId: "thread:peer",
        title: "Peer thread",
      },
    },
  ];
  for (const caller of linkedCallers) {
    const refused = await callMcpTool({
      home: e2e.home,
      origin: e2e.origin,
      tool: "t3_pending_request",
      args: { action: "respond", threadId, requestId, answers },
      ...caller,
    });
    expect(refused.isError).toBe(true);
    expect(mcpToolText(refused)).toContain(BOT_ANSWER_OTHER_MEMBER);
    const stillPending = await callMcpTool({
      home: e2e.home,
      origin: e2e.origin,
      tool: "t3_pending_request",
      args: { action: "list", threadId },
    });
    expect(pendingRequestIds(stillPending)).toContain(requestId);
  }

  const answered = await callMcpTool({
    home: e2e.home,
    origin: e2e.origin,
    tool: "t3_pending_request",
    args: { action: "respond", threadId, requestId, answers },
  });
  expectMcpSuccess(answered);

  await expect
    .poll(
      async () => {
        const list = await callMcpTool({
          home: e2e.home,
          origin: e2e.origin,
          tool: "t3_bot_list",
          args: { projectId: project.id },
        });
        if (list.isError) return null;
        const snapshot = decodeBotsSnapshot(list.structuredContent);
        const run = snapshot.runs.find(
          (candidate) => candidate.botId === bot.botId && candidate.threadId === threadId,
        );
        return run?.status ?? null;
      },
      { timeout: 30_000 },
    )
    .toBe("completed");

  await page.goto(`/threads/${e2e.environmentId}/${threadId}`);
  await expect(page.getByText(/This is a bot's thread\./)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("plan questions fixture complete").first()).toBeVisible({
    timeout: 30_000,
  });

  const archived = await callMcpTool({
    home: e2e.home,
    origin: e2e.origin,
    tool: "t3_bot_set_status",
    args: { projectId: project.id, botId: bot.botId, status: "archived" },
  });
  expectMcpSuccess(archived);
});
