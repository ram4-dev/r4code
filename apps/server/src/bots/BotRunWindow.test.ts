import { expect, it } from "@effect/vitest";
import {
  BOARD_OWNER_PARTICIPANT_ID,
  MessageId,
  type ProjectBot,
  type ProjectBotCreateInput,
  type ProjectBotEventKind,
  ProjectBotId,
  ProjectBotRunId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as Repository from "../persistence/ProjectBots.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectBotRegistry from "./ProjectBotRegistry.ts";

const projectA = ProjectId.make("project:a");
const projectB = ProjectId.make("project:b");
const at = "2026-12-09T00:00:00.000Z";

const botInput = (overrides: Partial<ProjectBotCreateInput> = {}): ProjectBotCreateInput => ({
  projectId: projectA,
  name: "Review Bot",
  instructions: "Review diffs and answer on the board.",
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-haiku" },
  runtimeMode: "approval-required",
  interactionMode: "default",
  toolOverrides: {},
  credentialRefs: [],
  maxConcurrentRuns: 1,
  ...overrides,
});

const botFixture = (
  botId: string,
  overrides: { readonly status?: ProjectBot["status"] } = {},
): ProjectBot => ({
  ...botInput(),
  botId: ProjectBotId.make(botId),
  notes: "",
  notesVersion: 0,
  status: overrides.status ?? "active",
  createdAt: DateTime.makeUnsafe(at),
  updatedAt: DateTime.makeUnsafe(at),
});

const eventFor = (
  bot: ProjectBot,
  kind: ProjectBotEventKind,
  runId: ProjectBotRunId | null = null,
): Repository.NewProjectBotEvent => ({
  botId: bot.botId,
  botName: bot.name,
  projectId: bot.projectId,
  kind,
  actor: BOARD_OWNER_PARTICIPANT_ID,
  actorName: "Owner",
  runId,
  detail: null,
  at,
});

const insertBot = (repository: Repository.ProjectBotRepository["Service"], bot: ProjectBot) =>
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
    eventFor(bot, "created"),
  );

const insertRun = (
  repository: Repository.ProjectBotRepository["Service"],
  bot: ProjectBot,
  runId: ProjectBotRunId,
  options: {
    readonly threadId?: ThreadId;
    readonly requestedByMemberId?: string;
    readonly status?: "running" | "completed";
  } = {},
) =>
  Effect.gen(function* () {
    const run = {
      runId,
      botId: bot.botId,
      projectId: bot.projectId,
      postId: null,
      invokedBy: BOARD_OWNER_PARTICIPANT_ID,
      invokedByName: "Owner",
      requestedByMemberId: options.requestedByMemberId ?? null,
      hop: 0,
      prompt: "Review the diff.",
      createdBy: "user" as const,
      queuedAt: at,
    };
    yield* repository.insertRun(run, eventFor(bot, "invoked", runId));
    if (options.status === "completed") {
      yield* repository.transitionRun({
        runId,
        from: "queued",
        to: "completed",
        endedAt: at,
        event: eventFor(bot, "run_ended", runId),
      });
      return;
    }
    yield* repository.transitionRun({
      runId,
      from: "queued",
      to: "running",
      threadId: options.threadId ?? ThreadId.make(`thread:${runId}`),
      notesVersion: bot.notesVersion,
      startedAt: at,
      event: eventFor(bot, "run_started", runId),
    });
  });

const addServerTurn = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  input: {
    readonly id: string;
    readonly ordinal: number;
    readonly messageId: MessageId;
    readonly serverStarted?: boolean;
  },
) =>
  sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
    run_id: input.id,
    thread_id: threadId,
    ordinal: input.ordinal,
    provider: "codex",
    status: "completed",
    requested_at: at,
    payload_json: JSON.stringify({
      id: input.id,
      threadId,
      userMessageId: input.messageId,
      serverStarted: input.serverStarted ?? true,
    }),
  })}`;

const layerRepository = Repository.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

it.effect("a restart rebuilds the window from the still-running run and server-started turns", () =>
  Effect.gen(function* () {
    const repository = yield* Repository.ProjectBotRepository;
    const sql = yield* SqlClient.SqlClient;
    const bot = botFixture("bot-running");
    yield* insertBot(repository, bot);
    const threadId = ThreadId.make("thread:seeded-run");
    const runId = ProjectBotRunId.make("bot-run:seeded");
    yield* insertRun(repository, bot, runId, { threadId, requestedByMemberId: "member:bea" });
    const runMessageId = ProjectBotRegistry.runTurnMessageId({ runId, postId: null }, threadId);
    const continuationId = MessageId.make("bot-continuation:seeded");
    const answerId = MessageId.make("bot-answer:seeded");
    const clientTurnId = MessageId.make("message:seeded-client");
    yield* addServerTurn(sql, threadId, {
      id: "run:seeded-start",
      ordinal: 1,
      messageId: runMessageId,
    });
    yield* addServerTurn(sql, threadId, {
      id: "run:seeded-continuation",
      ordinal: 2,
      messageId: continuationId,
    });
    yield* addServerTurn(sql, threadId, {
      id: "run:seeded-answer",
      ordinal: 3,
      messageId: answerId,
    });
    yield* addServerTurn(sql, threadId, {
      id: "run:seeded-client",
      ordinal: 4,
      messageId: clientTurnId,
      serverStarted: false,
    });

    const service = yield* ProjectBotRegistry.make;
    const registry = Option.some(service);
    expect(ProjectBotRegistry.runTurnMessageId({ runId, postId: null }, threadId)).toBe(
      runMessageId,
    );
    expect(yield* service.openRunTurn(threadId)).toEqual(Option.some(runMessageId));
    expect(yield* service.openRunAnswerer(threadId)).toEqual(
      Option.some({ requestedByMemberId: "member:bea" }),
    );
    for (const [messageId, continuesRun] of [
      [runMessageId, false],
      [continuationId, false],
      [answerId, false],
      [MessageId.make("bot-continuation:unseen"), true],
    ] as const) {
      expect(yield* service.admitsRunTurn(threadId, messageId)).toBe(
        messageId !== "bot-continuation:unseen",
      );
      expect(
        yield* ProjectBotRegistry.botStartRefusal(
          registry,
          threadId,
          { messageId, serverStarted: true, continuesRun },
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
    expect(
      yield* ProjectBotRegistry.botStartRefusal(
        registry,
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
    expect(
      yield* ProjectBotRegistry.botStartRefusal(
        registry,
        threadId,
        { messageId: runMessageId, serverStarted: true, continuesRun: false },
        projectB,
        false,
      ),
    ).toContain("only runs in its own project");
  }).pipe(Effect.provide(layerRepository)),
);

it.effect("a settled run closes the window and admits no further turn", () =>
  Effect.gen(function* () {
    const repository = yield* Repository.ProjectBotRepository;
    const sql = yield* SqlClient.SqlClient;
    const bot = botFixture("bot-settled");
    yield* insertBot(repository, bot);
    const threadId = ThreadId.make("thread:settled-run");
    const runId = ProjectBotRunId.make("bot-run:settled");
    yield* insertRun(repository, bot, runId, { threadId, requestedByMemberId: "member:bea" });
    const runMessageId = ProjectBotRegistry.runTurnMessageId({ runId, postId: null }, threadId);
    yield* addServerTurn(sql, threadId, {
      id: "run:settled-start",
      ordinal: 1,
      messageId: runMessageId,
    });
    yield* repository.transitionRun({
      runId,
      from: "running",
      to: "completed",
      endedAt: at,
      event: eventFor(bot, "run_ended", runId),
    });

    const service = yield* ProjectBotRegistry.make;
    const registry = Option.some(service);
    expect(yield* service.openRunTurn(threadId)).toEqual(Option.none());
    expect(yield* service.openRunAnswerer(threadId)).toEqual(Option.none());
    expect(yield* service.admitsRunTurn(threadId, runMessageId)).toBe(false);
    for (const continuesRun of [false, true]) {
      expect(
        yield* ProjectBotRegistry.botStartRefusal(
          registry,
          threadId,
          { messageId: runMessageId, serverStarted: true, continuesRun },
          projectA,
          false,
        ),
      ).toBe(ProjectBotRegistry.BOT_RUN_WINDOW_CLOSED);
    }

    // In memory: beginRun admits its own turn, admitServerTurn adds continuations, endRun closes.
    const fresh = yield* ProjectBotRegistry.make;
    const liveThread = ThreadId.make("thread:live-window");
    yield* fresh.bindThread(liveThread, bot.botId);
    yield* fresh.beginRun(liveThread, MessageId.make("turn:first"), "member:bea");
    yield* fresh.admitServerTurn(liveThread, MessageId.make("turn:continuation"));
    expect(yield* fresh.admitsRunTurn(liveThread, MessageId.make("turn:first"))).toBe(true);
    expect(yield* fresh.admitsRunTurn(liveThread, MessageId.make("turn:continuation"))).toBe(true);
    expect(yield* fresh.openRunAnswerer(liveThread)).toEqual(
      Option.some({ requestedByMemberId: "member:bea" }),
    );
    yield* fresh.endRun(liveThread);
    expect(yield* fresh.openRunTurn(liveThread)).toEqual(Option.none());
    expect(yield* fresh.admitsRunTurn(liveThread, MessageId.make("turn:first"))).toBe(false);
    expect(
      yield* ProjectBotRegistry.botStartRefusal(
        Option.some(fresh),
        liveThread,
        {
          messageId: MessageId.make("turn:continuation"),
          serverStarted: true,
          continuesRun: false,
        },
        projectA,
        false,
      ),
    ).toBe(ProjectBotRegistry.BOT_RUN_WINDOW_CLOSED);
  }).pipe(Effect.provide(layerRepository)),
);

it.effect("paused, archived, and removed bots refuse turns", () =>
  Effect.gen(function* () {
    const repository = yield* Repository.ProjectBotRepository;
    const paused = botFixture("bot-paused", { status: "paused" });
    const archived = botFixture("bot-archived", { status: "archived" });
    yield* insertBot(repository, paused);
    yield* insertBot(repository, archived);
    const threadId = ThreadId.make("thread:paused");
    const archivedThreadId = ThreadId.make("thread:archived");
    yield* insertRun(repository, paused, ProjectBotRunId.make("bot-run:paused"), { threadId });
    yield* insertRun(repository, archived, ProjectBotRunId.make("bot-run:archived"), {
      threadId: archivedThreadId,
    });

    const service = yield* ProjectBotRegistry.make;
    const registry = Option.some(service);
    const runMessageId = ProjectBotRegistry.runTurnMessageId(
      { runId: ProjectBotRunId.make("bot-run:paused"), postId: null },
      threadId,
    );
    expect(
      yield* ProjectBotRegistry.botStartRefusal(
        registry,
        threadId,
        { messageId: runMessageId, serverStarted: true, continuesRun: false },
        projectA,
        false,
      ),
    ).toContain("is paused");
    expect(
      yield* ProjectBotRegistry.botStartRefusal(
        registry,
        threadId,
        { messageId: runMessageId, serverStarted: true, continuesRun: false },
        projectA,
        true,
      ),
    ).toBeUndefined();
    expect(
      yield* ProjectBotRegistry.botStartRefusal(
        registry,
        archivedThreadId,
        {
          messageId: ProjectBotRegistry.runTurnMessageId(
            { runId: ProjectBotRunId.make("bot-run:archived"), postId: null },
            archivedThreadId,
          ),
          serverStarted: true,
          continuesRun: false,
        },
        projectA,
        true,
      ),
    ).toContain("is archived");
    const forgotten = ThreadId.make("thread:forgotten");
    yield* service.bindThread(forgotten, botFixture("bot-gone").botId);
    expect(
      yield* ProjectBotRegistry.botStartRefusal(
        registry,
        forgotten,
        { messageId: MessageId.make("turn:anything"), serverStarted: true, continuesRun: false },
        projectA,
        false,
      ),
    ).toBe("This thread's bot no longer exists.");
  }).pipe(Effect.provide(layerRepository)),
);
