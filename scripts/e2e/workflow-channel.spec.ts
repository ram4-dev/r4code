import { expect, test } from "./fixtures.ts";
import { callMcpTool } from "./mcp.ts";

function mcpSuccess(result: Awaited<ReturnType<typeof callMcpTool>>): unknown {
  if (!result.isError) return result.structuredContent;
  const detail = result.content
    .map((part) => part.text)
    .filter((text): text is string => text !== undefined)
    .join(" ");
  throw new Error(`MCP tool failed: ${detail || "no content"}`);
}

test("workflow channels stay in one project from the Workflows UI and MCP", async ({
  browser,
  e2e,
  pairingUrl,
}, testInfo) => {
  test.setTimeout(90_000);
  const suffix = `${testInfo.testId}-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  const startRun = async (projectId: string, key: string) => {
    const started = mcpSuccess(
      await callMcpTool({
        home: e2e.home,
        origin: e2e.origin,
        tool: "t3_workflow",
        args: {
          action: "start",
          workflow: "e2e-channel",
          input: { projectId, key },
          idempotencyKey: key,
        },
      }),
    ) as { readonly run: { readonly runId: string } };
    return started.run.runId;
  };
  const readRun = async (runId: string) => {
    const read = mcpSuccess(
      await callMcpTool({
        home: e2e.home,
        origin: e2e.origin,
        tool: "t3_workflow",
        args: { action: "read", runId },
      }),
    ) as {
      readonly run: {
        readonly status: string;
        readonly detail: string | null;
        readonly result: unknown;
      };
    };
    return read.run;
  };

  const p1Key = `channel-p1-${suffix}`;
  const p2Key = `channel-p2-${suffix}`;
  const p1RunId = await startRun(e2e.project.id, p1Key);
  await expect
    .poll(async () => (await readRun(p1RunId)).status, { timeout: 30_000 })
    .toBe("waiting");

  const p2RunId = await startRun(e2e.emptyProject.id, p2Key);
  await expect
    .poll(async () => (await readRun(p2RunId)).status, { timeout: 30_000 })
    .toBe("paused");
  const p2Run = await readRun(p2RunId);
  expect(p2Run.detail).toContain("A workflow channel cannot span more than one project.");

  const signalled = mcpSuccess(
    await callMcpTool({
      home: e2e.home,
      origin: e2e.origin,
      tool: "t3_workflow",
      args: {
        action: "signal",
        workflow: "e2e-channel",
        channel: "shared",
        value: "from-mcp",
        signalId: `channel-signal-${suffix}`,
      },
    }),
  ) as { readonly delivery?: string };
  expect(signalled.delivery).toBe("delivered");
  await expect
    .poll(async () => (await readRun(p1RunId)).status, { timeout: 30_000 })
    .toBe("completed");
  expect((await readRun(p1RunId)).result).toBe("from-mcp");

  const context = await browser.newContext({
    baseURL: e2e.origin,
    viewport: { width: 1280, height: 800 },
    storageState: { cookies: [], origins: [] },
  });
  try {
    const page = await context.newPage();
    await page.goto(pairingUrl);
    await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
    await expect(page).not.toHaveURL(/\/pair(?:\?|$)/);
    await page.goto("/workflows");
    const row = page
      .getByRole("option")
      .filter({ hasText: `e2e-channel ${p2Key}` })
      .first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.click();
    await expect(
      page.getByText(/A workflow channel cannot span more than one project\./).first(),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});
