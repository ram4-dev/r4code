import {
  ModelSelection,
  ProjectBot,
  ProjectBotCredentialRef,
  type ProjectBotId,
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

const toRecord = (bot: ProjectBot): Repository.ProjectBotRecord => ({
  botId: bot.botId,
  projectId: bot.projectId,
  name: bot.name,
  settingsJson: encodeSettings({
    instructions: bot.instructions,
    modelSelection: bot.modelSelection,
    runtimeMode: bot.runtimeMode,
    interactionMode: bot.interactionMode,
    toolOverrides: bot.toolOverrides,
    credentialRefs: bot.credentialRefs,
    maxConcurrentRuns: bot.maxConcurrentRuns,
  }),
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
    readonly write: (
      bot: ProjectBot,
      event: Repository.NewProjectBotEvent,
    ) => Effect.Effect<void, PersistenceSqlError>;
    /**
     * Writes the bot's name, settings and status, then stores the row as written: the notes and
     * version in memory stay whatever the row has, never the caller's copy.
     */
    readonly writeSettings: (
      bot: ProjectBot,
      event: Repository.NewProjectBotEvent,
    ) => Effect.Effect<ProjectBot, PersistenceSqlError>;
    /** Writes an owner's notes edit, which only lands while the row still carries its version. */
    readonly writeNotes: (
      bot: ProjectBot,
      expectedNotesVersion: number,
      event: Repository.NewProjectBotEvent,
    ) => Effect.Effect<ProjectBot, PersistenceSqlError | Repository.ProjectBotNotesConflict>;
    /** Stores the bot's row as it is now, for when a write's outcome is uncertain. */
    readonly refresh: (botId: ProjectBotId) => Effect.Effect<void, PersistenceSqlError>;
    /** Stores a bot whose row and event are already written. */
    readonly remember: (bot: ProjectBot) => Effect.Effect<void>;
    /** Call once the run's thread is stored, before the thread is launched. */
    readonly bindThread: (threadId: ThreadId, botId: ProjectBotId) => Effect.Effect<void>;
    /** Opens the run of this thread, so its turns start and count against the bot's limit. */
    readonly beginRun: (threadId: ThreadId) => Effect.Effect<void>;
    /** Closes it once the run settles; later turns in the thread belong to no run. */
    readonly endRun: (threadId: ThreadId) => Effect.Effect<void>;
    readonly isRunOpen: (threadId: ThreadId) => Effect.Effect<boolean>;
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
 * Why a turn in a bot's thread may not start now, or undefined when it may. A thread no bot owns
 * is never refused here. The bot started its run's first turn while active, so a pause lets that
 * turn finish and refuses only later ones. Turns belong to a run only while it is open.
 */
export const botStartRefusal = Effect.fnUntraced(function* (
  registry: Option.Option<ProjectBotRegistry["Service"]>,
  threadId: ThreadId,
  projectId: ProjectId,
  isRunsFirstTurn: boolean,
) {
  if (Option.isNone(registry)) return undefined;
  const bot = yield* registry.value.botForThread(threadId);
  if (Option.isNone(bot)) {
    return (yield* registry.value.isBotThread(threadId))
      ? "This thread's bot no longer exists."
      : undefined;
  }
  if (bot.value.projectId !== projectId) {
    return `The bot ${bot.value.name} only runs in its own project.`;
  }
  if (bot.value.status === "paused" && !isRunsFirstTurn) {
    return `The bot ${bot.value.name} is paused.`;
  }
  if (bot.value.status === "archived") return `The bot ${bot.value.name} is archived.`;
  if (!(yield* registry.value.isRunOpen(threadId))) {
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
  const records = yield* repository.listBots().pipe(Effect.orDie);
  const runThreads = yield* repository.runThreads().pipe(Effect.orDie);
  const bots = yield* Ref.make<ReadonlyMap<ProjectBotId, ProjectBot>>(
    new Map(records.map((record) => [record.botId, fromRecord(record)])),
  );
  const threads = yield* Ref.make<ReadonlyMap<ThreadId, ProjectBotId>>(
    new Map(runThreads.map((entry) => [entry.threadId, entry.botId])),
  );
  const openRuns = yield* Ref.make<ReadonlySet<ThreadId>>(new Set());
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

  const write: ProjectBotRegistry["Service"]["write"] = Effect.fn("ProjectBotRegistry.write")(
    function* (next, event) {
      yield* repository.upsertBot(toRecord(next), event);
      yield* Ref.update(bots, (all) => new Map(all).set(next.botId, next));
      yield* publishChange(next.projectId);
    },
  );

  const publishChange: ProjectBotRegistry["Service"]["publishChange"] = (projectId) =>
    PubSub.publish(changes, projectId).pipe(Effect.asVoid);

  const remember: ProjectBotRegistry["Service"]["remember"] = (next) =>
    Effect.andThen(
      Ref.update(bots, (all) => new Map(all).set(next.botId, next)),
      publishChange(next.projectId),
    );

  const writeSettings: ProjectBotRegistry["Service"]["writeSettings"] = Effect.fn(
    "ProjectBotRegistry.writeSettings",
  )(function* (next, event) {
    const stored = fromRecord(yield* repository.updateBotSettings(toRecord(next), event));
    yield* remember(stored);
    return stored;
  });

  const writeNotes: ProjectBotRegistry["Service"]["writeNotes"] = Effect.fn(
    "ProjectBotRegistry.writeNotes",
  )(function* (next, expectedNotesVersion, event) {
    const stored = fromRecord(
      yield* repository.updateBotNotes(toRecord(next), expectedNotesVersion, event),
    );
    yield* remember(stored);
    return stored;
  });

  const refresh: ProjectBotRegistry["Service"]["refresh"] = Effect.fn("ProjectBotRegistry.refresh")(
    function* (botId) {
      const record = yield* repository.getBot(botId);
      if (record === undefined) return;
      yield* remember(fromRecord(record));
    },
  );

  const bindThread: ProjectBotRegistry["Service"]["bindThread"] = (threadId, botId) =>
    Ref.update(threads, (all) => new Map(all).set(threadId, botId));

  const beginRun: ProjectBotRegistry["Service"]["beginRun"] = (threadId) =>
    Ref.update(openRuns, (all) => new Set(all).add(threadId));

  const endRun: ProjectBotRegistry["Service"]["endRun"] = (threadId) =>
    Ref.update(openRuns, (all) => {
      const next = new Set(all);
      next.delete(threadId);
      return next;
    });

  const isRunOpen: ProjectBotRegistry["Service"]["isRunOpen"] = (threadId) =>
    Ref.get(openRuns).pipe(Effect.map((all) => all.has(threadId)));

  return ProjectBotRegistry.of({
    bot,
    projectBots,
    botForThread,
    isBotThread,
    write,
    writeSettings,
    writeNotes,
    refresh,
    remember,
    bindThread,
    beginRun,
    endRun,
    isRunOpen,
    publishChange,
    subscribeChanges: Effect.fn("ProjectBotRegistry.subscribeChanges")(() =>
      PubSub.subscribe(changes),
    ),
  });
});

export const layer = Layer.effect(ProjectBotRegistry, make).pipe(
  Layer.provideMerge(Repository.layer),
);
