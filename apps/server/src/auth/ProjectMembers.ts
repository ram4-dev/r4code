import {
  type AuthPairingCredentialResult,
  type ProjectMember,
  ProjectMemberError,
  type ProjectMemberUpsertInput,
  projectMemberIdFromSubject,
  projectMemberSubject,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import {
  layer as workflowHookTokensLayer,
  WorkflowHookTokens,
} from "../workflows/WorkflowHookTokens.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import {
  type MemberEntry,
  PROJECT_MEMBER_SCOPES,
  ProjectMemberGrants,
} from "./ProjectMemberGrants.ts";

/** Settings' member management: who the members are, what they reach and how they pair. */
export class ProjectMembersAdmin extends Context.Service<
  ProjectMembersAdmin,
  {
    readonly list: () => Effect.Effect<ReadonlyArray<ProjectMember>, ProjectMemberError>;
    readonly upsert: (
      input: ProjectMemberUpsertInput,
    ) => Effect.Effect<ReadonlyArray<ProjectMember>, ProjectMemberError>;
    /** Removes the member and revokes its sessions and pairing links. */
    readonly remove: (
      memberId: string,
    ) => Effect.Effect<ReadonlyArray<ProjectMember>, ProjectMemberError>;
    readonly createPairing: (
      memberId: string,
    ) => Effect.Effect<AuthPairingCredentialResult, ProjectMemberError>;
  }
>()("t3/auth/ProjectMembers/ProjectMembersAdmin") {}

/** @public */
export const makeAdmin = Effect.gen(function* () {
  const grants = yield* ProjectMemberGrants;
  const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const hookTokens = yield* WorkflowHookTokens;
  const random = yield* SecureRandom.SecureRandom;
  const failed = () => new ProjectMemberError({ reason: "failed" });
  const losesSharedProjectAccess = Effect.fn("ProjectMembersAdmin.losesSharedProjectAccess")(
    function* (previous: MemberEntry, entry: MemberEntry | undefined) {
      for (const [projectId, previousRole] of previous.roles) {
        const nextRole = entry?.roles.get(projectId);
        if (nextRole === previousRole) continue;
        const lost = nextRole === undefined || (previousRole === "editor" && nextRole === "viewer");
        if (!lost) continue;
        if (yield* grants.isSharedProject(projectId)) return true;
      }
      return false;
    },
  );
  // Work the member can no longer run is settled with the change, not left for its start check.
  const writeGrants = Effect.fn("ProjectMembersAdmin.writeGrants")(function* (
    memberId: string,
    entry: Parameters<typeof grants.write>[1],
  ) {
    const previous = yield* grants.member(memberId);
    if (Option.isSome(previous) && (yield* losesSharedProjectAccess(previous.value, entry))) {
      yield* hookTokens.rotateAll.pipe(
        Effect.catch((error) =>
          Effect.logWarning("Failed to rotate workflow hook tokens before changing member grants", {
            memberId,
            error,
          }).pipe(Effect.andThen(Effect.fail(failed()))),
        ),
      );
    }
    yield* grants.write(memberId, entry);
    yield* orchestrator.cancelRevokedMemberRuns(memberId).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to settle a member's runs after a grant change", {
          memberId,
          cause,
        }),
      ),
    );
  });

  const list: ProjectMembersAdmin["Service"]["list"] = Effect.fn("ProjectMembersAdmin.list")(
    function* () {
      const members = yield* grants.members();
      const sessions = yield* environmentAuth.listSessions().pipe(Effect.mapError(failed));
      const sessionCounts = new Map<string, number>();
      for (const session of sessions) {
        const memberId = projectMemberIdFromSubject(session.subject);
        if (memberId !== undefined) {
          sessionCounts.set(memberId, (sessionCounts.get(memberId) ?? 0) + 1);
        }
      }
      return [...members].map(([memberId, entry]): ProjectMember => ({
        memberId,
        name: entry.name,
        createdAt: DateTime.makeUnsafe(entry.createdAt),
        grants: [...entry.roles].map(([projectId, role]) => ({ projectId, role })),
        sessionCount: sessionCounts.get(memberId) ?? 0,
      }));
    },
  );

  const upsert: ProjectMembersAdmin["Service"]["upsert"] = Effect.fn("ProjectMembersAdmin.upsert")(
    function* (input) {
      const projectIds = [...new Set(input.grants.map((grant) => grant.projectId))];
      if (projectIds.length > 0) {
        const known = yield* projects.listShells({ projectIds }).pipe(Effect.mapError(failed));
        if (known.length !== projectIds.length) {
          return yield* new ProjectMemberError({ reason: "unknown_project" });
        }
      }
      const existing =
        input.memberId === undefined ? Option.none() : yield* grants.member(input.memberId);
      if (input.memberId !== undefined && Option.isNone(existing)) {
        return yield* new ProjectMemberError({ reason: "not_found" });
      }
      const memberId = input.memberId ?? (yield* random.uuidV4()).replaceAll("-", "");
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* writeGrants(memberId, {
        name: input.name,
        createdAt: Option.match(existing, {
          onNone: () => now,
          onSome: (entry) => entry.createdAt,
        }),
        roles: new Map(input.grants.map((grant) => [grant.projectId, grant.role])),
      });
      return yield* list();
    },
  );

  const remove: ProjectMembersAdmin["Service"]["remove"] = Effect.fn("ProjectMembersAdmin.remove")(
    function* (memberId) {
      if (Option.isNone(yield* grants.member(memberId))) {
        return yield* new ProjectMemberError({ reason: "not_found" });
      }
      yield* writeGrants(memberId, undefined);
      const subject = projectMemberSubject(memberId);
      const links = yield* environmentAuth
        .listPairingLinks({ excludeSubjects: [] })
        .pipe(Effect.mapError(failed));
      yield* Effect.forEach(
        links.filter((link) => link.subject === subject),
        (link) => environmentAuth.revokePairingLink(link.id).pipe(Effect.mapError(failed)),
        { discard: true },
      );
      const sessions = yield* environmentAuth.listSessions().pipe(Effect.mapError(failed));
      yield* Effect.forEach(
        sessions.filter((session) => session.subject === subject),
        (session) => environmentAuth.revokeClient(session.sessionId).pipe(Effect.mapError(failed)),
        { discard: true },
      );
      return yield* list();
    },
  );

  const createPairing: ProjectMembersAdmin["Service"]["createPairing"] = Effect.fn(
    "ProjectMembersAdmin.createPairing",
  )(function* (memberId) {
    const entry = yield* grants.member(memberId);
    if (Option.isNone(entry)) return yield* new ProjectMemberError({ reason: "not_found" });
    const issued = yield* environmentAuth
      .createPairingLink({
        subject: projectMemberSubject(memberId),
        scopes: PROJECT_MEMBER_SCOPES,
        label: entry.value.name,
      })
      .pipe(Effect.mapError(() => new ProjectMemberError({ reason: "pairing_unavailable" })));
    return {
      id: issued.id,
      credential: issued.credential,
      label: entry.value.name,
      expiresAt: issued.expiresAt,
    };
  });

  return ProjectMembersAdmin.of({ list, upsert, remove, createPairing });
});

export const layerAdmin = Layer.effect(ProjectMembersAdmin, makeAdmin).pipe(
  Layer.provide(workflowHookTokensLayer),
);
