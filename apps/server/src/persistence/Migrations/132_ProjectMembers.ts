import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE auth_members (
      member_id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE auth_member_projects (
      member_id TEXT NOT NULL REFERENCES auth_members(member_id) ON DELETE CASCADE,
      project_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
      PRIMARY KEY (member_id, project_id)
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE INDEX auth_member_projects_project_idx ON auth_member_projects(project_id)`;
});
