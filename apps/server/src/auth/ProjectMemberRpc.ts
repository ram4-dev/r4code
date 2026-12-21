import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
  EnvironmentAuthorizationError,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadLaunchInput,
  type OrchestrationV2ThreadLinkMetadata,
  type ProjectId,
  type ProjectMemberRole,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import type { ServerSettings } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";

import {
  type MemberEntry,
  memberRoleAllows,
  type ProjectMemberGrants,
} from "./ProjectMemberGrants.ts";

/**
 * What a member's RPC touches. A method a member may call either names its targets here or
 * filters its own result by the member's grants; every other method is refused, so a method
 * added later stays closed to members until someone decides what it reaches.
 */
type MemberRpcRule =
  | { readonly kind: "thread" }
  | { readonly kind: "launch" }
  | { readonly kind: "command" }
  /** The payload names one project in `projectId`. */
  | { readonly kind: "project" }
  /** The handler narrows its result to the member's projects. */
  | { readonly kind: "filtered" }
  /** Environment state every client needs to run, naming no project's content. */
  | { readonly kind: "environment" };

const thread = { kind: "thread" } as const;
const filtered = { kind: "filtered" } as const;
const environment = { kind: "environment" } as const;
const project = { kind: "project" } as const;

const MEMBER_RPC_RULES: Readonly<Record<string, MemberRpcRule>> = {
  [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: filtered,
  [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: filtered,
  [ORCHESTRATION_V2_WS_METHODS.searchThreads]: filtered,
  [ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads]: filtered,
  [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: filtered,
  [ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata]: filtered,
  [ORCHESTRATION_V2_WS_METHODS.getThreadFamily]: filtered,
  [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: thread,
  [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: thread,
  [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: thread,
  [ORCHESTRATION_V2_WS_METHODS.getTurnDiff]: thread,
  [ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff]: thread,
  [ORCHESTRATION_V2_WS_METHODS.searchThread]: thread,
  [ORCHESTRATION_V2_WS_METHODS.searchThreadStream]: thread,
  [ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]: thread,
  [ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion]: thread,
  [ORCHESTRATION_V2_WS_METHODS.getNativeChildWork]: thread,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: thread,
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: thread,
  [ORCHESTRATION_V2_WS_METHODS.launchThread]: { kind: "launch" },
  [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: { kind: "command" },
  [WS_METHODS.projectBoardSubscribe]: project,
  [WS_METHODS.projectBoardRead]: project,
  [WS_METHODS.projectBoardParticipants]: project,
  [WS_METHODS.projectBoardPost]: project,
  [WS_METHODS.projectBotsSubscribe]: project,
  [WS_METHODS.threadCallStart]: thread,
  [WS_METHODS.threadCallWatch]: thread,
  [WS_METHODS.threadCallHangup]: thread,
  [WS_METHODS.subscribeServerConfig]: environment,
  [WS_METHODS.subscribeServerLifecycle]: environment,
  [WS_METHODS.serverGetConfig]: environment,
  [WS_METHODS.serverGetSettings]: environment,
  [WS_METHODS.serverProbe]: environment,
  [WS_METHODS.serverReportClientActivity]: environment,
  [WS_METHODS.subscribeNotchDisplay]: environment,
  [WS_METHODS.subscribeNotchSettings]: environment,
};

/**
 * Commands a member may dispatch, with the threads each touches. Commands that pick a checkout,
 * reach another thread, or change what the environment runs stay with the owner.
 */
const memberCommandTargets = (
  command: OrchestrationV2Command,
):
  | { readonly threadIds: ReadonlyArray<ThreadId>; readonly projectIds: ReadonlyArray<ProjectId> }
  | undefined => {
  switch (command.type) {
    case "thread.create":
      return command.worktreePath === null &&
        command.branch === null &&
        command.initialMessage === undefined &&
        command.importedNativeThread === undefined
        ? { threadIds: [], projectIds: [command.projectId] }
        : undefined;
    case "message.dispatch":
      return command.senderThreadId === undefined &&
        command.sourcePlanRef === undefined &&
        command.scheduledTaskId === undefined &&
        command.linkedSender === undefined &&
        command.delegatedCompletion === undefined &&
        command.guestMessageId === undefined &&
        (command.dispatchMode === undefined || command.dispatchMode.type !== "defer_start")
        ? { threadIds: [command.threadId], projectIds: [] }
        : undefined;
    case "thread.metadata.update":
      return command.worktreePath === undefined &&
        command.branch === undefined &&
        command.expectedWorktreePath === undefined &&
        command.linkedPullRequest === undefined &&
        command.limitRecovery === undefined &&
        command.continuation === undefined
        ? { threadIds: [command.threadId], projectIds: [] }
        : undefined;
    case "thread.stop":
    case "thread.archive":
    case "thread.unarchive":
    case "thread.settle":
    case "thread.unsettle":
    case "thread.snooze":
    case "thread.unsnooze":
    case "thread.pin":
    case "thread.unpin":
    case "thread.visit":
    case "thread.mark-unread":
    case "thread.runtime-mode.set":
    case "thread.interaction-mode.set":
    case "thread.model-selection.set":
    case "run.interrupt":
    case "queue.resume":
    case "queued-run.start":
    case "queued-run.reorder":
    case "queued-run.cancel":
    case "queued-run.edit":
    case "queued-message.promote-to-steer":
    case "runtime-request.respond":
    case "thread.user-input.dismiss":
      return { threadIds: [command.threadId], projectIds: [] };
    default:
      return undefined;
  }
};

const launchTargets = (input: OrchestrationV2ThreadLaunchInput) =>
  input.workspaceStrategy.type === "existing_worktree" ||
  (input.workspaceStrategy.type === "worktree" &&
    input.workspaceStrategy.repositories !== undefined)
    ? undefined
    : { threadIds: [], projectIds: [input.projectId] };

const memberDenied = (requiredScope: AuthEnvironmentScope) =>
  new EnvironmentAuthorizationError({
    message: "Your role in this project does not allow this.",
    requiredScope,
  });

export interface MemberRpcContext {
  readonly member: () => Effect.Effect<Option.Option<MemberEntry>>;
  /** Projects of existing threads; an unknown or deleted thread is absent. */
  readonly threadProjects: (
    threadIds: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<ReadonlyMap<ThreadId, ProjectId>>;
}

export interface MemberAccess extends MemberRpcContext {
  readonly memberId: string;
  /** Every project the member holds a role in; any role reads. */
  readonly readableProjects: () => Effect.Effect<ReadonlySet<ProjectId>>;
  /** Completes when the member's grants change, so its connection starts over under new ones. */
  readonly awaitChange: Effect.Effect<void>;
}

/** Without the grants service a member reaches nothing. */
export const makeMemberAccess = <E>(
  memberId: string,
  grants: Option.Option<ProjectMemberGrants["Service"]>,
  threadLinkMetadata: (
    threadIds: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<Record<ThreadId, OrchestrationV2ThreadLinkMetadata>, E>,
): MemberAccess => {
  const member = () =>
    Option.isNone(grants)
      ? Effect.succeed(Option.none<MemberEntry>())
      : grants.value.member(memberId);
  return {
    memberId,
    member,
    threadProjects: (threadIds) =>
      threadLinkMetadata(threadIds).pipe(
        Effect.map(
          (metadata) =>
            new Map(
              Object.entries(metadata).flatMap(([threadId, { projectId }]) =>
                projectId === null ? [] : [[threadId as ThreadId, projectId] as const],
              ),
            ),
        ),
        Effect.orElseSucceed(() => new Map<ThreadId, ProjectId>()),
      ),
    readableProjects: () =>
      member().pipe(
        Effect.map((entry) =>
          Option.match(entry, {
            onNone: () => new Set<ProjectId>(),
            onSome: (value) => new Set(value.roles.keys()),
          }),
        ),
      ),
    awaitChange: Option.isNone(grants) ? Effect.never : grants.value.awaitChange(memberId),
  };
};

/** The member check that runs after the scope check, for every RPC a member session sends. */
export const authorizeMemberRpc = Effect.fn("ProjectMemberRpc.authorize")(function* (
  context: MemberRpcContext,
  method: string,
  payload: unknown,
  requiredScopes: ReadonlyArray<AuthEnvironmentScope>,
) {
  const needed: ProjectMemberRole = requiredScopes.includes(AuthOrchestrationOperateScope)
    ? "editor"
    : "viewer";
  const deniedScope =
    needed === "editor" ? AuthOrchestrationOperateScope : AuthOrchestrationReadScope;
  const rule = MEMBER_RPC_RULES[method];
  const member = yield* context.member();
  if (rule === undefined || Option.isNone(member)) return yield* memberDenied(deniedScope);
  if (rule.kind === "environment" || rule.kind === "filtered") return;
  const targets =
    rule.kind === "thread"
      ? { threadIds: [(payload as { readonly threadId: ThreadId }).threadId], projectIds: [] }
      : rule.kind === "project"
        ? { threadIds: [], projectIds: [(payload as { readonly projectId: ProjectId }).projectId] }
        : rule.kind === "launch"
          ? launchTargets(payload as OrchestrationV2ThreadLaunchInput)
          : memberCommandTargets(payload as OrchestrationV2Command);
  if (targets === undefined) return yield* memberDenied(deniedScope);
  const threadProjects =
    targets.threadIds.length === 0 ? new Map() : yield* context.threadProjects(targets.threadIds);
  const projectIds = [
    ...targets.projectIds,
    ...targets.threadIds.map((threadId) => threadProjects.get(threadId)),
  ];
  if (
    projectIds.length === 0 ||
    !projectIds.every(
      (projectId) =>
        projectId !== undefined && memberRoleAllows(member.value.roles.get(projectId), needed),
    )
  ) {
    return yield* memberDenied(deniedScope);
  }
});

/**
 * Narrows a member's shell stream to its projects. A member always starts from a snapshot, so
 * the visible threads it tracks are complete before any removal arrives.
 */
export const makeMemberShellFilter = (canRead: (projectId: ProjectId) => boolean) => {
  const visibleThreads = new Set<ThreadId>();
  return (item: OrchestrationV2ShellStreamItem): OrchestrationV2ShellStreamItem | undefined => {
    switch (item.kind) {
      case "synchronized":
      case "snapshot-required":
        return item;
      case "snapshot": {
        const snapshot = item.snapshot;
        const threads = snapshot.threads.filter((shell) => canRead(shell.projectId));
        const archivedThreads = snapshot.archivedThreads.filter((shell) =>
          canRead(shell.projectId),
        );
        const projects = snapshot.projects.filter((project) => canRead(project.id));
        const readableRoots = new Set(projects.map((project) => project.workspaceRoot));
        visibleThreads.clear();
        for (const shell of [...threads, ...archivedThreads]) visibleThreads.add(shell.id);
        return {
          ...item,
          // Enrichment names resolved roots across every project, so a member sees only its own.
          ...(item.resolvedRepositoryIdentityRoots === undefined
            ? {}
            : {
                resolvedRepositoryIdentityRoots: item.resolvedRepositoryIdentityRoots.filter(
                  (root) => readableRoots.has(root),
                ),
              }),
          snapshot: {
            ...snapshot,
            projects,
            threads,
            archivedThreads,
            ...(snapshot.olderSettled === undefined
              ? {}
              : {
                  olderSettled: {
                    ...snapshot.olderSettled,
                    counts: snapshot.olderSettled.counts.filter((count) =>
                      canRead(count.projectId),
                    ),
                  },
                }),
          },
        };
      }
      case "project.updated":
        return canRead(item.project.id) ? item : undefined;
      case "project.removed":
        return canRead(item.projectId) ? item : undefined;
      case "thread.updated":
        if (!canRead(item.thread.projectId)) {
          // A thread moved out of the member's projects leaves its list.
          if (!visibleThreads.delete(item.thread.id)) return undefined;
          return {
            kind: "thread.removed",
            sequence: item.sequence,
            location: item.location,
            threadId: item.thread.id,
          };
        }
        visibleThreads.add(item.thread.id);
        return item;
      case "thread.removed":
        return visibleThreads.has(item.threadId) ? item : undefined;
    }
  };
};

/** Project-keyed settings name other projects' scripts and instructions, so a member sees its own. */
export const narrowSettingsForMember = (
  settings: ServerSettings,
  canRead: (projectId: ProjectId) => boolean,
): ServerSettings => {
  const readable = <V>(record: Readonly<Record<ProjectId, V>>) =>
    Object.fromEntries(
      Object.entries(record).filter(([projectId]) => canRead(projectId as ProjectId)),
    ) as Record<ProjectId, V>;
  return {
    ...settings,
    projectAgentBrowserAccessOverrides: readable(settings.projectAgentBrowserAccessOverrides),
    projectScriptOverrides: readable(settings.projectScriptOverrides),
    projectAutoPullOverrides: readable(settings.projectAutoPullOverrides),
    projectSettingsOverrides: readable(settings.projectSettingsOverrides),
  };
};

const movesThreadOutOf = (
  event: OrchestrationV2DomainEvent,
  threadId: ThreadId,
  projects: ReadonlySet<ProjectId>,
) =>
  event.threadId === threadId &&
  event.type.startsWith("thread.") &&
  Predicate.hasProperty(event.payload, "projectId") &&
  typeof event.payload.projectId === "string" &&
  !projects.has(event.payload.projectId as ProjectId);

/**
 * A thread stream a member opened ends once the thread moves to a project the member cannot
 * read; the member check ran only when the stream opened. `watchThreadEvents` fixes its cursor
 * when run, so it runs before the project read and a move committed in between is replayed.
 */
export const streamWhileThreadReadable = <A, E, R, E2, E3>(
  access: MemberAccess,
  threadId: ThreadId,
  watchThreadEvents: Effect.Effect<Stream.Stream<OrchestrationV2DomainEvent, E2>, E3>,
  stream: Stream.Stream<A, E, R>,
): Stream.Stream<A, E | E3, R> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const events = yield* watchThreadEvents;
      const projects = yield* access.readableProjects();
      const projectId = (yield* access.threadProjects([threadId])).get(threadId);
      if (projectId === undefined || !projects.has(projectId)) return Stream.empty;
      const left = yield* Deferred.make<void>();
      yield* events.pipe(
        Stream.filter((event) => movesThreadOutOf(event, threadId, projects)),
        Stream.take(1),
        Stream.runDrain,
        Effect.ignore,
        Effect.andThen(Deferred.succeed(left, undefined)),
        Effect.forkScoped,
      );
      return stream.pipe(Stream.interruptWhen(Deferred.await(left)));
    }),
  );
