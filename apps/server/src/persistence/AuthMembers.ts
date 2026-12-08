import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import type { ProjectId, ProjectMemberRole } from "@t3tools/contracts";

import { PersistenceSqlError } from "./Errors.ts";

export interface AuthMemberRecord {
  readonly memberId: string;
  readonly name: string;
  readonly createdAt: string;
  readonly grants: ReadonlyArray<{
    readonly projectId: ProjectId;
    readonly role: ProjectMemberRole;
  }>;
}

/** People the owner lets into some projects, with the role each project grants them. */
export class AuthMemberRepository extends Context.Service<
  AuthMemberRepository,
  {
    readonly list: () => Effect.Effect<ReadonlyArray<AuthMemberRecord>, PersistenceSqlError>;
    /** Writes the member and replaces its grants in one transaction. */
    readonly upsert: (record: AuthMemberRecord) => Effect.Effect<void, PersistenceSqlError>;
    readonly remove: (memberId: string) => Effect.Effect<boolean, PersistenceSqlError>;
  }
>()("t3/persistence/AuthMembers/AuthMemberRepository") {}

/** @public */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const list: AuthMemberRepository["Service"]["list"] = Effect.fn("AuthMembers.list")(
    function* () {
      const members = yield* sql<{
        readonly member_id: string;
        readonly name: string;
        readonly created_at: string;
      }>`SELECT member_id, name, created_at FROM auth_members ORDER BY created_at, member_id`;
      const grants = yield* sql<{
        readonly member_id: string;
        readonly project_id: string;
        readonly role: ProjectMemberRole;
      }>`SELECT member_id, project_id, role FROM auth_member_projects ORDER BY project_id`;
      return members.map((member) => ({
        memberId: member.member_id,
        name: member.name,
        createdAt: member.created_at,
        grants: grants
          .filter((grant) => grant.member_id === member.member_id)
          .map((grant) => ({ projectId: grant.project_id as ProjectId, role: grant.role })),
      }));
    },
    Effect.mapError((cause) => new PersistenceSqlError({ operation: "AuthMembers.list", cause })),
  );

  const upsert: AuthMemberRepository["Service"]["upsert"] = (record) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO auth_members (member_id, name, created_at)
            VALUES (${record.memberId}, ${record.name}, ${record.createdAt})
            ON CONFLICT (member_id) DO UPDATE SET name = excluded.name
          `;
          yield* sql`DELETE FROM auth_member_projects WHERE member_id = ${record.memberId}`;
          for (const grant of record.grants) {
            yield* sql`
              INSERT INTO auth_member_projects (member_id, project_id, role)
              VALUES (${record.memberId}, ${grant.projectId}, ${grant.role})
            `;
          }
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) => new PersistenceSqlError({ operation: "AuthMembers.upsert", cause }),
        ),
      );

  const remove: AuthMemberRepository["Service"]["remove"] = (memberId) =>
    sql<{ readonly member_id: string }>`
      DELETE FROM auth_members WHERE member_id = ${memberId} RETURNING member_id
    `.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.mapError(
        (cause) => new PersistenceSqlError({ operation: "AuthMembers.remove", cause }),
      ),
    );

  return { list, upsert, remove } satisfies AuthMemberRepository["Service"];
});

export const layer = Layer.effect(AuthMemberRepository, make);
