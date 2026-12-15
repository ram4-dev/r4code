import { OrchestratorMcpFailure, type ProjectBotError, type ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ProjectBots from "../../../bots/ProjectBots.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { BotToolkit } from "./tools.ts";

const botsFailure = (error: ProjectBotError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "failed" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

/** The project named, or the calling thread's own. */
const botsProject = Effect.fn("mcp.bots.project")(function* (projectId: ProjectId | undefined) {
  if (projectId !== undefined) return projectId;
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread !== undefined) {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const metadata = yield* threads
      .getThreadLinkMetadata([scope.thread.threadId])
      .pipe(Effect.orElseSucceed(() => ({})));
    const own = (metadata as Record<string, { readonly projectId: ProjectId | null }>)[
      scope.thread.threadId
    ]?.projectId;
    if (own !== undefined && own !== null) return own;
  }
  return yield* new OrchestratorMcpFailure({
    code: "invalid_request",
    message: "Name the bots' project with projectId.",
  });
});

const handlers = {
  t3_bot_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      return yield* bots
        .snapshot(yield* botsProject(input.projectId))
        .pipe(Effect.mapError(botsFailure));
    }),
  ),
  t3_bot_create: McpToolAccess.writesOwnerOnly("create project bots", (input) =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const { projectId: requestedProjectId, ...settings } = input;
      const bot = yield* bots
        .create(ProjectBots.OWNER_ACTOR, {
          ...settings,
          projectId: yield* botsProject(requestedProjectId),
        })
        .pipe(Effect.mapError(botsFailure));
      return { bot };
    }),
  ),
  t3_bot_update: McpToolAccess.writesOwnerOnly("update project bots", (input) =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const { projectId: requestedProjectId, notes, notesVersion, ...settings } = input;
      const bot = yield* bots
        .update(ProjectBots.OWNER_ACTOR, {
          ...settings,
          projectId: yield* botsProject(requestedProjectId),
          ...(notes === undefined ? {} : { notes }),
          ...(notesVersion === undefined ? {} : { notesVersion }),
        })
        .pipe(Effect.mapError(botsFailure));
      return { bot };
    }),
  ),
  t3_bot_set_status: McpToolAccess.writesOwnerOnly("change project bot status", (input) =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const bot = yield* bots
        .setStatus(ProjectBots.OWNER_ACTOR, {
          projectId: yield* botsProject(input.projectId),
          botId: input.botId,
          status: input.status,
        })
        .pipe(Effect.mapError(botsFailure));
      return { bot };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof BotToolkit.tools>;

export const layer = McpToolAccess.toLayer(BotToolkit, handlers);
