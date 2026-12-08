import { OrchestratorMcpFailure, type ProjectId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

import * as ProjectMemberGrants from "../auth/ProjectMemberGrants.ts";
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

const outsideProject = (what: string) =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: `This thread's project is shared with other people, so its agent works only inside it. ${what} is outside it.`,
  });

/**
 * An agent in a project some member can open acts for people the owner did not give the rest of
 * the environment, so it reaches only its own project. Agents in the owner's own projects, and
 * outside clients the owner approved, keep what they had.
 */
export const confineSharedProjectAgent = Effect.fn("mcp.confineSharedProjectAgent")(function* (
  toolName: string,
  params: unknown,
  /** The call goes to a linked environment, which is outside every project here. */
  remote: boolean,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined) return undefined;
  const grants = yield* Effect.serviceOption(ProjectMemberGrants.ProjectMemberGrants);
  const threads = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  if (Option.isNone(grants) || Option.isNone(threads)) return undefined;
  const members = yield* grants.value.members();
  if (members.size === 0) return undefined;
  const caller = yield* threads.value
    .getThreadLinkMetadata([scope.thread.threadId])
    .pipe(
      Effect.orElseSucceed(
        () => ({}) as Record<ThreadId, { readonly projectId: ProjectId | null }>,
      ),
    );
  const ownProject = caller[scope.thread.threadId]?.projectId ?? null;
  if (ownProject === null || !(yield* grants.value.isSharedProject(ownProject))) return undefined;
  const targets = namedTargets(params);
  if (targets.allProjects) return yield* outsideProject("Every project");
  if (remote) return yield* outsideProject("A linked environment");
  for (const projectId of targets.projectIds) {
    if (projectId !== ownProject) return yield* outsideProject(`Project ${projectId}`);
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
      return yield* outsideProject("The scheduled task");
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
        return yield* outsideProject("A named thread");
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
