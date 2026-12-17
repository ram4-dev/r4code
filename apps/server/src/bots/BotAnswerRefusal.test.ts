import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  BOARD_OWNER_PARTICIPANT_ID,
  ProjectBotId,
  type ProjectBotEventKind,
  ProjectBotRunId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  UNATTRIBUTABLE_MEMBER_ID,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Repository from "../persistence/ProjectBots.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectBotRegistry from "./ProjectBotRegistry.ts";
import * as ProjectBots from "./ProjectBots.ts";

const projectId = ProjectId.make("project:bot-answer-refusal");
const at = "2026-12-09T00:00:00.000Z";

const layer = ProjectBots.layer.pipe(
  Layer.provideMerge(Repository.layer),
  Layer.provide(
    Layer.mock(ProjectBotRegistry.ProjectBotRegistry)({ publishChange: () => Effect.void }),
  ),
  Layer.provide(Layer.mock(ProjectStore.ProjectStoreV2)({})),
  Layer.provide(Layer.mock(ThreadLaunch.ThreadLaunchService)({})),
  Layer.provide(Layer.mock(ThreadManagement.ThreadManagementService)({})),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(NodePlatformCrypto.layer),
);

const seedBot = (repository: Repository.ProjectBotRepository["Service"]) =>
  repository.upsertBot(
    {
      botId: ProjectBotId.make("bot-answer"),
      projectId,
      name: "Review Bot",
      settingsJson: ProjectBotRegistry.settingsJsonOf({
        botId: ProjectBotId.make("bot-answer"),
        projectId,
        name: "Review Bot",
        instructions: "",
        modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "sonnet" },
        runtimeMode: "approval-required",
        interactionMode: "default",
        toolOverrides: {},
        credentialRefs: [],
        maxConcurrentRuns: 1,
        notes: "",
        notesVersion: 0,
        status: "active",
        createdAt: DateTime.makeUnsafe(at),
        updatedAt: DateTime.makeUnsafe(at),
      }),
      notes: "",
      notesVersion: 0,
      status: "active",
      createdAt: at,
      updatedAt: at,
    },
    event("created", null),
  );

const event = (
  kind: ProjectBotEventKind,
  runId: ProjectBotRunId | null,
): Repository.NewProjectBotEvent => ({
  botId: ProjectBotId.make("bot-answer"),
  botName: "Review Bot",
  projectId,
  kind,
  actor: BOARD_OWNER_PARTICIPANT_ID,
  actorName: "Owner",
  runId,
  detail: null,
  at,
});

const seedRun = (
  repository: Repository.ProjectBotRepository["Service"],
  options: {
    readonly runId: string;
    readonly threadId: ThreadId;
    readonly requestedByMemberId: string | null;
    readonly status: "running" | "completed";
  },
) =>
  Effect.gen(function* () {
    const runId = ProjectBotRunId.make(options.runId);
    yield* repository.insertRun(
      {
        runId,
        botId: ProjectBotId.make("bot-answer"),
        projectId,
        postId: null,
        invokedBy: BOARD_OWNER_PARTICIPANT_ID,
        invokedByName: "Owner",
        requestedByMemberId: options.requestedByMemberId,
        hop: 0,
        prompt: "Review.",
        createdBy: "user",
        queuedAt: at,
      },
      event("invoked", runId),
    );
    yield* repository.transitionRun({
      runId,
      from: "queued",
      to: "running",
      threadId: options.threadId,
      notesVersion: 0,
      startedAt: at,
      event: event("run_started", runId),
    });
    if (options.status === "completed") {
      yield* repository.transitionRun({
        runId,
        from: "running",
        to: "completed",
        endedAt: at,
        event: event("run_ended", runId),
      });
    }
  });

it.effect("only the run's mentioner or the owner can answer a bot run", () =>
  Effect.gen(function* () {
    const bots = yield* ProjectBots.ProjectBots;
    const repository = yield* Repository.ProjectBotRepository;
    yield* seedBot(repository);
    const memberRunThread = ThreadId.make("thread:member-run");
    yield* seedRun(repository, {
      runId: "bot-run:member",
      threadId: memberRunThread,
      requestedByMemberId: "bea",
      status: "running",
    });
    const ownerRunThread = ThreadId.make("thread:owner-run");
    yield* seedRun(repository, {
      runId: "bot-run:owner",
      threadId: ownerRunThread,
      requestedByMemberId: null,
      status: "running",
    });
    const markerRunThread = ThreadId.make("thread:marker-run");
    yield* seedRun(repository, {
      runId: "bot-run:marker",
      threadId: markerRunThread,
      requestedByMemberId: UNATTRIBUTABLE_MEMBER_ID,
      status: "running",
    });
    const endedRunThread = ThreadId.make("thread:ended-run");
    yield* seedRun(repository, {
      runId: "bot-run:ended",
      threadId: endedRunThread,
      requestedByMemberId: "bea",
      status: "completed",
    });

    expect(yield* bots.answerRefusal(ThreadId.make("thread:no-run"), { kind: "owner" })).toEqual(
      Option.none(),
    );
    expect(yield* bots.answerRefusal(memberRunThread, { kind: "owner" })).toEqual(Option.none());
    expect(yield* bots.answerRefusal(memberRunThread, { kind: "member", memberId: "bea" })).toEqual(
      Option.none(),
    );
    expect(
      yield* bots.answerRefusal(memberRunThread, { kind: "member", memberId: "beto" }),
    ).toEqual(Option.some(ProjectBotRegistry.BOT_ANSWER_OTHER_MEMBER));
    expect(
      yield* bots.answerRefusal(memberRunThread, {
        kind: "member",
        memberId: UNATTRIBUTABLE_MEMBER_ID,
      }),
    ).toEqual(Option.some(ProjectBotRegistry.BOT_ANSWER_OTHER_MEMBER));

    expect(yield* bots.answerRefusal(ownerRunThread, { kind: "owner" })).toEqual(Option.none());
    expect(yield* bots.answerRefusal(ownerRunThread, { kind: "member", memberId: "bea" })).toEqual(
      Option.some(ProjectBotRegistry.BOT_ANSWER_OTHER_MEMBER),
    );

    expect(yield* bots.answerRefusal(markerRunThread, { kind: "owner" })).toEqual(Option.none());
    for (const memberId of [UNATTRIBUTABLE_MEMBER_ID, "bea"]) {
      expect(yield* bots.answerRefusal(markerRunThread, { kind: "member", memberId })).toEqual(
        Option.some(ProjectBotRegistry.BOT_ANSWER_OTHER_MEMBER),
      );
    }

    expect(yield* bots.answerRefusal(endedRunThread, { kind: "owner" })).toEqual(
      Option.some(ProjectBotRegistry.BOT_ANSWER_RUN_ENDED),
    );
    expect(yield* bots.answerRefusal(endedRunThread, { kind: "member", memberId: "bea" })).toEqual(
      Option.some(ProjectBotRegistry.BOT_ANSWER_RUN_ENDED),
    );
  }).pipe(Effect.provide(layer)),
);
