import { isUnattributableMemberId, ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectMemberGrants from "../auth/ProjectMemberGrants.ts";
import type { SignalSender } from "./WorkflowStore.ts";

/** Who the transport saw act on a workflow run. Absent or internal is an engine-originated call. */
export type WorkflowActionCaller =
  | { readonly kind: "owner" }
  | { readonly kind: "member"; readonly memberId: string }
  | { readonly kind: "internal" };

export type WorkflowMemberRefusal =
  | "unattributable"
  | "grants_unavailable"
  | "revoked"
  | "no_editor_grant"
  | "no_project_access";

export type WorkflowMemberCheck =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: WorkflowMemberRefusal };

const allowed = { allowed: true } as const;

export const memberMayActOnWorkflow = Effect.fn("WorkflowActionProvenance.memberMayActOnWorkflow")(
  function* (
    grants: Option.Option<ProjectMemberGrants.ProjectMemberGrants["Service"]>,
    memberId: string,
    projectId: ProjectId | undefined,
  ): Effect.fn.Return<WorkflowMemberCheck> {
    if (isUnattributableMemberId(memberId)) {
      return { allowed: false, reason: "unattributable" } as const;
    }
    if (memberId.trim() === "") return { allowed: false, reason: "revoked" } as const;
    if (Option.isNone(grants)) return { allowed: false, reason: "grants_unavailable" } as const;
    const member = yield* grants.value.member(memberId);
    if (Option.isNone(member)) return { allowed: false, reason: "revoked" } as const;
    if (projectId !== undefined) {
      const mayRun = yield* ProjectMemberGrants.memberMayRunProject(grants, memberId, projectId);
      return mayRun ? allowed : ({ allowed: false, reason: "no_project_access" } as const);
    }
    const hasEditorGrant = [...member.value.roles.values()].some((role) =>
      ProjectMemberGrants.memberRoleAllows(role, "editor"),
    );
    return hasEditorGrant ? allowed : ({ allowed: false, reason: "no_editor_grant" } as const);
  },
);

export const memberEditorProjects = Effect.fn("WorkflowActionProvenance.memberEditorProjects")(
  function* (
    grants: Option.Option<ProjectMemberGrants.ProjectMemberGrants["Service"]>,
    memberId: string,
  ): Effect.fn.Return<ReadonlyArray<ProjectId>> {
    if (isUnattributableMemberId(memberId) || memberId.trim() === "") return [];
    if (Option.isNone(grants)) return [];
    const member = yield* grants.value.member(memberId);
    if (Option.isNone(member)) return [];
    return [...member.value.roles.entries()]
      .filter(([, role]) => ProjectMemberGrants.memberRoleAllows(role, "editor"))
      .map(([projectId]) => projectId);
  },
);

export const projectIdOfRunSubject = (subjectJson: string | null): ProjectId | undefined => {
  if (subjectJson === null) return undefined;
  try {
    const subject = JSON.parse(subjectJson) as { readonly address?: unknown } | null;
    const address = subject?.address;
    if (typeof address !== "object" || address === null || Array.isArray(address)) {
      return undefined;
    }
    const projectId = (address as { readonly projectId?: unknown }).projectId;
    return typeof projectId === "string" && projectId.trim() !== ""
      ? ProjectId.make(projectId)
      : undefined;
  } catch {
    return undefined;
  }
};

export const signalSenderMayAct = (
  grants: Option.Option<ProjectMemberGrants.ProjectMemberGrants["Service"]>,
  sender: SignalSender | undefined,
  projectId: ProjectId | undefined,
): Effect.Effect<WorkflowMemberCheck> =>
  sender?.requestedByMemberId === undefined
    ? Effect.succeed(allowed)
    : memberMayActOnWorkflow(grants, sender.requestedByMemberId, projectId);
