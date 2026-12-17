// @effect-diagnostics globalFetch:off
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { callMcpTool, type McpToolCallResult } from "./mcp.ts";
import { listProjectMembers, removeProjectMember, upsertProjectMember } from "./server-api.ts";

const SUFFIXES = ["Alpha", "Beta", "Gamma", "Delta"] as const;
const suffixFor = (testInfo: TestInfo) => SUFFIXES[testInfo.retry] ?? `Retry ${testInfo.retry}`;

interface HookEntry {
  readonly workflow: string;
  readonly name: string;
  readonly path: string;
}

function toolText(result: McpToolCallResult): string {
  return result.content
    .map((part) => part.text)
    .filter((text): text is string => text !== undefined)
    .join(" ");
}

function expectMcpSuccess(result: McpToolCallResult, label: string): void {
  if (!result.isError) return;
  throw new Error(`${label} failed: ${toolText(result) || "no content"}`);
}

function structured<T>(result: McpToolCallResult, label: string): T {
  expectMcpSuccess(result, label);
  if (result.structuredContent !== undefined && typeof result.structuredContent === "object") {
    return result.structuredContent as T;
  }
  return JSON.parse(toolText(result)) as T;
}

async function mcpHooks(e2e: {
  readonly home: string;
  readonly origin: string;
}): Promise<ReadonlyArray<HookEntry>> {
  const result = await callMcpTool({
    home: e2e.home,
    origin: e2e.origin,
    tool: "t3_workflow",
    args: { action: "hooks" },
  });
  return structured<{ readonly hooks: ReadonlyArray<HookEntry> }>(result, "t3_workflow hooks")
    .hooks;
}

async function mcpRuns(e2e: {
  readonly home: string;
  readonly origin: string;
}): Promise<ReadonlyArray<{ readonly runId: string; readonly workflow: string }>> {
  const result = await callMcpTool({
    home: e2e.home,
    origin: e2e.origin,
    tool: "t3_workflow",
    args: { action: "list" },
  });
  return structured<{
    readonly runs: ReadonlyArray<{ readonly runId: string; readonly workflow: string }>;
  }>(result, "t3_workflow list").runs;
}

async function postHook(
  origin: string,
  path: string,
  delivery: string,
  body: string,
): Promise<{ readonly status: number; readonly json: unknown }> {
  const response = await fetch(`${origin}${path}`, {
    method: "POST",
    headers: {
      "content-type": "text/plain",
      "x-delivery": delivery,
    },
    body,
  });
  const text = await response.text();
  let json: unknown = text;
  if (text.trim().startsWith("{")) {
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
  }
  return { status: response.status, json };
}

async function openWorkflowDefinitions(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByTestId("command-palette");
  await expect(palette).toBeVisible();
  await page.keyboard.insertText("Open workflows");
  await palette.getByText("Open workflows", { exact: true }).first().click();
  await expect(page).toHaveURL(/\/workflows(?:\?|$)/);
  const definitions = page.getByRole("button", { name: "Definitions", exact: true }).first();
  await expect(definitions).toBeVisible({ timeout: 30_000 });
  await definitions.click();
  await expect(page.getByTestId("workflow-hooks-section")).toBeVisible({ timeout: 30_000 });
}

function hookRow(page: Page): Locator {
  return page.getByTestId("workflow-hook-row").filter({ hasText: "e2e-hook" }).first();
}

test("the owner rotates a workflow hook from the UI and MCP, removing a member rotates it again, and viewers see no hooks", async ({
  page,
  e2e,
  project,
  emptyProject,
  pairingUrl,
  memberPage,
}, testInfo) => {
  const suffix = suffixFor(testInfo);
  let temporaryMemberId: string | undefined;
  let temporaryMemberRemoved = false;

  try {
    await page.goto(pairingUrl);
    await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
    await expect(page).not.toHaveURL(/\/pair(?:\?|$)/);
    await openWorkflowDefinitions(page);
    const row = hookRow(page);
    await expect(row).toBeVisible({ timeout: 30_000 });
    const pathInput = row.locator("input");
    const oldPath = await pathInput.inputValue();
    expect(oldPath).toMatch(/^\/api\/hooks\//);

    await row.getByRole("button", { name: /Rotate hook token/ }).click();
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect.poll(() => pathInput.inputValue(), { timeout: 15_000 }).not.toBe(oldPath);
    await expect(
      row.getByText("The previous path stopped working. Copy the new path for your sender."),
    ).toBeVisible();
    const uiPath = await pathInput.inputValue();
    expect(uiPath).toMatch(/^\/api\/hooks\//);
    expect(uiPath).not.toBe(oldPath);

    const runsBeforeOld = await mcpRuns(e2e);
    const stale = await postHook(e2e.origin, oldPath, `e2e-ui-old-${suffix}`, "stale");
    expect(stale.status).toBe(404);
    expect(stale.json).toEqual({ error: "hook_not_found" });
    expect(await mcpRuns(e2e)).toHaveLength(runsBeforeOld.length);

    const accepted = await postHook(e2e.origin, uiPath, `e2e-ui-${suffix}`, "hello from ui");
    expect(accepted.status).toBe(202);
    const acceptedRunId = (accepted.json as { readonly runId?: string }).runId;
    expect(typeof acceptedRunId).toBe("string");
    await expect
      .poll(async () => (await mcpRuns(e2e)).some((run) => run.runId === acceptedRunId), {
        timeout: 15_000,
      })
      .toBe(true);

    const afterUi = await mcpHooks(e2e);
    expect(
      afterUi.find((hook) => hook.workflow === "e2e-hook" && hook.name === "incoming")?.path,
    ).toBe(uiPath);

    const rotateResult = await callMcpTool({
      home: e2e.home,
      origin: e2e.origin,
      tool: "t3_workflow",
      args: { action: "rotate_hook", workflow: "e2e-hook", name: "incoming" },
    });
    const rotated = structured<{ readonly hooks: ReadonlyArray<HookEntry> }>(
      rotateResult,
      "t3_workflow rotate_hook",
    ).hooks[0]!;
    expect(rotated.workflow).toBe("e2e-hook");
    expect(rotated.name).toBe("incoming");
    expect(rotated.path).not.toBe(uiPath);
    const mcpPath = rotated.path;
    expect((await postHook(e2e.origin, uiPath, `e2e-mcp-old-${suffix}`, "stale")).status).toBe(404);
    expect(
      (await postHook(e2e.origin, mcpPath, `e2e-mcp-${suffix}`, "hello from mcp")).status,
    ).toBe(202);

    await page.reload();
    await expect(hookRow(page)).toBeVisible({ timeout: 30_000 });
    await expect(hookRow(page).locator("input")).toHaveValue(mcpPath);

    const viewer = await memberPage("viewer");
    await viewer.goto(page.url());
    await expect(viewer.getByRole("heading", { name: "Definitions", exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(viewer.getByTestId("workflow-hooks-section")).toHaveCount(0);
    await expect(viewer.getByTestId("workflow-hook-row")).toHaveCount(0);

    const temporaryMemberName = `E2E Hook Member ${suffix}`;
    temporaryMemberId = await upsertProjectMember(e2e.home, e2e.origin, {
      name: temporaryMemberName,
      grants: [
        { projectId: project.id, role: "editor" },
        { projectId: emptyProject.id, role: "editor" },
      ],
    });
    const beforeProjectRemoval = await mcpHooks(e2e);
    expect(
      beforeProjectRemoval.find((hook) => hook.workflow === "e2e-hook" && hook.name === "incoming")
        ?.path,
    ).toBe(mcpPath);

    await upsertProjectMember(e2e.home, e2e.origin, {
      memberId: temporaryMemberId,
      name: temporaryMemberName,
      grants: [{ projectId: project.id, role: "editor" }],
    });
    const memberAfterProjectRemoval = (await listProjectMembers(e2e.home, e2e.origin)).find(
      (member) => member.memberId === temporaryMemberId,
    );
    expect(memberAfterProjectRemoval).toBeDefined();
    expect(memberAfterProjectRemoval?.grants).toEqual([{ projectId: project.id, role: "editor" }]);
    const afterProjectRemoval = await mcpHooks(e2e);
    const projectRemovedPath = afterProjectRemoval.find(
      (hook) => hook.workflow === "e2e-hook" && hook.name === "incoming",
    )?.path;
    expect(projectRemovedPath).toBeDefined();
    expect(projectRemovedPath).not.toBe(mcpPath);
    expect(
      (await postHook(e2e.origin, mcpPath, `e2e-project-removed-${suffix}`, "stale")).status,
    ).toBe(404);
    expect(
      (
        await postHook(
          e2e.origin,
          projectRemovedPath!,
          `e2e-project-removed-${suffix}`,
          "after project removal",
        )
      ).status,
    ).toBe(202);

    await removeProjectMember(e2e.home, e2e.origin, temporaryMemberId);
    temporaryMemberRemoved = true;
    temporaryMemberId = undefined;

    const afterRevoke = await mcpHooks(e2e);
    const revokedPath = afterRevoke.find(
      (hook) => hook.workflow === "e2e-hook" && hook.name === "incoming",
    )?.path;
    expect(revokedPath).toBeDefined();
    expect(revokedPath).not.toBe(projectRemovedPath);
    expect(
      (await postHook(e2e.origin, projectRemovedPath!, `e2e-revoked-${suffix}`, "stale")).status,
    ).toBe(404);
    expect(
      (await postHook(e2e.origin, revokedPath!, `e2e-revoked-${suffix}`, "after revoke")).status,
    ).toBe(202);
  } finally {
    if (temporaryMemberId !== undefined && !temporaryMemberRemoved) {
      await removeProjectMember(e2e.home, e2e.origin, temporaryMemberId).catch(() => {});
    }
  }
});
