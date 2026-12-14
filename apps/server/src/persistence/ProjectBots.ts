import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type {
  BoardParticipantId,
  BoardPostId,
  OrchestrationV2Actor,
  ProjectBotEventKind,
  ProjectBotId,
  ProjectBotRunId,
  ProjectBotRunStatus,
  ProjectBotStatus,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";

import { PersistenceSqlError } from "./Errors.ts";

/** The notes moved on since the run read them; the write changed nothing. */
export class ProjectBotNotesConflict extends Schema.TaggedError<ProjectBotNotesConflict>()(
  "ProjectBotNotesConflict",
  {},
) {}

export interface ProjectBotRecord {
  readonly botId: ProjectBotId;
  readonly projectId: ProjectId;
  readonly name: string;
  /** The encoded settings: harness, runtime, tools, credential names and concurrency. */
  readonly settingsJson: string;
  readonly notes: string;
  readonly notesVersion: number;
  readonly status: ProjectBotStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProjectBotRunRecord {
  readonly sequence: number;
  readonly runId: ProjectBotRunId;
  readonly botId: ProjectBotId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId | null;
  readonly postId: BoardPostId | null;
  readonly invokedBy: BoardParticipantId;
  readonly invokedByName: string;
  /** The member the run acts for; its thread starts only while they may run the project. */
  readonly requestedByMemberId: string | null;
  readonly hop: number;
  readonly prompt: string;
  /** The notes version the run's prompt carried; its own writes move it on. */
  readonly notesVersion: number;
  readonly createdBy: OrchestrationV2Actor;
  readonly status: ProjectBotRunStatus;
  readonly detail: string | null;
  readonly queuedAt: string;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
}

export type NewProjectBotRun = Omit<
  ProjectBotRunRecord,
  "sequence" | "threadId" | "status" | "detail" | "notesVersion" | "startedAt" | "endedAt"
>;

export interface ProjectBotEventRecord {
  readonly sequence: number;
  readonly botId: ProjectBotId;
  readonly botName: string;
  readonly projectId: ProjectId;
  readonly kind: ProjectBotEventKind;
  readonly actor: BoardParticipantId;
  readonly actorName: string;
  readonly runId: ProjectBotRunId | null;
  readonly detail: string | null;
  readonly at: string;
}

export type NewProjectBotEvent = Omit<ProjectBotEventRecord, "sequence">;

/** The bot columns a write changes, with the event to append; a field left out keeps the row's value. */
export interface ProjectBotPatch {
  readonly botId: ProjectBotId;
  readonly name?: string;
  readonly settingsJson?: string;
  readonly status?: ProjectBotStatus;
  readonly notes?: string;
  readonly expectedNotesVersion?: number;
  /** The run whose bound notes version moves with the write. */
  readonly runId?: ProjectBotRunId;
  readonly updatedAt: string;
  readonly event: NewProjectBotEvent;
}

/** Bots, the runs their mentions queue, and what happened to each bot. */
export class ProjectBotRepository extends Context.Service<
  ProjectBotRepository,
  {
    readonly listBots: () => Effect.Effect<ReadonlyArray<ProjectBotRecord>, PersistenceSqlError>;
    /** Creates the bot and its event together; an existing row is never rewritten. */
    readonly upsertBot: (
      bot: ProjectBotRecord,
      event: NewProjectBotEvent,
    ) => Effect.Effect<void, PersistenceSqlError>;
    readonly getBot: (
      botId: ProjectBotId,
    ) => Effect.Effect<ProjectBotRecord | undefined, PersistenceSqlError>;
    /**
     * Writes the bot columns the patch names with its event, and returns the row as stored. The
     * notes land only while the row still carries `expectedNotesVersion`; the run named by `runId`,
     * if any, moves on to the version they produced.
     */
    readonly writeBotPatch: (
      patch: ProjectBotPatch,
    ) => Effect.Effect<ProjectBotRecord, ProjectBotNotesConflict | PersistenceSqlError>;
    /**
     * Queues a run and its `invoked` event together. A post that already queued a run of this bot
     * returns that run with `created: false`.
     */
    readonly insertRun: (
      run: NewProjectBotRun,
      event: NewProjectBotEvent,
    ) => Effect.Effect<
      { readonly run: ProjectBotRunRecord; readonly created: boolean },
      PersistenceSqlError
    >;
    readonly getRun: (
      runId: ProjectBotRunId,
    ) => Effect.Effect<ProjectBotRunRecord | undefined, PersistenceSqlError>;
    /** The run that started this thread. */
    readonly runForThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ProjectBotRunRecord | undefined, PersistenceSqlError>;
    /** Oldest first. */
    readonly runsWithStatus: (
      status: ProjectBotRunStatus,
      botId?: ProjectBotId,
    ) => Effect.Effect<ReadonlyArray<ProjectBotRunRecord>, PersistenceSqlError>;
    /** Every thread a bot's run started, with its bot. */
    readonly runThreads: () => Effect.Effect<
      ReadonlyArray<{ readonly threadId: ThreadId; readonly botId: ProjectBotId }>,
      PersistenceSqlError
    >;
    /** The runs still running, whose turn window is still open. */
    readonly openRunThreads: () => Effect.Effect<
      ReadonlyArray<{
        readonly threadId: ThreadId;
        readonly runId: ProjectBotRunId;
        readonly postId: BoardPostId | null;
        readonly requestedByMemberId: string | null;
      }>,
      PersistenceSqlError
    >;
    /**
     * Moves a run on only from the status it is expected in, with its event, and reports whether
     * it moved; a run another path already settled stays as it is.
     */
    readonly transitionRun: (input: {
      readonly runId: ProjectBotRunId;
      readonly from: ProjectBotRunStatus;
      readonly to: ProjectBotRunStatus;
      readonly threadId?: ThreadId;
      readonly detail?: string | null;
      readonly notesVersion?: number;
      readonly startedAt?: string;
      readonly endedAt?: string;
      /** The move lands only while the run's bot is still active. */
      readonly requireActiveBot?: boolean;
      readonly event: NewProjectBotEvent;
    }) => Effect.Effect<boolean, PersistenceSqlError>;
    /** Pins a running run's notes to the version its next write was given. */
    readonly setRunNotesVersion: (
      runId: ProjectBotRunId,
      notesVersion: number,
    ) => Effect.Effect<void, PersistenceSqlError>;
    /** Forgets the thread a run would have used, once its launch failed. */
    readonly clearRunThread: (runId: ProjectBotRunId) => Effect.Effect<void, PersistenceSqlError>;
    /**
     * Replaces the notes a run read: the write lands only while they still carry the run's
     * version, and the run moves on to the version it produced.
     */
    readonly writeRunNotes: (input: {
      readonly botId: ProjectBotId;
      readonly runId: ProjectBotRunId;
      readonly expectedNotesVersion: number;
      readonly notes: string;
      readonly at: string;
      readonly event: NewProjectBotEvent;
    }) => Effect.Effect<ProjectBotRecord, ProjectBotNotesConflict | PersistenceSqlError>;
    readonly appendEvent: (event: NewProjectBotEvent) => Effect.Effect<void, PersistenceSqlError>;
    /** Newest first. */
    readonly recentRuns: (
      projectId: ProjectId,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<ProjectBotRunRecord>, PersistenceSqlError>;
    /** Newest first. */
    readonly recentEvents: (
      projectId: ProjectId,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<ProjectBotEventRecord>, PersistenceSqlError>;
  }
>()("t3/persistence/ProjectBots/ProjectBotRepository") {}

interface BotRow {
  readonly bot_id: string;
  readonly project_id: string;
  readonly name: string;
  readonly settings_json: string;
  readonly notes: string;
  readonly notes_version: number;
  readonly status: ProjectBotStatus;
  readonly created_at: string;
  readonly updated_at: string;
}

interface RunRow {
  readonly sequence: number;
  readonly run_id: string;
  readonly bot_id: string;
  readonly project_id: string;
  readonly thread_id: string | null;
  readonly post_id: string | null;
  readonly invoked_by: string;
  readonly invoked_by_name: string;
  readonly requested_by_member_id: string | null;
  readonly hop: number;
  readonly prompt: string;
  readonly notes_version: number;
  readonly created_by: OrchestrationV2Actor;
  readonly status: ProjectBotRunStatus;
  readonly detail: string | null;
  readonly queued_at: string;
  readonly started_at: string | null;
  readonly ended_at: string | null;
}

interface EventRow {
  readonly sequence: number;
  readonly bot_id: string;
  readonly bot_name: string;
  readonly project_id: string;
  readonly kind: ProjectBotEventKind;
  readonly actor: string;
  readonly actor_name: string;
  readonly run_id: string | null;
  readonly detail: string | null;
  readonly at: string;
}

const toBot = (row: BotRow): ProjectBotRecord => ({
  botId: row.bot_id as ProjectBotId,
  projectId: row.project_id as ProjectId,
  name: row.name,
  settingsJson: row.settings_json,
  notes: row.notes,
  notesVersion: Number(row.notes_version),
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toRun = (row: RunRow): ProjectBotRunRecord => ({
  sequence: Number(row.sequence),
  runId: row.run_id as ProjectBotRunId,
  botId: row.bot_id as ProjectBotId,
  projectId: row.project_id as ProjectId,
  threadId: row.thread_id as ThreadId | null,
  postId: row.post_id as BoardPostId | null,
  invokedBy: row.invoked_by as BoardParticipantId,
  invokedByName: row.invoked_by_name,
  requestedByMemberId: row.requested_by_member_id,
  hop: Number(row.hop),
  prompt: row.prompt,
  notesVersion: Number(row.notes_version),
  createdBy: row.created_by,
  status: row.status,
  detail: row.detail,
  queuedAt: row.queued_at,
  startedAt: row.started_at,
  endedAt: row.ended_at,
});

const toEvent = (row: EventRow): ProjectBotEventRecord => ({
  sequence: Number(row.sequence),
  botId: row.bot_id as ProjectBotId,
  botName: row.bot_name,
  projectId: row.project_id as ProjectId,
  kind: row.kind,
  actor: row.actor as BoardParticipantId,
  actorName: row.actor_name,
  runId: row.run_id as ProjectBotRunId | null,
  detail: row.detail,
  at: row.at,
});

/** @public */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const failed = (operation: string) => (cause: unknown) =>
    new PersistenceSqlError({ operation: `ProjectBots.${operation}`, cause });

  const insertEvent = (event: NewProjectBotEvent) => sql`
    INSERT INTO project_bot_events (
      bot_id, bot_name, project_id, kind, actor, actor_name, run_id, detail, at
    ) VALUES (
      ${event.botId}, ${event.botName}, ${event.projectId}, ${event.kind}, ${event.actor},
      ${event.actorName}, ${event.runId}, ${event.detail}, ${event.at}
    )
  `;

  const listBots: ProjectBotRepository["Service"]["listBots"] = () =>
    sql<BotRow>`SELECT * FROM project_bots ORDER BY created_at, bot_id`.pipe(
      Effect.map((rows) => rows.map(toBot)),
      Effect.mapError(failed("listBots")),
    );

  const upsertBot: ProjectBotRepository["Service"]["upsertBot"] = (bot, event) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO project_bots (
              bot_id, project_id, name, settings_json, notes, notes_version, status, created_at,
              updated_at
            ) VALUES (
              ${bot.botId}, ${bot.projectId}, ${bot.name}, ${bot.settingsJson}, ${bot.notes},
              ${bot.notesVersion}, ${bot.status}, ${bot.createdAt}, ${bot.updatedAt}
            )
          `;
          yield* insertEvent(event);
        }),
      )
      .pipe(Effect.mapError(failed("upsertBot")));

  const getBot: ProjectBotRepository["Service"]["getBot"] = (botId) =>
    sql<BotRow>`SELECT * FROM project_bots WHERE bot_id = ${botId}`.pipe(
      Effect.map((rows) => (rows[0] === undefined ? undefined : toBot(rows[0]))),
      Effect.mapError(failed("getBot")),
    );

  const writeBotPatch: ProjectBotRepository["Service"]["writeBotPatch"] = (patch) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<BotRow>`
            UPDATE project_bots SET ${sql.join(
              ", ",
              false,
            )([
              ...(patch.name === undefined ? [] : [sql`name = ${patch.name}`]),
              ...(patch.settingsJson === undefined
                ? []
                : [sql`settings_json = ${patch.settingsJson}`]),
              ...(patch.status === undefined ? [] : [sql`status = ${patch.status}`]),
              ...(patch.notes === undefined
                ? []
                : [sql`notes = ${patch.notes}`, sql`notes_version = notes_version + 1`]),
              sql`updated_at = ${patch.updatedAt}`,
            ])}
            WHERE bot_id = ${patch.botId}
            ${
              patch.notes === undefined
                ? sql``
                : sql`AND notes_version = ${patch.expectedNotesVersion ?? null}`
            }
            RETURNING *
          `;
          const row = rows[0];
          if (row === undefined) return yield* new ProjectBotNotesConflict();
          if (patch.notes !== undefined && patch.runId !== undefined) {
            yield* sql`
              UPDATE project_bot_runs SET notes_version = ${row.notes_version}
              WHERE run_id = ${patch.runId}
            `;
          }
          yield* insertEvent(patch.event);
          return toBot(row);
        }),
      )
      .pipe(
        Effect.mapError((error) =>
          error._tag === "ProjectBotNotesConflict" ? error : failed("writeBotPatch")(error),
        ),
      );

  const getRun: ProjectBotRepository["Service"]["getRun"] = (runId) =>
    sql<RunRow>`SELECT * FROM project_bot_runs WHERE run_id = ${runId}`.pipe(
      Effect.map((rows) => (rows[0] === undefined ? undefined : toRun(rows[0]))),
      Effect.mapError(failed("getRun")),
    );

  const runForThread: ProjectBotRepository["Service"]["runForThread"] = (threadId) =>
    sql<RunRow>`SELECT * FROM project_bot_runs WHERE thread_id = ${threadId} LIMIT 1`.pipe(
      Effect.map((rows) => (rows[0] === undefined ? undefined : toRun(rows[0]))),
      Effect.mapError(failed("runForThread")),
    );

  const insertRun: ProjectBotRepository["Service"]["insertRun"] = (run, event) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const inserted = yield* sql<{ readonly sequence: number }>`
            INSERT INTO project_bot_runs (
              run_id, bot_id, project_id, post_id, invoked_by, invoked_by_name,
              requested_by_member_id, hop, prompt, created_by, status, queued_at
            ) VALUES (
              ${run.runId}, ${run.botId}, ${run.projectId}, ${run.postId}, ${run.invokedBy},
              ${run.invokedByName}, ${run.requestedByMemberId}, ${run.hop}, ${run.prompt},
              ${run.createdBy}, 'queued', ${run.queuedAt}
            )
            ON CONFLICT (bot_id, post_id) DO NOTHING
            RETURNING sequence
          `;
          const created = inserted.length > 0;
          if (created) yield* insertEvent(event);
          const rows =
            run.postId === null
              ? yield* sql<RunRow>`SELECT * FROM project_bot_runs WHERE run_id = ${run.runId}`
              : yield* sql<RunRow>`
                  SELECT * FROM project_bot_runs
                  WHERE bot_id = ${run.botId} AND post_id = ${run.postId}
                `;
          return { run: toRun(rows[0]!), created };
        }),
      )
      .pipe(Effect.mapError(failed("insertRun")));

  const runsWithStatus: ProjectBotRepository["Service"]["runsWithStatus"] = (status, botId) =>
    (botId === undefined
      ? sql<RunRow>`SELECT * FROM project_bot_runs WHERE status = ${status} ORDER BY sequence`
      : sql<RunRow>`
          SELECT * FROM project_bot_runs WHERE bot_id = ${botId} AND status = ${status}
          ORDER BY sequence
        `
    ).pipe(
      Effect.map((rows) => rows.map(toRun)),
      Effect.mapError(failed("runsWithStatus")),
    );

  const runThreads: ProjectBotRepository["Service"]["runThreads"] = () =>
    sql<{ readonly thread_id: string; readonly bot_id: string }>`
      SELECT thread_id, bot_id FROM project_bot_runs WHERE thread_id IS NOT NULL
    `.pipe(
      Effect.map((rows) =>
        rows.map((row) => ({
          threadId: row.thread_id as ThreadId,
          botId: row.bot_id as ProjectBotId,
        })),
      ),
      Effect.mapError(failed("runThreads")),
    );

  const openRunThreads: ProjectBotRepository["Service"]["openRunThreads"] = () =>
    sql<{
      readonly thread_id: string;
      readonly run_id: string;
      readonly post_id: string | null;
      readonly requested_by_member_id: string | null;
    }>`
      SELECT thread_id, run_id, post_id, requested_by_member_id FROM project_bot_runs
      WHERE status = 'running' AND thread_id IS NOT NULL
    `.pipe(
      Effect.map((rows) =>
        rows.map((row) => ({
          threadId: row.thread_id as ThreadId,
          runId: row.run_id as ProjectBotRunId,
          postId: row.post_id as BoardPostId | null,
          requestedByMemberId: row.requested_by_member_id,
        })),
      ),
      Effect.mapError(failed("openRunThreads")),
    );

  const transitionRun: ProjectBotRepository["Service"]["transitionRun"] = (input) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const updated = yield* sql<{ readonly run_id: string }>`
            UPDATE project_bot_runs SET
              status = ${input.to},
              thread_id = COALESCE(${input.threadId ?? null}, thread_id),
              detail = ${input.detail ?? null},
              notes_version = COALESCE(${input.notesVersion ?? null}, notes_version),
              started_at = COALESCE(${input.startedAt ?? null}, started_at),
              ended_at = COALESCE(${input.endedAt ?? null}, ended_at)
            WHERE run_id = ${input.runId} AND status = ${input.from}
            ${
              input.requireActiveBot === true
                ? sql`AND EXISTS (
                    SELECT 1 FROM project_bots
                    WHERE bot_id = project_bot_runs.bot_id AND status = 'active'
                  )`
                : sql``
            }
            RETURNING run_id
          `;
          if (updated.length === 0) return false;
          yield* insertEvent(input.event);
          return true;
        }),
      )
      .pipe(Effect.mapError(failed("transitionRun")));

  const setRunNotesVersion: ProjectBotRepository["Service"]["setRunNotesVersion"] = (
    runId,
    notesVersion,
  ) =>
    sql`
      UPDATE project_bot_runs SET notes_version = ${notesVersion}
      WHERE run_id = ${runId} AND status = 'running'
    `.pipe(Effect.asVoid, Effect.mapError(failed("setRunNotesVersion")));

  const clearRunThread: ProjectBotRepository["Service"]["clearRunThread"] = (runId) =>
    sql`
      UPDATE project_bot_runs SET thread_id = NULL
      WHERE run_id = ${runId}
    `.pipe(Effect.asVoid, Effect.mapError(failed("clearRunThread")));

  const appendEvent: ProjectBotRepository["Service"]["appendEvent"] = (event) =>
    insertEvent(event).pipe(Effect.asVoid, Effect.mapError(failed("appendEvent")));

  const writeRunNotes: ProjectBotRepository["Service"]["writeRunNotes"] = (input) =>
    writeBotPatch({
      botId: input.botId,
      notes: input.notes,
      expectedNotesVersion: input.expectedNotesVersion,
      runId: input.runId,
      updatedAt: input.at,
      event: input.event,
    });

  const recentRuns: ProjectBotRepository["Service"]["recentRuns"] = (projectId, limit) =>
    sql<RunRow>`
      SELECT * FROM project_bot_runs WHERE project_id = ${projectId}
      ORDER BY sequence DESC LIMIT ${limit}
    `.pipe(
      Effect.map((rows) => rows.map(toRun)),
      Effect.mapError(failed("recentRuns")),
    );

  const recentEvents: ProjectBotRepository["Service"]["recentEvents"] = (projectId, limit) =>
    sql<EventRow>`
      SELECT * FROM project_bot_events WHERE project_id = ${projectId}
      ORDER BY sequence DESC LIMIT ${limit}
    `.pipe(
      Effect.map((rows) => rows.map(toEvent)),
      Effect.mapError(failed("recentEvents")),
    );

  return {
    listBots,
    upsertBot,
    getBot,
    writeBotPatch,
    insertRun,
    getRun,
    runForThread,
    runsWithStatus,
    runThreads,
    openRunThreads,
    transitionRun,
    setRunNotesVersion,
    clearRunThread,
    writeRunNotes,
    appendEvent,
    recentRuns,
    recentEvents,
  } satisfies ProjectBotRepository["Service"];
});

export const layer = Layer.effect(ProjectBotRepository, make);
