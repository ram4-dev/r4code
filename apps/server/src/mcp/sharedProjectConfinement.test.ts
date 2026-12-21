// @effect-diagnostics nodeBuiltinImport:off - the test reads its own source to guard the AEL anchor shape.
import * as NodeFS from "node:fs";

import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectMemberGrants from "../auth/ProjectMemberGrants.ts";
import { ProjectBotRegistry } from "../bots/ProjectBotRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import { confineSharedProjectAgent } from "./sharedProjectConfinement.ts";

const shared = ProjectId.make("project:shared");
const ownerOnly = ProjectId.make("project:owner-only");
const sharedThread = ThreadId.make("thread:shared");
const ownerThread = ThreadId.make("thread:owner-only");
const botThread = ThreadId.make("thread:bot-run");
const botNoProjectThread = ThreadId.make("thread:bot-no-project");
const projects = new Map([
  [sharedThread, shared],
  [ownerThread, ownerOnly],
  [botThread, ownerOnly],
]);

const agentIn = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:confinement"),
  requestNamespace: `thread:${threadId}`,
  thread: {
    threadId,
    providerSessionId: "session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const members = new Map([
  [
    "ana",
    {
      name: "Ana",
      createdAt: "2026-01-01T00:00:00.000Z",
      roles: new Map([[shared, "editor" as const]]),
    },
  ],
]);

const grantsLayer = Layer.mock(ProjectMemberGrants.ProjectMemberGrants)({
  members: () => Effect.succeed(members),
  member: (memberId) => Effect.succeed(Option.fromNullishOr(members.get(memberId))),
  isSharedProject: (projectId) => Effect.succeed(projectId === shared),
});

const schedulerLayer = Layer.mock(ScheduledTasks.ScheduledTaskService)({
  list: () =>
    Effect.succeed({
      tasks: [
        { id: "task:shared", projectId: shared },
        { id: "task:owner-only", projectId: ownerOnly },
      ] as never,
    }),
});

const botsLayer = Layer.mock(ProjectBotRegistry)({
  isBotThread: (threadId) =>
    Effect.succeed(threadId === botThread || threadId === botNoProjectThread),
});

const threadsLayer = (metadata: "ok" | "unreadable") =>
  Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadLinkMetadata: (threadIds) =>
      metadata === "unreadable"
        ? Effect.fail(new Error("metadata unavailable") as never)
        : Effect.succeed(
            Object.fromEntries(
              threadIds.map((threadId) => [
                threadId,
                { projectId: projects.get(threadId) ?? null },
              ]),
            ) as never,
          ),
  });

interface CallOptions {
  readonly bots?: boolean;
  readonly grants?: boolean;
  readonly threads?: boolean;
  readonly callerMetadata?: "ok" | "unreadable";
}

const call = (
  caller: ThreadId,
  toolName: string,
  params: unknown,
  remote = false,
  options: CallOptions = {},
) => {
  const { bots = true, grants = true, threads = true, callerMetadata = "ok" } = options;
  return confineSharedProjectAgent(toolName, params, remote).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, agentIn(caller)),
    Effect.provide(
      Layer.mergeAll(
        grants ? grantsLayer : Layer.empty,
        schedulerLayer,
        threads ? threadsLayer(callerMetadata) : Layer.empty,
        bots ? botsLayer : Layer.empty,
      ),
    ),
  );
};

it.effect.each([
  { name: "another project", params: { projectId: ownerOnly } },
  { name: "every project", params: { allProjects: true } },
  { name: "every project nested in options", params: { options: { allProjects: true } } },
  {
    name: "an array of projects that includes another project",
    params: { projectIds: [shared, ownerOnly] },
  },
  {
    name: "a nested project filter that names another project",
    params: { filter: { projectId: ownerOnly } },
  },
  { name: "a thread of another project", params: { threadId: ownerThread } },
  {
    name: "a list of threads that includes another project's thread",
    params: { threadIds: [sharedThread, ownerThread] },
  },
  { name: "a thread with no project", params: { threadId: ThreadId.make("thread:no-project") } },
  { name: "a linked environment", params: {}, remote: true },
])("keeps an agent in a shared project away from $name", ({ params, remote }) =>
  Effect.gen(function* () {
    const failure = yield* call(sharedThread, "t3_thread_read", params, remote).pipe(Effect.flip);
    expect(failure.code).toBe("capability_denied");
  }),
);

it.effect("runs a scheduled task now only from the task's own shared project", () =>
  Effect.gen(function* () {
    const failure = yield* call(sharedThread, "run_scheduled_task_now", {
      taskId: "task:owner-only",
    }).pipe(Effect.flip);
    expect(failure.code).toBe("capability_denied");
    const missing = yield* call(sharedThread, "run_scheduled_task_now", {
      taskId: "task:missing",
    }).pipe(Effect.flip);
    expect(missing.code).toBe("capability_denied");
    yield* call(sharedThread, "run_scheduled_task_now", { taskId: "task:shared" });
    yield* call(ownerThread, "run_scheduled_task_now", { taskId: "task:shared" });
  }),
);

it.effect("lets the agent work in its own project and lists only that project", () =>
  Effect.gen(function* () {
    const ownProject = yield* call(sharedThread, "t3_thread_read", { projectId: shared });
    expect(ownProject?.({ ok: true })).toEqual({ ok: true });
    const ownThread = yield* call(sharedThread, "t3_thread_read", { threadId: sharedThread });
    expect(ownThread?.({ ok: true })).toEqual({ ok: true });
    const narrow = yield* call(sharedThread, "t3_project_list", { threadId: sharedThread });
    expect(narrow?.({ projects: [{ id: shared }, { id: ownerOnly }] })).toEqual({
      projects: [{ id: shared }],
    });
  }),
);

it.effect("leaves an agent in the owner's own project unconfined", () =>
  Effect.gen(function* () {
    expect(yield* call(ownerThread, "t3_thread_read", { threadId: sharedThread })).toBeUndefined();
  }),
);

it.effect("refuses agent threads when the project bot registry is unavailable", () =>
  Effect.gen(function* () {
    const failure = yield* call(ownerThread, "t3_thread_read", { threadId: sharedThread }, false, {
      bots: false,
    }).pipe(Effect.flip);
    expect(failure.code).toBe("capability_denied");
    expect(failure.message).toContain("project bot");
  }),
);

it.effect("refuses agent threads when the thread service is unavailable", () =>
  Effect.gen(function* () {
    const failure = yield* call(ownerThread, "t3_thread_read", {}, false, {
      threads: false,
    }).pipe(Effect.flip);
    expect(failure.code).toBe("capability_denied");
    expect(failure.message).toContain("Cannot tell which project");
  }),
);

it.effect("refuses agent threads when project member grants are unavailable", () =>
  Effect.gen(function* () {
    const failure = yield* call(ownerThread, "t3_thread_read", {}, false, {
      grants: false,
    }).pipe(Effect.flip);
    expect(failure.code).toBe("capability_denied");
    expect(failure.message).toContain("shared");
  }),
);

it.effect("refuses agent threads when the caller thread's project cannot be read", () =>
  Effect.gen(function* () {
    const failure = yield* call(sharedThread, "t3_thread_read", {}, false, {
      callerMetadata: "unreadable",
    }).pipe(Effect.flip);
    expect(failure.code).toBe("capability_denied");
    expect(failure.message).toContain("Could not check");
  }),
);

it.effect("refuses a shared-project agent whose thread has no project", () =>
  Effect.gen(function* () {
    const failure = yield* call(
      ThreadId.make("thread:no-project-caller"),
      "t3_thread_read",
      {},
    ).pipe(Effect.flip);
    expect(failure.code).toBe("capability_denied");
    expect(failure.message).toContain("no project");
  }),
);

it.effect("keeps a bot's run out of every project when its thread has no project", () =>
  Effect.gen(function* () {
    const failure = yield* call(botNoProjectThread, "t3_board_read", {}).pipe(Effect.flip);
    expect(failure.code).toBe("capability_denied");
    expect(failure.message).toContain("Every project");
  }),
);

it.effect.each([
  { tool: "t3_thread_launch", params: {} },
  { tool: "delegate_task", params: {} },
  { tool: "schedule_task", params: {} },
  { tool: "t3_thread_configure", params: {} },
  { tool: "t3_thread_send", params: { threadId: ownerThread } },
  { tool: "t3_queue", params: { threadId: ownerThread } },
  { tool: "t3_board_read", params: { projectId: shared } },
  { tool: "t3_notch_display_set", params: { clientId: "shared-mac", display: "automatic" } },
  { tool: "t3_notch_settings_set", params: { clientId: "shared-mac", enabled: true } },
])("keeps a bot's run from $tool even in an unshared project", ({ tool, params }) =>
  Effect.gen(function* () {
    const failure = yield* call(botThread, tool, params).pipe(Effect.flip);
    expect(failure.code).toBe("capability_denied");
    yield* call(botThread, "t3_board_read", { projectId: ownerOnly });
    yield* call(botThread, "t3_queue", { threadId: botThread });
  }),
);

it.effect("lets a bot's run organize only its own thread", () =>
  Effect.gen(function* () {
    const failure = yield* call(botThread, "t3_thread_organize", {
      threadId: ownerThread,
      action: "archive",
    }).pipe(Effect.flip);
    expect(failure.code).toBe("capability_denied");
    yield* call(botThread, "t3_thread_organize", { threadId: botThread, action: "archive" });
    yield* call(botThread, "t3_thread_organize", { action: "mark_unread" });
  }),
);

it.effect.each([
  {
    tool: "unlink_pull_requests",
    params: { threadId: ownerThread, states: ["open"] },
  },
  { tool: "link_issue", params: { threadId: ownerThread, url: "https://example.test/issues/1" } },
])("keeps a bot's run from pointing $tool at another thread", ({ tool, params }) =>
  Effect.gen(function* () {
    const failure = yield* call(botThread, tool, params).pipe(Effect.flip);
    expect(failure.code).toBe("capability_denied");
    yield* call(botThread, tool, { ...params, threadId: botThread });
    yield* call(ownerThread, tool, params);
  }),
);

it.effect.each([
  { tool: "watch_pull_request", params: { threadId: ownerThread } },
  { tool: "watch_pull_request", params: { threadId: botThread } },
  { tool: "watch_pull_request", params: {} },
  { tool: "unwatch_pull_request", params: { threadId: ownerThread } },
  { tool: "unwatch_pull_request", params: {} },
])("keeps a bot's run from $tool for any thread, even its own", ({ tool, params }) =>
  Effect.gen(function* () {
    const failure = yield* call(botThread, tool, params).pipe(Effect.flip);
    expect(failure.code).toBe("capability_denied");
  }),
);

it.effect("leaves organize and watches unconfined for an agent in an unshared project", () =>
  Effect.gen(function* () {
    expect(
      yield* call(ownerThread, "t3_thread_organize", { threadId: botThread, action: "archive" }),
    ).toBeUndefined();
    expect(yield* call(ownerThread, "watch_pull_request", { threadId: botThread })).toBeUndefined();
    expect(
      yield* call(ownerThread, "unwatch_pull_request", { threadId: botThread }),
    ).toBeUndefined();
  }),
);

it("anchors confineSharedProjectAgent on a narrow function declaration", () => {
  const source = NodeFS.readFileSync(
    new URL("./sharedProjectConfinement.ts", import.meta.url),
    "utf8",
  );
  expect(source).toMatch(/^export function confineSharedProjectAgent\(/m);
  expect(source).not.toMatch(/^export const confineSharedProjectAgent\b/m);
});
