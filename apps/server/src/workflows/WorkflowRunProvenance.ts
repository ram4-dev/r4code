import { UNATTRIBUTABLE_MEMBER_ID } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export interface WorkflowRunProvenanceValue {
  readonly requestedByMemberId: string | null;
  readonly ownerSealed: boolean;
}

export const ownerSealedWorkflowRun: WorkflowRunProvenanceValue = {
  requestedByMemberId: null,
  ownerSealed: true,
};

export const unattributableWorkflowRun: WorkflowRunProvenanceValue = {
  requestedByMemberId: UNATTRIBUTABLE_MEMBER_ID,
  ownerSealed: false,
};

export const inheritedWorkflowRunProvenance = (
  parent: WorkflowRunProvenanceValue | null,
): WorkflowRunProvenanceValue => {
  if (parent === null) return unattributableWorkflowRun;
  if (parent.requestedByMemberId !== null) {
    return {
      requestedByMemberId: parent.requestedByMemberId,
      ownerSealed: false,
    };
  }
  return parent.ownerSealed ? ownerSealedWorkflowRun : unattributableWorkflowRun;
};

export const WorkflowRunInsertProvenance = Context.Reference<WorkflowRunProvenanceValue>(
  "t3/workflows/WorkflowRunInsertProvenance",
  { defaultValue: () => unattributableWorkflowRun },
);

export const WorkflowRunOrigin = Context.Reference<string | undefined>(
  "t3/workflows/WorkflowRunOrigin",
  { defaultValue: () => undefined },
);

export const WorkflowTriggerOrigin = Context.Reference<boolean>(
  "t3/workflows/WorkflowTriggerOrigin",
  { defaultValue: () => false },
);

export const workflowRunProvenance = (
  sql: SqlClient.SqlClient,
  runId: string,
): Effect.Effect<WorkflowRunProvenanceValue | null> =>
  sql<{
    readonly requested_by_member_id: string | null;
    readonly owner_sealed: number | bigint;
  }>`
    SELECT requested_by_member_id, owner_sealed FROM workflow_runs WHERE run_id = ${runId}
  `.pipe(
    Effect.map((rows) => {
      const row = rows[0];
      if (row === undefined) return null;
      return {
        requestedByMemberId: row.requested_by_member_id ?? null,
        ownerSealed: Number(row.owner_sealed) === 1,
      };
    }),
    Effect.orDie,
  );

export const sealWorkflowRunOwner = (
  sql: SqlClient.SqlClient,
  runId: string,
): Effect.Effect<void> =>
  sql`
    UPDATE workflow_runs SET owner_sealed = 1
    WHERE run_id = ${runId} AND requested_by_member_id IS NULL
  `.pipe(Effect.asVoid, Effect.orDie);
