import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  BOARD_OWNER_PARTICIPANT_ID,
  boardBotParticipantId,
  boardMemberParticipantId,
  boardThreadParticipantId,
  type BoardPostInput,
  MessageId,
  type ProjectBot,
  ProjectBotId,
  type ProjectBotCreateInput,
  type ProjectBotEventKind,
  ProjectBotRunId,
  type ProjectBotsSnapshot,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  UNATTRIBUTABLE_MEMBER_ID,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ProjectMemberGrants from "../auth/ProjectMemberGrants.ts";
import * as ProjectBoard from "../board/ProjectBoard.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as BoardRepository from "../persistence/ProjectBoard.ts";
import * as Repository from "../persistence/ProjectBots.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectBotRegistry from "./ProjectBotRegistry.ts";
import * as ProjectBots from "./ProjectBots.ts";

const projectA = ProjectId.make("project:a");
const projectB = ProjectId.make("project:b");

/** What the bots' threads did: launches in order, how each turn ends, and interrupts. */
class Threads extends Context.Service<
  Threads,
  {
    readonly launched: Queue.Queue<ThreadLaunch.ThreadLaunchInput>;
    readonly projectOf: Map<ThreadId, ProjectId>;
    readonly ends: Map<ThreadId, Deferred.Deferred<string>>;
    readonly interrupted: Array<ThreadId>;
    readonly activeRuns: Set<ThreadId>;
    readonly unreadableShells: ReadonlySet<ThreadId>;
    readonly existingThreads: (threadId: ThreadId) => boolean;
    readonly failingLaunches: (threadId: ThreadId) => boolean;
  }
>()("t3/bots/ProjectBots.test/Threads") {}

const endOf = (threads: Threads["Service"], threadId: ThreadId) => {
  let end = threads.ends.get(threadId);
  if (end === undefined) {
    end = Deferred.makeUnsafe<string>();
    threads.ends.set(threadId, end);
  }
  return end;
};

const layerThreads = (
  unreadableShells: ReadonlySet<ThreadId> = new Set(),
  existingThreads: (threadId: ThreadId) => boolean = () => false,
  failingLaunches: (threadId: ThreadId) => boolean = () => false,
) =>
  Layer.effect(
    Threads,
    Effect.gen(function* () {
      return Threads.of({
        launched: yield* Queue.unbounded<ThreadLaunch.ThreadLaunchInput>(),
        projectOf: new Map(),
        ends: new Map(),
        interrupted: [],
        activeRuns: new Set(),
        unreadableShells,
        existingThreads,
        failingLaunches,
      });
    }),
  );

const layerThreadServices = Layer.unwrap(
  Effect.gen(function* () {
    const threads = yield* Threads;
    const shell = (threadId: ThreadId) => {
      const projectId = threads.projectOf.get(threadId);
      return projectId === undefined
        ? threads.existingThreads(threadId)
          ? ({
              id: threadId,
              projectId: projectA,
              title: "member thread",
              archivedAt: null,
              deletedAt: null,
              activeRunId: null,
            } as never)
          : null
        : ({
            id: threadId,
            projectId,
            title: "bot run",
            archivedAt: null,
            deletedAt: null,
            activeRunId: threads.activeRuns.has(threadId) ? `run:${threadId}` : null,
          } as never);
    };
    return Layer.mergeAll(
      Layer.mock(ThreadLaunch.ThreadLaunchService)({
        launch: (input) =>
          threads.failingLaunches(input.threadId!)
            ? Effect.fail(new Error(`the launch of ${input.threadId} failed`) as never)
            : Effect.gen(function* () {
                threads.projectOf.set(input.threadId!, input.projectId);
                yield* Queue.offer(threads.launched, input);
                return { threadId: input.threadId! } as never;
              }),
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        listProjectThreads: (input) =>
          Effect.succeed(
            [...threads.projectOf]
              .filter(([, projectId]) => projectId === input.projectId)
              .map(([id]) => ({ id, projectId: input.projectId, title: "bot run" }) as never),
          ),
        getThreadShell: (threadId) =>
          threads.unreadableShells.has(threadId)
            ? Effect.die(`the shell of ${threadId} could not be read`)
            : Effect.succeed(shell(threadId)),
        getProjectThreadRecords: () => Effect.succeed({ runs: [] } as never),
        waitForThread: (input) =>
          Deferred.await(endOf(threads, input.threadId)).pipe(
            Effect.map(
              (status) => ({ threadId: input.threadId, run: { status }, timedOut: false }) as never,
            ),
          ),
        interruptThread: (input) =>
          Effect.sync(() => {
            threads.interrupted.push(input.threadId);
            threads.activeRuns.delete(input.threadId);
          }).pipe(
            Effect.andThen(Deferred.succeed(endOf(threads, input.threadId), "interrupted")),
            Effect.as({ type: "no_active_run" } as const),
          ),
      }),
    );
  }),
);

const layerWith = (
  repository: Layer.Layer<Repository.ProjectBotRepository, never, SqlClient.SqlClient>,
  unreadableShells: ReadonlySet<ThreadId> = new Set(),
  existingThreads: (threadId: ThreadId) => boolean = () => false,
  failingLaunches: (threadId: ThreadId) => boolean = () => false,
) =>
  Layer.effect(ProjectBoard.ProjectBoard, ProjectBoard.make).pipe(
    Layer.provideMerge(BoardRepository.layer),
    Layer.provideMerge(ProjectBots.layer),
    Layer.provideMerge(
      Layer.effect(ProjectBotRegistry.ProjectBotRegistry, ProjectBotRegistry.make),
    ),
    Layer.provideMerge(repository),
    Layer.provideMerge(ProjectMemberGrants.layerGrants),
    Layer.provide(
      Layer.mock(ProjectStore.ProjectStoreV2)({
        getShell: (projectId) =>
          Effect.succeed(
            projectId === projectA || projectId === projectB
              ? Option.some({ id: projectId, title: `Project ${projectId}` } as never)
              : Option.none(),
          ),
      }),
    ),
    Layer.provide(layerThreadServices),
    Layer.provideMerge(layerThreads(unreadableShells, existingThreads, failingLaunches)),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-project-bots-test-" })),
  );

const layer = layerWith(Repository.layer);

/** The repository alone, so rows can be written before the registry is built. */
const layerRepository = Repository.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

/** Rows written before the service starts, as a restart finds them. */
const layerSeeded = (
  seed: (
    repository: Repository.ProjectBotRepository["Service"],
    sql: SqlClient.SqlClient,
  ) => Effect.Effect<void>,
) =>
  Layer.effect(
    Repository.ProjectBotRepository,
    Effect.gen(function* () {
      const repository = yield* Repository.ProjectBotRepository;
      const sql = yield* SqlClient.SqlClient;
      yield* seed(repository, sql);
      return repository;
    }),
  ).pipe(Layer.provide(Repository.layer));

/** The repository whose patch write commits, then blocks until the test interrupts the fiber. */
const blockedPatches = (committed: Deferred.Deferred<void>, release: Deferred.Deferred<void>) =>
  Layer.effect(
    Repository.ProjectBotRepository,
    Effect.map(Repository.ProjectBotRepository, (repository) =>
      Repository.ProjectBotRepository.of({
        ...repository,
        writeBotPatch: (patch) =>
          repository.writeBotPatch(patch).pipe(
            Effect.tap(() => Deferred.succeed(committed, undefined)),
            Effect.tap(() => Deferred.await(release)),
          ),
      }),
    ),
  ).pipe(Layer.provide(Repository.layer));

/** The repository whose bot patch commits, then blocks, reporting any queued run insert meanwhile. */
const blockedPatchesWatchingInserts = (
  committed: Deferred.Deferred<void>,
  release: Deferred.Deferred<void>,
  inserted: { value: boolean },
) =>
  Layer.effect(
    Repository.ProjectBotRepository,
    Effect.map(Repository.ProjectBotRepository, (repository) =>
      Repository.ProjectBotRepository.of({
        ...repository,
        writeBotPatch: (patch) =>
          repository.writeBotPatch(patch).pipe(
            Effect.tap(() => Deferred.succeed(committed, undefined)),
            Effect.tap(() => Deferred.await(release)),
          ),
        insertRun: (run, event) =>
          Effect.sync(() => {
            inserted.value = true;
          }).pipe(Effect.andThen(repository.insertRun(run, event))),
      }),
    ),
  ).pipe(Layer.provide(Repository.layer));

/** The repository whose bot insert commits, then blocks until the test interrupts the fiber. */
const blockedInserts = (committed: Deferred.Deferred<void>, release: Deferred.Deferred<void>) =>
  Layer.effect(
    Repository.ProjectBotRepository,
    Effect.map(Repository.ProjectBotRepository, (repository) =>
      Repository.ProjectBotRepository.of({
        ...repository,
        upsertBot: (bot, event) =>
          repository.upsertBot(bot, event).pipe(
            Effect.tap(() => Deferred.succeed(committed, undefined)),
            Effect.tap(() => Deferred.await(release)),
          ),
      }),
    ),
  ).pipe(Layer.provide(Repository.layer));

/** The repository whose bot insert waits for the test to interrupt it, so nothing is written. */
const stalledInserts = (started: Deferred.Deferred<void>, release: Deferred.Deferred<void>) =>
  Layer.effect(
    Repository.ProjectBotRepository,
    Effect.map(Repository.ProjectBotRepository, (repository) =>
      Repository.ProjectBotRepository.of({
        ...repository,
        upsertBot: (bot, event) =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(repository.upsertBot(bot, event)),
          ),
      }),
    ),
  ).pipe(Layer.provide(Repository.layer));

/** The repository whose queued->running move waits, so the bot can change before the run starts. */
const stalledStartTransition = (
  starting: Deferred.Deferred<void>,
  release: Deferred.Deferred<void>,
) =>
  Layer.effect(
    Repository.ProjectBotRepository,
    Effect.map(Repository.ProjectBotRepository, (repository) =>
      Repository.ProjectBotRepository.of({
        ...repository,
        transitionRun: (input) =>
          input.from === "queued" && input.to === "running"
            ? Deferred.succeed(starting, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(repository.transitionRun(input)),
              )
            : repository.transitionRun(input),
      }),
    ),
  ).pipe(Layer.provide(Repository.layer));

/** The repository whose running->ended move commits, then waits, so the test can read it settled. */
const heldSettle = (settled: Deferred.Deferred<void>, release: Deferred.Deferred<void>) =>
  Layer.effect(
    Repository.ProjectBotRepository,
    Effect.map(Repository.ProjectBotRepository, (repository) =>
      Repository.ProjectBotRepository.of({
        ...repository,
        transitionRun: (input) =>
          input.from === "running"
            ? repository.transitionRun(input).pipe(
                Effect.tap(() => Deferred.succeed(settled, undefined)),
                Effect.tap(() => Deferred.await(release)),
              )
            : repository.transitionRun(input),
      }),
    ),
  ).pipe(Layer.provide(Repository.layer));

const botInput = (overrides: Partial<ProjectBotCreateInput> = {}): ProjectBotCreateInput => ({
  projectId: projectA,
  name: "Review Bot",
  instructions: "Review diffs and answer on the board.",
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-haiku" },
  runtimeMode: "approval-required",
  interactionMode: "default",
  toolOverrides: { mcpServers: { github: true } },
  credentialRefs: ["GITHUB_TOKEN"],
  maxConcurrentRuns: 1,
  ...overrides,
});

const post = (clientPostId: string, botId: string, projectId = projectA): BoardPostInput => ({
  projectId,
  clientPostId,
  text: `@review-bot look at ${clientPostId}`,
  mentions: [boardBotParticipantId(botId)],
});

const editor = (memberId: string, projectId = projectA) =>
  Effect.flatMap(ProjectMemberGrants.ProjectMemberGrants, (grants) =>
    grants.write(memberId, {
      name: memberId === "bea" ? "Bea" : memberId,
      createdAt: "2026-12-09T00:00:00.000Z",
      roles: new Map([[projectId, "editor"]]),
    }),
  );

/** Posts and waits until the board has handed every wake to its bot. */
const mention = (author: ProjectBoard.BoardAuthor, input: BoardPostInput) =>
  Effect.gen(function* () {
    const board = yield* ProjectBoard.ProjectBoard;
    yield* board.post(author, input);
    yield* board.deliverPending();
  });

/** The project's bots once they match, as the live subscription delivers them. */
const once = (projectId: ProjectId, done: (snapshot: ProjectBotsSnapshot) => boolean) =>
  Effect.flatMap(ProjectBots.ProjectBots, (bots) =>
    bots
      .subscribe(projectId)
      .pipe(Stream.filter(done), Stream.runHead, Effect.map(Option.getOrThrow)),
  );

const owner = ProjectBots.OWNER_ACTOR;

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))("ProjectBots", (it) => {
  it.effect("a mention starts the bot's own run, acting for whoever mentioned it", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const board = yield* ProjectBoard.ProjectBoard;
      const threads = yield* Threads;
      const registry = yield* ProjectBotRegistry.ProjectBotRegistry;
      yield* editor("bea");
      const bot = yield* bots.create(owner, botInput());

      const inA = yield* board.participants({ kind: "owner" }, { projectId: projectA });
      expect(inA.participants.find((entry) => entry.kind === "bot")).toMatchObject({
        id: boardBotParticipantId(bot.botId),
        handle: "review-bot",
      });
      yield* mention({ kind: "member", memberId: "bea" }, post("p1", bot.botId));
      const launch = yield* Queue.take(threads.launched);

      expect(launch.projectId).toBe(projectA);
      expect(launch.modelSelection).toEqual(bot.modelSelection);
      expect(launch.runtimeMode).toBe("approval-required");
      expect(launch.toolOverrides).toEqual({ mcpServers: { github: true } });
      expect(launch.initialMessage?.requestedByMemberId).toBe("bea");
      expect(launch.initialMessage?.text).toContain("Review diffs and answer on the board.");
      expect(launch.initialMessage?.text).toContain("look at p1");
      const threadId = launch.threadId!;

      // The run speaks on the board as the bot, never as its thread.
      const answer = yield* board.post(
        { kind: "agent", threadId },
        { projectId: projectA, clientPostId: "a1", text: "done", mentions: [] },
      );
      expect([answer.author, answer.authorName]).toEqual([
        boardBotParticipantId(bot.botId),
        "Review Bot",
      ]);
      const listed = yield* board.participants({ kind: "owner" }, { projectId: projectA });
      expect(listed.participants.some((entry) => entry.id === `thread:${threadId}`)).toBe(false);

      // Only the credentials the bot names resolve in its thread; other threads keep them all.
      const someRegistry = Option.some(registry);
      expect([...(yield* ProjectBotRegistry.botCredentialGrant(someRegistry, threadId))!]).toEqual([
        "GITHUB_TOKEN",
      ]);
      expect(
        yield* ProjectBotRegistry.botCredentialGrant(someRegistry, "thread:other" as ThreadId),
      ).toBeUndefined();

      const notes = yield* bots.updateNotes(threadId, "Bea prefers small diffs.");
      expect(notes.notes).toBe("Bea prefers small diffs.");
      // The run is open for the message it was woken by, and only for that turn.
      expect(
        yield* ProjectBotRegistry.botStartRefusal(
          someRegistry,
          threadId,
          {
            messageId: launch.initialMessage!.messageId!,
            serverStarted: true,
            continuesRun: false,
          },
          projectA,
          false,
        ),
      ).toBeUndefined();
      expect(
        yield* ProjectBotRegistry.botStartRefusal(
          someRegistry,
          threadId,
          {
            messageId: MessageId.make("message:queued-in-bot-thread"),
            serverStarted: false,
            continuesRun: false,
          },
          projectA,
          false,
        ),
      ).toBe(ProjectBotRegistry.BOT_THREAD_TAKES_NO_MESSAGES);
      yield* Deferred.succeed(endOf(threads, threadId), "completed");

      const ended = yield* once(projectA, (snapshot) => snapshot.runs[0]?.status === "completed");
      // A settled run opens no later turn in its thread, not even the one it ran.
      expect(
        yield* ProjectBotRegistry.botStartRefusal(
          someRegistry,
          threadId,
          {
            messageId: launch.initialMessage!.messageId!,
            serverStarted: true,
            continuesRun: false,
          },
          projectA,
          false,
        ),
      ).toBe(ProjectBotRegistry.BOT_RUN_WINDOW_CLOSED);
      expect(ended.runs[0]).toMatchObject({
        threadId,
        invokedBy: boardMemberParticipantId("bea"),
        invokedByName: "Bea",
      });
      // Every event names the bot and the participant who caused it.
      expect(
        ended.events.toReversed().map((event) => [event.kind, event.botName, event.actorName]),
      ).toEqual([
        ["created", "Review Bot", "Owner"],
        ["invoked", "Review Bot", "Bea"],
        ["run_started", "Review Bot", "Bea"],
        ["notes_updated", "Review Bot", "Bea"],
        ["run_ended", "Review Bot", "Bea"],
      ]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a bot stays in its project", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const board = yield* ProjectBoard.ProjectBoard;
      const threads = yield* Threads;
      const registry = Option.some(yield* ProjectBotRegistry.ProjectBotRegistry);
      const bot = yield* bots.create(owner, botInput());

      const inB = yield* board.participants({ kind: "owner" }, { projectId: projectB });
      expect(inB.participants.some((entry) => entry.kind === "bot")).toBe(false);
      const fromB = yield* board
        .post({ kind: "owner" }, post("b1", bot.botId, projectB))
        .pipe(Effect.flip);
      expect(fromB.reason).toBe("unknown_participant");
      const direct = yield* bots.invoke({
        botId: bot.botId,
        projectId: projectB,
        postId: "board-post:forged" as never,
        invokedBy: { id: "owner" as never, name: "Owner" },
        requestedByMemberId: null,
        createdBy: "user",
        hop: 0,
        text: "forged",
      });
      expect(direct).toBe("refused");

      yield* mention({ kind: "owner" }, post("a1", bot.botId));
      const launch = yield* Queue.take(threads.launched);
      const threadId = launch.threadId!;
      // The run cannot post on another project's board, nor start once moved out of its own.
      const elsewhere = yield* board
        .post(
          { kind: "agent", threadId },
          { projectId: projectB, clientPostId: "x", text: "hi", mentions: [] },
        )
        .pipe(Effect.flip);
      expect(elsewhere.reason).toBe("unknown_participant");
      // Nor hand work to another agent's thread, whose limits are not the bot's.
      const helper = ThreadId.make("thread:helper");
      threads.projectOf.set(helper, projectA);
      const handOff = yield* board.post(
        { kind: "agent", threadId },
        {
          projectId: projectA,
          clientPostId: "y",
          text: "do it for me",
          mentions: [boardThreadParticipantId(helper)],
        },
      );
      yield* board.deliverPending();
      const delivered = (yield* board.read({ projectId: projectA })).posts.find(
        (candidate) => candidate.postId === handOff.postId,
      );
      expect(delivered?.deliveries.map((delivery) => delivery.status)).toEqual(["refused"]);
      expect(
        yield* ProjectBotRegistry.botStartRefusal(
          registry,
          threadId,
          {
            messageId: launch.initialMessage!.messageId!,
            serverStarted: true,
            continuesRun: false,
          },
          projectB,
          true,
        ),
      ).toContain("only runs in its own project");
      expect(
        yield* ProjectBotRegistry.botStartRefusal(
          registry,
          threadId,
          {
            messageId: launch.initialMessage!.messageId!,
            serverStarted: true,
            continuesRun: false,
          },
          projectA,
          true,
        ),
      ).toBeUndefined();
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a run the database still has running keeps its window open", () =>
    Effect.gen(function* () {
      const repository = yield* Repository.ProjectBotRepository;
      const at = "2026-12-09T00:00:00.000Z";
      const bot: ProjectBot = {
        ...botInput(),
        botId: ProjectBotId.make("bot-seeded"),
        notes: "",
        notesVersion: 0,
        status: "active",
        createdAt: DateTime.makeUnsafe(at),
        updatedAt: DateTime.makeUnsafe(at),
      };
      const event = (
        kind: ProjectBotEventKind,
        runId: ProjectBotRunId | null = null,
      ): Repository.NewProjectBotEvent => ({
        botId: bot.botId,
        botName: bot.name,
        projectId: projectA,
        kind,
        actor: BOARD_OWNER_PARTICIPANT_ID,
        actorName: "Owner",
        runId,
        detail: null,
        at,
      });
      yield* repository.upsertBot(
        {
          botId: bot.botId,
          projectId: bot.projectId,
          name: bot.name,
          settingsJson: ProjectBotRegistry.settingsJsonOf(bot),
          notes: bot.notes,
          notesVersion: bot.notesVersion,
          status: bot.status,
          createdAt: at,
          updatedAt: at,
        },
        event("created"),
      );
      const threadId = ThreadId.make("thread:seeded-run");
      const runId = ProjectBotRunId.make("bot-run:seeded");
      yield* repository.insertRun(
        {
          runId,
          botId: bot.botId,
          projectId: projectA,
          postId: null,
          invokedBy: BOARD_OWNER_PARTICIPANT_ID,
          invokedByName: "Owner",
          requestedByMemberId: null,
          hop: 0,
          prompt: "Review the diff.",
          createdBy: "user",
          queuedAt: at,
        },
        event("invoked", runId),
      );
      yield* repository.transitionRun({
        runId,
        from: "queued",
        to: "running",
        threadId,
        notesVersion: bot.notesVersion,
        startedAt: at,
        event: event("run_started", runId),
      });

      // Built from the rows: no beginRun opened this run's window, and the admitted turn is the
      // one its run's message carries.
      const runMessageId = MessageId.make(`bot-run:${runId}`);
      const open = yield* ProjectBotRegistry.make;
      expect(
        yield* ProjectBotRegistry.botStartRefusal(
          Option.some(open),
          threadId,
          { messageId: runMessageId, serverStarted: true, continuesRun: false },
          projectA,
          false,
        ),
      ).toBeUndefined();
      expect(
        yield* ProjectBotRegistry.botStartRefusal(
          Option.some(open),
          threadId,
          {
            messageId: MessageId.make("message:queued-in-bot-thread"),
            serverStarted: false,
            continuesRun: false,
          },
          projectA,
          false,
        ),
      ).toBe(ProjectBotRegistry.BOT_THREAD_TAKES_NO_MESSAGES);

      yield* repository.transitionRun({
        runId,
        from: "running",
        to: "completed",
        endedAt: at,
        event: event("run_ended", runId),
      });
      const settled = yield* ProjectBotRegistry.make;
      expect(
        yield* ProjectBotRegistry.botStartRefusal(
          Option.some(settled),
          threadId,
          { messageId: runMessageId, serverStarted: true, continuesRun: false },
          projectA,
          false,
        ),
      ).toBe(ProjectBotRegistry.BOT_RUN_WINDOW_CLOSED);
    }).pipe(Effect.provide(layerRepository)),
  );

  it.effect("a restart rebuilds the open window from the thread's server-started runs", () =>
    Effect.gen(function* () {
      const repository = yield* Repository.ProjectBotRepository;
      const sql = yield* SqlClient.SqlClient;
      const at = "2026-12-09T00:00:00.000Z";
      const bot: ProjectBot = {
        ...botInput(),
        botId: ProjectBotId.make("bot-seeded-continuations"),
        notes: "",
        notesVersion: 0,
        status: "active",
        createdAt: DateTime.makeUnsafe(at),
        updatedAt: DateTime.makeUnsafe(at),
      };
      const event = (
        kind: ProjectBotEventKind,
        runId: ProjectBotRunId | null = null,
      ): Repository.NewProjectBotEvent => ({
        botId: bot.botId,
        botName: bot.name,
        projectId: projectA,
        kind,
        actor: BOARD_OWNER_PARTICIPANT_ID,
        actorName: "Owner",
        runId,
        detail: null,
        at,
      });
      yield* repository.upsertBot(
        {
          botId: bot.botId,
          projectId: bot.projectId,
          name: bot.name,
          settingsJson: ProjectBotRegistry.settingsJsonOf(bot),
          notes: bot.notes,
          notesVersion: bot.notesVersion,
          status: bot.status,
          createdAt: at,
          updatedAt: at,
        },
        event("created"),
      );
      const threadId = ThreadId.make("thread:seeded-continuations");
      const runId = ProjectBotRunId.make("bot-run:seeded-continuations");
      yield* repository.insertRun(
        {
          runId,
          botId: bot.botId,
          projectId: projectA,
          postId: null,
          invokedBy: BOARD_OWNER_PARTICIPANT_ID,
          invokedByName: "Owner",
          requestedByMemberId: null,
          hop: 0,
          prompt: "Review the diff.",
          createdBy: "user",
          queuedAt: at,
        },
        event("invoked", runId),
      );
      yield* repository.transitionRun({
        runId,
        from: "queued",
        to: "running",
        threadId,
        notesVersion: bot.notesVersion,
        startedAt: at,
        event: event("run_started", runId),
      });
      const continuationId = MessageId.make("bot-continuation:seeded");
      const answerId = MessageId.make("bot-answer:seeded");
      const clientTurnId = MessageId.make("message:seeded-client");
      const addProjectionRun = (id: string, ordinal: number, payload: Record<string, unknown>) =>
        sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
          run_id: id,
          thread_id: threadId,
          ordinal,
          provider: "codex",
          status: "completed",
          requested_at: at,
          payload_json: JSON.stringify({ id, threadId, ...payload }),
        })}`;
      yield* addProjectionRun("run:seeded-start", 1, {
        userMessageId: `bot-run:${runId}`,
        serverStarted: true,
      });
      yield* addProjectionRun("run:seeded-continuation", 2, {
        userMessageId: continuationId,
        serverStarted: true,
      });
      yield* addProjectionRun("run:seeded-answer", 3, {
        userMessageId: answerId,
        serverStarted: true,
      });
      yield* addProjectionRun("run:seeded-client", 4, {
        userMessageId: clientTurnId,
      });

      const open = yield* ProjectBotRegistry.make;
      const registry = Option.some(open);
      for (const messageId of [MessageId.make(`bot-run:${runId}`), continuationId, answerId]) {
        expect(
          yield* ProjectBotRegistry.botStartRefusal(
            registry,
            threadId,
            { messageId, serverStarted: true, continuesRun: false },
            projectA,
            false,
          ),
        ).toBeUndefined();
      }
      expect(
        yield* ProjectBotRegistry.botStartRefusal(
          registry,
          threadId,
          { messageId: clientTurnId, serverStarted: true, continuesRun: false },
          projectA,
          false,
        ),
      ).toBe("The bot runs only the mentions it was woken by.");
    }).pipe(Effect.provide(layerRepository)),
  );

  it.effect("a usage-limit resume turn does not count as another running bot run", () => {
    const at = "2026-12-09T00:00:00.000Z";
    const runningThread = ThreadId.make("thread:seeded-resume-quota");
    const runningRun = ProjectBotRunId.make("bot-run:seeded-resume-quota");
    const queuedRun = ProjectBotRunId.make("bot-run:seeded-resume-quota-queued");
    const continuationId = MessageId.make("bot-resume:seeded-quota");
    const seed = (
      repository: Repository.ProjectBotRepository["Service"],
      sql: SqlClient.SqlClient,
    ) =>
      Effect.gen(function* () {
        const bot: ProjectBot = {
          ...botInput({ maxConcurrentRuns: 1 }),
          botId: ProjectBotId.make("bot-seeded-quota"),
          notes: "",
          notesVersion: 0,
          status: "active",
          createdAt: DateTime.makeUnsafe(at),
          updatedAt: DateTime.makeUnsafe(at),
        };
        const event = (
          kind: ProjectBotEventKind,
          runId: ProjectBotRunId | null = null,
        ): Repository.NewProjectBotEvent => ({
          botId: bot.botId,
          botName: bot.name,
          projectId: projectA,
          kind,
          actor: BOARD_OWNER_PARTICIPANT_ID,
          actorName: "Owner",
          runId,
          detail: null,
          at,
        });
        yield* repository.upsertBot(
          {
            botId: bot.botId,
            projectId: bot.projectId,
            name: bot.name,
            settingsJson: ProjectBotRegistry.settingsJsonOf(bot),
            notes: bot.notes,
            notesVersion: bot.notesVersion,
            status: bot.status,
            createdAt: at,
            updatedAt: at,
          },
          event("created"),
        );
        const addRun = (runId: ProjectBotRunId, prompt: string) =>
          repository.insertRun(
            {
              runId,
              botId: bot.botId,
              projectId: projectA,
              postId: null,
              invokedBy: BOARD_OWNER_PARTICIPANT_ID,
              invokedByName: "Owner",
              requestedByMemberId: null,
              hop: 0,
              prompt,
              createdBy: "user",
              queuedAt: at,
            },
            event("invoked", runId),
          );
        yield* addRun(runningRun, "First run.");
        yield* repository.transitionRun({
          runId: runningRun,
          from: "queued",
          to: "running",
          threadId: runningThread,
          notesVersion: bot.notesVersion,
          startedAt: at,
          event: event("run_started", runningRun),
        });
        yield* addRun(queuedRun, "Second run.");
        const addProjectionRun = (id: string, ordinal: number, payload: Record<string, unknown>) =>
          sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
            run_id: id,
            thread_id: runningThread,
            ordinal,
            provider: "codex",
            status: "completed",
            requested_at: at,
            payload_json: JSON.stringify({ id, threadId: runningThread, ...payload }),
          })}`;
        yield* addProjectionRun("run:quota-start", 1, {
          userMessageId: `bot-run:${runningRun}`,
          serverStarted: true,
        });
        yield* addProjectionRun("run:quota-resume", 2, {
          userMessageId: continuationId,
          serverStarted: true,
        });
      }).pipe(Effect.orDie);

    return Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const registry = yield* ProjectBotRegistry.ProjectBotRegistry;
      // The usage-limit resume turn is admitted by the open run window.
      expect(yield* registry.admitsRunTurn(runningThread, continuationId)).toBe(true);
      // The bot's one slot is held by its running run, not by its extra turn.
      yield* bots.update(owner, {
        ...botInput({ maxConcurrentRuns: 1 }),
        botId: ProjectBotId.make("bot-seeded-quota"),
      });
      expect(yield* Queue.size(threads.launched)).toBe(0);
      const waiting = yield* bots.snapshot(projectA);
      expect(waiting.runs.map((run) => run.status).toSorted()).toEqual(["queued", "running"]);

      yield* Deferred.succeed(endOf(threads, runningThread), "completed");
      const launch = yield* Queue.take(threads.launched);
      expect(launch.threadId).toBe(ThreadId.make("bot-run-seeded-resume-quota-queued"));
    }).pipe(
      Effect.provide(
        layerWith(layerSeeded(seed), new Set(), (threadId) => threadId === runningThread),
      ),
    );
  });

  it.effect("a relaunch after a crash writes the notes its prompt showed", () => {
    const restartedThread = ThreadId.make("thread:restarted-run");
    const restartedRunId = ProjectBotRunId.make("bot-run:restarted");
    const at = "2026-12-09T00:00:00.000Z";
    const seed = (repository: Repository.ProjectBotRepository["Service"]) =>
      Effect.gen(function* () {
        const bot: ProjectBot = {
          ...botInput(),
          botId: ProjectBotId.make("bot-restarted"),
          notes: "",
          notesVersion: 0,
          status: "active",
          createdAt: DateTime.makeUnsafe(at),
          updatedAt: DateTime.makeUnsafe(at),
        };
        const event = (kind: ProjectBotEventKind): Repository.NewProjectBotEvent => ({
          botId: bot.botId,
          botName: bot.name,
          projectId: projectA,
          kind,
          actor: BOARD_OWNER_PARTICIPANT_ID,
          actorName: "Owner",
          runId: kind === "created" ? null : restartedRunId,
          detail: null,
          at,
        });
        yield* repository.upsertBot(
          {
            botId: bot.botId,
            projectId: bot.projectId,
            name: bot.name,
            settingsJson: ProjectBotRegistry.settingsJsonOf(bot),
            notes: bot.notes,
            notesVersion: bot.notesVersion,
            status: bot.status,
            createdAt: at,
            updatedAt: at,
          },
          event("created"),
        );
        yield* repository.insertRun(
          {
            runId: restartedRunId,
            botId: bot.botId,
            projectId: projectA,
            postId: null,
            invokedBy: BOARD_OWNER_PARTICIPANT_ID,
            invokedByName: "Owner",
            requestedByMemberId: null,
            hop: 0,
            prompt: "Review the diff.",
            createdBy: "user",
            queuedAt: at,
          },
          event("invoked"),
        );
        yield* repository.transitionRun({
          runId: restartedRunId,
          from: "queued",
          to: "running",
          threadId: restartedThread,
          notesVersion: bot.notesVersion,
          startedAt: at,
          event: event("run_started"),
        });
        // The owner edits while the crash left the run running before its thread existed.
        yield* repository.writeBotPatch({
          botId: bot.botId,
          notes: "Only small diffs.",
          expectedNotesVersion: bot.notesVersion,
          updatedAt: at,
          event: event("notes_updated"),
        });
      }).pipe(Effect.orDie);

    return Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const launch = yield* Queue.take(threads.launched);
      expect(launch.threadId).toBe(restartedThread);
      expect(launch.initialMessage?.text).toContain("Only small diffs.");

      const written = yield* bots.updateNotes(restartedThread, "Bea prefers small diffs.");
      expect([written.notes, written.notesVersion]).toEqual(["Bea prefers small diffs.", 2]);
    }).pipe(Effect.provide(layerWith(layerSeeded(seed))));
  });

  it.effect("a run a restart cannot recover does not keep the others from starting", () => {
    const at = "2026-12-09T00:00:00.000Z";
    const unreadable = ThreadId.make("thread:unreadable-run");
    const relaunched = ThreadId.make("thread:relaunched-run");
    const queuedThread = ThreadId.make("bot-run-queued");
    const brokenRun = ProjectBotRunId.make("bot-run:broken");
    const brokenQueuedRun = ProjectBotRunId.make("bot-run:broken-queued");
    const wholeRun = ProjectBotRunId.make("bot-run:whole");
    const queuedRun = ProjectBotRunId.make("bot-run:queued");
    const warnings: string[] = [];
    const logger = Logger.make((entry) => {
      warnings.push(Logger.formatLogFmt.log(entry));
    });

    const seed = (repository: Repository.ProjectBotRepository["Service"]) =>
      Effect.gen(function* () {
        const seeded = (botId: string, name: string): ProjectBot => ({
          ...botInput({ name }),
          botId: ProjectBotId.make(botId),
          notes: "",
          notesVersion: 0,
          status: "active",
          createdAt: DateTime.makeUnsafe(at),
          updatedAt: DateTime.makeUnsafe(at),
        });
        const event = (
          bot: ProjectBot,
          kind: ProjectBotEventKind,
          runId: ProjectBotRunId | null = null,
        ): Repository.NewProjectBotEvent => ({
          botId: bot.botId,
          botName: bot.name,
          projectId: projectA,
          kind,
          actor: BOARD_OWNER_PARTICIPANT_ID,
          actorName: "Owner",
          runId,
          detail: null,
          at,
        });
        const addBot = (bot: ProjectBot) =>
          repository.upsertBot(
            {
              botId: bot.botId,
              projectId: bot.projectId,
              name: bot.name,
              settingsJson: ProjectBotRegistry.settingsJsonOf(bot),
              notes: bot.notes,
              notesVersion: bot.notesVersion,
              status: bot.status,
              createdAt: at,
              updatedAt: at,
            },
            event(bot, "created"),
          );
        const addRun = (bot: ProjectBot, runId: ProjectBotRunId, prompt: string) =>
          repository.insertRun(
            {
              runId,
              botId: bot.botId,
              projectId: projectA,
              postId: null,
              invokedBy: BOARD_OWNER_PARTICIPANT_ID,
              invokedByName: "Owner",
              requestedByMemberId: null,
              hop: 0,
              prompt,
              createdBy: "user",
              queuedAt: at,
            },
            event(bot, "invoked", runId),
          );
        const startRun = (bot: ProjectBot, runId: ProjectBotRunId, threadId: ThreadId) =>
          repository.transitionRun({
            runId,
            from: "queued",
            to: "running",
            threadId,
            notesVersion: bot.notesVersion,
            startedAt: at,
            event: event(bot, "run_started", runId),
          });

        const broken = seeded("bot-broken", "Broken Bot");
        const whole = seeded("bot-whole", "Whole Bot");
        const waiting = seeded("bot-waiting", "Waiting Bot");
        for (const bot of [broken, whole, waiting]) yield* addBot(bot);
        yield* addRun(broken, brokenRun, "Review the broken diff.");
        yield* startRun(broken, brokenRun, unreadable);
        yield* addRun(broken, brokenQueuedRun, "Review the broken queue.");
        yield* addRun(whole, wholeRun, "Review the whole diff.");
        yield* startRun(whole, wholeRun, relaunched);
        yield* addRun(waiting, queuedRun, "Triage the queue.");
      }).pipe(Effect.orDie);

    return Effect.gen(function* () {
      const threads = yield* Threads;
      const repository = yield* Repository.ProjectBotRepository;
      const registry = yield* ProjectBotRegistry.ProjectBotRegistry;
      const launches = [
        yield* Queue.take(threads.launched),
        yield* Queue.take(threads.launched),
        yield* Queue.take(threads.launched),
      ];
      const brokenQueuedThread = ThreadId.make("bot-run-broken-queued");
      expect(launches.map((launch) => launch.threadId).toSorted()).toEqual(
        [brokenQueuedThread, relaunched, queuedThread].toSorted(),
      );
      expect(
        launches.find((launch) => launch.threadId === relaunched)?.initialMessage?.text,
      ).toContain("Review the whole diff.");
      expect(
        launches.find((launch) => launch.threadId === brokenQueuedThread)?.initialMessage?.text,
      ).toContain("Review the broken queue.");
      expect(
        launches.find((launch) => launch.threadId === queuedThread)?.initialMessage?.text,
      ).toContain("Triage the queue.");
      const failed = yield* repository.getRun(brokenRun);
      expect(failed?.status).toBe("failed");
      expect(failed?.detail).toBe("The run's thread could not be followed.");
      expect(Option.isNone(yield* registry.openRunTurn(unreadable))).toBe(true);
      expect(
        warnings.filter(
          (line) => line.includes("Bot run recovery failed") && line.includes(brokenRun),
        ),
      ).toHaveLength(1);
    }).pipe(
      Effect.provide(
        layerWith(layerSeeded(seed), new Set([unreadable])).pipe(
          Layer.provideMerge(Logger.layer([logger], { mergeWithExisting: false })),
        ),
      ),
    );
  });

  it.effect(
    "pausing keeps the queue, lets a started run finish, and resuming starts the next",
    () =>
      Effect.gen(function* () {
        const bots = yield* ProjectBots.ProjectBots;
        const threads = yield* Threads;
        const registry = Option.some(yield* ProjectBotRegistry.ProjectBotRegistry);
        const bot = yield* bots.create(owner, botInput());
        yield* mention({ kind: "owner" }, post("q1", bot.botId));
        yield* mention({ kind: "owner" }, post("q2", bot.botId));
        const first = yield* Queue.take(threads.launched);
        const firstThreadId = first.threadId!;

        yield* bots.setStatus(owner, { projectId: projectA, botId: bot.botId, status: "paused" });
        // The run's own first turn may still start; a later turn in its thread may not.
        expect(
          yield* ProjectBotRegistry.botStartRefusal(
            registry,
            firstThreadId,
            {
              messageId: first.initialMessage!.messageId!,
              serverStarted: true,
              continuesRun: false,
            },
            projectA,
            true,
          ),
        ).toBeUndefined();
        expect(
          yield* ProjectBotRegistry.botStartRefusal(
            registry,
            firstThreadId,
            {
              messageId: first.initialMessage!.messageId!,
              serverStarted: true,
              continuesRun: false,
            },
            projectA,
            false,
          ),
        ).toBe("The bot Review Bot is paused.");
        yield* Deferred.succeed(endOf(threads, firstThreadId), "completed");
        const paused = yield* once(projectA, (snapshot) =>
          snapshot.runs.some((run) => run.status === "completed"),
        );
        expect(paused.runs.map((run) => run.status)).toEqual(["queued", "completed"]);
        expect(yield* Queue.size(threads.launched)).toBe(0);

        yield* bots.setStatus(owner, { projectId: projectA, botId: bot.botId, status: "active" });
        const second = yield* Queue.take(threads.launched);
        expect(second.initialMessage?.text).toContain("look at q2");
      }).pipe(Effect.provide(layer)),
  );

  it.effect("a pause between the bot read and the run's start leaves the mention queued", () =>
    Effect.gen(function* () {
      const starting = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const bots = yield* ProjectBots.ProjectBots;
        const threads = yield* Threads;
        const bot = yield* bots.create(owner, botInput());

        // The pump read the active bot and waits to start the run; the pause lands before the move.
        const mentioning = yield* mention({ kind: "owner" }, post("z1", bot.botId)).pipe(
          Effect.forkChild,
        );
        yield* Deferred.await(starting);
        yield* bots.setStatus(owner, {
          projectId: projectA,
          botId: bot.botId,
          status: "paused",
        });
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(mentioning);

        const paused = yield* bots.snapshot(projectA);
        expect(paused.runs.map((run) => run.status)).toEqual(["queued"]);
        expect(paused.events.some((entry) => entry.kind === "run_started")).toBe(false);
        expect(yield* Queue.size(threads.launched)).toBe(0);

        yield* bots.setStatus(owner, {
          projectId: projectA,
          botId: bot.botId,
          status: "active",
        });
        const launch = yield* Queue.take(threads.launched);
        expect(launch.initialMessage?.text).toContain("look at z1");
      }).pipe(Effect.provide(layerWith(stalledStartTransition(starting, release))));
    }),
  );

  it.effect("archiving drops the queue and interrupts runs; a mention then reaches nobody", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const board = yield* ProjectBoard.ProjectBoard;
      const threads = yield* Threads;
      const bot = yield* bots.create(owner, botInput({ maxConcurrentRuns: 2 }));
      for (const id of ["r1", "r2", "r3"]) yield* mention({ kind: "owner" }, post(id, bot.botId));
      const started = [
        (yield* Queue.take(threads.launched)).threadId!,
        (yield* Queue.take(threads.launched)).threadId!,
      ];

      yield* bots.setStatus(owner, { projectId: projectA, botId: bot.botId, status: "archived" });
      expect(threads.interrupted.toSorted()).toEqual(started.toSorted());
      const settled = yield* once(projectA, (snapshot) =>
        snapshot.runs.every((run) => run.status !== "running" && run.status !== "queued"),
      );
      expect(settled.runs.map((run) => run.status)).toEqual([
        "cancelled",
        "interrupted",
        "interrupted",
      ]);
      expect(settled.runs[0]!.detail).toBe("The bot was archived before this run started.");

      const gone = yield* board.post({ kind: "owner" }, post("r4", bot.botId)).pipe(Effect.flip);
      expect(gone.reason).toBe("unknown_participant");
      const edit = yield* bots
        .update(owner, { ...botInput(), botId: bot.botId, notes: "" })
        .pipe(Effect.flip);
      expect(edit.reason).toBe("archived");
      // Archiving is a way back too: a restored bot can be mentioned again.
      yield* bots.setStatus(owner, { projectId: projectA, botId: bot.botId, status: "active" });
      yield* mention({ kind: "owner" }, post("r5", bot.botId));
      expect((yield* Queue.take(threads.launched)).initialMessage?.text).toContain("look at r5");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a turn queued in a bot's thread starts for no run once that run is settled", () => {
    const settled = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    return Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const registry = Option.some(yield* ProjectBotRegistry.ProjectBotRegistry);
      const repository = yield* Repository.ProjectBotRepository;
      yield* editor("bea");
      const bot = yield* bots.create(owner, botInput());
      yield* mention({ kind: "member", memberId: "bea" }, post("w1", bot.botId));
      const launch = yield* Queue.take(threads.launched);
      const threadId = launch.threadId!;
      // The run's own turn is admitted while the run is running; a member's queued one is not.
      expect(
        yield* ProjectBotRegistry.botStartRefusal(
          registry,
          threadId,
          {
            messageId: launch.initialMessage!.messageId!,
            serverStarted: true,
            continuesRun: false,
          },
          projectA,
          false,
        ),
      ).toBeUndefined();
      expect(
        yield* ProjectBotRegistry.botStartRefusal(
          registry,
          threadId,
          {
            messageId: MessageId.make("message:member-queued"),
            serverStarted: false,
            continuesRun: false,
          },
          projectA,
          false,
        ),
      ).toBe(ProjectBotRegistry.BOT_THREAD_TAKES_NO_MESSAGES);

      // The turn ends: the row is settled first, the rest of the settle is still pending.
      yield* Deferred.succeed(endOf(threads, threadId), "completed");
      yield* Deferred.await(settled);
      expect((yield* repository.runForThread(threadId))?.status).toBe("completed");

      // A member's message queued in the thread now starts for no run, with no bot credentials.
      expect(
        yield* ProjectBotRegistry.botStartRefusal(
          registry,
          threadId,
          {
            messageId: launch.initialMessage!.messageId!,
            serverStarted: true,
            continuesRun: false,
          },
          projectA,
          false,
        ),
      ).toBe(ProjectBotRegistry.BOT_RUN_WINDOW_CLOSED);
      expect(yield* Queue.size(threads.launched)).toBe(0);
      yield* Deferred.succeed(release, undefined);
    }).pipe(Effect.provide(layerWith(heldSettle(settled, release))));
  });

  it.effect("a run never starts on a thread that already existed", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const registry = yield* ProjectBotRegistry.ProjectBotRegistry;
      yield* editor("bea");
      const bot = yield* bots.create(owner, botInput());
      yield* mention({ kind: "member", memberId: "bea" }, post("taken1", bot.botId));

      const ended = yield* once(projectA, (snapshot) => snapshot.runs.length > 0);
      const run = ended.runs[0]!;
      const threadId = ThreadId.make(`bot-run-${run.runId.replace(/^bot-run:/, "")}`);
      expect(run.status).toBe("cancelled");
      expect(run.threadId).toBeNull();
      expect(run.detail).toBe(ProjectBots.BOT_RUN_THREAD_TAKEN);
      expect(ended.events.find((entry) => entry.kind === "run_ended")?.detail).toBe(
        ProjectBots.BOT_RUN_THREAD_TAKEN,
      );
      expect(yield* registry.isBotThread(threadId)).toBe(false);
      expect(Option.isNone(yield* registry.botForThread(threadId))).toBe(true);
      expect(yield* Queue.size(threads.launched)).toBe(0);
    }).pipe(
      Effect.provide(
        layerWith(Repository.layer, new Set(), (threadId) => threadId.startsWith("bot-run-")),
      ),
    ),
  );

  it.effect("a failed launch leaves the run without a thread and the thread unbound", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const registry = yield* ProjectBotRegistry.ProjectBotRegistry;
      const repository = yield* Repository.ProjectBotRepository;
      yield* editor("bea");
      const bot = yield* bots.create(owner, botInput());
      yield* mention({ kind: "member", memberId: "bea" }, post("failing1", bot.botId));

      const ended = yield* once(projectA, (snapshot) => snapshot.runs[0]?.status === "failed");
      const run = ended.runs[0]!;
      const threadId = ThreadId.make(`bot-run-${run.runId.replace(/^bot-run:/, "")}`);
      expect(run.threadId).toBeNull();
      expect((yield* repository.getRun(ProjectBotRunId.make(run.runId)))?.threadId).toBeNull();
      expect(yield* repository.runForThread(threadId)).toBeUndefined();
      expect(yield* registry.isBotThread(threadId)).toBe(false);
      expect(Option.isNone(yield* registry.botForThread(threadId))).toBe(true);
      expect(yield* Queue.size(threads.launched)).toBe(0);
    }).pipe(
      Effect.provide(
        layerWith(
          Repository.layer,
          new Set(),
          () => false,
          () => true,
        ),
      ),
    ),
  );

  it.effect("a run that already settled cannot rewrite the bot's notes", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const bot = yield* bots.create(owner, botInput());
      yield* mention({ kind: "owner" }, post("settled-notes", bot.botId));
      const threadId = (yield* Queue.take(threads.launched)).threadId!;
      yield* Deferred.succeed(endOf(threads, threadId), "completed");
      const ended = yield* once(projectA, (snapshot) => snapshot.runs[0]?.status === "completed");

      const refused = yield* bots.updateNotes(threadId, "remembered").pipe(Effect.flip);
      expect(refused.reason).toBe("not_a_bot");
      expect(ended.bots[0]?.notes).toBe("");
      expect(ended.bots[0]?.notesVersion).toBe(0);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("an archived bot interrupts a settled run's thread while its turn still runs", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const bot = yield* bots.create(owner, botInput());
      yield* mention({ kind: "owner" }, post("x1", bot.botId));
      const threadId = (yield* Queue.take(threads.launched)).threadId!;
      yield* Deferred.succeed(endOf(threads, threadId), "completed");
      yield* once(projectA, (snapshot) => snapshot.runs[0]?.status === "completed");
      // The thread's shell still runs a turn, though the run's row no longer says running.
      threads.activeRuns.add(threadId);

      yield* bots.setStatus(owner, { projectId: projectA, botId: bot.botId, status: "archived" });
      expect(threads.interrupted).toEqual([threadId]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("an archived bot cannot leave the archive onto a live bot's name", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const registry = yield* ProjectBotRegistry.ProjectBotRegistry;
      const repository = yield* Repository.ProjectBotRepository;
      const first = yield* bots.create(owner, botInput());

      yield* bots.setStatus(owner, { projectId: projectA, botId: first.botId, status: "paused" });
      yield* bots.setStatus(owner, { projectId: projectA, botId: first.botId, status: "archived" });
      yield* bots.setStatus(owner, { projectId: projectA, botId: first.botId, status: "paused" });
      yield* bots.setStatus(owner, { projectId: projectA, botId: first.botId, status: "archived" });
      yield* bots.setStatus(owner, { projectId: projectA, botId: first.botId, status: "active" });

      yield* bots.setStatus(owner, { projectId: projectA, botId: first.botId, status: "archived" });
      const second = yield* bots.create(owner, botInput());
      expect(second.name).toBe(first.name);

      const paused = yield* bots
        .setStatus(owner, { projectId: projectA, botId: first.botId, status: "paused" })
        .pipe(Effect.flip);
      expect(paused.reason).toBe("name_taken");
      expect(Option.getOrThrow(yield* registry.bot(first.botId)).status).toBe("archived");
      expect(yield* repository.getBot(first.botId)).toMatchObject({ status: "archived" });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a mention racing an archive queues no run for the restore to start", () =>
    Effect.gen(function* () {
      const committed = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const inserted = { value: false };
      yield* Effect.gen(function* () {
        const bots = yield* ProjectBots.ProjectBots;
        const threads = yield* Threads;
        const bot = yield* bots.create(owner, botInput());
        // The bot's only slot is busy, so a second mention would stay queued.
        yield* mention({ kind: "owner" }, post("race1", bot.botId));
        yield* Queue.take(threads.launched);
        inserted.value = false;

        const archiving = yield* bots
          .setStatus(owner, { projectId: projectA, botId: bot.botId, status: "archived" })
          .pipe(Effect.forkChild);
        yield* Deferred.await(committed);

        const mentioning = yield* bots
          .invoke({
            botId: bot.botId,
            projectId: projectA,
            postId: "board-post:race" as never,
            invokedBy: { id: BOARD_OWNER_PARTICIPANT_ID, name: "Owner" },
            requestedByMemberId: null,
            createdBy: "user",
            hop: 0,
            text: "raced the archive",
          })
          .pipe(Effect.forkChild);

        // The archive's commit holds the write lock, so the mention cannot queue behind its sweep.
        yield* Effect.yieldNow;
        expect(inserted.value).toBe(false);

        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(archiving);
        expect(yield* Fiber.join(mentioning)).toBe("refused");

        // Restoring the bot finds nothing the archive let through.
        yield* bots.setStatus(owner, { projectId: projectA, botId: bot.botId, status: "active" });
        const runs = (yield* bots.snapshot(projectA)).runs;
        expect(runs.some((run) => run.status === "queued")).toBe(false);
        expect(yield* Queue.size(threads.launched)).toBe(0);
      }).pipe(
        Effect.provide(layerWith(blockedPatchesWatchingInserts(committed, release, inserted))),
      );
    }),
  );

  it.effect("a queued mention of a member who lost access never starts", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const grants = yield* ProjectMemberGrants.ProjectMemberGrants;
      yield* editor("bea");
      const bot = yield* bots.create(owner, botInput());
      yield* mention({ kind: "owner" }, post("m1", bot.botId));
      yield* mention({ kind: "member", memberId: "bea" }, post("m2", bot.botId));
      const first = (yield* Queue.take(threads.launched)).threadId!;

      yield* grants.write("bea", undefined);
      yield* Deferred.succeed(endOf(threads, first), "completed");
      const settled = yield* once(projectA, (snapshot) =>
        snapshot.runs.every((run) => run.status !== "running" && run.status !== "queued"),
      );
      expect(settled.runs.map((run) => [run.status, run.invokedByName])).toEqual([
        ["cancelled", "Bea"],
        ["completed", "Owner"],
      ]);
      expect(yield* Queue.size(threads.launched)).toBe(0);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a run's request is answered only by the person it acts for or the owner", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      yield* editor("bea");
      yield* editor("beto");
      const bot = yield* bots.create(owner, botInput());
      yield* mention({ kind: "member", memberId: "bea" }, post("answer-1", bot.botId));
      const threadId = (yield* Queue.take(threads.launched)).threadId!;

      // The run acts for Bea, so both she and the owner may answer it while it runs.
      expect(yield* bots.answerRefusal(threadId, { kind: "owner" })).toEqual(Option.none());
      expect(yield* bots.answerRefusal(threadId, { kind: "member", memberId: "bea" })).toEqual(
        Option.none(),
      );
      expect(yield* bots.answerRefusal(threadId, { kind: "member", memberId: "beto" })).toEqual(
        Option.some(ProjectBotRegistry.BOT_ANSWER_OTHER_MEMBER),
      );

      // A run the owner mentioned acts for nobody, so no member may answer it.
      const ownerBot = yield* bots.create(owner, botInput({ name: "Owner Bot" }));
      yield* mention({ kind: "owner" }, post("answer-2", ownerBot.botId));
      const ownerThreadId = (yield* Queue.take(threads.launched)).threadId!;
      expect(yield* bots.answerRefusal(ownerThreadId, { kind: "owner" })).toEqual(Option.none());
      expect(yield* bots.answerRefusal(ownerThreadId, { kind: "member", memberId: "bea" })).toEqual(
        Option.some(ProjectBotRegistry.BOT_ANSWER_OTHER_MEMBER),
      );

      // Once the run settles nobody answers, not even the person it acted for.
      yield* Deferred.succeed(endOf(threads, threadId), "completed");
      yield* once(projectA, (snapshot) =>
        snapshot.runs.some((run) => run.threadId === threadId && run.status === "completed"),
      );
      expect(yield* bots.answerRefusal(threadId, { kind: "owner" })).toEqual(
        Option.some(ProjectBotRegistry.BOT_ANSWER_RUN_ENDED),
      );
      expect(yield* bots.answerRefusal(threadId, { kind: "member", memberId: "bea" })).toEqual(
        Option.some(ProjectBotRegistry.BOT_ANSWER_RUN_ENDED),
      );

      // A thread no bot's run owns takes any answer.
      expect(
        yield* bots.answerRefusal(ThreadId.make("thread:no-run"), {
          kind: "member",
          memberId: "beto",
        }),
      ).toEqual(Option.none());

      // The unattributable marker never matches an answerer, not even itself.
      const markerThread = ThreadId.make("thread:marker-answer");
      const markerRun = ProjectBotRunId.make("bot-run:marker-answer");
      const repository = yield* Repository.ProjectBotRepository;
      const at = "2026-12-09T00:00:00.000Z";
      yield* repository.insertRun(
        {
          runId: markerRun,
          botId: bot.botId,
          projectId: projectA,
          postId: null,
          invokedBy: BOARD_OWNER_PARTICIPANT_ID,
          invokedByName: "Owner",
          requestedByMemberId: UNATTRIBUTABLE_MEMBER_ID,
          hop: 0,
          prompt: "Unattributable work.",
          createdBy: "user",
          queuedAt: at,
        },
        {
          botId: bot.botId,
          botName: bot.name,
          projectId: projectA,
          kind: "invoked",
          actor: BOARD_OWNER_PARTICIPANT_ID,
          actorName: "Owner",
          runId: markerRun,
          detail: null,
          at,
        },
      );
      yield* repository.transitionRun({
        runId: markerRun,
        from: "queued",
        to: "running",
        threadId: markerThread,
        startedAt: at,
        event: {
          botId: bot.botId,
          botName: bot.name,
          projectId: projectA,
          kind: "run_started",
          actor: BOARD_OWNER_PARTICIPANT_ID,
          actorName: "Owner",
          runId: markerRun,
          detail: null,
          at,
        },
      });
      expect(
        yield* bots.answerRefusal(markerThread, {
          kind: "member",
          memberId: UNATTRIBUTABLE_MEMBER_ID,
        }),
      ).toEqual(Option.some(ProjectBotRegistry.BOT_ANSWER_OTHER_MEMBER));
      expect(yield* bots.answerRefusal(markerThread, { kind: "member", memberId: "bea" })).toEqual(
        Option.some(ProjectBotRegistry.BOT_ANSWER_OTHER_MEMBER),
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("saving a setting keeps the notes the bot wrote while the editor was open", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const bot = yield* bots.create(owner, botInput());
      yield* mention({ kind: "owner" }, post("n1", bot.botId));
      const threadId = (yield* Queue.take(threads.launched)).threadId!;
      yield* bots.updateNotes(threadId, "Bea prefers small diffs.");

      const saved = yield* bots.update(owner, {
        ...botInput({ maxConcurrentRuns: 2 }),
        botId: bot.botId,
      });
      expect([saved.notes, saved.notesVersion]).toEqual(["Bea prefers small diffs.", 1]);
      expect(saved.maxConcurrentRuns).toBe(2);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a notes edit carrying a stale version is refused and keeps the stored notes", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const bot = yield* bots.create(owner, botInput());
      yield* mention({ kind: "owner" }, post("s1", bot.botId));
      const threadId = (yield* Queue.take(threads.launched)).threadId!;
      yield* bots.updateNotes(threadId, "Bea prefers small diffs.");

      const stale = yield* bots
        .update(owner, { ...botInput(), botId: bot.botId, notes: "Mine", notesVersion: 0 })
        .pipe(Effect.flip);
      expect(stale.reason).toBe("notes_conflict");
      const after = yield* bots.snapshot(projectA);
      expect([after.bots[0]!.notes, after.bots[0]!.notesVersion]).toEqual([
        "Bea prefers small diffs.",
        1,
      ]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a notes edit carrying the current version is stored and bumps the version", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const bot = yield* bots.create(owner, botInput());

      const saved = yield* bots.update(owner, {
        ...botInput(),
        botId: bot.botId,
        notes: "Only small diffs.",
        notesVersion: bot.notesVersion,
      });
      expect([saved.notes, saved.notesVersion]).toEqual(["Only small diffs.", 1]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("runs that start from the same notes version keep only the first write", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const bot = yield* bots.create(owner, botInput({ maxConcurrentRuns: 2 }));
      yield* mention({ kind: "owner" }, post("t1", bot.botId));
      yield* mention({ kind: "owner" }, post("t2", bot.botId));
      const first = (yield* Queue.take(threads.launched)).threadId!;
      const second = (yield* Queue.take(threads.launched)).threadId!;

      const written = yield* bots.updateNotes(first, "The board uses lowercase titles.");
      expect([written.notes, written.notesVersion]).toEqual([
        "The board uses lowercase titles.",
        1,
      ]);
      const refused = yield* bots
        .updateNotes(second, "Reviews need a pull-request link.")
        .pipe(Effect.flip);
      expect(refused.reason).toBe("notes_conflict");

      const after = yield* bots.snapshot(projectA);
      expect([after.bots[0]!.notes, after.bots[0]!.notesVersion]).toEqual([
        "The board uses lowercase titles.",
        1,
      ]);
      expect(after.events.filter((entry) => entry.kind === "notes_updated")).toHaveLength(1);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("an owner edit between a run's read and its write refuses the run's write", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const bot = yield* bots.create(owner, botInput());
      yield* mention({ kind: "owner" }, post("o1", bot.botId));
      const threadId = (yield* Queue.take(threads.launched)).threadId!;

      // The owner's edit lands after the run's prompt was written, so the run read only the old notes.
      yield* bots.update(owner, {
        ...botInput(),
        botId: bot.botId,
        notes: "Only small diffs.",
        notesVersion: bot.notesVersion,
      });
      const refused = yield* bots
        .updateNotes(threadId, "Bea prefers small diffs.")
        .pipe(Effect.flip);
      expect(refused.reason).toBe("notes_conflict");

      const after = yield* bots.snapshot(projectA);
      expect([after.bots[0]!.notes, after.bots[0]!.notesVersion]).toEqual(["Only small diffs.", 1]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a run may write twice, advancing the version by two", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const bot = yield* bots.create(owner, botInput());
      yield* mention({ kind: "owner" }, post("w1", bot.botId));
      const threadId = (yield* Queue.take(threads.launched)).threadId!;

      const first = yield* bots.updateNotes(threadId, "Bea prefers small diffs.");
      const second = yield* bots.updateNotes(threadId, "Bea prefers small diffs and markdown.");
      expect([first.notesVersion, second.notesVersion]).toEqual([1, 2]);

      const after = yield* bots.snapshot(projectA);
      expect([after.bots[0]!.notes, after.bots[0]!.notesVersion]).toEqual([
        "Bea prefers small diffs and markdown.",
        2,
      ]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("an owner edit after a run's write refuses that run's next write", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const bot = yield* bots.create(owner, botInput());
      yield* mention({ kind: "owner" }, post("e1", bot.botId));
      const threadId = (yield* Queue.take(threads.launched)).threadId!;

      yield* bots.updateNotes(threadId, "Bea prefers small diffs.");
      yield* bots.update(owner, {
        ...botInput(),
        botId: bot.botId,
        notes: "Only small diffs.",
        notesVersion: 1,
      });
      const refused = yield* bots
        .updateNotes(threadId, "Bea prefers small diffs and markdown.")
        .pipe(Effect.flip);
      expect(refused.reason).toBe("notes_conflict");

      const after = yield* bots.snapshot(projectA);
      expect([after.bots[0]!.notes, after.bots[0]!.notesVersion]).toEqual(["Only small diffs.", 2]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a create cancelled after it commits keeps the bot everywhere", () =>
    Effect.gen(function* () {
      const committed = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const bots = yield* ProjectBots.ProjectBots;
        const registry = yield* ProjectBotRegistry.ProjectBotRegistry;
        const repository = yield* Repository.ProjectBotRepository;

        // Cancelled once the real transaction has committed, so only the cache update is left.
        const fiber = yield* bots.create(owner, botInput()).pipe(Effect.forkChild);
        yield* Deferred.await(committed);
        yield* Fiber.interrupt(fiber);
        yield* Deferred.succeed(release, undefined);

        const rows = yield* repository.listBots();
        expect(rows).toHaveLength(1);
        const botId = rows[0]!.botId;
        expect(Option.getOrThrow(yield* registry.bot(botId)).name).toBe("Review Bot");

        const after = yield* bots.snapshot(projectA);
        expect(after.bots.map((entry) => entry.botId)).toEqual([botId]);
        expect(after.events.map((entry) => entry.kind)).toEqual(["created"]);

        // The committed bot now holds its name, exactly as a completed create would.
        const retried = yield* bots.create(owner, botInput()).pipe(Effect.flip);
        expect(retried.reason).toBe("name_taken");
        expect(yield* repository.listBots()).toHaveLength(1);
      }).pipe(Effect.provide(layerWith(blockedInserts(committed, release))));
    }),
  );

  it.effect("a create cancelled before it commits leaves no bot and can be retried", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const bots = yield* ProjectBots.ProjectBots;
        const registry = yield* ProjectBotRegistry.ProjectBotRegistry;
        const repository = yield* Repository.ProjectBotRepository;

        // Cancelled while the insert is still pending, so nothing reached the database.
        const fiber = yield* bots.create(owner, botInput()).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(fiber);
        yield* Deferred.succeed(release, undefined);

        expect(yield* repository.listBots()).toHaveLength(0);
        expect(yield* registry.projectBots(projectA)).toHaveLength(0);
        expect((yield* bots.snapshot(projectA)).events).toHaveLength(0);

        const created = yield* bots.create(owner, botInput());
        const after = yield* bots.snapshot(projectA);
        expect(after.bots.map((entry) => entry.botId)).toEqual([created.botId]);
        expect(after.events.map((entry) => entry.kind)).toEqual(["created"]);
        expect(yield* repository.listBots()).toHaveLength(1);
      }).pipe(Effect.provide(layerWith(stalledInserts(started, release))));
    }),
  );

  it.effect("a write cancelled after it commits leaves memory on the row's notes", () =>
    Effect.gen(function* () {
      const committed = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const bots = yield* ProjectBots.ProjectBots;
        const threads = yield* Threads;
        const registry = yield* ProjectBotRegistry.ProjectBotRegistry;
        const repository = yield* Repository.ProjectBotRepository;
        const bot = yield* bots.create(owner, botInput());
        yield* mention({ kind: "owner" }, post("c1", bot.botId));
        const threadId = (yield* Queue.take(threads.launched)).threadId!;

        // Cancelled once the real transaction has committed, so only the cache update is left.
        const fiber = yield* bots
          .updateNotes(threadId, "Bea prefers small diffs.")
          .pipe(Effect.forkChild);
        yield* Deferred.await(committed);
        yield* Fiber.interrupt(fiber);
        yield* Deferred.succeed(release, undefined);

        const row = yield* repository.getBot(bot.botId);
        expect(row).toMatchObject({ notes: "Bea prefers small diffs.", notesVersion: 1 });
        const remembered = Option.getOrThrow(yield* registry.bot(bot.botId));
        expect([remembered.notes, remembered.notesVersion]).toEqual([
          row!.notes,
          row!.notesVersion,
        ]);

        const saved = yield* bots.update(owner, {
          ...botInput({ maxConcurrentRuns: 2 }),
          botId: bot.botId,
        });
        expect([saved.notes, saved.notesVersion]).toEqual(["Bea prefers small diffs.", 1]);
        expect(yield* repository.getBot(bot.botId)).toMatchObject({
          notes: "Bea prefers small diffs.",
          notesVersion: 1,
        });
      }).pipe(Effect.provide(layerWith(blockedPatches(committed, release))));
    }),
  );

  it.effect("an owner notes save cancelled after it commits keeps the new notes everywhere", () =>
    Effect.gen(function* () {
      const committed = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const bots = yield* ProjectBots.ProjectBots;
        const threads = yield* Threads;
        const registry = yield* ProjectBotRegistry.ProjectBotRegistry;
        const repository = yield* Repository.ProjectBotRepository;
        const bot = yield* bots.create(owner, botInput({ maxConcurrentRuns: 2 }));
        yield* mention({ kind: "owner" }, post("oc1", bot.botId));
        yield* Queue.take(threads.launched);

        const fiber = yield* bots
          .update(owner, {
            ...botInput({ maxConcurrentRuns: 2 }),
            botId: bot.botId,
            notes: "Owner notes.",
            notesVersion: bot.notesVersion,
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(committed);
        yield* Fiber.interrupt(fiber);
        yield* Deferred.succeed(release, undefined);

        const row = yield* repository.getBot(bot.botId);
        expect(row).toMatchObject({ notes: "Owner notes.", notesVersion: 1 });
        const remembered = Option.getOrThrow(yield* registry.bot(bot.botId));
        expect([remembered.notes, remembered.notesVersion]).toEqual([
          row!.notes,
          row!.notesVersion,
        ]);
        expect((yield* bots.snapshot(projectA)).bots[0]).toMatchObject({
          notes: "Owner notes.",
          notesVersion: 1,
        });

        yield* mention({ kind: "owner" }, post("oc2", bot.botId));
        const launch = yield* Queue.take(threads.launched);
        expect(launch.initialMessage?.text).toContain("Owner notes.");

        const saved = yield* bots.update(owner, {
          ...botInput({ maxConcurrentRuns: 2 }),
          botId: bot.botId,
        });
        expect([saved.notes, saved.notesVersion]).toEqual(["Owner notes.", 1]);
        expect(yield* repository.getBot(bot.botId)).toMatchObject({
          notes: "Owner notes.",
          notesVersion: 1,
        });
      }).pipe(Effect.provide(layerWith(blockedPatches(committed, release))));
    }),
  );

  it.effect("a pause cancelled after it commits keeps the bot paused through a settings save", () =>
    Effect.gen(function* () {
      const committed = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const bots = yield* ProjectBots.ProjectBots;
        const registry = yield* ProjectBotRegistry.ProjectBotRegistry;
        const repository = yield* Repository.ProjectBotRepository;
        const bot = yield* bots.create(owner, botInput());

        const fiber = yield* bots
          .setStatus(owner, { projectId: projectA, botId: bot.botId, status: "paused" })
          .pipe(Effect.forkChild);
        yield* Deferred.await(committed);
        yield* Fiber.interrupt(fiber);
        yield* Deferred.succeed(release, undefined);

        expect(Option.getOrThrow(yield* registry.bot(bot.botId)).status).toBe("paused");
        expect((yield* repository.getBot(bot.botId))?.status).toBe("paused");

        const saved = yield* bots.update(owner, {
          ...botInput({ maxConcurrentRuns: 2 }),
          botId: bot.botId,
        });
        expect(saved.status).toBe("paused");
        expect(yield* repository.getBot(bot.botId)).toMatchObject({ status: "paused" });
        const kinds = (yield* bots.snapshot(projectA)).events.map((entry) => entry.kind);
        expect(kinds.filter((kind) => kind === "paused")).toHaveLength(1);
        expect(kinds.filter((kind) => kind === "resumed")).toHaveLength(0);
      }).pipe(Effect.provide(layerWith(blockedPatches(committed, release))));
    }),
  );

  it.effect("a settings save never writes back a status only the cache remembers", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const repository = yield* Repository.ProjectBotRepository;
      const bot = yield* bots.create(owner, botInput());
      const at = "2026-01-01T00:00:00.000Z";
      // The row moves on behind the registry's back, so only the cache is stale.
      yield* repository.writeBotPatch({
        botId: bot.botId,
        status: "archived",
        updatedAt: at,
        event: {
          botId: bot.botId,
          botName: bot.name,
          projectId: projectA,
          kind: "archived",
          actor: "owner" as never,
          actorName: "Owner",
          runId: null,
          detail: null,
          at,
        },
      });

      const saved = yield* bots.update(owner, {
        ...botInput({ instructions: "Small diffs only." }),
        botId: bot.botId,
      });
      expect(saved.status).toBe("archived");
      expect((yield* repository.getBot(bot.botId))?.status).toBe("archived");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a settings-only save writes neither the bot's status nor its notes", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const repository = yield* Repository.ProjectBotRepository;
      const bot = yield* bots.create(owner, botInput());
      yield* bots.setStatus(owner, { projectId: projectA, botId: bot.botId, status: "paused" });
      yield* bots.update(owner, {
        ...botInput(),
        botId: bot.botId,
        notes: "Keep these notes.",
        notesVersion: 0,
      });

      const saved = yield* bots.update(owner, {
        ...botInput({ instructions: "Review only tiny diffs." }),
        botId: bot.botId,
      });
      expect(saved.status).toBe("paused");
      expect([saved.notes, saved.notesVersion]).toEqual(["Keep these notes.", 1]);
      expect(yield* repository.getBot(bot.botId)).toMatchObject({
        status: "paused",
        notes: "Keep these notes.",
        notesVersion: 1,
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a settings save after an out-of-band notes write keeps the newer notes", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const registry = yield* ProjectBotRegistry.ProjectBotRegistry;
      const repository = yield* Repository.ProjectBotRepository;
      const bot = yield* bots.create(owner, botInput());
      yield* mention({ kind: "owner" }, post("n2", bot.botId));
      const threadId = (yield* Queue.take(threads.launched)).threadId!;
      const run = yield* repository.runForThread(threadId);
      if (run === undefined) return yield* Effect.die("the mention queued no run");
      const at = "2026-12-09T00:00:01.000Z";
      // The row moves on without the live cache seeing it: the notes a cache write must not undo.
      yield* repository.writeRunNotes({
        botId: bot.botId,
        runId: run.runId,
        expectedNotesVersion: run.notesVersion,
        notes: "Bea prefers small diffs.",
        at,
        event: {
          botId: bot.botId,
          botName: bot.name,
          projectId: projectA,
          kind: "notes_updated",
          actor: boardBotParticipantId(bot.botId),
          actorName: bot.name,
          runId: run.runId,
          detail: null,
          at,
        },
      });
      expect(Option.getOrThrow(yield* registry.bot(bot.botId)).notes).toBe("");

      const saved = yield* bots.update(owner, {
        ...botInput({ maxConcurrentRuns: 2 }),
        botId: bot.botId,
      });
      expect([saved.notes, saved.notesVersion]).toEqual(["Bea prefers small diffs.", 1]);
      expect(yield* repository.getBot(bot.botId)).toMatchObject({
        notes: "Bea prefers small diffs.",
        notesVersion: 1,
      });
      expect(Option.getOrThrow(yield* registry.bot(bot.botId))).toMatchObject({
        notes: "Bea prefers small diffs.",
        notesVersion: 1,
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a stale run's refused write changes no row, version, memory or event", () =>
    Effect.gen(function* () {
      const bots = yield* ProjectBots.ProjectBots;
      const threads = yield* Threads;
      const registry = yield* ProjectBotRegistry.ProjectBotRegistry;
      const repository = yield* Repository.ProjectBotRepository;
      const bot = yield* bots.create(owner, botInput({ maxConcurrentRuns: 2 }));
      yield* mention({ kind: "owner" }, post("x1", bot.botId));
      yield* mention({ kind: "owner" }, post("x2", bot.botId));
      const first = (yield* Queue.take(threads.launched)).threadId!;
      const second = (yield* Queue.take(threads.launched)).threadId!;
      yield* bots.updateNotes(first, "The board uses lowercase titles.");
      const events = (yield* bots.snapshot(projectA)).events.filter(
        (entry) => entry.kind === "notes_updated",
      ).length;

      const refused = yield* bots
        .updateNotes(second, "Reviews need a pull-request link.")
        .pipe(Effect.flip);
      expect(refused.reason).toBe("notes_conflict");

      const row = yield* repository.getBot(bot.botId);
      expect(row).toMatchObject({ notes: "The board uses lowercase titles.", notesVersion: 1 });
      const remembered = Option.getOrThrow(yield* registry.bot(bot.botId));
      expect([remembered.notes, remembered.notesVersion]).toEqual([row!.notes, row!.notesVersion]);
      const after = yield* bots.snapshot(projectA);
      expect(after.events.filter((entry) => entry.kind === "notes_updated")).toHaveLength(events);
    }).pipe(Effect.provide(layer)),
  );
});
