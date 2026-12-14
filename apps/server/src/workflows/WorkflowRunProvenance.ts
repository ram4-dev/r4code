import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const workflowRunMemberId = (
  sql: SqlClient.SqlClient,
  runId: string,
): Effect.Effect<string | null> =>
  sql<{ readonly requested_by_member_id: string | null }>`
    SELECT requested_by_member_id FROM workflow_runs WHERE run_id = ${runId}
  `.pipe(
    Effect.map((rows) => rows[0]?.requested_by_member_id ?? null),
    Effect.orDie,
  );

export const setWorkflowRunMemberId = (
  sql: SqlClient.SqlClient,
  runId: string,
  memberId: string,
): Effect.Effect<void> =>
  sql`
    UPDATE workflow_runs SET requested_by_member_id = ${memberId}
    WHERE run_id = ${runId} AND requested_by_member_id IS NULL
  `.pipe(Effect.asVoid, Effect.orDie);
