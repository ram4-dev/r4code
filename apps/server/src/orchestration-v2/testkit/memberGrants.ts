import type { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ProjectMemberGrants from "../../auth/ProjectMemberGrants.ts";

/** Ana as an editor of one project, until the test revokes her. */
export const revocableEditor = (projectId: ProjectId) => {
  const members = new Map<string, ProjectMemberGrants.MemberEntry>([
    [
      "ana",
      {
        name: "Ana",
        createdAt: "2026-01-01T00:00:00.000Z",
        roles: new Map([[projectId, "editor"]]),
      },
    ],
  ]);
  let revokeAfterRead = false;
  return {
    revoke: Effect.sync(() => void members.delete("ana")),
    /** Ana passes the next grant read, then loses access. */
    revokeAfterNextRead: Effect.sync(() => void (revokeAfterRead = true)),
    layer: Layer.succeed(ProjectMemberGrants.ProjectMemberGrants, {
      member: (memberId) =>
        Effect.sync(() => {
          const member = Option.fromNullishOr(members.get(memberId));
          if (revokeAfterRead && memberId === "ana") {
            revokeAfterRead = false;
            members.delete("ana");
          }
          return member;
        }),
      members: () => Effect.sync(() => new Map(members)),
      isSharedProject: (id) =>
        Effect.sync(() => [...members.values()].some((member) => member.roles.has(id))),
      awaitChange: () => Effect.never,
      write: () => Effect.void,
    }),
  };
};
