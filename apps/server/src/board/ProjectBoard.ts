import {
  BOARD_AGENT_REPLY_LIMIT,
  BOARD_READ_MAX_LIMIT,
  BOARD_OWNER_PARTICIPANT_ID,
  UNATTRIBUTABLE_MEMBER_ID,
  type BoardDelivery,
  type BoardParticipant,
  type BoardParticipantId,
  type BoardParticipantsInput,
  type BoardParticipantsResult,
  type BoardPost,
  type BoardPostId,
  type BoardPostInput,
  type BoardReadInput,
  type BoardReadResult,
  type BoardStreamItem,
  type BoardSubscribeInput,
  CommandId,
  MessageId,
  type ProjectId,
  ProjectBoardError,
  type ProjectBotId,
  type ThreadId,
  boardBotParticipantId,
  boardHandleBase,
  boardMemberParticipantId,
  boardThreadParticipantId,
  parseBoardParticipantId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  memberMayRunProject,
  memberRoleAllows,
  ProjectMemberGrants,
} from "../auth/ProjectMemberGrants.ts";
import { ProjectBotRegistry } from "../bots/ProjectBotRegistry.ts";
import { ProjectBots } from "../bots/ProjectBots.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Repository from "../persistence/ProjectBoard.ts";

/** Who a post is from. The transport decides it from the session or MCP caller, never the payload. */
export type BoardAuthor =
  | { readonly kind: "owner" }
  | { readonly kind: "member"; readonly memberId: string }
  | { readonly kind: "agent"; readonly threadId: ThreadId };

const OWNER_NAME = "Owner";
const READ_DEFAULT_LIMIT = 50;
const PARTICIPANTS_DEFAULT_LIMIT = 50;

/**
 * The board of each project. Posting stores the post and one delivery per mentioned participant
 * together; only a mentioned agent is woken, after the commit, through its thread's normal send.
 */
export class ProjectBoard extends Context.Service<
  ProjectBoard,
  {
    readonly post: (
      author: BoardAuthor,
      input: BoardPostInput,
    ) => Effect.Effect<BoardPost, ProjectBoardError>;
    readonly read: (input: BoardReadInput) => Effect.Effect<BoardReadResult, ProjectBoardError>;
    readonly subscribe: (
      input: BoardSubscribeInput,
    ) => Stream.Stream<BoardStreamItem, ProjectBoardError>;
    readonly participants: (
      caller: BoardAuthor,
      input: BoardParticipantsInput,
    ) => Effect.Effect<BoardParticipantsResult, ProjectBoardError>;
    /** Sends every wake left pending, as after a restart. */
    readonly deliverPending: () => Effect.Effect<void, ProjectBoardError>;
  }
>()("t3/board/ProjectBoard") {}

const failed = () => new ProjectBoardError({ reason: "failed" });

const toWire = (record: Repository.BoardPostRecord): BoardPost => ({
  postId: record.postId,
  sequence: record.sequence,
  projectId: record.projectId,
  clientPostId: record.clientPostId,
  author: record.author,
  authorName: record.authorName,
  text: record.text,
  createdAt: DateTime.makeUnsafe(record.createdAt),
  hop: record.hop,
  deliveries: record.deliveries as ReadonlyArray<BoardDelivery>,
});

/** Gives every participant a handle no other participant of the project holds. */
const withUniqueHandles = (
  entries: ReadonlyArray<Omit<BoardParticipant, "handle">>,
): ReadonlyArray<BoardParticipant> => {
  const taken = new Set<string>();
  return entries.map((entry) => {
    const base = entry.id === BOARD_OWNER_PARTICIPANT_ID ? "owner" : boardHandleBase(entry.name);
    let handle = base;
    for (let suffix = 2; taken.has(handle); suffix++) handle = `${base}-${suffix}`;
    taken.add(handle);
    return { ...entry, handle };
  });
};

const wakeText = (input: {
  readonly authorName: string;
  readonly projectTitle: string;
  readonly projectId: ProjectId;
  readonly postId: BoardPostId;
  readonly text: string;
}) =>
  `${input.authorName} mentioned you on the board of project "${input.projectTitle}" (post ${input.postId}):\n\n${input.text}\n\nTo answer where the others can read it, post on the board with t3_board_post (projectId ${input.projectId}).`;

const wakeKey = (postId: BoardPostId, threadId: ThreadId) => `board:${postId}:${threadId}`;

/** The post a board wake message carries, read back from the run that message started. */
const wakePostId = (messageId: string, threadId: ThreadId) => {
  const suffix = `:${threadId}`;
  return messageId.startsWith("board:") && messageId.endsWith(suffix)
    ? (messageId.slice("board:".length, -suffix.length) as BoardPostId)
    : undefined;
};

/** Covers a store still starting or a busy database; the deterministic wake id keeps retries single. */
const deliveryRetry = { schedule: Schedule.exponential("200 millis"), times: 3 } as const;

interface BoardDeliveryContext {
  readonly delivering: Map<BoardPostId, Deferred.Deferred<void>>;
  readonly repository: Repository.ProjectBoardRepository["Service"];
  readonly projects: ProjectStore.ProjectStoreV2["Service"];
  readonly threads: ThreadManagement.ThreadManagementService["Service"];
  readonly grants: Option.Option<ProjectMemberGrants["Service"]>;
  readonly bots: ProjectBots["Service"];
  readonly publish: (record: Repository.BoardPostRecord) => Effect.Effect<void>;
}

function deliverBoardPost(
  context: BoardDeliveryContext,
  postId: BoardPostId,
  followUp = true,
): Effect.Effect<void> {
  const { delivering, repository, projects, threads, grants, bots, publish } = context;
  const wake = Effect.fnUntraced(function* (
    post: Repository.BoardPostRecord,
    recipient: BoardParticipantId,
    projectTitle: string,
  ) {
    const ref = parseBoardParticipantId(recipient);
    if (ref?.kind === "bot") {
      const memberId = post.requestedByMemberId ?? undefined;
      if (!(yield* memberMayRunProject(grants, memberId, post.projectId)))
        return "refused" as const;
      const author = parseBoardParticipantId(post.author);
      return yield* bots
        .invoke({
          botId: ref.botId as ProjectBotId,
          projectId: post.projectId,
          postId: post.postId,
          invokedBy: { id: post.author, name: post.authorName },
          requestedByMemberId: post.requestedByMemberId,
          createdBy: author?.kind === "agent" || author?.kind === "bot" ? "agent" : "user",
          hop: post.hop,
          text: post.text,
        })
        .pipe(Effect.mapError(failed));
    }
    if (ref?.kind !== "agent") return "refused" as const;
    // A bot's limits hold only in its own runs, so it cannot hand work to another agent's thread.
    if (parseBoardParticipantId(post.author)?.kind === "bot") return "refused" as const;
    const shell = yield* threads.getThreadShell(ref.threadId);
    if (
      shell === null ||
      shell.projectId !== post.projectId ||
      shell.archivedAt !== null ||
      shell.deletedAt !== null
    ) {
      return "refused" as const;
    }
    const memberId = post.requestedByMemberId ?? undefined;
    if (!(yield* memberMayRunProject(grants, memberId, post.projectId))) return "refused" as const;
    const author = parseBoardParticipantId(post.author);
    const key = wakeKey(post.postId, ref.threadId);
    return yield* threads
      .sendToThread({
        projectId: post.projectId,
        commandId: CommandId.make(key),
        threadId: ref.threadId,
        messageId: MessageId.make(key),
        text: wakeText({
          authorName: post.authorName,
          projectTitle,
          projectId: post.projectId,
          postId: post.postId,
          text: post.text,
        }),
        attachments: [],
        // Its own run, so the run's message names the post an answer continues.
        mode: "queue",
        ...(author?.kind === "agent" ? { senderThreadId: author.threadId } : {}),
        createdBy: author?.kind === "agent" ? "agent" : "user",
        creationSource: "server",
        ...(memberId === undefined ? {} : { requestedByMemberId: memberId }),
      })
      .pipe(Effect.as("woken" as const));
  });
  return Effect.suspend(() => {
    const running = delivering.get(postId);
    if (running !== undefined) {
      return Deferred.await(running).pipe(
        Effect.flatMap(() => (followUp ? deliverBoardPost(context, postId, false) : Effect.void)),
      );
    }
    const done = Deferred.makeUnsafe<void>();
    delivering.set(postId, done);
    return Effect.gen(function* () {
      const attempted = <A>(
        message: string,
        effect: Effect.Effect<A, ProjectBoardError>,
      ): Effect.Effect<Option.Option<A>> =>
        effect.pipe(
          Effect.retry(deliveryRetry),
          Effect.asSome,
          Effect.catch((error) =>
            Effect.logWarning(message, { postId, error }).pipe(Effect.as(Option.none<A>())),
          ),
        );
      const stored = Option.flatten(
        yield* attempted(
          "Board delivery could not read the post",
          repository.get(postId).pipe(Effect.mapError(failed)),
        ),
      );
      if (Option.isNone(stored)) return;
      const post = stored.value;
      const pending = post.deliveries.filter((delivery) => delivery.status === "pending");
      if (pending.length === 0) return;
      const project = yield* attempted(
        "Board delivery could not read the project",
        projects.getShell(post.projectId).pipe(Effect.mapError(failed)),
      );
      if (Option.isNone(project)) return;
      const shell = project.value;
      const projectTitle = Option.match(shell, {
        onNone: () => post.projectId as string,
        onSome: (found) => found.title,
      });
      for (const delivery of pending) {
        const status = Option.isNone(shell)
          ? ("refused" as const)
          : yield* wake(post, delivery.recipient, projectTitle).pipe(
              Effect.retry(deliveryRetry),
              Effect.catch((error) =>
                Effect.logWarning("Board wake failed", { postId, error }).pipe(
                  Effect.as("failed" as const),
                ),
              ),
            );
        const recorded = yield* attempted(
          "Board delivery could not record its status",
          repository
            .setDeliveryStatus({ postId, recipient: delivery.recipient, status })
            .pipe(Effect.mapError(failed)),
        );
        if (Option.isNone(recorded)) continue;
      }
      const updated = Option.flatten(
        yield* attempted(
          "Board delivery could not read the updated post",
          repository.get(postId).pipe(Effect.mapError(failed)),
        ),
      );
      if (Option.isSome(updated)) yield* publish(updated.value);
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          delivering.delete(postId);
          return Deferred.succeed(done, undefined);
        }),
      ),
    );
  });
}

/** @public */
export const make = Effect.gen(function* () {
  const repository = yield* Repository.ProjectBoardRepository;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const grants = yield* Effect.serviceOption(ProjectMemberGrants);
  const botRegistry = yield* ProjectBotRegistry;
  const bots = yield* ProjectBots;
  const random = yield* SecureRandom.SecureRandom;
  const changes = yield* PubSub.unbounded<BoardPost>();
  /** Posts being delivered; a second deliver of one waits for the first instead of waking twice. */
  const delivering = new Map<BoardPostId, Deferred.Deferred<void>>();
  const scope = yield* Effect.scope;

  const projectShell = Effect.fnUntraced(function* (projectId: ProjectId) {
    const shell = yield* projects.getShell(projectId).pipe(Effect.mapError(failed));
    if (Option.isNone(shell)) return yield* new ProjectBoardError({ reason: "unknown_project" });
    return shell.value;
  });

  const allParticipants = Effect.fn("ProjectBoard.allParticipants")(function* (
    projectId: ProjectId,
  ) {
    yield* projectShell(projectId);
    const members = Option.isNone(grants) ? new Map() : yield* grants.value.members();
    const people = [...members.entries()].flatMap(([memberId, entry]) => {
      const role = entry.roles.get(projectId);
      return role === undefined
        ? []
        : [
            {
              id: boardMemberParticipantId(memberId),
              kind: "person" as const,
              name: entry.name,
              role,
            },
          ];
    });
    const projectBots = (yield* botRegistry.projectBots(projectId))
      .filter((bot) => bot.status !== "archived")
      .map((bot) => ({
        id: boardBotParticipantId(bot.botId),
        kind: "bot" as const,
        name: bot.name,
      }));
    const threadList = yield* threads
      .listProjectThreads({ projectId, includeSubagents: false })
      .pipe(Effect.mapError(failed));
    // A bot's runs speak as the bot, so its threads are not participants of their own.
    const agents = (yield* Effect.filter(threadList, (thread) =>
      Effect.map(botRegistry.isBotThread(thread.id), (owned) => !owned),
    ))
      .toSorted((left, right) => left.id.localeCompare(right.id))
      .map((thread) => ({
        id: boardThreadParticipantId(thread.id),
        kind: "agent" as const,
        name: thread.title,
      }));
    return withUniqueHandles([
      { id: BOARD_OWNER_PARTICIPANT_ID, kind: "person", name: OWNER_NAME, role: "owner" },
      ...people,
      ...projectBots,
      ...agents,
    ]);
  });

  const participants: ProjectBoard["Service"]["participants"] = Effect.fn(
    "ProjectBoard.participants",
  )(function* (caller, input) {
    const all = yield* allParticipants(input.projectId);
    const query = input.query?.trim().toLowerCase().replace(/^@/, "") ?? "";
    const matching =
      query.length === 0
        ? all
        : all.filter(
            (participant) =>
              participant.handle.includes(query) || participant.name.toLowerCase().includes(query),
          );
    return {
      participants: matching.slice(0, input.limit ?? PARTICIPANTS_DEFAULT_LIMIT),
      mayPost: yield* callerMayPost(caller, input.projectId),
    };
  });

  /** Mirrors the RPC gate, which lets a member post only where they edit. */
  const callerMayPost = Effect.fnUntraced(function* (caller: BoardAuthor, projectId: ProjectId) {
    if (caller.kind !== "member") return true;
    const entry = Option.isNone(grants)
      ? Option.none()
      : yield* grants.value.member(caller.memberId);
    return Option.isSome(entry) && memberRoleAllows(entry.value.roles.get(projectId), "editor");
  });

  const authorIdentity = Effect.fnUntraced(function* (author: BoardAuthor, projectId: ProjectId) {
    switch (author.kind) {
      case "owner":
        return { id: BOARD_OWNER_PARTICIPANT_ID, name: OWNER_NAME, mayWake: true };
      case "member": {
        const entry = Option.isNone(grants)
          ? Option.none()
          : yield* grants.value.member(author.memberId);
        if (Option.isNone(entry) || !entry.value.roles.has(projectId)) {
          return yield* new ProjectBoardError({ reason: "unknown_participant" });
        }
        return {
          id: boardMemberParticipantId(author.memberId),
          name: entry.value.name,
          mayWake: memberRoleAllows(entry.value.roles.get(projectId), "editor"),
        };
      }
      case "agent": {
        const shell = yield* threads.getThreadShell(author.threadId).pipe(Effect.mapError(failed));
        if (shell === null) return yield* new ProjectBoardError({ reason: "unknown_participant" });
        const bot = yield* botRegistry.botForThread(author.threadId);
        // A bot's run posts as the bot, and only on its own project's board.
        if (Option.isSome(bot)) {
          if (bot.value.projectId !== projectId || shell.projectId !== projectId) {
            return yield* new ProjectBoardError({ reason: "unknown_participant" });
          }
          return {
            id: boardBotParticipantId(bot.value.botId),
            name: bot.value.name,
            mayWake: true,
          };
        }
        return { id: boardThreadParticipantId(author.threadId), name: shell.title, mayWake: true };
      }
    }
  });

  const publish = (record: Repository.BoardPostRecord) =>
    PubSub.publish(changes, toWire(record)).pipe(Effect.asVoid);

  const deliveryContext: BoardDeliveryContext = {
    delivering,
    repository,
    projects,
    threads,
    grants,
    bots,
    publish,
  };

  /**
   * An agent's post continues the run it is in: a run a board post started answers that post one
   * hop further; any other run starts a new chain. The member is always the run's.
   */
  const agentChain = Effect.fnUntraced(function* (threadId: ThreadId) {
    const fresh = { hop: 0, requestedByMemberId: UNATTRIBUTABLE_MEMBER_ID as string | null };
    const shell = yield* threads.getThreadShell(threadId);
    if (shell === null || shell.activeRunId === null) return fresh;
    const { runs } = yield* threads.getProjectThreadRecords(
      { projectId: shell.projectId, threadId },
      ["runs"],
    );
    const run = runs.find((candidate) => candidate.id === shell.activeRunId);
    if (run === undefined) return fresh;
    // The server stamps the run's member; a client can pick any message id, so it only sets the hop.
    const requestedByMemberId = run.requestedByMemberId ?? null;
    const wokenBy = wakePostId(run.userMessageId, threadId);
    const post = wokenBy === undefined ? Option.none() : yield* repository.get(wokenBy);
    const bot = yield* botRegistry.botForThread(threadId);
    const recipient = Option.match(bot, {
      onNone: () => boardThreadParticipantId(threadId),
      onSome: (owner) => boardBotParticipantId(owner.botId),
    });
    const continues = Option.filter(
      post,
      (waking) =>
        waking.projectId === shell.projectId &&
        waking.requestedByMemberId === requestedByMemberId &&
        waking.deliveries.some((delivery) => delivery.recipient === recipient),
    );
    return {
      hop: Option.match(continues, { onNone: () => 0, onSome: (waking) => waking.hop + 1 }),
      requestedByMemberId,
    };
  }, Effect.mapError(failed));

  const post: ProjectBoard["Service"]["post"] = Effect.fn("ProjectBoard.post")(
    function* (author, input) {
      const all = yield* allParticipants(input.projectId);
      const identity = yield* authorIdentity(author, input.projectId);
      const byId = new Map(all.map((participant) => [participant.id, participant]));
      const recipients: Array<BoardParticipant> = [];
      for (const id of input.mentions) {
        const participant = byId.get(id);
        if (participant === undefined) {
          return yield* new ProjectBoardError({ reason: "unknown_participant" });
        }
        if (participant.id !== identity.id && !recipients.includes(participant)) {
          recipients.push(participant);
        }
      }
      const chain =
        author.kind === "agent"
          ? yield* agentChain(author.threadId)
          : {
              hop: 0,
              requestedByMemberId: author.kind === "member" ? author.memberId : null,
            };
      const deliveries = recipients.map((participant): Repository.BoardDeliveryRecord => ({
        recipient: participant.id,
        name: participant.name,
        status:
          participant.kind === "person"
            ? "notified"
            : !identity.mayWake
              ? "refused"
              : chain.hop >= BOARD_AGENT_REPLY_LIMIT
                ? "held"
                : "pending",
      }));
      // A client that disconnects mid-post must not strand a stored post's wakes as pending.
      const stored = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const stored = yield* repository
            .insert({
              postId: `board-post:${yield* random.uuidV4()}` as BoardPostId,
              projectId: input.projectId,
              clientPostId: input.clientPostId,
              author: identity.id,
              authorName: identity.name,
              text: input.text,
              hop: chain.hop,
              requestedByMemberId: chain.requestedByMemberId,
              createdAt: DateTime.formatIso(yield* DateTime.now),
              deliveries,
            })
            .pipe(Effect.mapError(failed));
          if (stored.created) yield* publish(stored.post);
          if (stored.post.deliveries.some((delivery) => delivery.status === "pending")) {
            yield* deliverBoardPost(deliveryContext, stored.post.postId).pipe(
              Effect.ignoreCause({ log: true }),
              Effect.interruptible,
              Effect.forkIn(scope),
            );
          }
          return stored;
        }),
      );
      return toWire(stored.post);
    },
  );

  const read: ProjectBoard["Service"]["read"] = Effect.fn("ProjectBoard.read")(function* (input) {
    yield* projectShell(input.projectId);
    const page = yield* repository
      .read({
        projectId: input.projectId,
        afterSequence: input.afterSequence,
        beforeSequence: input.beforeSequence,
        limit: input.limit ?? READ_DEFAULT_LIMIT,
      })
      .pipe(Effect.mapError(failed));
    const last = page.posts.at(-1)?.sequence;
    return {
      posts: page.posts.map(toWire),
      hasOlder: page.hasOlder,
      cursor: last ?? input.afterSequence ?? 0,
    };
  });

  /** Every post after a cursor, so a resumed subscription misses none of them. */
  const catchUp = Effect.fnUntraced(function* (projectId: ProjectId, afterSequence: number) {
    const posts: Array<BoardPost> = [];
    let cursor = afterSequence;
    let hasOlder = false;
    for (;;) {
      const page = yield* read({ projectId, afterSequence: cursor, limit: BOARD_READ_MAX_LIMIT });
      if (posts.length === 0) hasOlder = page.hasOlder;
      posts.push(...page.posts);
      if (page.posts.length < BOARD_READ_MAX_LIMIT) break;
      cursor = page.cursor;
    }
    return { posts, hasOlder, cursor: posts.at(-1)?.sequence ?? afterSequence };
  });

  const subscribe: ProjectBoard["Service"]["subscribe"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribed before the page is read, so a post committed in between still arrives.
        const live = Stream.fromSubscription(yield* PubSub.subscribe(changes)).pipe(
          Stream.filter((post) => post.projectId === input.projectId),
          Stream.map((post): BoardStreamItem => ({ kind: "post", post })),
        );
        const page =
          input.afterSequence === undefined
            ? yield* read({ projectId: input.projectId })
            : yield* catchUp(input.projectId, input.afterSequence);
        const first: BoardStreamItem = { kind: "page", page };
        return Stream.make(first).pipe(Stream.concat(live));
      }),
    );

  const deliverPending: ProjectBoard["Service"]["deliverPending"] = Effect.fn(
    "ProjectBoard.deliverPending",
  )(function* () {
    const pending = yield* repository.pendingPostIds().pipe(Effect.mapError(failed));
    yield* Effect.forEach(pending, (postId) => deliverBoardPost(deliveryContext, postId), {
      discard: true,
    });
  });

  yield* deliverPending().pipe(Effect.ignoreCause({ log: true }), Effect.forkIn(scope));

  return ProjectBoard.of({ post, read, subscribe, participants, deliverPending });
});

export const layer = Layer.effect(ProjectBoard, make).pipe(Layer.provide(Repository.layer));
