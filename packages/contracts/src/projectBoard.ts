import * as Schema from "effect/Schema";

import { NonNegativeInt, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * A project's board: posts from people and agents, and who each post reached. One board per
 * project, keyed by the project's id, so renaming or moving the project keeps its channel.
 *
 * A participant is named by one string: `owner`, `member:<memberId>`, `thread:<threadId>` or
 * `bot:<botId>` for a project's native bot.
 */
export const BoardParticipantId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(200),
  Schema.isPattern(/^(owner|member:[A-Za-z0-9_-]{1,64}|thread:\S{1,190}|bot:[A-Za-z0-9_-]{1,64})$/),
);
export type BoardParticipantId = typeof BoardParticipantId.Type;

export const BOARD_OWNER_PARTICIPANT_ID = "owner" as BoardParticipantId;
export const boardMemberParticipantId = (memberId: string) =>
  `member:${memberId}` as BoardParticipantId;
export const boardThreadParticipantId = (threadId: ThreadId) =>
  `thread:${threadId}` as BoardParticipantId;
export const boardBotParticipantId = (botId: string) => `bot:${botId}` as BoardParticipantId;

export type BoardParticipantRef =
  | { readonly kind: "owner" }
  | { readonly kind: "member"; readonly memberId: string }
  | { readonly kind: "agent"; readonly threadId: ThreadId }
  | { readonly kind: "bot"; readonly botId: string };

export const parseBoardParticipantId = (id: string): BoardParticipantRef | undefined => {
  if (id === BOARD_OWNER_PARTICIPANT_ID) return { kind: "owner" };
  if (id.startsWith("member:") && id.length > 7) return { kind: "member", memberId: id.slice(7) };
  if (id.startsWith("thread:") && id.length > 7) {
    return { kind: "agent", threadId: id.slice(7) as ThreadId };
  }
  if (id.startsWith("bot:") && id.length > 4) return { kind: "bot", botId: id.slice(4) };
  return undefined;
};

export const BOARD_POST_MAX_LENGTH = 8_000;
export const BOARD_MENTIONS_MAX = 20;
/**
 * How many agent posts in a row may wake another agent. A person's post starts at hop 0; an agent
 * woken by a post answers one hop further. At the limit the mention is recorded but held.
 */
export const BOARD_AGENT_REPLY_LIMIT = 3;

export const BoardParticipant = Schema.Struct({
  id: BoardParticipantId,
  kind: Schema.Literals(["person", "agent", "bot"]),
  name: TrimmedNonEmptyString,
  /** What follows `@` in a post; unique among the project's participants. */
  handle: TrimmedNonEmptyString,
  /** A person's role here. Agents and bots have none. */
  role: Schema.optional(Schema.Literals(["owner", "editor", "viewer"])),
});
export type BoardParticipant = typeof BoardParticipant.Type;

/**
 * `notified`: a person was mentioned. `pending`: an agent's wake is not sent yet. `woken`: the
 * mention reached the agent's thread, or the bot's queue. `held`: the agent reply limit stopped it. `refused`: the
 * author may not wake that agent, or its thread is gone. `failed`: sending the wake kept failing.
 */
export const BoardDeliveryStatus = Schema.Literals([
  "notified",
  "pending",
  "woken",
  "held",
  "refused",
  "failed",
]);
export type BoardDeliveryStatus = typeof BoardDeliveryStatus.Type;

export const BoardDelivery = Schema.Struct({
  recipient: BoardParticipantId,
  name: TrimmedNonEmptyString,
  status: BoardDeliveryStatus,
});
export type BoardDelivery = typeof BoardDelivery.Type;

export const BoardPostId = TrimmedNonEmptyString.pipe(Schema.brand("BoardPostId"));
export type BoardPostId = typeof BoardPostId.Type;

export const BoardClientPostId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export type BoardClientPostId = typeof BoardClientPostId.Type;

export const BoardPost = Schema.Struct({
  postId: BoardPostId,
  /** The board's cursor: it only grows, across every project of the environment. */
  sequence: NonNegativeInt,
  projectId: ProjectId,
  clientPostId: BoardClientPostId,
  author: BoardParticipantId,
  authorName: TrimmedNonEmptyString,
  text: Schema.String,
  createdAt: Schema.DateTimeUtcFromString,
  hop: NonNegativeInt,
  deliveries: Schema.Array(BoardDelivery),
});
export type BoardPost = typeof BoardPost.Type;

export const BoardPostInput = Schema.Struct({
  projectId: ProjectId,
  /** Makes a resend after a lost acknowledgement return the first post instead of a second. */
  clientPostId: BoardClientPostId,
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(BOARD_POST_MAX_LENGTH)),
  /** Resolved recipients. Only a mentioned agent wakes. */
  mentions: Schema.Array(BoardParticipantId).check(Schema.isMaxLength(BOARD_MENTIONS_MAX)),
});
export type BoardPostInput = typeof BoardPostInput.Type;

export const BoardPostResult = Schema.Struct({ post: BoardPost });
export type BoardPostResult = typeof BoardPostResult.Type;

export const BOARD_READ_MAX_LIMIT = 100;

export const BoardReadInput = Schema.Struct({
  projectId: ProjectId,
  /** Posts after this sequence, oldest first. Absent reads the newest page. */
  afterSequence: Schema.optional(NonNegativeInt),
  /** Posts before this sequence, for an older page. Ignored with `afterSequence`. */
  beforeSequence: Schema.optional(NonNegativeInt),
  limit: Schema.optional(NonNegativeInt.check(Schema.isLessThanOrEqualTo(BOARD_READ_MAX_LIMIT))),
});
export type BoardReadInput = typeof BoardReadInput.Type;

export const BoardReadResult = Schema.Struct({
  /** Oldest first. */
  posts: Schema.Array(BoardPost),
  /** Whether posts older than the first one exist. */
  hasOlder: Schema.Boolean,
  /** The sequence to pass as `afterSequence` next; unchanged when nothing new arrived. */
  cursor: NonNegativeInt,
});
export type BoardReadResult = typeof BoardReadResult.Type;

export const BoardSubscribeInput = Schema.Struct({
  projectId: ProjectId,
  /** Resume after this sequence; absent starts with the newest page. */
  afterSequence: Schema.optional(NonNegativeInt),
});
export type BoardSubscribeInput = typeof BoardSubscribeInput.Type;

export const BoardStreamItem = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("page"), page: BoardReadResult }),
  /** A new post, or one whose deliveries changed; it replaces any copy with its `postId`. */
  Schema.Struct({ kind: Schema.Literal("post"), post: BoardPost }),
]);
export type BoardStreamItem = typeof BoardStreamItem.Type;

export const BoardParticipantsInput = Schema.Struct({
  projectId: ProjectId,
  /** Matches handles and names, case-insensitively. */
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
  limit: Schema.optional(NonNegativeInt.check(Schema.isLessThanOrEqualTo(200))),
});
export type BoardParticipantsInput = typeof BoardParticipantsInput.Type;

export const BoardParticipantsResult = Schema.Struct({
  participants: Schema.Array(BoardParticipant),
  /** Whether the caller may post here; a project's viewers only read. */
  mayPost: Schema.Boolean,
});
export type BoardParticipantsResult = typeof BoardParticipantsResult.Type;

const BOARD_ERROR_MESSAGES = {
  unknown_project: "That project does not exist.",
  unknown_participant: "A mentioned participant is not part of this project.",
  failed: "The board could not be updated.",
} as const;

export class ProjectBoardError extends Schema.TaggedError<ProjectBoardError>()(
  "ProjectBoardError",
  {
    reason: Schema.Literals(["unknown_project", "unknown_participant", "failed"]),
    detail: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return this.detail ?? BOARD_ERROR_MESSAGES[this.reason];
  }
}

const HANDLE_CHAR = /[\p{L}\p{N}_.-]/u;

/** A participant's handle from its display name: lowercase words joined by dashes. */
export const boardHandleBase = (name: string): string => {
  const slug = name
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 32)
    .replaceAll(/-+$/g, "");
  return slug.length === 0 ? "agent" : slug;
};

/**
 * The participants a post's text mentions with `@handle`, in order and without repeats. A mention
 * starts the text or follows a space or opening punctuation, and its handle ends at a character a
 * handle cannot hold; a trailing period ends a sentence, not the handle.
 */
export const resolveBoardMentions = (
  text: string,
  participants: ReadonlyArray<Pick<BoardParticipant, "id" | "handle">>,
): ReadonlyArray<BoardParticipantId> => {
  const byHandle = new Map(
    participants.map((participant) => [participant.handle.toLowerCase(), participant.id]),
  );
  const found: Array<BoardParticipantId> = [];
  for (const match of text.matchAll(/(^|[\s([{"'>])@([\p{L}\p{N}_.-]+)/gu)) {
    let handle = match[2]!.toLowerCase();
    let id = byHandle.get(handle);
    while (id === undefined && /[.-]$/.test(handle)) {
      handle = handle.slice(0, -1);
      id = byHandle.get(handle);
    }
    if (id !== undefined && !found.includes(id)) found.push(id);
  }
  return found;
};

/** The `@` token being typed at `cursor`, for completing it from the participants. */
export const boardMentionQueryAt = (
  text: string,
  cursor: number,
): { readonly start: number; readonly query: string } | undefined => {
  let start = cursor;
  while (start > 0 && HANDLE_CHAR.test(text[start - 1]!)) start--;
  if (start === 0 || text[start - 1] !== "@") return undefined;
  const before = start - 1 === 0 ? "" : text[start - 2]!;
  if (before !== "" && !/[\s([{"'>]/.test(before)) return undefined;
  return { start: start - 1, query: text.slice(start, cursor) };
};
