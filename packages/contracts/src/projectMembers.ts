import * as Schema from "effect/Schema";

import { AuthPairingCredentialResult } from "./auth.ts";
import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * A member is a person the owner lets into some projects of this environment. A viewer reads the
 * project's threads; an editor also runs them. Sessions without a member act as the owner and keep
 * every project, so environments that never add a member behave as before.
 */
export const ProjectMemberRole = Schema.Literals(["viewer", "editor"]);
export type ProjectMemberRole = typeof ProjectMemberRole.Type;

export const ProjectMemberId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/),
);
export type ProjectMemberId = typeof ProjectMemberId.Type;

/**
 * Reserved marker for work whose calling run could not be attributed. It sits outside the
 * ProjectMemberId format, so member checks fail closed and never read it as the owner.
 */
export const UNATTRIBUTABLE_MEMBER_ID = "!unattributable";
export const isUnattributableMemberId = (memberId: string | null | undefined): boolean =>
  memberId === UNATTRIBUTABLE_MEMBER_ID;

export const PROJECT_MEMBER_NAME_MAX_LENGTH = 60;

/** A member's pairing links and the sessions they mint carry this subject; nothing else does. */
const PROJECT_MEMBER_SUBJECT_PREFIX = "member:";
export const projectMemberSubject = (memberId: string) =>
  `${PROJECT_MEMBER_SUBJECT_PREFIX}${memberId}`;
export const projectMemberIdFromSubject = (subject: string): string | undefined =>
  subject.startsWith(PROJECT_MEMBER_SUBJECT_PREFIX) &&
  subject.length > PROJECT_MEMBER_SUBJECT_PREFIX.length
    ? subject.slice(PROJECT_MEMBER_SUBJECT_PREFIX.length)
    : undefined;
export const isProjectMemberSession = (session: { readonly subject: string }) =>
  projectMemberIdFromSubject(session.subject) !== undefined;

export const ProjectMemberGrant = Schema.Struct({
  projectId: ProjectId,
  role: ProjectMemberRole,
});
export type ProjectMemberGrant = typeof ProjectMemberGrant.Type;

export const ProjectMember = Schema.Struct({
  memberId: ProjectMemberId,
  name: TrimmedNonEmptyString,
  createdAt: Schema.DateTimeUtc,
  grants: Schema.Array(ProjectMemberGrant),
  /** Live sessions this member holds, so the owner sees who is still connected. */
  sessionCount: Schema.Number,
});
export type ProjectMember = typeof ProjectMember.Type;

export const ProjectMembersListResult = Schema.Struct({
  members: Schema.Array(ProjectMember),
});
export type ProjectMembersListResult = typeof ProjectMembersListResult.Type;

export const ProjectMemberUpsertInput = Schema.Struct({
  /** Absent creates a member. */
  memberId: Schema.optionalKey(ProjectMemberId),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(PROJECT_MEMBER_NAME_MAX_LENGTH)),
  /** The member's full set of grants; a project left out loses access. */
  grants: Schema.Array(ProjectMemberGrant),
});
export type ProjectMemberUpsertInput = typeof ProjectMemberUpsertInput.Type;

export const ProjectMemberRemoveInput = Schema.Struct({ memberId: ProjectMemberId });
export type ProjectMemberRemoveInput = typeof ProjectMemberRemoveInput.Type;

export const ProjectMemberPairingInput = Schema.Struct({ memberId: ProjectMemberId });
export type ProjectMemberPairingInput = typeof ProjectMemberPairingInput.Type;

export const ProjectMemberPairingResult = AuthPairingCredentialResult;
export type ProjectMemberPairingResult = typeof ProjectMemberPairingResult.Type;

const PROJECT_MEMBER_ERROR_MESSAGES = {
  not_found: "That member no longer exists.",
  unknown_project: "A granted project does not exist.",
  pairing_unavailable: "This server cannot create pairing links for members.",
  failed: "Failed to update members.",
} as const;

export class ProjectMemberError extends Schema.TaggedError<ProjectMemberError>()(
  "ProjectMemberError",
  {
    reason: Schema.Literals(["not_found", "unknown_project", "pairing_unavailable", "failed"]),
  },
) {
  override get message(): string {
    return PROJECT_MEMBER_ERROR_MESSAGES[this.reason];
  }
}
