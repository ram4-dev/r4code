import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthOrchestrationReadScope, ProjectId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as ProjectMemberGrants from "./ProjectMemberGrants.ts";
import * as ProjectMembers from "./ProjectMembers.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";

const projectA = ProjectId.make("project:a");
const knownProjects = new Set([projectA]);
const settledMembers: Array<string> = [];

const layerAdmin = ProjectMembers.layerAdmin.pipe(
  Layer.provideMerge(ProjectMemberGrants.layerGrants),
  Layer.provideMerge(EnvironmentAuth.layer),
  Layer.provide(
    Layer.mock(Orchestrator.OrchestratorV2)({
      cancelRevokedMemberRuns: (memberId) => Effect.sync(() => void settledMembers.push(memberId)),
    }),
  ),
  Layer.provide(
    Layer.mock(ProjectStore.ProjectStoreV2)({
      listShells: (options) =>
        Effect.succeed(
          (options?.projectIds ?? [])
            .filter((projectId) => knownProjects.has(projectId))
            .map((id) => ({ id }) as never),
        ),
    }),
  ),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-project-members-test-" })),
);

const device = { deviceType: "mobile" as const, os: "iOS", browser: "Safari" };
const bearer = (token: string) =>
  ({ cookies: {}, headers: { authorization: `Bearer ${token}` } }) as unknown as Parameters<
    EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]
  >[0];

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))(
  "ProjectMembersAdmin",
  (it) => {
    it.effect("removing a member signs out its devices and voids its unused pairing links", () =>
      Effect.gen(function* () {
        const admin = yield* ProjectMembers.ProjectMembersAdmin;
        const auth = yield* EnvironmentAuth.EnvironmentAuth;

        expect(
          (yield* admin
            .upsert({
              name: "Ana",
              grants: [{ projectId: ProjectId.make("project:gone"), role: "viewer" }],
            })
            .pipe(Effect.flip)).reason,
        ).toBe("unknown_project");
        const [ana] = yield* admin.upsert({
          name: "Ana",
          grants: [{ projectId: projectA, role: "editor" }],
        });
        const memberId = ana!.memberId;

        const paired = yield* admin.createPairing(memberId);
        const session = yield* auth.exchangeBootstrapCredentialForAccessToken(
          paired.credential,
          [AuthOrchestrationReadScope],
          device,
        );
        expect((yield* auth.authenticateHttpRequest(bearer(session.access_token))).subject).toBe(
          `member:${memberId}`,
        );
        const unused = yield* admin.createPairing(memberId);
        expect((yield* admin.list())[0]?.sessionCount).toBe(1);

        expect(settledMembers).toEqual([memberId]);
        expect(yield* admin.remove(memberId)).toEqual([]);
        expect(settledMembers).toEqual([memberId, memberId]);
        expect(
          (yield* auth.authenticateHttpRequest(bearer(session.access_token)).pipe(Effect.flip))
            ._tag,
        ).toMatch(/Error$/);
        expect(
          (yield* auth
            .exchangeBootstrapCredentialForAccessToken(
              unused.credential,
              [AuthOrchestrationReadScope],
              device,
            )
            .pipe(Effect.flip))._tag,
        ).toMatch(/Error$/);
        expect((yield* admin.createPairing(memberId).pipe(Effect.flip)).reason).toBe("not_found");
      }).pipe(Effect.provide(layerAdmin)),
    );
  },
);
