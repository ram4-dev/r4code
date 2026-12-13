import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE project_bots (
      bot_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      settings_json TEXT NOT NULL,
      notes TEXT NOT NULL,
      notes_version INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'archived')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX project_bots_project_idx ON project_bots(project_id)`;
  yield* sql`
    CREATE TABLE project_bot_runs (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL UNIQUE,
      bot_id TEXT NOT NULL REFERENCES project_bots(bot_id) ON DELETE CASCADE,
      project_id TEXT NOT NULL,
      thread_id TEXT,
      post_id TEXT,
      invoked_by TEXT NOT NULL,
      invoked_by_name TEXT NOT NULL,
      requested_by_member_id TEXT,
      hop INTEGER NOT NULL,
      prompt TEXT NOT NULL,
      notes_version INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      status TEXT NOT NULL
        CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled', 'interrupted')),
      detail TEXT,
      queued_at TEXT NOT NULL,
      started_at TEXT,
      ended_at TEXT,
      UNIQUE (bot_id, post_id)
    )
  `;
  yield* sql`CREATE INDEX project_bot_runs_bot_status_idx ON project_bot_runs(bot_id, status, sequence)`;
  yield* sql`CREATE INDEX project_bot_runs_thread_idx ON project_bot_runs(thread_id)`;
  yield* sql`
    CREATE TABLE project_bot_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      bot_id TEXT NOT NULL REFERENCES project_bots(bot_id) ON DELETE CASCADE,
      bot_name TEXT NOT NULL,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      actor TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      run_id TEXT,
      detail TEXT,
      at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX project_bot_events_project_idx ON project_bot_events(project_id, sequence)`;
});
