import {
  type BoardPostId,
  MessageId,
  ModelSelection,
  ProjectBot,
  ProjectBotCredentialRef,
  type ProjectBotId,
  type ProjectBotRunId,
  type ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
  type ThreadId,
  ThreadToolOverrides,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import type { PersistenceSqlError } from "../persistence/Errors.ts";
import * as Repository from "../persistence/ProjectBots.ts";

/** The settings column: everything about a bot that is not its name, notes or status. */
export const ProjectBotSettings = Schema.Struct({
  instructions: Schema.String,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  toolOverrides: ThreadToolOverrides,
  credentialRefs: Schema.Array(ProjectBotCredentialRef),
  maxConcurrentRuns: Schema.Int,
});
export type ProjectBotSettings = typeof ProjectBotSettings.Type;

const encodeSettings = Schema.encodeSync(Schema.fromJsonString(ProjectBotSettings));
const decodeSettings = Schema.decodeUnknownSync(Schema.fromJsonString(ProjectBotSettings));

/** The settings column for a bot's settings, as a patch writes it. */
export const settingsJsonOf = (bot: ProjectBot): string =>
  encodeSettings({
    instructions: bot.instructions,
    modelSelection: bot.modelSelection,
    runtimeMode: bot.runtimeMode,
    interactionMode: bot.interactionMode,
    toolOverrides: bot.toolOverrides,
    credentialRefs: bot.credentialRefs,
    maxConcurrentRuns: bot.maxConcurrentRuns,
  });

const toRecord = (bot: ProjectBot): Repository.ProjectBotRecord => ({
  botId: bot.botId,
  projectId: bot.projectId,
  name: bot.name,
  settingsJson: settingsJsonOf(bot),
  notes: bot.notes,
  notesVersion: bot.notesVersion,
  status: bot.status,
  createdAt: DateTime.formatIso(bot.createdAt),
  updatedAt: DateTime.formatIso(bot.updatedAt),
});

const fromRecord = (record: Repository.ProjectBotRecord): ProjectBot => ({
  botId: record.botId,
  projectId: record.projectId,
  name: record.name,
  ...decodeSettings(record.settingsJson),
  notes: record.notes,
  notesVersion: record.notesVersion,
  status: record.status,
  createdAt: DateTime.makeUnsafe(record.createdAt),
  updatedAt: DateTime.makeUnsafe(record.updatedAt),
});

/**
 * The message a run's own turn carries: its wake id on the board, or the run's id when no post
 * woke it. A restart continuation keeps its run's id, so both land on the same turn.
 */
export const runTurnMessageId = (
  run: { readonly runId: ProjectBotRunId; readonly postId: BoardPostId | null },
  threadId: ThreadId,
): MessageId =>
  MessageId.make(run.postId === null ? `bot-run:${run.runId}` : `board:${run.postId}:${threadId}`);

/**
 * Every bot and the threads its runs started, held in memory so the provider start and MCP
 * session checks are map lookups. Every write goes to the database first.
 */
export class ProjectBotRegistry extends Context.Service<
  ProjectBotRegistry,
  {
    readonly bot: (botId: ProjectBotId) => Effect.Effect<Option.Option<ProjectBot>>;
    readonly projectBots: (projectId: ProjectId) => Effect.Effect<ReadonlyArray<ProjectBot>>;
    /** The bot whose run started this thread. */
    readonly botForThread: (threadId: ThreadId) => Effect.Effect<Option.Option<ProjectBot>>;
    readonly isBotThread: (threadId: ThreadId) => Effect.Effect<boolean>;
    /**
     * Creates the bot's row and event together, then stores the row. The write and the cache update
     * are one uninterruptible section; a cancelled create reconciles memory from the row.
     */
    readonly insert: (
      bot: ProjectBot,
      event: Repository.NewProjectBotEvent,
    ) => Effect.Effect<void, PersistenceSqlError>;
    /**
     * Writes a bot's patch with its event, then stores the row as written. The write and the cache
     * update are one uninterruptible section; an uncertain commit reconciles memory from the row.
     */
    readonly commit: (
      patch: Repository.ProjectBotPatch,
    ) => Effect.Effect<ProjectBot, PersistenceSqlError | Repository.ProjectBotNotesConflict>;
    /** Call once the run's thread is stored, before the thread is launched. */
    readonly bindThread: (threadId: ThreadId, botId: ProjectBotId) => Effect.Effect<void>;
    /** Forgets a thread whose launch failed, so it stays a thread no bot owns. */
    readonly unbindThread: (threadId: ThreadId) => Effect.Effect<void>;
    /**
     * Opens the run of this thread for the turn its message starts, before they launch: its
     * `requestedByMemberId` is the member it acts for, null for the owner.
     */
    readonly beginRun: (
      threadId: ThreadId,
      messageId: MessageId,
      requestedByMemberId: string | null,
    ) => Effect.Effect<void>;
    /** Closes it once the run settles; later turns in the thread belong to no run. */
    readonly endRun: (threadId: ThreadId) => Effect.Effect<void>;
    /** Whether this turn is one the thread's open run admitted. */
    readonly admitsRunTurn: (threadId: ThreadId, messageId: MessageId) => Effect.Effect<boolean>;
    /** The message turn its open run admitted first; none once the run settled. */
    readonly openRunTurn: (threadId: ThreadId) => Effect.Effect<Option.Option<MessageId>>;
    /** Who the open run acts for; none once the run settled. */
    readonly openRunAnswerer: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<{ readonly requestedByMemberId: string | null }>>;
    /** Admits a server-generated continuation of the open run; a settled run admits nothing. */
    readonly admitServerTurn: (threadId: ThreadId, messageId: MessageId) => Effect.Effect<void>;
    readonly publishChange: (projectId: ProjectId) => Effect.Effect<void>;
    /** Projects whose bots, runs or events change from now on. */
    readonly subscribeChanges: () => Effect.Effect<
      PubSub.Subscription<ProjectId>,
      never,
      Scope.Scope
    >;
  }
>()("t3/bots/ProjectBotRegistry") {}

/**
 * What every surface says to a client turn aimed at a bot's run thread. A bot works only from the
 * mentions it is woken by, so its own thread takes no messages from anyone but the server.
 */
export const BOT_THREAD_TAKES_NO_MESSAGES =
  "A bot's thread takes no messages. Mention the bot on the board.";

export const BOT_ANSWER_RUN_ENDED =
  "The bot's run already ended, so this request can no longer be answered.";
export const BOT_ANSWER_OTHER_MEMBER =
  "Only the person who mentioned the bot or the owner can answer its run.";
/** Why a turn in a bot's thread does not start: the run it would belong to already ended. */
export const BOT_RUN_WINDOW_CLOSED = "The bot's run already ended, so this turn does not start.";

/**
 * Why a turn in a bot's thread may not start now: only a turn the server started belongs to the
 * bot, and a pause lets that turn finish.
 */
export const botStartRefusal = Effect.fnUntraced(function* (
  registry: Option.Option<ProjectBotRegistry["Service"]>,
  threadId: ThreadId,
  turn: {
    readonly messageId: MessageId;
    /** The server started this run's turn itself, never a client. */
    readonly serverStarted: boolean;
    /** The run continues the bot's own earlier turn, so it brings a message of its own. */
    readonly continuesRun: boolean;
  },
  projectId: ProjectId,
  admitsPausedBot: boolean,
) {
  if (Option.isNone(registry)) return undefined;
  const bot = yield* registry.value.botForThread(threadId);
  if (Option.isNone(bot)) {
    return (yield* registry.value.isBotThread(threadId))
      ? "This thread's bot no longer exists."
      : undefined;
  }
  if (!turn.serverStarted) return BOT_THREAD_TAKES_NO_MESSAGES;
  if (bot.value.projectId !== projectId) {
    return `The bot ${bot.value.name} only runs in its own project.`;
  }
  if (bot.value.status === "paused" && !admitsPausedBot) {
    return `The bot ${bot.value.name} is paused.`;
  }
  if (bot.value.status === "archived") return `The bot ${bot.value.name} is archived.`;
  // A continuation brings its own message, so only the open window proves the run is still there;
  // without it the turn would run for no run at all, unwatched and unanswered.
  if (Option.isNone(yield* registry.value.openRunTurn(threadId))) return BOT_RUN_WINDOW_CLOSED;
  if (!turn.continuesRun && !(yield* registry.value.admitsRunTurn(threadId, turn.messageId))) {
    return "The bot runs only the mentions it was woken by.";
  }
  return undefined;
});

/**
 * The host credentials a thread's MCP servers may resolve: every one for a thread no bot owns,
 * otherwise only those its bot names, and none once its bot is gone.
 */
export const botCredentialGrant = Effect.fnUntraced(function* (
  registry: Option.Option<ProjectBotRegistry["Service"]>,
  threadId: ThreadId,
) {
  if (Option.isNone(registry)) return undefined;
  const bot = yield* registry.value.botForThread(threadId);
  if (Option.isSome(bot)) return new Set<string>(bot.value.credentialRefs);
  return (yield* registry.value.isBotThread(threadId)) ? new Set<string>() : undefined;
});

/** @public */
export const make = Effect.gen(function* () {
  const repository = yield* Repository.ProjectBotRepository;
  const sql = yield* SqlClient.SqlClient;
  const records = yield* repository.listBots().pipe(Effect.orDie);
  const runThreads = yield* repository.runThreads().pipe(Effect.orDie);
  const openRunThreads = yield* repository.openRunThreads().pipe(Effect.orDie);
  const openThreadIds = [...new Set(openRunThreads.map((entry) => entry.threadId))];
  const serverTurns =
    openThreadIds.length === 0
      ? []
      : yield* sql<{ readonly thread_id: string; readonly message_id: string | null }>`
          SELECT thread_id, json_extract(payload_json, '$.userMessageId') AS message_id
          FROM orchestration_v2_projection_runs
          WHERE ${sql.in("thread_id", openThreadIds)}
            AND json_extract(payload_json, '$.serverStarted') = 1
        `.pipe(Effect.orDie);
  const admittedByThread = new Map<ThreadId, Set<MessageId>>();
  for (const turn of serverTurns) {
    if (turn.message_id === null || turn.message_id.length === 0) continue;
    const threadId = turn.thread_id as ThreadId;
    const admitted = admittedByThread.get(threadId) ?? new Set<MessageId>();
    admitted.add(MessageId.make(turn.message_id));
    admittedByThread.set(threadId, admitted);
  }
  const bots = yield* Ref.make<ReadonlyMap<ProjectBotId, ProjectBot>>(
    new Map(records.map((record) => [record.botId, fromRecord(record)])),
  );
  const threads = yield* Ref.make<ReadonlyMap<ThreadId, ProjectBotId>>(
    new Map(runThreads.map((entry) => [entry.threadId, entry.botId])),
  );
  const windows = new Map<
    ThreadId,
    { readonly admitted: Set<MessageId>; readonly requestedByMemberId: string | null }
  >();
  for (const entry of openRunThreads) {
    const window = windows.get(entry.threadId) ?? {
      admitted: new Set(admittedByThread.get(entry.threadId) ?? []),
      requestedByMemberId: entry.requestedByMemberId,
    };
    // The still-running row's own turn belongs to its window even if its run row is missing.
    window.admitted.add(runTurnMessageId(entry, entry.threadId));
    windows.set(entry.threadId, window);
  }
  const openRuns =
    yield* Ref.make<
      ReadonlyMap<
        ThreadId,
        { readonly admitted: ReadonlySet<MessageId>; readonly requestedByMemberId: string | null }
      >
    >(windows);
  const changes = yield* PubSub.unbounded<ProjectId>();

  const bot: ProjectBotRegistry["Service"]["bot"] = (botId) =>
    Ref.get(bots).pipe(Effect.map((all) => Option.fromNullishOr(all.get(botId))));

  const projectBots: ProjectBotRegistry["Service"]["projectBots"] = (projectId) =>
    Ref.get(bots).pipe(
      Effect.map((all) => [...all.values()].filter((entry) => entry.projectId === projectId)),
    );

  const isBotThread: ProjectBotRegistry["Service"]["isBotThread"] = (threadId) =>
    Ref.get(threads).pipe(Effect.map((all) => all.has(threadId)));

  const botForThread: ProjectBotRegistry["Service"]["botForThread"] = Effect.fn(
    "ProjectBotRegistry.botForThread",
  )(function* (threadId) {
    const botId = (yield* Ref.get(threads)).get(threadId);
    return botId === undefined ? Option.none() : yield* bot(botId);
  });

  const publishChange: ProjectBotRegistry["Service"]["publishChange"] = (projectId) =>
    PubSub.publish(changes, projectId).pipe(Effect.asVoid);

  const remember = (next: ProjectBot): Effect.Effect<void> =>
    Effect.andThen(
      Ref.update(bots, (all) => new Map(all).set(next.botId, next)),
      publishChange(next.projectId),
    );

  const refresh = (botId: ProjectBotId): Effect.Effect<void, PersistenceSqlError> =>
    repository
      .getBot(botId)
      .pipe(
        Effect.flatMap((record) =>
          record === undefined ? Effect.void : remember(fromRecord(record)),
        ),
      );

  const insert: ProjectBotRegistry["Service"]["insert"] = Effect.fn("ProjectBotRegistry.insert")(
    function* (next, event) {
      yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          yield* restore(
            repository
              .upsertBot(toRecord(next), event)
              .pipe(
                Effect.onInterrupt(() =>
                  refresh(next.botId).pipe(Effect.ignoreCause({ log: true })),
                ),
              ),
          );
          yield* remember(next);
        }),
      );
    },
  );

  const commit: ProjectBotRegistry["Service"]["commit"] = Effect.fn("ProjectBotRegistry.commit")(
    function* (patch) {
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const stored = fromRecord(
            yield* restore(
              repository
                .writeBotPatch(patch)
                .pipe(
                  Effect.onInterrupt(() =>
                    refresh(patch.botId).pipe(Effect.ignoreCause({ log: true })),
                  ),
                ),
            ),
          );
          yield* remember(stored);
          return stored;
        }),
      );
    },
  );

  const bindThread: ProjectBotRegistry["Service"]["bindThread"] = (threadId, botId) =>
    Ref.update(threads, (all) => new Map(all).set(threadId, botId));

  const unbindThread: ProjectBotRegistry["Service"]["unbindThread"] = (threadId) =>
    Ref.update(threads, (all) => {
      const next = new Map(all);
      next.delete(threadId);
      return next;
    });

  const beginRun: ProjectBotRegistry["Service"]["beginRun"] = (
    threadId,
    messageId,
    requestedByMemberId,
  ) =>
    Ref.update(openRuns, (all) =>
      new Map(all).set(threadId, { admitted: new Set([messageId]), requestedByMemberId }),
    );

  const endRun: ProjectBotRegistry["Service"]["endRun"] = (threadId) =>
    Ref.update(openRuns, (all) => {
      const next = new Map(all);
      next.delete(threadId);
      return next;
    });

  const admitsRunTurn: ProjectBotRegistry["Service"]["admitsRunTurn"] = (threadId, messageId) =>
    Ref.get(openRuns).pipe(
      Effect.map((all) => all.get(threadId)?.admitted.has(messageId) === true),
    );

  const openRunTurn: ProjectBotRegistry["Service"]["openRunTurn"] = (threadId) =>
    Ref.get(openRuns).pipe(
      Effect.map((all) => Option.fromNullishOr(all.get(threadId)?.admitted.values().next().value)),
    );

  const openRunAnswerer: ProjectBotRegistry["Service"]["openRunAnswerer"] = (threadId) =>
    Ref.get(openRuns).pipe(
      Effect.map((all) => {
        const window = all.get(threadId);
        return window === undefined
          ? Option.none()
          : Option.some({ requestedByMemberId: window.requestedByMemberId });
      }),
    );

  const admitServerTurn: ProjectBotRegistry["Service"]["admitServerTurn"] = (threadId, messageId) =>
    Ref.update(openRuns, (all) => {
      const window = all.get(threadId);
      return window === undefined
        ? all
        : new Map(all).set(threadId, {
            ...window,
            admitted: new Set(window.admitted).add(messageId),
          });
    });

  return ProjectBotRegistry.of({
    bot,
    projectBots,
    botForThread,
    isBotThread,
    insert,
    commit,
    bindThread,
    unbindThread,
    beginRun,
    endRun,
    admitsRunTurn,
    openRunTurn,
    openRunAnswerer,
    admitServerTurn,
    publishChange,
    subscribeChanges: Effect.fn("ProjectBotRegistry.subscribeChanges")(() =>
      PubSub.subscribe(changes),
    ),
  });
});

export const layer = Layer.effect(ProjectBotRegistry, make).pipe(
  Layer.provideMerge(Repository.layer),
);
