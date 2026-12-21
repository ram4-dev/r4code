import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  BoardPostId,
  BOARD_OWNER_PARTICIPANT_ID,
  boardBotParticipantId,
  type BoardPost,
  type BoardPostInput,
  EnvironmentId,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type ProjectBot,
  ProjectBotId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
  UNATTRIBUTABLE_MEMBER_ID,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";
import * as ProjectBoard from "../board/ProjectBoard.ts";
import * as ProjectBotRegistry from "../bots/ProjectBotRegistry.ts";
import * as ProjectBots from "../bots/ProjectBots.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as McpWriteProvenance from "./McpWriteProvenance.ts";
import { liveThreadShell, noSharedProjectsLayer } from "./McpToolAccess.testkit.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as PendingUploadOwners from "../assets/PendingUploadOwners.ts";
import * as GitManager from "../git/GitManager.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as PullRequestReviewGuideService from "../pullRequest/PullRequestReviewGuideService.ts";
import * as PullRequestWatchService from "../pullRequest/PullRequestWatchService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as AttachmentHandlers from "./toolkits/attachment/handlers.ts";
import * as IssuesHandlers from "./toolkits/issues/handlers.ts";
import * as PullRequestsHandlers from "./toolkits/pullRequests/handlers.ts";
import * as BoardHandlers from "./toolkits/board/handlers.ts";
import { BoardToolkit } from "./toolkits/board/tools.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadHandoff from "../peer/handoff/ThreadHandoff.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import * as ThreadMetadataMcpService from "./ThreadMetadataMcpService.ts";
import * as OrchestratorHandlers from "./toolkits/orchestrator/handlers.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";

const supervisedThreadId = ThreadId.make("thread:supervised");
const planThreadId = ThreadId.make("thread:plan");
const fullAccessThreadId = ThreadId.make("thread:full-access");
const endedThreadId = ThreadId.make("thread:ended");
const backgroundThreadId = ThreadId.make("thread:background");
const oldProviderThreadId = ThreadId.make("thread:old-provider-background");
const archivedThreadId = ThreadId.make("thread:archived-background");
const unknownOwnerThreadId = ThreadId.make("thread:unknown-background-owner");

const backgroundShell = (threadId: ThreadId, providerInstanceId: ProviderInstanceId) => ({
  ...liveThreadShell(threadId, { activeRunId: null }),
  pendingBackgroundTasks: [
    { taskId: "task:background", kind: "subagent" as const, providerInstanceId },
  ],
});

const shells = new Map([
  [supervisedThreadId, liveThreadShell(supervisedThreadId, { runtimeMode: "approval-required" })],
  [
    planThreadId,
    liveThreadShell(planThreadId, { runtimeMode: "approval-required", interactionMode: "plan" }),
  ],
  [fullAccessThreadId, liveThreadShell(fullAccessThreadId)],
  [endedThreadId, liveThreadShell(endedThreadId, { activeRunId: null })],
  [backgroundThreadId, backgroundShell(backgroundThreadId, ProviderInstanceId.make("codex"))],
  [oldProviderThreadId, backgroundShell(oldProviderThreadId, ProviderInstanceId.make("claude"))],
  [
    archivedThreadId,
    {
      ...backgroundShell(archivedThreadId, ProviderInstanceId.make("codex")),
      archivedAt: liveThreadShell(archivedThreadId).updatedAt,
    },
  ],
  [
    unknownOwnerThreadId,
    {
      ...liveThreadShell(unknownOwnerThreadId, { activeRunId: null }),
      pendingBackgroundTasks: [{ taskId: "task:unknown", kind: "subagent" as const }],
    },
  ],
]);

const threadCaller = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: `provider:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider:${threadId}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

const clientCaller = (
  access: McpInvocationContext.McpClientCaller["access"],
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "client:session",
  thread: undefined,
  client: { sessionId: "session", label: "Claude Code", access },
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const probe = {
  success: Schema.Struct({ ran: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
  ],
};
const ProbeToolkit = Toolkit.make(
  Tool.make("reads", probe),
  Tool.make("reads_as_caller", probe).annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  Tool.make("acts_as_caller", probe).annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  Tool.make("writes", probe),
  Tool.make("writes_with_capability", probe),
  Tool.make("writes_threads", {
    ...probe,
    parameters: Schema.Struct({ threadId: Schema.optional(ThreadId) }),
  }),
  Tool.make("starts_threads", {
    ...probe,
    parameters: Schema.Struct({
      runtimeMode: Schema.optional(RuntimeMode),
      interactionMode: Schema.optional(ProviderInteractionMode),
    }),
  }),
  Tool.make("writes_environment", probe),
  Tool.make("writes_owner_work", probe),
);
const ran = Effect.succeed({ ran: "ran" });
const probeHandlers: McpToolAccess.Handlers<typeof ProbeToolkit.tools> = {
  reads: McpToolAccess.reads(() => ran),
  reads_as_caller: McpToolAccess.readsAsCaller(() => ran),
  acts_as_caller: McpToolAccess.actsAsCaller(() => ran),
  writes: McpToolAccess.writes(() => ran),
  writes_with_capability: McpToolAccess.writesWithCapability(() => ran),
  writes_threads: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    () => ran,
  ),
  starts_threads: McpToolAccess.startsThreads(
    (input) => input,
    (_, modes) => Effect.succeed({ ran: `${modes.runtimeMode}/${modes.interactionMode}` }),
    "stamped",
  ),
  writes_environment: McpToolAccess.writesEnvironment(() => ran),
  writes_owner_work: McpToolAccess.writesOwnerWork("drive owner work", () => ran),
};
const layerProbeHandlers = McpToolAccess.toLayer(ProbeToolkit, probeHandlers);

const unchecked = () => ran;

it.effect("defaults write provenance to the unattributable marker", () =>
  Effect.gen(function* () {
    const provenance = yield* McpWriteProvenance.McpWriteProvenance;
    expect(provenance).toEqual(Option.some(UNATTRIBUTABLE_MEMBER_ID));
  }),
);

it.effect("refuses a write declaration without provenance stamping at construction", () =>
  Effect.gen(function* () {
    const BadToolkit = Toolkit.make(Tool.make("unstamped_write", probe));
    const built = yield* Layer.build(
      McpToolAccess.HandlersLayer.layer(
        McpToolAccess.toLayer(BadToolkit, {
          unstamped_write: McpToolAccess.__testing.unstampedWrite(() => ran),
        }),
      ),
    ).pipe(Effect.scoped, Effect.exit);
    expect(Exit.isFailure(built) && Cause.pretty(built.cause)).toContain(
      "does not declare provenance stamping",
    );
  }),
);

const ProvenanceToolkit = Toolkit.make(
  Tool.make("provenance", {
    success: Schema.Struct({
      provenance: Schema.NullOr(Schema.String),
      dispatch: Schema.NullOr(Schema.String),
    }),
    failure: OrchestratorMcpFailure,
    failureMode: "return" as const,
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      ThreadManagement.ThreadManagementService,
    ],
  }),
);
const stampValue = (stamp: Option.Option<string> | undefined) =>
  stamp === undefined
    ? "absent"
    : Option.match(stamp, { onNone: () => null, onSome: (value) => value });
const layerProvenanceHandlers = McpToolAccess.toLayer(ProvenanceToolkit, {
  provenance: McpToolAccess.writes(() =>
    Effect.gen(function* () {
      const provenance = yield* McpWriteProvenance.McpWriteProvenance;
      const dispatch = yield* McpWriteProvenance.McpWriteDispatch;
      return {
        provenance: stampValue(provenance),
        dispatch: stampValue(dispatch),
      };
    }),
  ),
});
const decodeProvenanceOutcome = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      provenance: Schema.NullOr(Schema.String),
      dispatch: Schema.NullOr(Schema.String),
    }),
  ),
);
const callProvenance = (
  scope: McpInvocationContext.McpInvocationScope,
  threads: Layer.Layer<ThreadManagement.ThreadManagementService>,
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const { content } = yield* server
      .callTool({ name: "provenance", arguments: {} })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
    return yield* decodeProvenanceOutcome(
      content.map((part) => (part.type === "text" ? part.text : "")).join(""),
    );
  }).pipe(
    Effect.provide(
      McpHttpServer.toolkitRegistration(ProvenanceToolkit, layerProvenanceHandlers).pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(threads),
        Layer.provide(
          Layer.mock(ProjectBotRegistry.ProjectBotRegistry)({
            isBotThread: () => Effect.succeed(false),
          }),
        ),
        Layer.provide(noSharedProjectsLayer),
      ),
    ),
  );

const provenanceThreads = (input: {
  readonly shell: OrchestrationV2ThreadShell | null;
  readonly runs?: ReadonlyArray<unknown>;
  readonly failRuns?: boolean;
}) =>
  Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: () => Effect.succeed(input.shell),
    getProjectThreadRecords: () =>
      input.failRuns === true
        ? Effect.die("unreadable projection")
        : Effect.succeed({ runs: input.runs ?? [] } as never),
  });

const provenanceThreadId = ThreadId.make("thread:provenance");
const ownerRunId = RunId.make("run:provenance-owner");
const memberRunId = RunId.make("run:provenance-member");

it.effect.each([
  {
    label: "an owner-started run",
    scope: threadCaller(provenanceThreadId),
    shell: liveThreadShell(provenanceThreadId, { activeRunId: ownerRunId }),
    runs: [{ id: ownerRunId }],
    failRuns: false,
    expected: Option.none<string>(),
  },
  {
    label: "a member-started run",
    scope: threadCaller(provenanceThreadId),
    shell: liveThreadShell(provenanceThreadId, { activeRunId: memberRunId }),
    runs: [{ id: memberRunId, requestedByMemberId: "member:ana" }],
    failRuns: false,
    expected: Option.some("member:ana"),
  },
  {
    label: "a thread with no active run",
    scope: threadCaller(provenanceThreadId),
    shell: liveThreadShell(provenanceThreadId, { activeRunId: null }),
    runs: [],
    failRuns: false,
    expected: Option.some(UNATTRIBUTABLE_MEMBER_ID),
  },
  {
    label: "a shell whose run is missing",
    scope: threadCaller(provenanceThreadId),
    shell: liveThreadShell(provenanceThreadId, { activeRunId: memberRunId }),
    runs: [],
    failRuns: false,
    expected: Option.some(UNATTRIBUTABLE_MEMBER_ID),
  },
  {
    label: "an unreadable projection",
    scope: threadCaller(provenanceThreadId),
    shell: liveThreadShell(provenanceThreadId, { activeRunId: memberRunId }),
    runs: [],
    failRuns: true,
    expected: Option.some(UNATTRIBUTABLE_MEMBER_ID),
  },
  {
    label: "a threadless owner-approved client",
    scope: clientCaller("full-access"),
    shell: null,
    runs: [],
    failRuns: false,
    expected: Option.none<string>(),
  },
  {
    label: "a threadless scope with no client",
    scope: { ...clientCaller("full-access"), client: undefined },
    shell: null,
    runs: [],
    failRuns: false,
    expected: Option.some(UNATTRIBUTABLE_MEMBER_ID),
  },
])("computes $label provenance as $expected", ({ scope, shell, runs, failRuns, expected }) =>
  Effect.gen(function* () {
    const provenance = yield* McpWriteProvenance.writeProvenanceOf(scope).pipe(
      Effect.provide(provenanceThreads({ shell, runs, failRuns })),
    );
    expect(provenance).toEqual(expected);
  }),
);

it.effect("computes unattributable provenance for a partial projection without runs", () =>
  Effect.gen(function* () {
    const provenance = yield* McpWriteProvenance.writeProvenanceOf(
      threadCaller(provenanceThreadId),
    ).pipe(
      Effect.provide(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () =>
            Effect.succeed(liveThreadShell(provenanceThreadId, { activeRunId: memberRunId })),
          getProjectThreadRecords: () =>
            Effect.succeed({ thread: { id: provenanceThreadId } } as never),
        }),
      ),
    );
    expect(provenance).toEqual(Option.some(UNATTRIBUTABLE_MEMBER_ID));
  }),
);

it.effect("stamps the calling run's provenance into a write at dispatch", () =>
  Effect.gen(function* () {
    const member = yield* callProvenance(
      threadCaller(provenanceThreadId),
      provenanceThreads({
        shell: liveThreadShell(provenanceThreadId, { activeRunId: memberRunId }),
        runs: [{ id: memberRunId, requestedByMemberId: "member:ana" }],
      }),
    );
    expect(member).toEqual({ provenance: "member:ana", dispatch: "member:ana" });
    const owner = yield* callProvenance(
      threadCaller(provenanceThreadId),
      provenanceThreads({
        shell: liveThreadShell(provenanceThreadId, { activeRunId: ownerRunId }),
        runs: [{ id: ownerRunId }],
      }),
    );
    expect(owner).toEqual({ provenance: null, dispatch: null });
  }),
);

it.effect("actsAsCaller is a stamped write by default and read tools opt out explicitly", () =>
  Effect.sync(() => {
    expect(McpToolAccess.__testing.declarationMetadata(probeHandlers.acts_as_caller)).toEqual({
      kind: "write",
      stampsWrites: true,
    });
    const readOnly = McpToolAccess.actsAsCaller(() => ran, { writesThreads: false });
    expect(McpToolAccess.__testing.declarationMetadata(readOnly)).toEqual({
      kind: "read",
      stampsWrites: false,
    });
  }),
);

it.effect("every registered write tool carries provenance stamping", () =>
  Effect.gen(function* () {
    const effectHandlerLayers = Layer.mergeAll(
      McpToolAccess.HandlersLayer.layer(AttachmentHandlers.layer),
      McpToolAccess.HandlersLayer.layer(IssuesHandlers.layer),
      McpToolAccess.HandlersLayer.layer(PullRequestsHandlers.layer),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(AssetSigner.AssetSigner)({}),
          Layer.mock(PendingUploadOwners.PendingUploadOwners)({ owns: () => true }),
          Layer.mock(Orchestrator.OrchestratorV2)({}),
          Layer.mock(IssueService.IssueService)({}),
          Layer.mock(ThreadIssueService.ThreadIssueService)({}),
          Layer.mock(PullRequestReviewGuideService.PullRequestReviewGuideService)({}),
          Layer.mock(PullRequestWatchService.PullRequestWatchService)({}),
          Layer.mock(PullRequestService.PullRequestService)({}),
          Layer.mock(GitManager.GitManager)({}),
          Layer.mock(WorkspaceFolders.WorkspaceFolders)({}),
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mock(ServerSettings.ServerSettingsService)({}),
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    );
    yield* Layer.build(effectHandlerLayers).pipe(Effect.scoped);

    const entries = McpHttpServer.registeredToolAccess();
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.kind, entry.tool).toBeDefined();
      if (entry.kind === "write") {
        expect(entry.stampsWrites, entry.tool).toBe(true);
      } else {
        expect(entry.kind, entry.tool).toBe("read");
        expect(entry.stampsWrites, entry.tool).toBe(false);
      }
    }
    expect(entries.some((entry) => entry.kind === "write")).toBe(true);
    const byTool = new Map(entries.map((entry) => [entry.tool, entry]));
    for (const tool of [
      "schedule_task",
      "run_scheduled_task_now",
      "t3_workflow",
      "create_threads",
      "delegate_task",
      "t3_thread_send",
    ]) {
      expect(byTool.get(tool), tool).toMatchObject({ kind: "write", stampsWrites: true });
    }
    for (const tool of ["task_status", "send_to_user", "t3_submit_output"]) {
      expect(byTool.get(tool), tool).toMatchObject({ kind: "read", stampsWrites: false });
    }
  }),
);

// `@ts-expect-error` fails the build if one ever compiles. Never called.
export const refusedAtCompileTime = () => {
  McpToolAccess.toLayer(ProbeToolkit, {
    ...probeHandlers,
    // @ts-expect-error a handler that skips its declaration
    reads: unchecked,
  });
  McpToolAccess.toLayer(ProbeToolkit, {
    ...probeHandlers,
    // @ts-expect-error a declaration's fields copied onto an unchecked handler
    reads: Object.assign(
      unchecked,
      McpToolAccess.reads(() => ran),
    ),
  });
  // @ts-expect-error a declaration built outside McpToolAccess
  McpToolAccess.Declaration.make(unchecked);
  // @ts-expect-error a declaration constructed directly
  new McpToolAccess.Declaration(unchecked); // oxlint-disable-line eslint/no-new -- This type-contract test checks direct construction.
  // @ts-expect-error a handlers layer built outside McpToolAccess
  McpToolAccess.HandlersLayer.make(Layer.empty);
  // @effect-diagnostics-next-line anyUnknownInErrorContext:off
  McpHttpServer.toolkitRegistration(
    ProbeToolkit,
    // @ts-expect-error a handlers layer that skipped `McpToolAccess.toLayer`
    ProbeToolkit.toLayer({
      reads: unchecked,
      reads_as_caller: unchecked,
      acts_as_caller: unchecked,
      writes: unchecked,
      writes_with_capability: unchecked,
      writes_threads: unchecked,
      starts_threads: unchecked,
      writes_environment: unchecked,
      writes_owner_work: unchecked,
    }),
  );
};

const probeServer = (threads: Layer.Layer<ThreadManagement.ThreadManagementService>) =>
  McpHttpServer.toolkitRegistration(ProbeToolkit, layerProbeHandlers).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(threads),
    Layer.provide(
      Layer.mock(ProjectBotRegistry.ProjectBotRegistry)({
        isBotThread: () => Effect.succeed(false),
      }),
    ),
    Layer.provide(noSharedProjectsLayer),
  );

const decodeOutcome = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([Schema.Struct({ ran: Schema.String }), Schema.Struct({ code: Schema.String })]),
  ),
);

const call = (
  tool: string,
  scope: McpInvocationContext.McpInvocationScope,
  args: Record<string, unknown> = {},
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name: tool, arguments: args })),
    Effect.flatMap(({ content }) =>
      decodeOutcome(content.map((part) => (part.type === "text" ? part.text : "")).join("")),
    ),
    Effect.map((outcome) => ("code" in outcome ? outcome.code : outcome.ran)),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
  );

const supervised = threadCaller(supervisedThreadId);
const plan = threadCaller(planThreadId);
const fullAccess = threadCaller(fullAccessThreadId);
const ended = threadCaller(endedThreadId);
const background = threadCaller(backgroundThreadId);
const oldProviderBackground = threadCaller(oldProviderThreadId);
const archivedBackground = threadCaller(archivedThreadId);
const unknownOwnerBackground = threadCaller(unknownOwnerThreadId);
const mismatchedProvider = {
  ...background,
  thread: { ...background.thread!, providerInstanceId: ProviderInstanceId.make("claude") },
};
const supervisedClient = clientCaller("approval-required");
const fullAccessClient = clientCaller("full-access");
const readOnlyClient = clientCaller("read-only");
const linkedClient: McpInvocationContext.McpInvocationScope = {
  ...supervisedClient,
  client: { ...supervisedClient.client!, linked: true },
};
// A full-access link's agents can do anything this environment's user can.
const fullAccessLinkedClient: McpInvocationContext.McpInvocationScope = {
  ...fullAccessClient,
  client: { ...fullAccessClient.client!, linked: true },
};
// An administrator's ceiling narrows every client to it.
const atCeilingClient: McpInvocationContext.McpInvocationScope = {
  ...fullAccessClient,
  runtimeModeCeiling: "auto",
  client: {
    ...fullAccessClient.client!,
    narrowedTo: { runtimeMode: "auto", interactionMode: "default" },
  },
};
const previewOnly = { ...fullAccess, capabilities: new Set(["preview"] as const) };

it.effect.each([
  ["reads", ended, {}, "ran"],
  ["reads", readOnlyClient, {}, "ran"],

  ["writes", readOnlyClient, {}, "capability_denied"],
  ["writes_threads", readOnlyClient, { threadId: supervisedThreadId }, "capability_denied"],
  ["starts_threads", readOnlyClient, {}, "capability_denied"],
  ["writes_environment", readOnlyClient, {}, "capability_denied"],

  ["reads_as_caller", ended, {}, "ran"],
  ["acts_as_caller", supervised, {}, "ran"],
  ["acts_as_caller", ended, {}, "parent_not_active"],
  ["acts_as_caller", background, {}, "ran"],
  ["acts_as_caller", oldProviderBackground, {}, "parent_not_active"],
  ["acts_as_caller", mismatchedProvider, {}, "parent_not_active"],
  ["acts_as_caller", archivedBackground, {}, "parent_not_active"],
  ["acts_as_caller", unknownOwnerBackground, {}, "parent_not_active"],

  ["writes", supervised, {}, "ran"],
  ["writes", ended, {}, "parent_not_active"],
  ["writes", supervisedClient, {}, "ran"],
  ["writes", previewOnly, {}, "capability_denied"],
  ["writes_environment", previewOnly, {}, "capability_denied"],

  ["writes_with_capability", previewOnly, {}, "ran"],
  ["writes_with_capability", readOnlyClient, {}, "capability_denied"],
  ["writes_with_capability", ended, {}, "parent_not_active"],
  ["writes", linkedClient, {}, "capability_denied"],
  ["writes_with_capability", linkedClient, {}, "capability_denied"],
  ["writes", fullAccessLinkedClient, {}, "ran"],

  ["writes_threads", supervised, {}, "ran"],
  ["writes_threads", supervised, { threadId: planThreadId }, "ran"],
  [
    "writes_threads",
    supervised,
    { threadId: fullAccessThreadId },
    "runtime_mode_escalation_denied",
  ],
  ["writes_threads", plan, { threadId: supervisedThreadId }, "interaction_mode_escalation_denied"],
  ["writes_threads", ended, { threadId: supervisedThreadId }, "parent_not_active"],
  ["writes_threads", supervisedClient, { threadId: supervisedThreadId }, "ran"],
  [
    "writes_threads",
    supervisedClient,
    { threadId: fullAccessThreadId },
    "runtime_mode_escalation_denied",
  ],
  ["writes_threads", supervised, { threadId: "thread:missing" }, "ran"],

  ["starts_threads", supervised, {}, "approval-required/default"],
  ["starts_threads", supervised, { runtimeMode: "full-access" }, "runtime_mode_escalation_denied"],
  ["starts_threads", plan, {}, "approval-required/plan"],
  ["starts_threads", plan, { interactionMode: "default" }, "interaction_mode_escalation_denied"],
  ["starts_threads", fullAccess, { runtimeMode: "auto", interactionMode: "plan" }, "auto/plan"],
  ["starts_threads", ended, {}, "parent_not_active"],

  ["writes_environment", fullAccess, {}, "ran"],
  ["writes_environment", supervised, {}, "capability_denied"],
  ["writes_environment", fullAccessClient, {}, "ran"],

  ["writes_owner_work", fullAccess, {}, "ran"],
  ["writes_owner_work", supervised, {}, "capability_denied"],
  ["writes_owner_work", ended, {}, "parent_not_active"],
  ["writes_owner_work", readOnlyClient, {}, "capability_denied"],
  ["writes_owner_work", linkedClient, {}, "capability_denied"],
  ["writes_owner_work", atCeilingClient, {}, "ran"],
  ["writes_environment", atCeilingClient, {}, "capability_denied"],
] as const)("%s from %o with %o: %s", ([tool, scope, args, expected]) =>
  call(tool, scope, args).pipe(
    Effect.map((outcome) => expect(outcome).toBe(expected)),
    Effect.provide(
      probeServer(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (threadId) => Effect.succeed(shells.get(threadId) ?? null),
        }),
      ),
    ),
  ),
);

const OwnerOnlyToolkit = Toolkit.make(Tool.make("owner_only", probe));
const ownerOnlyServerWithoutBotRegistry = McpHttpServer.toolkitRegistration(
  OwnerOnlyToolkit,
  McpToolAccess.toLayer(OwnerOnlyToolkit, {
    owner_only: McpToolAccess.writesOwnerOnly("do owner work", () => ran),
  }),
).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(shells.get(threadId) ?? null),
      getProjectThreadRecords: () =>
        Effect.succeed({ runs: [{ id: RunId.make("run:mcp-test") }] } as never),
    }),
  ),
);

it.effect("refuses owner-only writes when ProjectBotRegistry is unavailable", () =>
  call("owner_only", fullAccess).pipe(
    Effect.map((outcome) => expect(outcome).toBe("capability_denied")),
    Effect.provide(ownerOnlyServerWithoutBotRegistry),
  ),
);

const box = EnvironmentId.make("environment-box");
const here = EnvironmentId.make("environment");
const linkedProbe = {
  ...probe,
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    runtimeMode: Schema.optional(RuntimeMode),
    interactionMode: Schema.optional(ProviderInteractionMode),
  }),
};
const LinkedProbeToolkit = Toolkit.make(
  Tool.make("reads", linkedProbe),
  Tool.make("writes", linkedProbe),
  Tool.make("writes_with_capability", linkedProbe),
  Tool.make("writes_threads", linkedProbe),
  Tool.make("starts_threads", linkedProbe),
  Tool.make("writes_environment", linkedProbe),
);
/** Runs here, and tells whether `environmentId` reached the handler. */
const ranHere = <P extends object>(params: P) =>
  Effect.succeed({ ran: "environmentId" in params ? "saw environmentId" : "here" });

const linkedProbeServer = McpHttpServer.toolkitRegistration(
  LinkedProbeToolkit,
  McpToolAccess.toLayer(LinkedProbeToolkit, {
    reads: McpToolAccess.reads(ranHere),
    writes: McpToolAccess.writes(ranHere),
    writes_with_capability: McpToolAccess.writesWithCapability(ranHere),
    writes_threads: McpToolAccess.writesThreads((input) => [input.threadId], ranHere),
    starts_threads: McpToolAccess.startsThreads((input) => input, ranHere, "stamped"),
    writes_environment: McpToolAccess.writesEnvironment(ranHere),
  }),
).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(shells.get(threadId) ?? null),
    }),
  ),
  Layer.provide(
    Layer.mock(ProjectBotRegistry.ProjectBotRegistry)({
      isBotThread: () => Effect.succeed(false),
    }),
  ),
  Layer.provide(noSharedProjectsLayer),
  // Stands in for the linked environment, answering with where the call went.
  Layer.provide(
    Layer.mock(PeerForwarding.PeerForwarding)({
      call: (_scope, tool, environmentId) =>
        Effect.succeed({ ran: `${tool.name} in ${environmentId}` } as never),
    }),
  ),
);

it.effect.each([
  ["reads", supervised, { environmentId: box }, "reads in environment-box"],
  ["reads", supervised, { environmentId: here }, "here"],
  ["reads", supervised, {}, "here"],

  // The caller is checked here before anything goes.
  ["writes", readOnlyClient, { environmentId: box }, "capability_denied"],
  ["writes", supervised, { environmentId: box }, "writes in environment-box"],
  ["writes_with_capability", readOnlyClient, { environmentId: box }, "capability_denied"],
  [
    "starts_threads",
    plan,
    { environmentId: box, interactionMode: "default" },
    "interaction_mode_escalation_denied",
  ],
  ["starts_threads", plan, { environmentId: box }, "starts_threads in environment-box"],
  ["writes_environment", supervised, { environmentId: box }, "capability_denied"],
  [
    "writes_environment",
    fullAccess,
    { environmentId: box },
    "writes_environment in environment-box",
  ],

  // A thread id names a thread where the call runs, and is checked there.
  [
    "writes_threads",
    supervised,
    { environmentId: box, threadId: fullAccessThreadId },
    "writes_threads in environment-box",
  ],
  [
    "writes_threads",
    supervised,
    { environmentId: here, threadId: fullAccessThreadId },
    "runtime_mode_escalation_denied",
  ],
] as const)("a linked %s from %o with %o: %s", ([tool, scope, args, expected]) =>
  call(tool, scope, args).pipe(
    Effect.map((outcome) => expect(outcome).toBe(expected)),
    Effect.provide(linkedProbeServer),
  ),
);

it.effect("runs two history reads at a time, so a burst leaves SQLite readers for the UI", () =>
  Effect.gen(function* () {
    let running = 0;
    let mostRunning = 0;
    const HistoryToolkit = Toolkit.make(Tool.make("reads", probe));
    const built = yield* HistoryToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(
          McpToolAccess.toLayer(HistoryToolkit, {
            reads: McpToolAccess.readsHistory(() =>
              Effect.gen(function* () {
                mostRunning = Math.max(mostRunning, ++running);
                // Every caller that got in is counted before the first one leaves.
                yield* Effect.yieldNow;
                running--;
                return { ran: "ran" };
              }),
            ),
          }),
        ),
      ),
    );
    yield* Effect.forEach(
      Array.from({ length: 6 }),
      () => built.handle("reads", {}).pipe(Stream.unwrap, Stream.runDrain),
      { concurrency: "unbounded", discard: true },
    );
    expect(mostRunning).toBe(2);
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, fullAccessClient),
    Effect.provide(Layer.mock(ThreadManagement.ThreadManagementService)({})),
  ),
);

// Discovery hides these tools. The handler must refuse on its own if that ever changes.
it.effect.each(["reads_as_caller", "acts_as_caller"] as const)(
  "%s refuses an outside client behind discovery",
  (tool) =>
    Effect.gen(function* () {
      const built = yield* ProbeToolkit;
      const { result } = yield* built
        .handle(tool, {})
        .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption));
      expect(result).toMatchObject({ code: "thread_credential_required" });
    }).pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(layerProbeHandlers)),
      Effect.provideService(McpInvocationContext.McpInvocationContext, fullAccessClient),
      Effect.provide(Layer.mock(ThreadManagement.ThreadManagementService)({})),
    ),
);

it.effect("refuses to build a thread-bound tool that outside clients would be offered", () =>
  Effect.gen(function* () {
    const CallerToolkit = Toolkit.make(Tool.make("reads_as_caller", probe));
    const built = yield* Layer.build(
      McpToolAccess.HandlersLayer.layer(
        McpToolAccess.toLayer(CallerToolkit, {
          reads_as_caller: McpToolAccess.readsAsCaller(() => ran),
        }),
      ),
    ).pipe(Effect.scoped, Effect.exit);
    expect(Exit.isFailure(built) && Cause.pretty(built.cause)).toContain(
      "reads_as_caller acts as its calling thread",
    );
  }),
);

const boardProjectId = ProjectId.make("project:mcp-board");
const boardOtherProjectId = ProjectId.make("project:mcp-board-other");
const boardApprovalThreadId = ThreadId.make("thread:board-approval");
const boardPlanThreadId = ThreadId.make("thread:board-plan");
const boardFullAccessThreadId = ThreadId.make("thread:board-full-access");
const boardAt = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

const boardThreads = new Map([
  [
    boardApprovalThreadId,
    liveThreadShell(boardApprovalThreadId, { runtimeMode: "approval-required" }),
  ],
  [
    boardPlanThreadId,
    liveThreadShell(boardPlanThreadId, { runtimeMode: "auto", interactionMode: "plan" }),
  ],
  [boardFullAccessThreadId, liveThreadShell(boardFullAccessThreadId)],
]);

const boardBot = (
  botId: string,
  name: string,
  modes: { readonly runtimeMode: RuntimeMode; readonly interactionMode: ProviderInteractionMode },
  projectId = boardProjectId,
): ProjectBot => ({
  botId: ProjectBotId.make(botId),
  projectId,
  name,
  instructions: "",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  runtimeMode: modes.runtimeMode,
  interactionMode: modes.interactionMode,
  toolOverrides: {},
  credentialRefs: [],
  maxConcurrentRuns: 1,
  notes: "",
  notesVersion: 0,
  status: "active",
  createdAt: boardAt,
  updatedAt: boardAt,
});

const reviewBot = boardBot("review-bot", "Review Bot", {
  runtimeMode: "approval-required",
  interactionMode: "default",
});
const planBot = boardBot("plan-bot", "Plan Bot", {
  runtimeMode: "auto",
  interactionMode: "plan",
});
const fullAccessBot = boardBot("full-access-bot", "Full Access Bot", {
  runtimeMode: "full-access",
  interactionMode: "default",
});
const foreignBot = boardBot(
  "foreign-bot",
  "Foreign Bot",
  { runtimeMode: "full-access", interactionMode: "default" },
  boardOtherProjectId,
);
const boardBots = new Map(
  [reviewBot, planBot, fullAccessBot, foreignBot].map((bot) => [bot.botId, bot] as const),
);

const boardPosted = (input: BoardPostInput): BoardPost => ({
  postId: BoardPostId.make("board-post:test"),
  sequence: 1,
  projectId: input.projectId,
  clientPostId: input.clientPostId,
  author: BOARD_OWNER_PARTICIPANT_ID,
  authorName: "Owner",
  text: input.text,
  createdAt: boardAt,
  hop: 0,
  deliveries: [],
});

const decodeBoardOutcome = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ code: Schema.String, message: Schema.String }),
      Schema.Struct({ post: Schema.Unknown }),
    ]),
  ),
);

const boardServer = (posted: Array<BoardPostInput>) =>
  McpHttpServer.toolkitRegistration(BoardToolkit, BoardHandlers.layer).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) => Effect.succeed(boardThreads.get(threadId) ?? null),
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectBoard.ProjectBoard)({
        post: (_author, input) =>
          Effect.sync(() => {
            posted.push(input);
            return boardPosted(input);
          }),
      }),
    ),
    Layer.provide(Layer.mock(ProjectBots.ProjectBots)({})),
    Layer.provide(
      Layer.mock(ProjectBotRegistry.ProjectBotRegistry)({
        bot: (botId) => Effect.succeed(Option.fromNullishOr(boardBots.get(botId))),
        // Not a bot's own run, so the confinement check leaves the call alone.
        isBotThread: () => Effect.succeed(false),
      }),
    ),
    Layer.provide(noSharedProjectsLayer),
  );

/** A real `t3_board_post`, answering with the failure code or whether the board took the post. */
const callBoardPost = (
  scope: McpInvocationContext.McpInvocationScope,
  mentions: ReadonlyArray<string>,
  posted: Array<BoardPostInput>,
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const { content } = yield* server
      .callTool({
        name: "t3_board_post",
        arguments: {
          projectId: boardProjectId,
          text: "Please review the diff.",
          mentions,
          clientRequestId: "mcp-board-post",
        },
      })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
    const outcome = yield* decodeBoardOutcome(
      content.map((part) => (part.type === "text" ? part.text : "")).join(""),
    );
    return "code" in outcome ? outcome : { posted: true as const };
  }).pipe(Effect.provide(boardServer(posted)));

it.effect.each([
  [
    "a full-access bot from an approval-required thread",
    threadCaller(boardApprovalThreadId),
    fullAccessBot,
    "runtime_mode_escalation_denied",
  ],
  [
    "a default-interaction bot from a plan thread",
    threadCaller(boardPlanThreadId),
    reviewBot,
    "interaction_mode_escalation_denied",
  ],
  [
    "a full-access bot from an approval-required client",
    supervisedClient,
    fullAccessBot,
    "runtime_mode_escalation_denied",
  ],
] as const)("refuses %s", ([, scope, bot, code]) =>
  Effect.gen(function* () {
    const posted: Array<BoardPostInput> = [];
    const outcome = yield* callBoardPost(scope, [boardBotParticipantId(bot.botId)], posted);
    expect(outcome).toMatchObject({
      code,
      message: expect.stringContaining(`Bot "${bot.name}"`),
    });
    // The refusal comes before the post, so the mention never reaches the board.
    expect(posted).toEqual([]);
  }),
);

it.effect("names the bot's own modes in the refusal", () =>
  Effect.gen(function* () {
    const posted: Array<BoardPostInput> = [];
    const outcome = yield* callBoardPost(
      threadCaller(boardApprovalThreadId),
      [boardBotParticipantId(fullAccessBot.botId)],
      posted,
    );
    expect(outcome).toMatchObject({
      message:
        "Bot \"Full Access Bot\" runs in full-access/default, above this caller's approval-required/default limit. For linked calls, this limit is also capped by the link's approved access. This call does not create an approval request. Have the user act directly in the target thread through an authorized client.",
    });
  }),
);

it.effect.each([
  ["an approval-required thread", threadCaller(boardApprovalThreadId), reviewBot],
  ["a plan thread", threadCaller(boardPlanThreadId), planBot],
  ["a full-access thread", threadCaller(boardFullAccessThreadId), fullAccessBot],
  ["a supervised outside client", supervisedClient, reviewBot],
  ["a full-access outside client", fullAccessClient, fullAccessBot],
] as const)("lets %s mention a bot within its modes", ([, scope, bot]) =>
  Effect.gen(function* () {
    const posted: Array<BoardPostInput> = [];
    const mention = boardBotParticipantId(bot.botId);
    expect(yield* callBoardPost(scope, [mention], posted)).toEqual({ posted: true });
    expect(posted.map((input) => input.mentions)).toEqual([[mention]]);
  }),
);

it.effect.each([
  ["a bot that does not exist", "bot:no-such-bot"],
  ["a bot of another project", boardBotParticipantId(foreignBot.botId)],
] as const)("leaves %s to the board's own refusal", ([, mention]) =>
  Effect.gen(function* () {
    const posted: Array<BoardPostInput> = [];
    expect(yield* callBoardPost(threadCaller(boardApprovalThreadId), [mention], posted)).toEqual({
      posted: true,
    });
    expect(posted.map((input) => input.mentions)).toEqual([[mention]]);
  }),
);

const botSendThreadId = ThreadId.make("thread:bot-send");
const botSendCallerThreadId = ThreadId.make("thread:bot-send-caller");
const botSendProjectId = ProjectId.make("project:bot-send");
const botSendInstanceId = ProviderInstanceId.make("codex");
const botSendNow = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");

const botSendThread = (
  threadId: ThreadId,
  activeRunId: RunId | null = null,
): OrchestrationV2ThreadShell =>
  ({
    id: threadId,
    projectId: botSendProjectId,
    title: "Bot run",
    createdBy: "user",
    creationSource: "mcp",
    modelSelection: { instanceId: botSendInstanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    archivedAt: null,
    deletedAt: null,
    providerInstanceId: botSendInstanceId,
    activeRunId,
    pendingBackgroundTasks: [],
    createdAt: botSendNow,
    updatedAt: botSendNow,
  }) as unknown as OrchestrationV2ThreadShell;

const botSendProjection = (
  threadId: ThreadId,
  runs: ReadonlyArray<unknown>,
): OrchestrationV2ThreadProjection =>
  ({
    thread: botSendThread(threadId),
    runs,
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    subagents: [],
    turnItems: [],
  }) as unknown as OrchestrationV2ThreadProjection;

const botSendCallerRun = {
  id: RunId.make("run:bot-send-caller"),
  ordinal: 1,
  status: "running",
  modelSelection: { instanceId: botSendInstanceId, model: "gpt-5" },
  providerInstanceId: botSendInstanceId,
  requestedAt: botSendNow,
  startedAt: botSendNow,
  completedAt: null,
};

const botSendScope = (): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId: EnvironmentId.make("environment:bot-send"),
  requestNamespace: "mcp-bot-send",
  thread: {
    threadId: botSendCallerThreadId,
    providerSessionId: "session:bot-send",
    providerInstanceId: botSendInstanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

/** A real `t3_thread_send` whose environment has one bot's run thread; `sent` records its sends. */
const botThreadSendServer = (sent: Array<unknown>) => {
  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadRecords: (threadId) =>
      Effect.succeed(
        botSendProjection(threadId, threadId === botSendCallerThreadId ? [botSendCallerRun] : []),
      ),
    getThreadShell: (threadId) =>
      Effect.succeed(
        threadId === botSendThreadId
          ? botSendThread(threadId)
          : threadId === botSendCallerThreadId
            ? botSendThread(threadId, botSendCallerRun.id)
            : null,
      ),
    getProjectThreadRecords: (input) => Effect.succeed(botSendProjection(input.threadId, [])),
    sendToThread: (input) =>
      Effect.sync(() => {
        sent.push(input);
        return {
          run: { id: "run:bot-sent", status: "queued" },
          delivery: "started",
        } as unknown as ThreadManagement.ThreadManagementSendResult;
      }),
  });
  const remoteDelegation = Layer.mock(RemoteDelegation.RemoteDelegation)({});
  const experiments = Layer.mergeAll(
    Layer.mock(ThreadMetadataMcpService.ThreadMetadataMcpService)({}),
    Layer.mock(PeerForwarding.PeerForwarding)({}),
    Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
    Layer.mock(ThreadHandoff.ThreadHandoff)({}),
    Layer.mock(PeerLinks.PeerLinks)({}),
  );
  return McpHttpServer.toolkitRegistration(OrchestratorToolkit, OrchestratorHandlers.layer).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(experiments),
    Layer.provide(
      Layer.mock(ProjectBotRegistry.ProjectBotRegistry)({
        isBotThread: (threadId) => Effect.succeed(threadId === botSendThreadId),
      }),
    ),
    Layer.provide(threads),
    Layer.provide(remoteDelegation),
    Layer.provide(noSharedProjectsLayer),
    Layer.provide(
      OrchestratorMcpService.layer.pipe(
        Layer.provide(NodeCrypto.layer),
        Layer.provide(threads),
        Layer.provide(remoteDelegation),
        Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
        Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
        Layer.provide(Layer.mock(ProviderRegistry.ProviderRegistry)({})),
        Layer.provide(Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({})),
        Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
        Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
        Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(
          Layer.mock(ProjectBotRegistry.ProjectBotRegistry)({
            isBotThread: (threadId) => Effect.succeed(threadId === botSendThreadId),
          }),
        ),
      ),
    ),
  );
};

const decodeSendFailure = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ code: Schema.String, message: Schema.String })),
);

/** A real `t3_thread_send` call, returning what it answered and what reached thread intake. */
const callBotThreadSend = (sent: Array<unknown>, args: Record<string, unknown>) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const { content } = yield* server
      .callTool({ name: "t3_thread_send", arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, botSendScope()),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
    const text = content.map((part) => (part.type === "text" ? part.text : "")).join("");
    return (yield* decodeSendFailure(text)) as { readonly code: string; readonly message: string };
  }).pipe(Effect.provide(botThreadSendServer(sent)));

it.effect("t3_thread_send never starts a turn in a bot's run thread", () =>
  Effect.gen(function* () {
    // The bot's run's own message id, and a steer beside it, are refused before anything is sent.
    for (const args of [
      { message: "Run it again.", clientRequestId: "bot-run:bot-run-1" },
      { message: "Change course.", mode: "steer", clientRequestId: "bot-steer" },
    ]) {
      const sent: Array<unknown> = [];
      const failure = yield* callBotThreadSend(sent, { threadId: botSendThreadId, ...args });
      expect(failure).toEqual({
        code: "capability_denied",
        message: ProjectBotRegistry.BOT_THREAD_TAKES_NO_MESSAGES,
      });
      expect(sent).toEqual([]);
    }
  }),
);

it.effect("t3_thread_send's arguments carry no server-started marker", () =>
  Effect.gen(function* () {
    const sent: Array<unknown> = [];
    const rejected = yield* callBotThreadSend(sent, {
      threadId: botSendThreadId,
      message: "Change course.",
      mode: "steer",
      clientRequestId: "bot-steer",
      serverTurn: true,
    }).pipe(Effect.flip);
    // The tool refuses the argument outright, so it can never be mistaken for a server start.
    expect(rejected).toMatchObject({ _tag: "InvalidParams" });
    expect(String(rejected)).toContain("serverTurn");
    expect(sent).toEqual([]);
  }),
);
