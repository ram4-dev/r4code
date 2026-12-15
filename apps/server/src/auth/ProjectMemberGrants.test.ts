import { ProjectId, ProjectMemberId, UNATTRIBUTABLE_MEMBER_ID } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as AuthMembers from "../persistence/AuthMembers.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectMemberGrants from "./ProjectMemberGrants.ts";

const isProjectMemberId = Schema.is(ProjectMemberId);
const projectA = ProjectId.make("project:a");
const projectB = ProjectId.make("project:b");
const layerDatabase = SqlitePersistence.layerMemory;
const layerRepository = AuthMembers.layer.pipe(Layer.provide(layerDatabase));

describe("ProjectMemberGrants", () => {
  it.effect("never reads the unattributable marker as the owner", () =>
    Effect.gen(function* () {
      const grants = yield* ProjectMemberGrants.makeGrants;
      yield* grants.write("ana", {
        name: "Ana",
        createdAt: "2026-01-01T00:00:00.000Z",
        roles: new Map([[projectA, "editor"]]),
      });
      expect(
        yield* ProjectMemberGrants.memberMayRunProject(Option.some(grants), undefined, projectA),
      ).toBe(true);
      expect(
        yield* ProjectMemberGrants.memberMayRunProject(Option.some(grants), "ana", projectA),
      ).toBe(true);
      expect(
        yield* ProjectMemberGrants.memberMayRunProject(
          Option.some(grants),
          UNATTRIBUTABLE_MEMBER_ID,
          projectA,
        ),
      ).toBe(false);
      expect(
        yield* ProjectMemberGrants.memberMayRunProject(
          Option.none(),
          UNATTRIBUTABLE_MEMBER_ID,
          projectA,
        ),
      ).toBe(false);
      expect(isProjectMemberId(UNATTRIBUTABLE_MEMBER_ID)).toBe(false);
    }).pipe(Effect.provide(Layer.merge(layerRepository, layerDatabase))),
  );

  it.effect("persists grants, revokes them, and wakes the member's connection on each change", () =>
    Effect.gen(function* () {
      const grants = yield* ProjectMemberGrants.makeGrants;
      const sql = yield* SqlClient.SqlClient;
      const changed = yield* grants
        .awaitChange("ana")
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* grants.write("ana", {
        name: "Ana",
        createdAt: "2026-01-01T00:00:00.000Z",
        roles: new Map([
          [projectA, "editor"],
          [projectB, "viewer"],
        ]),
      });
      yield* Fiber.join(changed);
      expect(yield* grants.isSharedProject(projectA)).toBe(true);

      // A restarted server loads the same grants from the database.
      const reloaded = yield* ProjectMemberGrants.makeGrants;
      expect(Option.getOrThrow(yield* reloaded.member("ana")).roles).toEqual(
        new Map([
          [projectA, "editor"],
          [projectB, "viewer"],
        ]),
      );

      const narrowed = yield* grants
        .awaitChange("ana")
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* grants.write("ana", {
        name: "Ana",
        createdAt: "2026-01-01T00:00:00.000Z",
        roles: new Map([[projectA, "viewer"]]),
      });
      yield* Fiber.join(narrowed);
      expect(yield* grants.isSharedProject(projectB)).toBe(false);

      const removed = yield* grants
        .awaitChange("ana")
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* grants.write("ana", undefined);
      yield* Fiber.join(removed);
      expect(Option.isNone(yield* grants.member("ana"))).toBe(true);
      expect(Option.isNone(yield* (yield* ProjectMemberGrants.makeGrants).member("ana"))).toBe(
        true,
      );
      expect(yield* sql`SELECT member_id FROM auth_member_projects`).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerRepository, layerDatabase))),
  );
});
