import { OrchestratorMcpFailure, type ProjectId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

import * as ProjectMemberGrants from "../auth/ProjectMemberGrants.ts";
import { ProjectBotRegistry } from "../bots/ProjectBotRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";

const isThreadKey = (key: string) =>
  key === "threadId" ||
  key === "threadIds" ||
  key.endsWith("ThreadId") ||
  key.endsWith("ThreadIds");

/** Every project and thread a tool call names, at any depth of its parameters. */
const namedTargets = (params: unknown) => {
  const projectIds = new Set<ProjectId>();
  const threadIds = new Set<ThreadId>();
  let allProjects = false;
  const visit = (value: unknown, key: string | undefined) => {
    if (typeof value === "string") {
      if (key === "projectId" || key === "projectIds") projectIds.add(value as ProjectId);
      else if (key !== undefined && isThreadKey(key)) threadIds.add(value as ThreadId);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, key);
      return;
    }
    if (Predicate.isObject(value)) {
      for (const [childKey, child] of Object.entries(value)) {
        if (childKey === "allProjects" && child === true) allProjects = true;
        visit(child, childKey);
      }
    }
  };
  visit(params, undefined);
  return { projectIds, threadIds, allProjects };
};

const SHARED_REASON =
  "This thread's project is shared with other people, so its agent works only inside it.";
const BOT_REASON = "This thread is a project bot's run, and a bot works only inside its project.";

/**
 * Work these tools start, watch or change would run outside the bot's own runs, so its
 * credential, project and archive limits would not follow it.
 */
const BOT_REFUSED_TOOLS = new Set([
  "create_threads",
  "delegate_task",
  "task_cancel",
  "schedule_task",
  "delete_scheduled_task",
  "run_scheduled_task_now",
  "request_secret",
  "t3_thread_launch",
  "t3_thread_import",
  "t3_thread_send",
  "t3_thread_send_attachments",
  "t3_thread_handoff",
  "t3_thread_transfer",
  "t3_thread_configure",
  "t3_worktree_handoff",
  "watch_pull_request",
  "unwatch_pull_request",
  "t3_workflow",
  "t3_project_create",
  "t3_project_clone",
  "t3_project_update",
  "t3_project_delete",
  "t3_environment_link",
  "t3_environment_unlink",
  "t3_environment_preferences_update",
  "t3_mcp_server_update",
  "t3_theme_set",
  "t3_notch_display_set",
  "t3_notch_settings_set",
  "t3_bot_create",
  "t3_bot_update",
  "t3_bot_set_status",
]);

/** Tools a bot's run may point only at its own thread: elsewhere they would drive another agent. */
const BOT_OWN_THREAD_TOOLS = new Set([
  "t3_queue",
  "t3_pending_request",
  "t3_thread_interrupt",
  "t3_thread_update",
  "t3_thread_organize",
  "t3_workflow_stop",
  "link_pull_request",
  "link_pull_requests",
  "unlink_pull_request",
  "unlink_pull_requests",
  "link_issue",
  "unlink_issue",
]);

const outsideProject = (what: string, reason = SHARED_REASON) =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: `${reason} ${what} is outside it.`,
  });

const confine = Effect.fn("mcp.confineSharedProjectAgent")(function* (
  toolName: string,
  params: unknown,
  /** The call goes to a linked environment, which is outside every project here. */
  remote: boolean,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined) return undefined;
  const grants = yield* Effect.serviceOption(ProjectMemberGrants.ProjectMemberGrants);
  const threads = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  const bots = yield* Effect.serviceOption(ProjectBotRegistry);
  if (Option.isNone(threads)) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Cannot tell which project this thread belongs to, so its tools are refused.",
    });
  }
  if (Option.isNone(bots)) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Cannot tell whether this thread is a project bot's run, so its tools are refused.",
    });
  }
  // A bot is a project principal: its runs stay in its project whether or not anyone shares it.
  const botThread = yield* bots.value.isBotThread(scope.thread.threadId);
  if (botThread && BOT_REFUSED_TOOLS.has(toolName)) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message:
        "This thread is a project bot's run. A bot works only through its own runs, so it cannot start or message other threads, tasks or workflows, watch pull requests, change its harness, or change the environment.",
    });
  }
  if (
    botThread &&
    BOT_OWN_THREAD_TOOLS.has(toolName) &&
    [...namedTargets(params).threadIds].some((threadId) => threadId !== scope.thread?.threadId)
  ) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This thread is a project bot's run, so it can change only its own thread.",
    });
  }
  if (!botThread) {
    if (Option.isNone(grants)) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Cannot tell whether this thread's project is shared, so its tools are refused.",
      });
    }
    const members = yield* grants.value.members();
    if (members.size === 0) return undefined;
  }
  const outside = (what: string) => outsideProject(what, botThread ? BOT_REASON : SHARED_REASON);
  const caller = yield* threads.value.getThreadLinkMetadata([scope.thread.threadId]).pipe(
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "Could not check which project this thread belongs to, so its tools are refused.",
        }),
    ),
  );
  const ownProject = caller[scope.thread.threadId]?.projectId ?? null;
  if (botThread) {
    if (ownProject === null) return yield* outside("Every project");
  } else if (ownProject === null) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This thread has no project to confine its tools to, so they are refused.",
    });
  } else if (Option.isNone(grants) || !(yield* grants.value.isSharedProject(ownProject))) {
    return undefined;
  }
  const targets = namedTargets(params);
  if (targets.allProjects) return yield* outside("Every project");
  if (remote) return yield* outside("A linked environment");
  for (const projectId of targets.projectIds) {
    if (projectId !== ownProject) return yield* outside(`Project ${projectId}`);
  }
  // This tool names its task only by id, so the task's own project decides.
  if (toolName === "run_scheduled_task_now" && Predicate.hasProperty(params, "taskId")) {
    const scheduler = yield* Effect.serviceOption(ScheduledTasks.ScheduledTaskService);
    const tasks = Option.isNone(scheduler)
      ? undefined
      : (yield* scheduler.value.list().pipe(Effect.option)).pipe(
          Option.map((listed) => listed.tasks),
          Option.getOrUndefined,
        );
    const task = tasks?.find((candidate) => candidate.id === params.taskId);
    if (task === undefined || task.projectId !== ownProject) {
      return yield* outside("The scheduled task");
    }
  }
  if (targets.threadIds.size > 0) {
    const named = yield* threads.value.getThreadLinkMetadata([...targets.threadIds]).pipe(
      Effect.mapError(
        () =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Could not check which project the named threads belong to.",
          }),
      ),
    );
    for (const metadata of Object.values(named)) {
      if (metadata.projectId !== ownProject) {
        return yield* outside("A named thread");
      }
    }
  }
  // Listing tools that span projects by default answer for this project only.
  return (result: unknown): unknown =>
    toolName === "t3_project_list" &&
    Predicate.hasProperty(result, "projects") &&
    Array.isArray(result.projects)
      ? {
          ...result,
          projects: result.projects.filter(
            (project: unknown) => Predicate.hasProperty(project, "id") && project.id === ownProject,
          ),
        }
      : result;
});

/**
 * An agent in a project some member can open acts for people the owner did not give the rest of
 * the environment, so it reaches only its own project. Agents in the owner's own projects, and
 * outside clients the owner approved, keep what they had.
 */
export function confineSharedProjectAgent(
  toolName: string,
  params: unknown,
  remote: boolean,
): Effect.Effect<
  ((result: unknown) => unknown) | undefined,
  OrchestratorMcpFailure,
  McpInvocationContext.McpInvocationContext
> {
  return confine(toolName, params, remote);
}
