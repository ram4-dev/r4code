import { expect, test } from "./fixtures.ts";
import { callMcpTool } from "./mcp.ts";
import { answerWorkflowQuestion } from "./server-api.ts";

function mcpSuccess(result: Awaited<ReturnType<typeof callMcpTool>>): unknown {
  if (!result.isError) return result.structuredContent;
  const detail = result.content
    .map((part) => part.text)
    .filter((text): text is string => text !== undefined)
    .join(" ");
  throw new Error(`MCP tool failed: ${detail || "no content"}`);
}

test("a stale workflow answer after another session won says someone answered it first", async ({
  browser,
  e2e,
  pairingUrl,
}) => {
  const context = await browser.newContext({
    baseURL: e2e.origin,
    viewport: { width: 1280, height: 800 },
    storageState: { cookies: [], origins: [] },
  });
  try {
    const page = await context.newPage();
    let holdWorkflowUpdates = false;
    let workflowSubscription: string | number | undefined;
    await page.routeWebSocket(
      (url) => url.pathname === "/ws",
      (ws) => {
        const server = ws.connectToServer();
        ws.onMessage((message) => {
          const text = typeof message === "string" ? message : message.toString("utf8");
          try {
            const frame = JSON.parse(text) as {
              readonly _tag?: string;
              readonly id?: string | number;
              readonly tag?: string;
            };
            if (frame._tag === "Request" && frame.tag === "workflows.subscribe") {
              workflowSubscription = frame.id;
            }
          } catch {
            // Not JSON: forward it untouched.
          }
          server.send(message);
        });
        server.onMessage((message) => {
          const text = typeof message === "string" ? message : message.toString("utf8");
          if (holdWorkflowUpdates && workflowSubscription !== undefined) {
            try {
              const frame = JSON.parse(text) as {
                readonly _tag?: string;
                readonly requestId?: string | number;
              };
              if (
                (frame._tag === "Chunk" || frame._tag === "Exit") &&
                frame.requestId === workflowSubscription
              ) {
                return;
              }
            } catch {
              // Not JSON: forward it untouched.
            }
          }
          ws.send(message);
        });
      },
    );

    await page.goto(pairingUrl);
    await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
    await expect(page).not.toHaveURL(/\/pair(?:\?|$)/);

    const started = mcpSuccess(
      await callMcpTool({
        home: e2e.home,
        origin: e2e.origin,
        tool: "t3_workflow",
        args: {
          action: "start",
          workflow: "e2e-answer",
          input: {},
          idempotencyKey: "e2e-answer-close",
        },
      }),
    ) as { readonly run: { readonly runId: string } };
    const runId = started.run.runId;

    await page.goto("/workflows");
    await expect(page.getByText("Ship E2E?", { exact: true }).first()).toBeVisible({
      timeout: 30_000,
    });
    const listed = mcpSuccess(
      await callMcpTool({
        home: e2e.home,
        origin: e2e.origin,
        tool: "t3_workflow",
        args: { action: "questions" },
      }),
    ) as {
      readonly questions?: ReadonlyArray<{
        readonly runId: string;
        readonly name: string;
        readonly askedAt: string;
      }>;
    };
    const question = listed.questions?.find((candidate) => candidate.runId === runId);
    if (question === undefined) throw new Error("The workflow question was not listed.");

    holdWorkflowUpdates = true;
    await answerWorkflowQuestion(e2e.home, e2e.origin, {
      runId,
      name: question.name,
      askedAt: question.askedAt,
      choice: "Ship",
    });

    await page.getByRole("button", { name: /Hold/ }).first().click();
    await expect(
      page.getByText(/Not answered: This question is no longer open: someone answered it first/),
    ).toBeVisible();
    await expect(page.getByText(/answered, withdrawn or timed out/)).toHaveCount(0);

    holdWorkflowUpdates = false;
    await page.reload();
    await expect(page.getByText("Ship E2E?", { exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
