import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN github_json TEXT`;
  // One row per pull request version; the effect columns survive a crash between a write to
  // GitHub and recording its answer, so the next attempt looks for it before repeating it.
  yield* sql`
    CREATE TABLE scheduled_task_github_versions (
      task_id TEXT NOT NULL,
      version_key TEXT NOT NULL,
      delivery_id TEXT NOT NULL,
      installation TEXT NOT NULL,
      github_delivery TEXT NOT NULL,
      repository TEXT NOT NULL,
      number INTEGER NOT NULL,
      head_sha TEXT NOT NULL,
      fork INTEGER NOT NULL,
      state TEXT NOT NULL,
      thread_id TEXT,
      effect_kind TEXT,
      effect_title TEXT,
      effect_body TEXT,
      effect_since TEXT,
      outcome TEXT,
      remote_url TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (task_id, version_key)
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE UNIQUE INDEX idx_github_versions_delivery ON scheduled_task_github_versions(delivery_id)`;
  yield* sql`CREATE INDEX idx_github_versions_state ON scheduled_task_github_versions(state)`;
});
