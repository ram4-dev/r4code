import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  isUnattributableMemberId,
  type ProjectId,
  ProjectMemberError,
  type ProjectMemberRole,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";

import * as AuthMembers from "../persistence/AuthMembers.ts";

export interface MemberEntry {
  readonly name: string;
  readonly createdAt: string;
  readonly roles: ReadonlyMap<ProjectId, ProjectMemberRole>;
}

/** The scopes a member's pairing link carries; each project's role narrows them further. */
export const PROJECT_MEMBER_SCOPES = [AuthOrchestrationReadScope, AuthOrchestrationOperateScope];

export const memberRoleAllows = (
  role: ProjectMemberRole | undefined,
  needed: ProjectMemberRole,
): boolean => role === "editor" || (role === "viewer" && needed === "viewer");

/**
 * The grants every authorization check reads. They live in memory, so a check is a map lookup,
 * and every write goes to the database first. Owner sessions never consult them.
 */
export class ProjectMemberGrants extends Context.Service<
  ProjectMemberGrants,
  {
    /** None when the member does not exist (removed, or never created). */
    readonly member: (memberId: string) => Effect.Effect<Option.Option<MemberEntry>>;
    readonly members: () => Effect.Effect<ReadonlyMap<string, MemberEntry>>;
    /** Projects some member can open; an agent working in one stays inside it. */
    readonly isSharedProject: (projectId: ProjectId) => Effect.Effect<boolean>;
    /** Completes once this member's grants change or the member is removed. */
    readonly awaitChange: (memberId: string) => Effect.Effect<void>;
    readonly write: (
      memberId: string,
      entry: MemberEntry | undefined,
    ) => Effect.Effect<void, ProjectMemberError>;
  }
>()("t3/auth/ProjectMemberGrants") {}

/**
 * Whether work a member sent may still start in a project. Work with no member is the owner's; a
 * member's work is refused when grants are unavailable.
 */
export const memberMayRunProject = Effect.fnUntraced(function* (
  grants: Option.Option<ProjectMemberGrants["Service"]>,
  memberId: string | undefined,
  projectId: ProjectId,
) {
  if (memberId === undefined) return true;
  if (isUnattributableMemberId(memberId) || Option.isNone(grants)) return false;
  const member = yield* grants.value.member(memberId);
  return Option.isSome(member) && memberRoleAllows(member.value.roles.get(projectId), "editor");
});

const toEntry = (record: AuthMembers.AuthMemberRecord): MemberEntry => ({
  name: record.name,
  createdAt: record.createdAt,
  roles: new Map(record.grants.map((grant) => [grant.projectId, grant.role])),
});

/** @public */
export const makeGrants = Effect.gen(function* () {
  const repository = yield* AuthMembers.AuthMemberRepository;
  const records = yield* repository.list().pipe(Effect.orDie);
  const state = yield* Ref.make<ReadonlyMap<string, MemberEntry>>(
    new Map(records.map((record) => [record.memberId, toEntry(record)])),
  );
  const changes = yield* PubSub.unbounded<string>();

  const member: ProjectMemberGrants["Service"]["member"] = (memberId) =>
    Ref.get(state).pipe(Effect.map((members) => Option.fromNullishOr(members.get(memberId))));

  const isSharedProject: ProjectMemberGrants["Service"]["isSharedProject"] = (projectId) =>
    Ref.get(state).pipe(
      Effect.map((members) => [...members.values()].some((entry) => entry.roles.has(projectId))),
    );

  const awaitChange: ProjectMemberGrants["Service"]["awaitChange"] = (memberId) =>
    Effect.scoped(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        while ((yield* PubSub.take(subscription)) !== memberId) {
          // Another member changed.
        }
      }),
    );

  const write: ProjectMemberGrants["Service"]["write"] = Effect.fn("ProjectMemberGrants.write")(
    function* (memberId, entry) {
      if (entry === undefined) {
        yield* repository.remove(memberId);
      } else {
        yield* repository.upsert({
          memberId,
          name: entry.name,
          createdAt: entry.createdAt,
          grants: [...entry.roles].map(([projectId, role]) => ({ projectId, role })),
        });
      }
      yield* Ref.update(state, (members) => {
        const next = new Map(members);
        if (entry === undefined) next.delete(memberId);
        else next.set(memberId, entry);
        return next;
      });
      yield* PubSub.publish(changes, memberId);
    },
    Effect.mapError(() => new ProjectMemberError({ reason: "failed" })),
  );

  return ProjectMemberGrants.of({
    member,
    members: Effect.fn("ProjectMemberGrants.members")(() => Ref.get(state)),
    isSharedProject,
    awaitChange,
    write,
  });
});

export const layerGrants = Layer.effect(ProjectMemberGrants, makeGrants).pipe(
  Layer.provide(AuthMembers.layer),
);
