// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { expect, test } from "./fixtures.ts";
import { callMcpTool, type McpToolCallResult } from "./mcp.ts";
import { updateServerSettings } from "./server-api.ts";

const failureCode = (result: McpToolCallResult) => {
  const part = result.content[0];
  if (!result.isError || part?.type !== "text" || part.text === undefined) return undefined;
  try {
    const parsed = JSON.parse(part.text) as { readonly code?: unknown };
    return typeof parsed.code === "string" ? parsed.code : undefined;
  } catch {
    return undefined;
  }
};

test("t3_workflow refuses linked MCP callers and accepts the owner", async ({ e2e }, testInfo) => {
  test.setTimeout(90_000);
  const suffix = `${testInfo.testId}-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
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
  const linkedInputs = [
    {
      action: "signal",
      workflow: "e2e-mcp-provenance",
      channel: `linked-${suffix}`,
      value: "no",
      signalId: `linked-${suffix}`,
    },
    { action: "resume", runId: "run-e2e-mcp-provenance" },
  ];
  for (const caller of linkedCallers) {
    for (const args of linkedInputs) {
      const refused = await callMcpTool({
        home: e2e.home,
        origin: e2e.origin,
        tool: "t3_workflow",
        args,
        ...caller,
      });
      expect(refused.isError).toBe(true);
      expect(failureCode(refused)).toBe("capability_denied");
    }
  }
  const workflowFile = NodePath.join(e2e.home, "workflows", "e2e-mcp-provenance.ts");
  NodeFS.mkdirSync(NodePath.dirname(workflowFile), { recursive: true });
  NodeFS.writeFileSync(
    workflowFile,
    `export default T3.workflow("e2e-mcp-provenance", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () { yield* T3.subject("https://example.com/e2e-mcp-provenance"); }));\n`,
  );
  await updateServerSettings(e2e.home, e2e.origin, { workflowsEnabled: true });
  try {
    const owner = await callMcpTool({
      home: e2e.home,
      origin: e2e.origin,
      tool: "t3_workflow",
      args: {
        action: "signal",
        workflow: "e2e-mcp-provenance",
        channel: `owner-${suffix}`,
        value: "yes",
        signalId: `owner-${suffix}`,
      },
    });
    expect(owner.isError, JSON.stringify(owner.content)).toBe(false);
    expect((owner.structuredContent as { readonly delivery?: unknown } | null)?.delivery).toBe(
      "buffered",
    );
  } finally {
    await updateServerSettings(e2e.home, e2e.origin, { workflowsEnabled: false });
    NodeFS.rmSync(workflowFile, { force: true });
  }
});
