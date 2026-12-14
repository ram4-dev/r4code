import {
  BOARD_MENTIONS_MAX,
  BOARD_POST_MAX_LENGTH,
  BOARD_READ_MAX_LIMIT,
  BoardParticipantId,
  BoardParticipantsResult,
  BoardPostResult,
  BoardReadResult,
  NonNegativeInt,
  OrchestratorMcpClientRequestId,
  OrchestratorMcpFailure,
  PROJECT_BOT_TEXT_MAX_LENGTH,
  ProjectBot,
  ProjectId,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ProjectBoard from "../../../board/ProjectBoard.ts";
import * as ProjectBotRegistry from "../../../bots/ProjectBotRegistry.ts";
import * as ProjectBots from "../../../bots/ProjectBots.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ProjectBoard.ProjectBoard,
  ProjectBotRegistry.ProjectBotRegistry,
  ProjectBots.ProjectBots,
  SecureRandom.SecureRandom,
];

const projectId = Schema.optional(ProjectId).annotate({
  description: "The board's project. Defaults to your thread's project.",
});

const BoardReadTool = Tool.make("t3_board_read", {
  description:
    "Read a project's board, oldest first. Pass the returned `cursor` as `afterSequence` to read only newer posts.",
  parameters: Schema.Struct({
    projectId,
    afterSequence: Schema.optional(NonNegativeInt),
    limit: Schema.optional(NonNegativeInt.check(Schema.isLessThanOrEqualTo(BOARD_READ_MAX_LIMIT))),
  }),
  success: BoardReadResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Read a project board")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BoardParticipantsTool = Tool.make("t3_board_participants", {
  description:
    "Find who can be mentioned on a project's board: the owner, members and the project's agent threads, with each one's `id`.",
  parameters: Schema.Struct({
    projectId,
    query: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
  }),
  success: BoardParticipantsResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Find board participants")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const BoardPostTool = Tool.make("t3_board_post", {
  description:
    "Post on a project's board for its people and agents. Only participants in `mentions` are notified, and a mentioned agent thread is woken with the post. Get ids from t3_board_participants.",
  parameters: Schema.Struct({
    projectId,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(BOARD_POST_MAX_LENGTH)),
    mentions: Schema.optional(
      Schema.Array(BoardParticipantId).check(Schema.isMaxLength(BOARD_MENTIONS_MAX)),
    ),
    clientRequestId: Schema.optional(OrchestratorMcpClientRequestId).annotate({
      description: "Reuse it when retrying, so the post is stored once.",
    }),
  }),
  success: BoardPostResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Post on a project board")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const BotNotesTool = Tool.make("t3_bot_notes", {
  description:
    "For a project bot's run only: replace the bot's notes, which every later run of the bot is given. Keep what is worth remembering.",
  parameters: Schema.Struct({
    notes: Schema.String.check(Schema.isMaxLength(PROJECT_BOT_TEXT_MAX_LENGTH)),
  }),
  success: Schema.Struct({ bot: ProjectBot }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Rewrite a bot's notes")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const BoardToolkit = Toolkit.make(
  BoardReadTool,
  BoardParticipantsTool,
  BoardPostTool,
  BotNotesTool,
);
