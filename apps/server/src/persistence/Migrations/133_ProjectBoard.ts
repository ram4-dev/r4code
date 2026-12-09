import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE project_board_posts (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL,
      client_post_id TEXT NOT NULL,
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      text TEXT NOT NULL,
      hop INTEGER NOT NULL,
      requested_by_member_id TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (project_id, author_id, client_post_id)
    )
  `;
  yield* sql`CREATE INDEX project_board_posts_project_idx ON project_board_posts(project_id, sequence)`;
  yield* sql`
    CREATE TABLE project_board_deliveries (
      post_id TEXT NOT NULL REFERENCES project_board_posts(post_id) ON DELETE CASCADE,
      recipient_id TEXT NOT NULL,
      recipient_name TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('notified', 'pending', 'woken', 'held', 'refused')),
      PRIMARY KEY (post_id, recipient_id)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX project_board_deliveries_recipient_idx
    ON project_board_deliveries(recipient_id, status)
  `;
});
