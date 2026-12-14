import * as Schema from "effect/Schema";

import { ThreadToolOverrides } from "./agentTools.ts";
import { NonNegativeInt, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { BoardParticipantId, BoardPostId } from "./projectBoard.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

/**
 * A project's native bot: a named, persistent agent identity that lives in one project. A board
 * mention queues a run; each run is a thread the bot owns, started with the bot's instructions and
 * notes, on its harness, with its tools, and acting for whoever mentioned it.
 */
export const ProjectBotId = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/),
).pipe(Schema.brand("ProjectBotId"));
export type ProjectBotId = typeof ProjectBotId.Type;

/** `paused` keeps mentions queued until resumed; `archived` refuses them and drops the queue. */
export const ProjectBotStatus = Schema.Literals(["active", "paused", "archived"]);
export type ProjectBotStatus = typeof ProjectBotStatus.Type;

/**
 * A credential the bot may use, named by the host environment variable that holds it. Only the
 * name is stored; the host resolves the value when a run's MCP servers start.
 */
export const ProjectBotCredentialRef = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[A-Z][A-Z0-9_]{0,63}$/),
);
export type ProjectBotCredentialRef = typeof ProjectBotCredentialRef.Type;

export const PROJECT_BOT_NAME_MAX_LENGTH = 64;
export const PROJECT_BOT_TEXT_MAX_LENGTH = 20_000;
const PROJECT_BOT_CREDENTIALS_MAX = 20;
export const PROJECT_BOT_MAX_CONCURRENT_RUNS = 10;

const BotName = TrimmedNonEmptyString.check(Schema.isMaxLength(PROJECT_BOT_NAME_MAX_LENGTH));
const BotText = Schema.String.check(Schema.isMaxLength(PROJECT_BOT_TEXT_MAX_LENGTH));
const ConcurrentRuns = NonNegativeInt.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(PROJECT_BOT_MAX_CONCURRENT_RUNS),
);
const CredentialRefs = Schema.Array(ProjectBotCredentialRef).check(
  Schema.isMaxLength(PROJECT_BOT_CREDENTIALS_MAX),
);

const BotSettingsFields = {
  name: BotName,
  /** The bot's standing prompt, given to every run. */
  instructions: BotText,
  /** The harness a run starts on. */
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  /** MCP servers and skills switched on or off for the bot's runs. */
  toolOverrides: ThreadToolOverrides,
  credentialRefs: CredentialRefs,
  maxConcurrentRuns: ConcurrentRuns,
};

export const ProjectBot = Schema.Struct({
  botId: ProjectBotId,
  projectId: ProjectId,
  ...BotSettingsFields,
  /** What the bot keeps across runs; its runs rewrite it with t3_bot_notes. */
  notes: BotText,
  /** Bumped with every notes write, so an editor's stale notes are refused. */
  notesVersion: NonNegativeInt,
  status: ProjectBotStatus,
  createdAt: Schema.DateTimeUtcFromString,
  updatedAt: Schema.DateTimeUtcFromString,
});
export type ProjectBot = typeof ProjectBot.Type;

/**
 * `queued`: waiting for a free slot or for the bot to resume. `running`: its thread was started.
 * The rest are how a run ended; `cancelled` also covers a run refused before it started.
 */
export const ProjectBotRunStatus = Schema.Literals([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
export type ProjectBotRunStatus = typeof ProjectBotRunStatus.Type;

export const ProjectBotRunId = TrimmedNonEmptyString.pipe(Schema.brand("ProjectBotRunId"));
export type ProjectBotRunId = typeof ProjectBotRunId.Type;

export const ProjectBotRun = Schema.Struct({
  runId: ProjectBotRunId,
  botId: ProjectBotId,
  projectId: ProjectId,
  /** The thread the run executes in, once started. */
  threadId: Schema.NullOr(ThreadId),
  postId: Schema.NullOr(BoardPostId),
  /** Who mentioned the bot; the run acts for them. */
  invokedBy: BoardParticipantId,
  invokedByName: TrimmedNonEmptyString,
  status: ProjectBotRunStatus,
  /** Why a run ended the way it did, when the server knows. */
  detail: Schema.NullOr(Schema.String),
  queuedAt: Schema.DateTimeUtcFromString,
  startedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  endedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
});
export type ProjectBotRun = typeof ProjectBotRun.Type;

export const ProjectBotEventKind = Schema.Literals([
  "created",
  "updated",
  "paused",
  "resumed",
  "archived",
  "restored",
  "invoked",
  "run_started",
  "run_ended",
  "notes_updated",
]);
export type ProjectBotEventKind = typeof ProjectBotEventKind.Type;

/** Every event names the bot that acts and the participant who caused it. */
export const ProjectBotEvent = Schema.Struct({
  sequence: NonNegativeInt,
  botId: ProjectBotId,
  botName: TrimmedNonEmptyString,
  projectId: ProjectId,
  kind: ProjectBotEventKind,
  actor: BoardParticipantId,
  actorName: TrimmedNonEmptyString,
  runId: Schema.NullOr(ProjectBotRunId),
  detail: Schema.NullOr(Schema.String),
  at: Schema.DateTimeUtcFromString,
});
export type ProjectBotEvent = typeof ProjectBotEvent.Type;

export const ProjectBotsSnapshot = Schema.Struct({
  projectId: ProjectId,
  bots: Schema.Array(ProjectBot),
  /** Newest first. */
  runs: Schema.Array(ProjectBotRun),
  /** Newest first. */
  events: Schema.Array(ProjectBotEvent),
});
export type ProjectBotsSnapshot = typeof ProjectBotsSnapshot.Type;

export const ProjectBotsInput = Schema.Struct({ projectId: ProjectId });
export type ProjectBotsInput = typeof ProjectBotsInput.Type;

export const ProjectBotCreateInput = Schema.Struct({
  projectId: ProjectId,
  ...BotSettingsFields,
});
export type ProjectBotCreateInput = typeof ProjectBotCreateInput.Type;

export const ProjectBotUpdateInput = Schema.Struct({
  projectId: ProjectId,
  botId: ProjectBotId,
  ...BotSettingsFields,
  /** Absent leaves the stored notes alone; present must carry their current version. */
  notes: Schema.optional(BotText),
  notesVersion: Schema.optional(NonNegativeInt),
});
export type ProjectBotUpdateInput = typeof ProjectBotUpdateInput.Type;

export const ProjectBotSetStatusInput = Schema.Struct({
  projectId: ProjectId,
  botId: ProjectBotId,
  status: ProjectBotStatus,
});
export type ProjectBotSetStatusInput = typeof ProjectBotSetStatusInput.Type;

export const ProjectBotResult = Schema.Struct({ bot: ProjectBot });
export type ProjectBotResult = typeof ProjectBotResult.Type;

const PROJECT_BOT_ERROR_MESSAGES = {
  unknown_project: "That project does not exist.",
  unknown_bot: "That bot is not part of this project.",
  name_taken: "Another bot in this project already has that name.",
  archived: "Restore the bot before editing it.",
  not_a_bot: "Only a bot's own runs can do that.",
  notes_conflict:
    "The notes changed while you were editing. Reopen the bot to see the latest notes.",
  failed: "The bot could not be updated.",
} as const;

export class ProjectBotError extends Schema.TaggedError<ProjectBotError>()("ProjectBotError", {
  reason: Schema.Literals([
    "unknown_project",
    "unknown_bot",
    "name_taken",
    "archived",
    "not_a_bot",
    "notes_conflict",
    "failed",
  ]),
}) {
  override get message(): string {
    return PROJECT_BOT_ERROR_MESSAGES[this.reason];
  }
}
