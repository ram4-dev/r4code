import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE workflow_answer_receipts (
      run_id TEXT NOT NULL,
      name TEXT NOT NULL,
      asked_at TEXT NOT NULL,
      session TEXT,
      content_sha TEXT NOT NULL,
      answered_at TEXT NOT NULL,
      PRIMARY KEY (run_id, name, asked_at)
    ) WITHOUT ROWID
  `;
});
