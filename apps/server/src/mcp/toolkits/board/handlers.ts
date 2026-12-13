import {
  OrchestratorMcpFailure,
  type ProjectBoardError,
  type ProjectBotError,
  type ProjectBotId,
  type ProjectId,
  parseBoardParticipantId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ProjectBoard from "../../../board/ProjectBoard.ts";
import * as ProjectBotRegistry from "../../../bots/ProjectBotRegistry.ts";
import * as ProjectBots from "../../../bots/ProjectBots.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertModesWithinLimits, loadCaller } from "../../threadAccess.ts";
import { BoardToolkit } from "./tools.ts";

const boardFailure = (error: ProjectBoardError | ProjectBotError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "failed" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

/** The project named, or the calling thread's own. */
const boardProject = Effect.fn("mcp.board.project")(function* (projectId: ProjectId | undefined) {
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
    message: "Name the board's project with projectId.",
  });
});

const boardCaller = (
  scope: McpInvocationContext.McpInvocationContext["Service"],
): ProjectBoard.BoardAuthor =>
  scope.thread === undefined
    ? { kind: "owner" }
    : { kind: "agent", threadId: scope.thread.threadId };

const handlers = {
  t3_board_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      return yield* board
        .read({
          projectId: yield* boardProject(input.projectId),
          ...(input.afterSequence === undefined ? {} : { afterSequence: input.afterSequence }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        })
        .pipe(Effect.mapError(boardFailure));
    }),
  ),
  t3_board_participants: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const board = yield* ProjectBoard.ProjectBoard;
      return yield* board
        .participants(boardCaller(scope), {
          projectId: yield* boardProject(input.projectId),
          ...(input.query === undefined ? {} : { query: input.query }),
        })
        .pipe(Effect.mapError(boardFailure));
    }),
  ),
  // A mentioned agent is sent the post, so it is checked as a send to that thread. A mentioned bot
  // runs with its own modes, which must stay within the caller's.
  t3_board_post: McpToolAccess.writesThreads(
    (input) =>
      (input.mentions ?? []).flatMap((id) => {
        const ref = parseBoardParticipantId(id);
        return ref?.kind === "agent" ? [ref.threadId] : [];
      }),
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const board = yield* ProjectBoard.ProjectBoard;
        const random = yield* SecureRandom.SecureRandom;
        const projectId = yield* boardProject(input.projectId);
        const botIds = (input.mentions ?? []).flatMap((id) => {
          const ref = parseBoardParticipantId(id);
          return ref?.kind === "bot" ? [ref.botId as ProjectBotId] : [];
        });
        if (botIds.length > 0) {
          const caller = yield* loadCaller();
          const bots = yield* ProjectBotRegistry.ProjectBotRegistry;
          for (const botId of botIds) {
            const bot = yield* bots.bot(botId);
            // A bot of another project is no participant here; board.post refuses it.
            if (Option.isSome(bot) && bot.value.projectId === projectId) {
              yield* assertModesWithinLimits(caller.limits, bot.value, `Bot "${bot.value.name}"`);
            }
          }
        }
        const post = yield* board
          .post(boardCaller(scope), {
            projectId,
            clientPostId: input.clientRequestId ?? (yield* random.uuidV4()),
            text: input.text,
            mentions: input.mentions ?? [],
          })
          .pipe(Effect.mapError(boardFailure));
        return { post };
      }),
    "post on this environment's project boards",
  ),
  // Only the bot's own run thread may write its notes; the service checks the caller's bot.
  t3_bot_notes: McpToolAccess.writesThreads(
    () => [],
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        if (scope.thread === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Only a project bot's run can rewrite its notes.",
          });
        }
        const bots = yield* ProjectBots.ProjectBots;
        const bot = yield* bots
          .updateNotes(scope.thread.threadId, input.notes)
          .pipe(Effect.mapError(boardFailure));
        return { bot };
      }),
    "rewrite this environment's bot notes",
  ),
} satisfies McpToolAccess.Handlers<typeof BoardToolkit.tools>;

export const layer = McpToolAccess.toLayer(BoardToolkit, handlers);
