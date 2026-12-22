import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as WorkflowHandlers from "./handlers.ts";
import { WorkflowToolkit } from "./tools.ts";

const fullAccess = { sessionId: "session-1", label: "t3 CLI", access: "full-access" } as const;
const baseScope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:workflow"),
  requestNamespace: "client:workflow",
  thread: undefined,
  client: fullAccess,
  capabilities: new Set(["orchestration" as const]),
  issuedAt: 0,
};
const emptyRun = { run: undefined, steps: [], references: [] } as never;
const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "workflow-provenance-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "workflow-provenance-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

type SignalCall = {
  readonly address: unknown;
  readonly value: unknown;
  readonly options: Parameters<Workflows.Workflows["Service"]["signal"]>[2];
};
type ResumeCall = {
  readonly runId: string;
  readonly options: Parameters<Workflows.Workflows["Service"]["resume"]>[1];
};

const recordingWorkflows = () => {
  const signals: Array<SignalCall> = [];
  const resumes: Array<ResumeCall> = [];
  const workflows: Partial<Workflows.Workflows["Service"]> = {
    signal: (address, value, options) =>
      Effect.sync(() => {
        signals.push({ address, value, options });
        return "delivered" as const;
      }),
    resume: (runId, options) =>
      Effect.sync(() => {
        resumes.push({ runId, options });
      }),
    get: () => Effect.succeed(emptyRun),
  };
  return { workflows, signals, resumes };
};

const directLayer = (
  workflows: Partial<Workflows.Workflows["Service"]>,
  scope: Partial<McpInvocationContext.McpInvocationScope> = {},
  threads?: Layer.Layer<ThreadManagementService.ThreadManagementService>,
) =>
  McpToolAccess.HandlersLayer.layer(WorkflowHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeCrypto.layer,
        threads ?? McpToolAccessTestkit.liveThreadsLayer,
        McpToolAccessTestkit.noBotThreadsLayer,
        McpToolAccessTestkit.noSharedProjectsLayer,
        Layer.succeed(McpInvocationContext.McpInvocationContext, { ...baseScope, ...scope }),
        Layer.mock(Workflows.Workflows)(workflows),
      ),
    ),
  );

const realToolkitLayer = (
  workflows: Partial<Workflows.Workflows["Service"]>,
  threads?: Layer.Layer<ThreadManagementService.ThreadManagementService>,
) =>
  McpHttpServer.toolkitRegistration(WorkflowToolkit, WorkflowHandlers.layer).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(threads ?? McpToolAccessTestkit.liveThreadsLayer),
    Layer.provide(Layer.mock(Workflows.Workflows)(workflows)),
  );

const callDirect = (input: Record<string, unknown>) =>
  Effect.gen(function* () {
    const toolkit = yield* WorkflowToolkit;
    return yield* toolkit.handle("t3_workflow", input as never).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result),
    );
  });

const callTool = (input: Record<string, unknown>, scope: McpInvocationContext.McpInvocationScope) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name: "t3_workflow", arguments: input })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
  });

const failureCode = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text"
    ? (JSON.parse(text.text) as { code: string }).code
    : undefined;
};

const signalInput = {
  action: "signal",
  runId: "run-1",
  wait: "review",
  value: { choice: "Yes" },
} as const;
const resumeInput = { action: "resume", runId: "run-1" } as const;

it.effect("the real t3_workflow tool refuses linked clients before signalling or resuming", () =>
  Effect.gen(function* () {
    const recorded = recordingWorkflows();
    const scopes: ReadonlyArray<McpInvocationContext.McpInvocationScope> = [
      { ...baseScope, client: { ...fullAccess, linked: true } },
      {
        ...baseScope,
        client: {
          ...fullAccess,
          senderThread: {
            environmentId: EnvironmentId.make("environment:peer"),
            threadId: ThreadId.make("thread:peer"),
            title: "Peer thread",
          },
        },
      },
    ];
    yield* Effect.gen(function* () {
      for (const scope of scopes) {
        const results = yield* Effect.forEach([signalInput, resumeInput], (input) =>
          callTool(input, scope),
        );
        expect(results.map(failureCode)).toEqual(["capability_denied", "capability_denied"]);
      }
    }).pipe(Effect.provide(realToolkitLayer(recorded.workflows)));
    expect(recorded.signals).toEqual([]);
    expect(recorded.resumes).toEqual([]);
  }),
);

it.effect("the real t3_workflow tool passes owner provenance for a threadless owner client", () =>
  Effect.gen(function* () {
    const recorded = recordingWorkflows();
    const layer = realToolkitLayer(recorded.workflows);
    const results = yield* Effect.gen(function* () {
      const signal = yield* callTool(signalInput, baseScope);
      const resume = yield* callTool(resumeInput, baseScope);
      return { signal, resume };
    }).pipe(Effect.provide(layer));
    expect(results.signal.isError).toBe(false);
    expect(results.resume.isError).toBe(false);
    expect(recorded.signals).toHaveLength(1);
    expect(recorded.signals[0]?.options.caller).toEqual({ kind: "owner" });
    expect(recorded.signals[0]?.options.answeredBy).toBe("t3 CLI");
    expect(recorded.resumes).toEqual([{ runId: "run-1", options: { caller: { kind: "owner" } } }]);
  }),
);

it.effect(
  "the real t3_workflow tool returns a channel project refusal as a clear invalid_request",
  () =>
    Effect.gen(function* () {
      const recorded = recordingWorkflows();
      const workflows = {
        ...recorded.workflows,
        signal: () =>
          Effect.fail(
            new Workflows.WorkflowInputError({
              problem:
                'Channel "shared" of workflow "e2e-channel" belongs to project p1, so a run for project p2 cannot wait on it. A workflow channel cannot span more than one project.',
            }),
          ),
      };
      const result = yield* callTool(
        {
          action: "signal",
          workflow: "e2e-channel",
          channel: "shared",
          value: "x",
        },
        baseScope,
      ).pipe(Effect.provide(realToolkitLayer(workflows)));
      expect(result.isError).toBe(true);
      const part = result.content[0];
      expect(part?.type).toBe("text");
      const failure =
        part?.type === "text" ? (JSON.parse(part.text) as Record<string, unknown>) : {};
      expect(failure.code).toBe("invalid_request");
      expect(String(failure.message)).toContain(
        "A workflow channel cannot span more than one project.",
      );
    }),
);

it.effect("a threadless MCP call without a client is refused before changing workflows", () =>
  Effect.gen(function* () {
    const recorded = recordingWorkflows();
    const result = yield* callDirect(signalInput).pipe(
      Effect.provide(directLayer(recorded.workflows, { client: undefined })),
    );
    expect(result).toMatchObject({ code: "capability_denied" });
    expect(recorded.signals).toEqual([]);
  }),
);

it.effect("a member-stamped thread carries its member into signal and resume", () =>
  Effect.gen(function* () {
    const recorded = recordingWorkflows();
    const threadId = ThreadId.make("thread:member-workflow");
    const threads = Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (id) =>
        Effect.succeed(
          McpToolAccessTestkit.liveThreadShell(id, { activeRunId: RunId.make("run:member") }),
        ),
      getProjectThreadRecords: () =>
        Effect.succeed({
          runs: [{ id: RunId.make("run:member"), requestedByMemberId: "member:bea" }],
        } as never),
    });
    const threadScope = {
      thread: {
        threadId,
        providerSessionId: "provider:member",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
    };
    const layer = directLayer(recorded.workflows, threadScope, threads);
    yield* Effect.gen(function* () {
      yield* callDirect(signalInput);
      yield* callDirect(resumeInput);
    }).pipe(Effect.provide(layer));
    expect(recorded.signals[0]?.options.caller).toEqual({
      kind: "member",
      memberId: "member:bea",
    });
    expect(recorded.resumes).toEqual([
      { runId: "run-1", options: { caller: { kind: "member", memberId: "member:bea" } } },
    ]);
  }),
);

it.effect("an owner-started thread has no member attribution and records an internal caller", () =>
  Effect.gen(function* () {
    const recorded = recordingWorkflows();
    const threadId = ThreadId.make("thread:owner-workflow");
    const threads = Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (id) =>
        Effect.succeed(
          McpToolAccessTestkit.liveThreadShell(id, { activeRunId: RunId.make("run:owner") }),
        ),
      getProjectThreadRecords: () =>
        Effect.succeed({ runs: [{ id: RunId.make("run:owner") }] } as never),
    });
    const result = yield* callDirect(signalInput).pipe(
      Effect.provide(
        directLayer(
          recorded.workflows,
          {
            thread: {
              threadId,
              providerSessionId: "provider:owner",
              providerInstanceId: ProviderInstanceId.make("codex"),
            },
          },
          threads,
        ),
      ),
    );
    expect(result).toEqual({ delivery: "delivered" });
    expect(recorded.signals[0]?.options.caller).toEqual({ kind: "internal" });
  }),
);

it.effect("an unreadable thread is refused and never reaches the workflows service", () =>
  Effect.gen(function* () {
    const recorded = recordingWorkflows();
    const threadId = ThreadId.make("thread:unreadable-workflow");
    const threads = Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (id) =>
        Effect.succeed(
          McpToolAccessTestkit.liveThreadShell(id, { activeRunId: RunId.make("run:unreadable") }),
        ),
      getProjectThreadRecords: () => Effect.succeed(null as never),
    });
    const scope = {
      thread: {
        threadId,
        providerSessionId: "provider:unreadable",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
    };
    const results = yield* Effect.forEach([signalInput, resumeInput], (input) =>
      callDirect(input).pipe(Effect.provide(directLayer(recorded.workflows, scope, threads))),
    );
    expect(results).toMatchObject([{ code: "capability_denied" }, { code: "capability_denied" }]);
    expect(recorded.signals).toEqual([]);
    expect(recorded.resumes).toEqual([]);
  }),
);
