import {
  BOARD_OWNER_PARTICIPANT_ID,
  isUnattributableMemberId,
  type BoardParticipantId,
  type BoardPostId,
  CommandId,
  type OrchestrationV2Actor,
  type ProjectBot,
  ProjectBotError,
  type ProjectBotCreateInput,
  type ProjectBotEventKind,
  type ProjectBotId,
  type ProjectBotRun,
  type ProjectBotRunId,
  type ProjectBotRunStatus,
  type ProjectBotSetStatusInput,
  type ProjectBotStatus,
  type ProjectBotUpdateInput,
  type ProjectBotsSnapshot,
  type ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as RehearsalPolicy from "../rehearsal/RehearsalPolicy.ts";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { memberMayRunProject, ProjectMemberGrants } from "../auth/ProjectMemberGrants.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Repository from "../persistence/ProjectBots.ts";
import {
  BOT_ANSWER_OTHER_MEMBER,
  BOT_ANSWER_RUN_ENDED,
  ProjectBotRegistry,
  runTurnMessageId,
  settingsJsonOf,
} from "./ProjectBotRegistry.ts";

/** Who changes a bot or mentions it, as the board names participants. */
export interface ProjectBotActor {
  readonly id: BoardParticipantId;
  readonly name: string;
}

export interface ProjectBotInvocation {
  readonly botId: ProjectBotId;
  readonly projectId: ProjectId;
  readonly postId: BoardPostId;
  readonly invokedBy: ProjectBotActor;
  readonly requestedByMemberId: string | null;
  readonly createdBy: OrchestrationV2Actor;
  readonly hop: number;
  readonly text: string;
}

const RECENT_RUNS = 50;
const RECENT_EVENTS = 100;
const WAIT_SLICE_MS = 10 * 60_000;

/**
 * A project's native bots: managing them, queueing the runs their mentions ask for, and starting
 * each run as a thread the bot owns, no more at once than the bot allows.
 */
export class ProjectBots extends Context.Service<
  ProjectBots,
  {
    readonly snapshot: (
      projectId: ProjectId,
    ) => Effect.Effect<ProjectBotsSnapshot, ProjectBotError>;
    readonly subscribe: (
      projectId: ProjectId,
    ) => Stream.Stream<ProjectBotsSnapshot, ProjectBotError>;
    readonly create: (
      actor: ProjectBotActor,
      input: ProjectBotCreateInput,
    ) => Effect.Effect<ProjectBot, ProjectBotError>;
    readonly update: (
      actor: ProjectBotActor,
      input: ProjectBotUpdateInput,
    ) => Effect.Effect<ProjectBot, ProjectBotError>;
    readonly setStatus: (
      actor: ProjectBotActor,
      input: ProjectBotSetStatusInput,
    ) => Effect.Effect<ProjectBot, ProjectBotError>;
    /** Queues the run a mention asks for; a post queues at most one run per bot. */
    readonly invoke: (
      invocation: ProjectBotInvocation,
    ) => Effect.Effect<"woken" | "refused", ProjectBotError>;
    /**
     * Rewrites the notes of the bot whose run is this thread. A run only replaces notes it has
     * seen: when they changed since its prompt read them, the write is refused.
     */
    readonly updateNotes: (
      threadId: ThreadId,
      notes: string,
    ) => Effect.Effect<ProjectBot, ProjectBotError>;
    /**
     * Why this actor may not answer a request in the bot's run thread, if it may not: a run answers
     * only the person it acts for and the owner, and only while it is running.
     */
    readonly answerRefusal: (
      threadId: ThreadId,
      actor: { readonly kind: "owner" } | { readonly kind: "member"; readonly memberId: string },
    ) => Effect.Effect<Option.Option<string>>;
  }
>()("t3/bots/ProjectBots") {}

const failed = () => new ProjectBotError({ reason: "failed" });

/** Why a run is dropped where the derived thread id already names a thread a bot did not start. */
export const BOT_RUN_THREAD_TAKEN = "The bot's thread already existed, so this run did not start.";

/** Bots are managed by the environment's owner; members only read and mention them. */
export const OWNER_ACTOR: ProjectBotActor = { id: BOARD_OWNER_PARTICIPANT_ID, name: "Owner" };

const toWireRun = (record: Repository.ProjectBotRunRecord): ProjectBotRun => ({
  runId: record.runId,
  botId: record.botId,
  projectId: record.projectId,
  threadId: record.threadId,
  postId: record.postId,
  invokedBy: record.invokedBy,
  invokedByName: record.invokedByName,
  status: record.status,
  detail: record.detail,
  queuedAt: DateTime.makeUnsafe(record.queuedAt),
  startedAt: record.startedAt === null ? null : DateTime.makeUnsafe(record.startedAt),
  endedAt: record.endedAt === null ? null : DateTime.makeUnsafe(record.endedAt),
});

const firstLine = (text: string) => {
  const line =
    text
      .split("\n")
      .find((candidate) => candidate.trim().length > 0)
      ?.trim() ?? "";
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
};

const runPrompt = (input: {
  readonly bot: ProjectBot;
  readonly projectTitle: string;
  readonly run: Repository.ProjectBotRunRecord;
}) =>
  [
    `You are ${input.bot.name}, a bot of the R4Code project "${input.projectTitle}". ${input.run.invokedByName} mentioned you on the project board${input.run.postId === null ? "" : ` (post ${input.run.postId})`}:`,
    "",
    input.run.prompt,
    "",
    "Your instructions:",
    input.bot.instructions.trim().length === 0 ? "(none)" : input.bot.instructions,
    "",
    "Your notes, kept across runs:",
    input.bot.notes.trim().length === 0 ? "(empty)" : input.bot.notes,
    "",
    `Answer on the board with t3_board_post (projectId ${input.bot.projectId}). To remember something in later runs, rewrite your notes with t3_bot_notes.`,
  ].join("\n");

const endedStatus = (status: string): ProjectBotRunStatus =>
  status === "completed" || status === "failed" || status === "interrupted" ? status : "cancelled";

const statusEvent = (from: ProjectBotStatus, to: ProjectBotStatus): ProjectBotEventKind =>
  to === "paused"
    ? "paused"
    : to === "archived"
      ? "archived"
      : from === "archived"
        ? "restored"
        : "resumed";

/** @public */
export const make = Effect.gen(function* () {
  const registry = yield* ProjectBotRegistry;
  const repository = yield* Repository.ProjectBotRepository;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const grants = yield* Effect.serviceOption(ProjectMemberGrants);
  const random = yield* SecureRandom.SecureRandom;
  const scope = yield* Effect.scope;
  /** One dispatcher at a time, so two pumps never fill the same free slot. */
  const pumping = Semaphore.makeUnsafe(1);
  /** Every bot write reads the bot it changes under this lock, so none undoes another. */
  const writing = Semaphore.makeUnsafe(1).withPermits(1);

  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const changed = registry.publishChange;

  const projectTitle = Effect.fnUntraced(function* (projectId: ProjectId) {
    const shell = yield* projects.getShell(projectId).pipe(Effect.mapError(failed));
    if (Option.isNone(shell)) return yield* new ProjectBotError({ reason: "unknown_project" });
    return shell.value.title;
  });

  const projectBot = Effect.fnUntraced(function* (projectId: ProjectId, botId: ProjectBotId) {
    const bot = yield* registry.bot(botId);
    if (Option.isNone(bot) || bot.value.projectId !== projectId) {
      return yield* new ProjectBotError({ reason: "unknown_bot" });
    }
    return bot.value;
  });

  const assertNameFree = Effect.fnUntraced(function* (
    projectId: ProjectId,
    name: string,
    botId?: ProjectBotId,
  ) {
    const taken = (yield* registry.projectBots(projectId)).some(
      (bot) =>
        bot.botId !== botId &&
        bot.status !== "archived" &&
        bot.name.toLowerCase() === name.trim().toLowerCase(),
    );
    if (taken) return yield* new ProjectBotError({ reason: "name_taken" });
  });

  const event = (
    bot: ProjectBot,
    kind: ProjectBotEventKind,
    actor: ProjectBotActor,
    at: string,
    extra?: { readonly runId?: ProjectBotRunId; readonly detail?: string | null },
  ): Repository.NewProjectBotEvent => ({
    botId: bot.botId,
    botName: bot.name,
    projectId: bot.projectId,
    kind,
    actor: actor.id,
    actorName: actor.name,
    runId: extra?.runId ?? null,
    detail: extra?.detail ?? null,
    at,
  });

  const runActor = (run: Repository.ProjectBotRunRecord): ProjectBotActor => ({
    id: run.invokedBy,
    name: run.invokedByName,
  });

  const snapshot: ProjectBots["Service"]["snapshot"] = Effect.fn("ProjectBots.snapshot")(
    function* (projectId) {
      yield* projectTitle(projectId);
      const bots = yield* registry.projectBots(projectId);
      const runs = yield* repository
        .recentRuns(projectId, RECENT_RUNS)
        .pipe(Effect.mapError(failed));
      const events = yield* repository
        .recentEvents(projectId, RECENT_EVENTS)
        .pipe(Effect.mapError(failed));
      return {
        projectId,
        bots,
        runs: runs.map(toWireRun),
        events: events.map((record) => ({ ...record, at: DateTime.makeUnsafe(record.at) })),
      };
    },
  );

  const subscribe: ProjectBots["Service"]["subscribe"] = (projectId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribed before the first snapshot, so a change in between still arrives.
        const live = Stream.fromSubscription(yield* registry.subscribeChanges()).pipe(
          Stream.filter((changedProject) => changedProject === projectId),
          Stream.mapEffect(() => snapshot(projectId)),
        );
        return Stream.make(yield* snapshot(projectId)).pipe(Stream.concat(live));
      }),
    );

  /** Ends a running run the way its thread's run ended, then fills the freed slot. */
  const settleRun = Effect.fnUntraced(function* (
    run: Repository.ProjectBotRunRecord,
    to: ProjectBotRunStatus,
    detail: string | null,
    threadId = run.threadId,
  ) {
    // Closed before the row leaves running: a turn queued in the thread meanwhile is admitted for
    // no run at all, never for one that has ended.
    if (threadId !== null) yield* registry.endRun(threadId);
    const bot = yield* registry.bot(run.botId);
    if (Option.isNone(bot)) return;
    const at = yield* now;
    const moved = yield* repository.transitionRun({
      runId: run.runId,
      from: "running",
      to,
      detail,
      endedAt: at,
      event: event(bot.value, "run_ended", runActor(run), at, {
        runId: run.runId,
        detail: detail ?? to,
      }),
    });
    if (moved) yield* changed(run.projectId);
  });

  /** Follows the run's thread until its turn ends; a restart or long turn just waits again. */
  const watch = Effect.fn("ProjectBots.watch")(
    function* (run: Repository.ProjectBotRunRecord, threadId: ThreadId) {
      for (;;) {
        const result = yield* threads.waitForThread({
          projectId: run.projectId,
          threadId,
          timeoutMs: WAIT_SLICE_MS,
        });
        if (result.timedOut) continue;
        const ended = result.run === null ? "cancelled" : endedStatus(result.run.status);
        const bot = yield* registry.bot(run.botId);
        const stoppedBy =
          ended === "cancelled" && Option.isSome(bot) && bot.value.status !== "active"
            ? `Stopped before it started: the bot was ${bot.value.status}.`
            : null;
        return yield* settleRun(run, ended, stoppedBy, threadId);
      }
    },
    (effect, run, threadId) =>
      effect.pipe(
        Effect.catch((error) =>
          settleRun(run, "failed", "The run's thread could not be followed.", threadId).pipe(
            Effect.andThen(Effect.logWarning("Bot run watch failed", { runId: run.runId, error })),
          ),
        ),
        Effect.ensuring(Effect.suspend(() => pump(run.botId))),
      ),
  );

  const launchRun = Effect.fn("ProjectBots.launchRun")(
    function* (bot: ProjectBot, run: Repository.ProjectBotRunRecord, threadId: ThreadId) {
      const title = yield* projectTitle(bot.projectId);
      yield* launches.launch({
        commandId: CommandId.make(`bot-run:${run.runId}`),
        threadId,
        projectId: bot.projectId,
        title: `${bot.name}: ${firstLine(run.prompt) || "mention"}`,
        titleRenamed: true,
        modelSelection: bot.modelSelection,
        runtimeMode: bot.runtimeMode,
        interactionMode: bot.interactionMode,
        toolOverrides: bot.toolOverrides,
        workspaceStrategy: { type: "root" },
        initialMessage: {
          // A board post's run keeps the board's wake id, so an answer continues the post's chain.
          messageId: runTurnMessageId(run, threadId),
          text: runPrompt({ bot, projectTitle: title, run }),
          attachments: [],
          ...(run.requestedByMemberId === null
            ? {}
            : { requestedByMemberId: run.requestedByMemberId }),
        },
        createdBy: run.createdBy,
        creationSource: "server",
        // The bot's run is the server's own turn: no client asked for it.
        serverStartedTurn: true,
      });
    },
    (effect, _bot, run, threadId) =>
      effect.pipe(
        Effect.matchEffect({
          onFailure: Effect.fn("ProjectBots.launchRunFailure")(function* (error) {
            // The thread was created by someone else between the check and the launch, so
            // nothing may keep pointing it at this bot.
            yield* registry.unbindThread(threadId);
            yield* repository.clearRunThread(run.runId).pipe(Effect.ignoreCause({ log: true }));
            yield* settleRun(run, "failed", "The bot's thread could not be started.");
            yield* Effect.logWarning("Bot run launch failed", { runId: run.runId, error });
            yield* Effect.suspend(() => pump(run.botId));
          }),
          onSuccess: () => watch(run, threadId),
        }),
      ),
  );

  /** Starts queued runs while the bot is active and has free slots. */
  const pump = (botId: ProjectBotId): Effect.Effect<void> =>
    pumping
      .withPermits(1)(
        Effect.gen(function* () {
          if (yield* RehearsalPolicy.isRehearsalActive) return;
          const found = yield* registry.bot(botId);
          if (Option.isNone(found) || found.value.status !== "active") return;
          const bot = found.value;
          const running = yield* repository.runsWithStatus("running", botId);
          let free = bot.maxConcurrentRuns - running.length;
          if (free <= 0) return;
          const queued = yield* repository.runsWithStatus("queued", botId);
          for (const run of queued) {
            if (free <= 0) break;
            const at = yield* now;
            if (
              !(yield* memberMayRunProject(
                grants,
                run.requestedByMemberId ?? undefined,
                bot.projectId,
              ))
            ) {
              const detail = "The member who mentioned the bot no longer has editor access.";
              yield* repository.transitionRun({
                runId: run.runId,
                from: "queued",
                to: "cancelled",
                detail,
                endedAt: at,
                event: event(bot, "run_ended", runActor(run), at, { runId: run.runId, detail }),
              });
              yield* changed(bot.projectId);
              continue;
            }
            const threadId = ThreadId.make(`bot-run-${run.runId.replace(/^bot-run:/, "")}`);
            // A member can derive this id and create the thread first; only a thread the run
            // creates may become the bot's, so an existing one drops the run instead.
            const taken = yield* threads.getThreadShell(threadId).pipe(
              Effect.map((shell) => shell !== null),
              Effect.orElseSucceed(() => true),
            );
            if (taken) {
              yield* repository.transitionRun({
                runId: run.runId,
                from: "queued",
                to: "cancelled",
                detail: BOT_RUN_THREAD_TAKEN,
                endedAt: at,
                event: event(bot, "run_ended", runActor(run), at, {
                  runId: run.runId,
                  detail: BOT_RUN_THREAD_TAKEN,
                }),
              });
              yield* changed(bot.projectId);
              continue;
            }
            const moved = yield* repository.transitionRun({
              runId: run.runId,
              from: "queued",
              to: "running",
              requireActiveBot: true,
              threadId,
              // What the prompt this run is given shows, so its rewrite can tell it apart from a
              // later one.
              notesVersion: bot.notesVersion,
              startedAt: at,
              event: event(bot, "run_started", runActor(run), at, { runId: run.runId }),
            });
            if (!moved) continue;
            free--;
            // Bound before launch, so the start check and MCP credentials already see the bot.
            yield* registry.bindThread(threadId, botId);
            // Open before launch for the run's own message, so no other turn in the thread belongs.
            yield* registry.beginRun(
              threadId,
              runTurnMessageId(run, threadId),
              run.requestedByMemberId,
            );
            yield* changed(bot.projectId);
            yield* launchRun(bot, { ...run, threadId }, threadId).pipe(
              Effect.ignoreCause({ log: true }),
              Effect.forkIn(scope),
            );
          }
        }),
      )
      .pipe(Effect.ignoreCause({ log: true }));

  const create: ProjectBots["Service"]["create"] = Effect.fn("ProjectBots.create")(
    function* (actor, input) {
      yield* projectTitle(input.projectId);
      return yield* writing(
        Effect.gen(function* () {
          yield* assertNameFree(input.projectId, input.name);
          const at = yield* DateTime.now;
          const bot: ProjectBot = {
            botId: (yield* random.uuidV4()).replaceAll("-", "") as ProjectBotId,
            projectId: input.projectId,
            name: input.name.trim(),
            instructions: input.instructions,
            modelSelection: input.modelSelection,
            runtimeMode: input.runtimeMode,
            interactionMode: input.interactionMode,
            toolOverrides: input.toolOverrides,
            credentialRefs: [...new Set(input.credentialRefs)],
            maxConcurrentRuns: input.maxConcurrentRuns,
            notes: "",
            notesVersion: 0,
            status: "active",
            createdAt: at,
            updatedAt: at,
          };
          yield* registry
            .insert(bot, event(bot, "created", actor, DateTime.formatIso(at)))
            .pipe(Effect.mapError(failed));
          return bot;
        }),
      );
    },
  );

  const update: ProjectBots["Service"]["update"] = Effect.fn("ProjectBots.update")(
    function* (actor, input) {
      const bot = yield* writing(
        Effect.gen(function* () {
          const current = yield* projectBot(input.projectId, input.botId);
          if (current.status === "archived")
            return yield* new ProjectBotError({ reason: "archived" });
          const notes = input.notes;
          if (notes !== undefined && (input.notesVersion ?? 0) !== current.notesVersion) {
            return yield* new ProjectBotError({ reason: "notes_conflict" });
          }
          yield* assertNameFree(input.projectId, input.name, input.botId);
          const at = yield* DateTime.now;
          const iso = DateTime.formatIso(at);
          const next: ProjectBot = {
            ...current,
            name: input.name.trim(),
            instructions: input.instructions,
            modelSelection: input.modelSelection,
            runtimeMode: input.runtimeMode,
            interactionMode: input.interactionMode,
            toolOverrides: input.toolOverrides,
            credentialRefs: [...new Set(input.credentialRefs)],
            maxConcurrentRuns: input.maxConcurrentRuns,
            ...(notes === undefined ? {} : { notes, notesVersion: current.notesVersion + 1 }),
            updatedAt: at,
          };
          return yield* registry
            .commit({
              botId: current.botId,
              name: next.name,
              settingsJson: settingsJsonOf(next),
              ...(notes === undefined ? {} : { notes, expectedNotesVersion: current.notesVersion }),
              updatedAt: iso,
              event: event(next, "updated", actor, iso),
            })
            .pipe(
              Effect.catchTags({
                ProjectBotNotesConflict: () =>
                  Effect.fail(new ProjectBotError({ reason: "notes_conflict" })),
              }),
              Effect.mapError((error) => (error._tag === "ProjectBotError" ? error : failed())),
            );
        }),
      );
      // A higher limit frees slots for the queue.
      yield* pump(bot.botId);
      return bot;
    },
  );

  const setStatus: ProjectBots["Service"]["setStatus"] = Effect.fn("ProjectBots.setStatus")(
    function* (actor, input) {
      const flipped = yield* writing(
        Effect.gen(function* () {
          const current = yield* projectBot(input.projectId, input.botId);
          if (current.status === input.status) return { bot: current, iso: undefined };
          if (input.status !== "archived")
            yield* assertNameFree(current.projectId, current.name, current.botId);
          const at = yield* DateTime.now;
          const iso = DateTime.formatIso(at);
          const next: ProjectBot = { ...current, status: input.status, updatedAt: at };
          // The status flips first: from here no run of this bot starts, whatever path reaches it.
          const bot = yield* registry
            .commit({
              botId: current.botId,
              status: input.status,
              updatedAt: iso,
              event: event(next, statusEvent(current.status, input.status), actor, iso),
            })
            .pipe(Effect.mapError(failed));
          return { bot, iso };
        }),
      );
      const { bot, iso } = flipped;
      if (iso === undefined) return bot;
      if (input.status === "archived") {
        const detail = "The bot was archived before this run started.";
        const queued = yield* repository
          .runsWithStatus("queued", bot.botId)
          .pipe(Effect.mapError(failed));
        for (const run of queued) {
          yield* repository
            .transitionRun({
              runId: run.runId,
              from: "queued",
              to: "cancelled",
              detail,
              endedAt: iso,
              event: event(bot, "run_ended", runActor(run), iso, { runId: run.runId, detail }),
            })
            .pipe(Effect.mapError(failed));
        }
        const running = yield* repository
          .runsWithStatus("running", bot.botId)
          .pipe(Effect.mapError(failed));
        const interrupted = new Set<ThreadId>();
        for (const run of running) {
          if (run.threadId !== null) interrupted.add(run.threadId);
        }
        // A settled run can leave a turn of its thread still going; the thread's own shell says so.
        const ran = yield* repository.runThreads().pipe(Effect.mapError(failed));
        for (const entry of ran) {
          if (entry.botId !== bot.botId || interrupted.has(entry.threadId)) continue;
          const shell = yield* threads
            .getThreadShell(entry.threadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (shell !== null && shell.activeRunId !== null) interrupted.add(entry.threadId);
        }
        for (const threadId of interrupted) {
          yield* threads
            .interruptThread({
              projectId: bot.projectId,
              commandId: CommandId.make(`bot-archive:${threadId}`),
              threadId,
              reason: "The bot was archived.",
            })
            .pipe(Effect.ignoreCause({ log: true }));
        }
        yield* changed(bot.projectId);
      }
      if (input.status === "active") yield* pump(bot.botId);
      return bot;
    },
  );

  const invoke: ProjectBots["Service"]["invoke"] = Effect.fn("ProjectBots.invoke")(
    function* (invocation) {
      if (yield* RehearsalPolicy.isRehearsalActive) return "refused" as const;
      // Read and queued under the write lock: an archive's commit then either precedes the read or
      // its sweep follows the insert, so no queued run outlives the archive.
      const queued = yield* writing(
        Effect.gen(function* () {
          const found = yield* registry.bot(invocation.botId);
          if (
            Option.isNone(found) ||
            found.value.projectId !== invocation.projectId ||
            found.value.status === "archived"
          ) {
            return undefined;
          }
          const bot = found.value;
          const at = yield* now;
          const stored = yield* repository
            .insertRun(
              {
                runId: `bot-run:${yield* random.uuidV4()}` as ProjectBotRunId,
                botId: bot.botId,
                projectId: bot.projectId,
                postId: invocation.postId,
                invokedBy: invocation.invokedBy.id,
                invokedByName: invocation.invokedBy.name,
                requestedByMemberId: invocation.requestedByMemberId,
                hop: invocation.hop,
                prompt: invocation.text,
                createdBy: invocation.createdBy,
                queuedAt: at,
              },
              event(bot, "invoked", invocation.invokedBy, at, {
                detail: bot.status === "paused" ? "Queued while the bot is paused." : null,
              }),
            )
            .pipe(Effect.mapError(failed));
          return { bot, created: stored.created };
        }),
      );
      if (queued === undefined) return "refused" as const;
      if (queued.created) yield* changed(queued.bot.projectId);
      yield* pump(queued.bot.botId);
      return "woken" as const;
    },
  );

  const updateNotes: ProjectBots["Service"]["updateNotes"] = Effect.fn("ProjectBots.updateNotes")(
    function* (threadId, notes) {
      const found = yield* registry.botForThread(threadId);
      if (Option.isNone(found)) return yield* new ProjectBotError({ reason: "not_a_bot" });
      const current = found.value;
      if (current.status === "archived") return yield* new ProjectBotError({ reason: "archived" });
      const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(failed));
      if (shell === null || shell.projectId !== current.projectId) {
        return yield* new ProjectBotError({ reason: "not_a_bot" });
      }
      const run = yield* repository.runForThread(threadId).pipe(Effect.mapError(failed));
      // A settled run keeps its thread bound, but only a live run may rewrite the bot's notes.
      if (run === undefined || run.status !== "running") {
        return yield* new ProjectBotError({ reason: "not_a_bot" });
      }
      return yield* writing(
        Effect.gen(function* () {
          const latest = yield* registry.bot(current.botId);
          if (Option.isNone(latest) || latest.value.status === "archived") {
            return yield* new ProjectBotError({ reason: "archived" });
          }
          const at = yield* DateTime.now;
          const iso = DateTime.formatIso(at);
          return yield* registry
            .commit({
              botId: latest.value.botId,
              notes,
              expectedNotesVersion: run.notesVersion,
              runId: run.runId,
              updatedAt: iso,
              event: event(latest.value, "notes_updated", runActor(run), iso, {
                runId: run.runId,
              }),
            })
            .pipe(
              Effect.catchTags({
                ProjectBotNotesConflict: () =>
                  Effect.fail(new ProjectBotError({ reason: "notes_conflict" })),
              }),
              Effect.mapError((error) => (error._tag === "ProjectBotError" ? error : failed())),
            );
        }),
      );
    },
  );

  const answerRefusal: ProjectBots["Service"]["answerRefusal"] = Effect.fn(
    "ProjectBots.answerRefusal",
  )(function* (threadId, actor) {
    const run = yield* repository.runForThread(threadId).pipe(Effect.orDie);
    if (run === undefined) return Option.none();
    if (run.status !== "running") return Option.some(BOT_ANSWER_RUN_ENDED);
    if (actor.kind === "owner") return Option.none();
    return run.requestedByMemberId !== null &&
      !isUnattributableMemberId(run.requestedByMemberId) &&
      !isUnattributableMemberId(actor.memberId) &&
      run.requestedByMemberId === actor.memberId
      ? Option.none()
      : Option.some(BOT_ANSWER_OTHER_MEMBER);
  });

  // After a restart: follow runs already started (or start them, if the crash came before the
  // launch), then fill every active bot's free slots. The runs are read before the service exists,
  // so a run a new mention starts meanwhile is never taken for one a restart cut short.
  const restarted = yield* repository.runsWithStatus("running").pipe(Effect.orDie);
  const recoverRun = Effect.fn("ProjectBots.recoverRun")(
    function* (run: Repository.ProjectBotRunRecord) {
      const found = yield* registry.bot(run.botId);
      if (Option.isNone(found) || run.threadId === null) {
        return yield* settleRun(run, "failed", "The run was lost in a restart.");
      }
      const threadId = run.threadId;
      yield* registry.bindThread(threadId, run.botId);
      yield* registry.beginRun(threadId, runTurnMessageId(run, threadId), run.requestedByMemberId);
      const shellRead = yield* threads.getThreadShell(threadId).pipe(
        Effect.map((shell) => ({ ok: true as const, shell })),
        Effect.catchCause((cause) =>
          Effect.logWarning("Bot run recovery failed", { runId: run.runId, cause }).pipe(
            Effect.andThen(
              settleRun(run, "failed", "The run's thread could not be followed.", threadId),
            ),
            Effect.as({ ok: false as const }),
          ),
        ),
      );
      if (!shellRead.ok) return;
      const shell = shellRead.shell;
      const resume =
        shell === null && found.value.status === "active"
          ? repository
              .setRunNotesVersion(run.runId, found.value.notesVersion)
              .pipe(
                Effect.andThen(
                  launchRun(
                    found.value,
                    { ...run, notesVersion: found.value.notesVersion },
                    threadId,
                  ),
                ),
              )
          : shell === null
            ? settleRun(
                run,
                "cancelled",
                `Stopped before it started: the bot was ${found.value.status}.`,
              )
            : watch(run, threadId);
      yield* resume.pipe(Effect.ignoreCause({ log: true }), Effect.forkIn(scope));
    },
    (effect, run) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Bot run recovery failed", { runId: run.runId, cause }),
        ),
      ),
  );
  yield* Effect.gen(function* () {
    if (yield* RehearsalPolicy.isRehearsalActive) return;
    for (const run of restarted) yield* recoverRun(run);
    const bots = yield* repository.listBots().pipe(Effect.orElseSucceed(() => []));
    yield* Effect.forEach(
      bots,
      (bot) =>
        pump(bot.botId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Bot run pump failed", { botId: bot.botId, cause }),
          ),
        ),
      { discard: true },
    );
  }).pipe(Effect.ignoreCause({ log: true }), Effect.forkIn(scope));

  return ProjectBots.of({
    snapshot,
    subscribe,
    create,
    update,
    setStatus,
    invoke,
    updateNotes,
    answerRefusal,
  });
});

export const layer = Layer.effect(ProjectBots, make);
