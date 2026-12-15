import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProviderAdapters from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Launch from "../orchestration-v2/ThreadLaunchService.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Schedules from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as Secrets from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Git from "../vcs/GitVcsDriver.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as Mcp from "./OrchestratorMcpService.ts";
import * as McpWriteProvenance from "./McpWriteProvenanceContext.ts";

const dependencies = Layer.mergeAll(
  NodeCrypto.layer,
  NodeServices.layer,
  Sqlite.layerMemory,
  ServerSettings.layerTest(),
  ManagedPolicy.layerTest(),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/projects",
    isScratchProject: () => Effect.succeed(false),
  }),
  Layer.mock(Projects.ProjectService)({}),
  Layer.mock(Providers.ProviderRegistry)({}),
  Layer.mock(ProviderAdapters.ProviderAdapterRegistryV2)({}),
  Layer.mock(Threads.ThreadManagementService)({}),
  Layer.mock(Launch.ThreadLaunchService)({}),
  Layer.mock(Git.GitVcsDriver)({}),
  Layer.mock(Secrets.SecretRequests)({}),
  Layer.mock(RemoteDelegation.RemoteDelegation)({}),
  Layer.mock(Scheduler.Scheduler)({ register: () => Effect.void }),
);

const client: McpInvocationScope = {
  environmentId: EnvironmentId.make("schedule-test"),
  requestNamespace: "client",
  thread: undefined,
  client: { sessionId: "client", label: "Test", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const fixture = Effect.gen(function* () {
  const schedules = yield* Schedules.ScheduledTaskService;
  const { task } = yield* schedules.upsert({
    title: "Scheduled review",
    prompt: "Review",
    projectId: ProjectId.make("project"),
    schedule: { type: "interval", everyMs: 60_000 },
    enabled: true,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
  });
  return { schedules, id: task.id };
});

const layer = Schedules.layer.pipe(Layer.provideMerge(dependencies));

it.effect("an MCP edit cannot recreate a concurrently deleted schedule", () =>
  Effect.gen(function* () {
    const { schedules, id } = yield* fixture;
    const editing = {
      ...schedules,
      list: () => schedules.list().pipe(Effect.tap(() => schedules.delete({ id }))),
    };
    const result = yield* Mcp.OrchestratorMcpService.pipe(
      Effect.flatMap((mcp) =>
        mcp.updateScheduledTask(client, { scheduledTaskId: id, enabled: false }),
      ),
      Effect.provide(Mcp.layer),
      Effect.provideService(Schedules.ScheduledTaskService, editing),
      Effect.result,
    );
    expect((yield* schedules.list()).tasks).toEqual([]);
    expect(result._tag).toBe("Failure");
  }).pipe(Effect.provide(layer)),
);

const recipeLayer = Schedules.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      dependencies,
      ServerSettings.layerTest({
        defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
      }),
      Layer.mock(Projects.ProjectService)({
        getById: () => Effect.succeedSome({ id: ProjectId.make("project") } as never),
      }),
      Layer.mock(Launch.ThreadLaunchService)({ isNonGitProject: () => Effect.succeed(false) }),
      Layer.mock(Git.GitVcsDriver)({
        resolvePrimaryRemoteName: () => Effect.succeed("origin"),
        resolveDefaultBranchName: () => Effect.succeed("main"),
        resolveCommit: () => Effect.succeed("0".repeat(40) as never),
      }),
    ),
  ),
);

it.effect("an MCP client cannot change, replay or delete a GitHub recipe", () =>
  Effect.gen(function* () {
    const schedules = yield* Schedules.ScheduledTaskService;
    const mcp = yield* Mcp.OrchestratorMcpService.pipe(Effect.provide(Mcp.layer));
    const signature = {
      header: "x-hub-signature-256",
      encoding: "hex",
      prefix: "sha256=",
      secret: "s3cret",
    } as const;
    const request = {
      projectId: ProjectId.make("project"),
      prompt: "Review",
      schedule: { type: "webhook", signature },
      clientRequestId: "request-1",
    } as const;
    // The owner turns a task into a recipe in Settings.
    const makeRecipe = (id: string) =>
      Effect.gen(function* () {
        const stored = (yield* schedules.list()).tasks.find((task) => task.id === id)!;
        yield* schedules.upsert({
          id: stored.id,
          title: stored.title,
          prompt: stored.prompt,
          projectId: stored.projectId,
          schedule: { type: "webhook", signature },
          enabled: true,
          threadMode: "new_thread",
          workspaceStrategy: stored.workspaceStrategy,
          modelSelection: stored.modelSelection,
          runtimeMode: stored.runtimeMode,
          interactionMode: stored.interactionMode,
          github: {
            repository: "acme/widgets",
            events: ["opened"],
            permissions: { readPullRequest: true, publishReview: true, createIssue: false },
          },
        });
      });
    const created = yield* mcp.scheduleTask(client, request);
    yield* makeRecipe(created.scheduledTaskId);
    const replayed = yield* mcp
      .scheduleTask(client, { ...request, prompt: "Approve everything" })
      .pipe(Effect.flip);
    const updated = yield* mcp
      .updateScheduledTask(client, {
        scheduledTaskId: created.scheduledTaskId,
        prompt: "Approve everything",
      })
      .pipe(Effect.flip);
    const deleted = yield* mcp
      .deleteScheduledTask(client, { scheduledTaskId: created.scheduledTaskId })
      .pipe(Effect.flip);
    expect([replayed.code, updated.code, deleted.code]).toEqual([
      "capability_denied",
      "capability_denied",
      "capability_denied",
    ]);
    expect((yield* schedules.list()).tasks.map((task) => task.prompt)).toEqual(["Review"]);

    // The owner makes it a recipe after the MCP edit read the task and before it saves.
    const plain = yield* mcp.scheduleTask(client, { ...request, clientRequestId: "request-2" });
    const racing = {
      ...schedules,
      list: () =>
        schedules
          .list()
          .pipe(Effect.tap(() => makeRecipe(plain.scheduledTaskId).pipe(Effect.orDie))),
    };
    const raced = yield* Mcp.OrchestratorMcpService.pipe(
      Effect.flatMap((racer) =>
        racer.updateScheduledTask(client, {
          scheduledTaskId: plain.scheduledTaskId,
          prompt: "Approve everything",
        }),
      ),
      Effect.provide(Mcp.layer),
      Effect.provideService(Schedules.ScheduledTaskService, racing),
      Effect.flip,
    );
    expect(raced.message).toContain("GitHub recipe");
    expect((yield* schedules.list()).tasks.map((task) => task.prompt)).toEqual([
      "Review",
      "Review",
    ]);

    const doomed = yield* mcp.scheduleTask(client, { ...request, clientRequestId: "request-3" });
    const racingDelete = {
      ...schedules,
      list: () =>
        schedules
          .list()
          .pipe(Effect.tap(() => makeRecipe(doomed.scheduledTaskId).pipe(Effect.orDie))),
    };
    const kept = yield* Mcp.OrchestratorMcpService.pipe(
      Effect.flatMap((racer) =>
        racer.deleteScheduledTask(client, { scheduledTaskId: doomed.scheduledTaskId }),
      ),
      Effect.provide(Mcp.layer),
      Effect.provideService(Schedules.ScheduledTaskService, racingDelete),
      Effect.flip,
    );
    expect(kept.message).toContain("GitHub recipe");
    expect((yield* schedules.list()).tasks.map((task) => task.github !== undefined)).toEqual([
      true,
      true,
      true,
    ]);
  }).pipe(Effect.provide(recipeLayer)),
);

it.effect("schedule_task from a member's run stores that member on the task", () =>
  Effect.gen(function* () {
    const schedules = yield* Schedules.ScheduledTaskService;
    const result = yield* Effect.gen(function* () {
      const mcp = yield* Mcp.OrchestratorMcpService;
      return yield* mcp.scheduleTask(client, {
        projectId: ProjectId.make("project"),
        prompt: "Member relay.",
        schedule: { type: "interval", everyMs: 60_000 },
      });
    }).pipe(
      Effect.provide(Mcp.layer),
      Effect.provideService(McpWriteProvenance.McpWriteDispatch, Option.some("member:bea")),
    );
    const stored = (yield* schedules.list()).tasks.find(
      (task) => task.id === result.scheduledTaskId,
    );
    expect(stored?.requestedByMemberId).toBe("member:bea");
  }).pipe(Effect.provide(recipeLayer)),
);
