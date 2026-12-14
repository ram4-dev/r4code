import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, live } from "@effect/vitest";
import {
  BOARD_AGENT_REPLY_LIMIT,
  BOARD_READ_MAX_LIMIT,
  BOARD_OWNER_PARTICIPANT_ID,
  boardBotParticipantId,
  boardMemberParticipantId,
  boardThreadParticipantId,
  type BoardPostId,
  type BoardPostInput,
  ProjectId,
  type ProjectBotCreateInput,
  ProviderInstanceId,
  ThreadId,
  UNATTRIBUTABLE_MEMBER_ID,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ProjectMemberGrants from "../auth/ProjectMemberGrants.ts";
import * as ProjectBotRegistry from "../bots/ProjectBotRegistry.ts";
import * as ProjectBots from "../bots/ProjectBots.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { PersistenceSqlError } from "../persistence/Errors.ts";
import * as Repository from "../persistence/ProjectBoard.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectBoard from "./ProjectBoard.ts";

const projectA = ProjectId.make("project:a");
const projectB = ProjectId.make("project:b");
const reviewer = ThreadId.make("thread:reviewer");
const builder = ThreadId.make("thread:builder");
const outsider = ThreadId.make("thread:outsider");
const threads = new Map([
  [reviewer, { projectId: projectA, title: "Review the login fix" }],
  [builder, { projectId: projectA, title: "Build the login fix" }],
  [outsider, { projectId: projectB, title: "Other project work" }],
]);
const sends: Array<ThreadManagement.ThreadManagementSendInput> = [];
/** Every wake attempt, accepted or deduplicated, so a test can see each use of the deterministic id. */
const wakeAttempts: Array<{ readonly threadId: ThreadId; readonly messageId: string }> = [];
/** The run each thread is in, as the message that started it; a wake queues its own run. */
const activeRuns = new Map<ThreadId, { userMessageId: string; requestedByMemberId?: string }>();

const layerBoardWith = (
  repository: Layer.Layer<Repository.ProjectBoardRepository, never, SqlClient.SqlClient>,
  failingSends: Set<ThreadId> = new Set(),
) =>
  Layer.effect(ProjectBoard.ProjectBoard, ProjectBoard.make).pipe(
    Layer.provideMerge(repository),
    Layer.provideMerge(ProjectBots.layer),
    Layer.provideMerge(ProjectBotRegistry.layer),
    Layer.provideMerge(ProjectMemberGrants.layerGrants),
    Layer.provide(Layer.mock(ThreadLaunch.ThreadLaunchService)({})),
    Layer.provide(
      Layer.mock(ProjectStore.ProjectStoreV2)({
        getShell: (projectId) =>
          Effect.succeed(
            projectId === projectA || projectId === projectB
              ? Option.some({ id: projectId, title: `Project ${projectId}` } as never)
              : Option.none(),
          ),
      }),
    ),
    Layer.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        listProjectThreads: (input) =>
          Effect.succeed(
            [...threads]
              .filter(([, thread]) => thread.projectId === input.projectId)
              .map(([id, thread]) => ({ id, ...thread }) as never),
          ),
        getThreadShell: (threadId) => {
          const thread = threads.get(threadId);
          return Effect.succeed(
            thread === undefined
              ? null
              : ({
                  id: threadId,
                  ...thread,
                  archivedAt: null,
                  deletedAt: null,
                  activeRunId: activeRuns.has(threadId) ? `run:${threadId}` : null,
                } as never),
          );
        },
        getProjectThreadRecords: (input) => {
          const run = activeRuns.get(input.threadId);
          return Effect.succeed({
            runs: run === undefined ? [] : [{ id: `run:${input.threadId}`, ...run }],
          } as never);
        },
        sendToThread: (input) =>
          Effect.suspend(() => {
            wakeAttempts.push({ threadId: input.threadId, messageId: input.messageId });
            return failingSends.has(input.threadId)
              ? Effect.fail(new Error(`the send to ${input.threadId} failed`) as never)
              : Effect.sync(() => {
                  if (sends.some((send) => send.messageId === input.messageId)) return {} as never;
                  sends.push(input);
                  activeRuns.set(input.threadId, {
                    userMessageId: input.messageId,
                    ...(input.requestedByMemberId === undefined
                      ? {}
                      : { requestedByMemberId: input.requestedByMemberId }),
                  });
                  return {} as never;
                });
          }),
      }),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-project-board-test-" })),
  );

const layerBoard = layerBoardWith(Repository.layer);

/** The platform layer the shared suite gets, for tests that need a live clock to retry. */
const liveLayer = Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer);

/** Delegates to the real repository, failing the chosen calls while the predicate says so. */
const failingRepository = (faults: {
  readonly get?: (call: number) => boolean;
  readonly setDeliveryStatus?: (call: number) => boolean;
  /** Runs before the chosen read; the test resolves it to let that delivery continue. */
  readonly blockGet?: (call: number) => Effect.Effect<void> | undefined;
}) =>
  Layer.effect(
    Repository.ProjectBoardRepository,
    Effect.gen(function* () {
      const repository = yield* Repository.ProjectBoardRepository;
      let gets = 0;
      let statuses = 0;
      return Repository.ProjectBoardRepository.of({
        ...repository,
        get: (postId) =>
          Effect.suspend(() => {
            const call = ++gets;
            const read = () =>
              faults.get?.(call) === true
                ? Effect.fail(new PersistenceSqlError({ operation: "ProjectBoard.get" }))
                : repository.get(postId);
            const blocked = faults.blockGet?.(call);
            return blocked === undefined ? read() : Effect.flatMap(blocked, read);
          }),
        setDeliveryStatus: (input) =>
          Effect.suspend(() =>
            faults.setDeliveryStatus?.(++statuses) === true
              ? Effect.fail(
                  new PersistenceSqlError({ operation: "ProjectBoard.setDeliveryStatus" }),
                )
              : repository.setDeliveryStatus(input),
          ),
      });
    }),
  ).pipe(Layer.provide(Repository.layer));

const botInput: ProjectBotCreateInput = {
  projectId: projectA,
  name: "Review Bot",
  instructions: "Review diffs and answer on the board.",
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-haiku" },
  runtimeMode: "approval-required",
  interactionMode: "default",
  toolOverrides: { mcpServers: { github: true } },
  credentialRefs: ["GITHUB_TOKEN"],
  maxConcurrentRuns: 1,
};

const postInput = (
  clientPostId: string,
  text: string,
  mentions: BoardPostInput["mentions"],
  projectId = projectA,
): BoardPostInput => ({ projectId, clientPostId, text, mentions });

/** Waits for the wakes a post started; they run after the post's commit. */
const settled = Effect.flatMap(ProjectBoard.ProjectBoard, (board) => board.deliverPending());

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))("ProjectBoard", (it) => {
  it.effect("a resent post is stored once and wakes only the mentioned agent once", () =>
    Effect.gen(function* () {
      sends.length = 0;
      const board = yield* ProjectBoard.ProjectBoard;
      const grants = yield* ProjectMemberGrants.ProjectMemberGrants;
      yield* grants.write("ana", {
        name: "Ana",
        createdAt: "2026-12-09T00:00:00.000Z",
        roles: new Map([[projectA, "viewer"]]),
      });
      const input = postInput("client-1", "@ana @review-the-login-fix please check", [
        boardMemberParticipantId("ana"),
        boardThreadParticipantId(reviewer),
      ]);
      const first = yield* board.post({ kind: "owner" }, input);
      // The acknowledgement was lost; the client sends the same post again.
      const second = yield* board.post({ kind: "owner" }, input);
      yield* settled;

      expect(second.postId).toBe(first.postId);
      const page = yield* board.read({ projectId: projectA });
      expect(page.posts.map((post) => post.postId)).toEqual([first.postId]);
      expect(page.posts[0]!.deliveries).toEqual([
        { recipient: boardMemberParticipantId("ana"), name: "Ana", status: "notified" },
        {
          recipient: boardThreadParticipantId(reviewer),
          name: "Review the login fix",
          status: "woken",
        },
      ]);
      expect(sends.map((send) => send.threadId)).toEqual([reviewer]);
      expect(sends[0]!.requestedByMemberId).toBeUndefined();
      expect(sends[0]!.text).toContain("please check");
    }).pipe(Effect.provide(layerBoard)),
  );

  it.effect("a member's wake runs as that member, and a viewer cannot wake agents", () =>
    Effect.gen(function* () {
      sends.length = 0;
      const board = yield* ProjectBoard.ProjectBoard;
      const grants = yield* ProjectMemberGrants.ProjectMemberGrants;
      yield* grants.write("ana", {
        name: "Ana",
        createdAt: "2026-12-09T00:00:00.000Z",
        roles: new Map([[projectA, "viewer"]]),
      });
      yield* grants.write("bea", {
        name: "Bea",
        createdAt: "2026-12-09T00:00:00.000Z",
        roles: new Map([[projectA, "editor"]]),
      });
      const mentionBuilder = [boardThreadParticipantId(builder)];
      yield* board.post(
        { kind: "member", memberId: "bea" },
        postInput("bea-1", "go", mentionBuilder),
      );
      const fromViewer = yield* board.post(
        { kind: "member", memberId: "ana" },
        postInput("ana-1", "go too", mentionBuilder),
      );
      yield* settled;

      expect(sends.map((send) => [send.threadId, send.requestedByMemberId])).toEqual([
        [builder, "bea"],
      ]);
      expect(fromViewer.deliveries.map((delivery) => delivery.status)).toEqual(["refused"]);
    }).pipe(Effect.provide(layerBoard)),
  );

  it.effect("wakes left pending by a restart are sent, except a removed member's", () =>
    Effect.gen(function* () {
      sends.length = 0;
      const repository = yield* Repository.ProjectBoardRepository;
      const grants = yield* ProjectMemberGrants.ProjectMemberGrants;
      yield* grants.write("bea", {
        name: "Bea",
        createdAt: "2026-12-09T00:00:00.000Z",
        roles: new Map([[projectA, "editor"]]),
      });
      const pendingPost = (memberId: string) =>
        repository.insert({
          postId: `board-post:${memberId}` as BoardPostId,
          projectId: projectA,
          clientPostId: `${memberId}-1`,
          author: boardMemberParticipantId(memberId),
          authorName: memberId,
          text: "wake",
          hop: 0,
          requestedByMemberId: memberId,
          createdAt: "2026-12-09T00:00:00.000Z",
          deliveries: [
            { recipient: boardThreadParticipantId(builder), name: "Build", status: "pending" },
          ],
        });
      yield* pendingPost("bea");
      // Cid was removed while the server was down.
      yield* pendingPost("cid");
      yield* settled;

      expect(sends.map((send) => send.requestedByMemberId)).toEqual(["bea"]);
      const board = yield* ProjectBoard.ProjectBoard;
      const page = yield* board.read({ projectId: projectA });
      expect(page.posts.map((post) => [post.authorName, post.deliveries[0]!.status])).toEqual([
        ["bea", "woken"],
        ["cid", "refused"],
      ]);
    }).pipe(Effect.provide(layerBoard)),
  );

  it.effect("agents answering each other stop waking at the reply limit", () =>
    Effect.gen(function* () {
      sends.length = 0;
      const board = yield* ProjectBoard.ProjectBoard;
      yield* board.post(
        { kind: "owner" },
        postInput("chain-0", "start", [boardThreadParticipantId(reviewer)]),
      );
      yield* settled;
      const hops: Array<number> = [];
      const statuses: Array<string> = [];
      for (let turn = 1; turn <= BOARD_AGENT_REPLY_LIMIT; turn++) {
        const [from, to] = turn % 2 === 1 ? [reviewer, builder] : [builder, reviewer];
        const reply = yield* board.post(
          { kind: "agent", threadId: from },
          postInput(`chain-${turn}`, "reply", [boardThreadParticipantId(to)]),
        );
        yield* settled;
        hops.push(reply.hop);
        const stored = (yield* board.read({ projectId: projectA })).posts.find(
          (post) => post.postId === reply.postId,
        );
        statuses.push(stored!.deliveries[0]!.status);
      }
      expect(hops).toEqual([1, 2, 3]);
      expect(statuses).toEqual(["woken", "woken", "held"]);
      // A person mentioning the agent again starts a new chain.
      const restart = yield* board.post(
        { kind: "owner" },
        postInput("chain-restart", "again", [boardThreadParticipantId(builder)]),
      );
      expect(restart.hop).toBe(0);
    }).pipe(Effect.provide(layerBoard)),
  );

  it.effect("an agent's post continues the run it is in, not an older wake", () =>
    Effect.gen(function* () {
      sends.length = 0;
      const board = yield* ProjectBoard.ProjectBoard;
      const grants = yield* ProjectMemberGrants.ProjectMemberGrants;
      yield* grants.write("bea", {
        name: "Bea",
        createdAt: "2026-12-09T00:00:00.000Z",
        roles: new Map([[projectA, "editor"]]),
      });
      yield* board.post(
        { kind: "member", memberId: "bea" },
        postInput("run-1", "go", [boardThreadParticipantId(reviewer)]),
      );
      yield* settled;
      const answer = yield* board.post(
        { kind: "agent", threadId: reviewer },
        postInput("run-2", "done", [boardThreadParticipantId(builder)]),
      );
      yield* settled;
      expect(answer.hop).toBe(1);
      expect(sends.at(-1)?.requestedByMemberId).toBe("bea");

      // The owner then writes in the reviewer's own thread: a new chain, sent as nobody's member.
      activeRuns.set(reviewer, { userMessageId: "message:owner-direct" });
      const fromOwnerRun = yield* board.post(
        { kind: "agent", threadId: reviewer },
        postInput("run-3", "again", [boardThreadParticipantId(builder)]),
      );
      yield* settled;
      expect(fromOwnerRun.hop).toBe(0);
      expect(sends.at(-1)?.requestedByMemberId).toBeUndefined();

      // Bea sends a message whose id copies the owner's wake: the run stays hers.
      activeRuns.set(reviewer, {
        userMessageId: `board:${fromOwnerRun.postId}:${reviewer}`,
        requestedByMemberId: "bea",
      });
      yield* board.post(
        { kind: "agent", threadId: reviewer },
        postInput("run-4", "forged", [boardThreadParticipantId(builder)]),
      );
      yield* settled;
      expect(sends.at(-1)?.requestedByMemberId).toBe("bea");
    }).pipe(Effect.provide(layerBoard)),
  );

  it.effect("an active run's unattributable marker is preserved on its post", () =>
    Effect.gen(function* () {
      sends.length = 0;
      const board = yield* ProjectBoard.ProjectBoard;
      const repository = yield* Repository.ProjectBoardRepository;
      activeRuns.set(reviewer, {
        userMessageId: "message:agent-relay",
        requestedByMemberId: UNATTRIBUTABLE_MEMBER_ID,
      });
      const posted = yield* board.post(
        { kind: "agent", threadId: reviewer },
        postInput("marker-run", "reply", [boardThreadParticipantId(builder)]),
      );
      yield* settled;

      const stored = yield* repository.read({ projectId: projectA, limit: 50 });
      expect(stored.posts.find((post) => post.postId === posted.postId)?.requestedByMemberId).toBe(
        UNATTRIBUTABLE_MEMBER_ID,
      );
      expect(sends).toEqual([]);
      activeRuns.delete(reviewer);
    }).pipe(Effect.provide(layerBoard)),
  );

  it.effect("an agent's post with no active run starts an unattributable chain", () =>
    Effect.gen(function* () {
      sends.length = 0;
      const board = yield* ProjectBoard.ProjectBoard;
      const repository = yield* Repository.ProjectBoardRepository;
      activeRuns.delete(reviewer);
      const posted = yield* board.post(
        { kind: "agent", threadId: reviewer },
        postInput("no-active-run", "reply", [boardThreadParticipantId(builder)]),
      );
      yield* settled;

      const stored = yield* repository.read({ projectId: projectA, limit: 50 });
      expect(stored.posts.find((post) => post.postId === posted.postId)?.requestedByMemberId).toBe(
        UNATTRIBUTABLE_MEMBER_ID,
      );
      const page = yield* board.read({ projectId: projectA });
      expect(page.posts.find((post) => post.postId === posted.postId)?.deliveries[0]?.status).toBe(
        "refused",
      );
      expect(sends).toEqual([]);
    }).pipe(Effect.provide(layerBoard)),
  );

  it.effect("only the project's own participants can be mentioned", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const error = yield* board
        .post({ kind: "owner" }, postInput("x-1", "hi", [boardThreadParticipantId(outsider)]))
        .pipe(Effect.flip);
      expect(error.reason).toBe("unknown_participant");
      const participants = yield* board.participants({ kind: "owner" }, { projectId: projectB });
      expect(participants.participants.map((participant) => participant.id)).toEqual([
        BOARD_OWNER_PARTICIPANT_ID,
        boardThreadParticipantId(outsider),
      ]);
    }).pipe(Effect.provide(layerBoard)),
  );

  it.effect("a subscriber sees the newest page and then each later post", () =>
    Effect.gen(function* () {
      const board = yield* ProjectBoard.ProjectBoard;
      const pageSeen = yield* Deferred.make<void>();
      const fiber = yield* board.subscribe({ projectId: projectB }).pipe(
        Stream.tap((item) =>
          item.kind === "page" ? Deferred.succeed(pageSeen, undefined) : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(pageSeen);
      const posted = yield* board.post(
        { kind: "owner" },
        postInput("sub-1", "hello", [], projectB),
      );
      const items = yield* Fiber.join(fiber);
      expect(items.map((item) => item.kind)).toEqual(["page", "post"]);
      expect(items[1]!.kind === "post" && items[1]!.post.postId).toBe(posted.postId);

      // Resuming from a cursor brings every post after it, not one page of them.
      for (let index = 0; index < BOARD_READ_MAX_LIMIT + 20; index++) {
        yield* board.post({ kind: "owner" }, postInput(`resume-${index}`, "more", [], projectB));
      }
      const resumed = yield* board
        .subscribe({ projectId: projectB, afterSequence: posted.sequence })
        .pipe(Stream.take(1), Stream.runCollect);
      expect(resumed[0]!.kind === "page" && resumed[0]!.page.posts.length).toBe(
        BOARD_READ_MAX_LIMIT + 20,
      );
    }).pipe(Effect.provide(layerBoard)),
  );

  live("a transient store failure retries and each recipient is woken once", () => {
    const faults = failingRepository({
      get: (call) => call === 1,
      setDeliveryStatus: (call) => call === 1,
    });
    return Effect.gen(function* () {
      sends.length = 0;
      const board = yield* ProjectBoard.ProjectBoard;
      yield* board.post(
        { kind: "owner" },
        postInput("client-transient", "check", [
          boardThreadParticipantId(reviewer),
          boardThreadParticipantId(builder),
        ]),
      );
      yield* settled;

      const page = yield* board.read({ projectId: projectA });
      expect(page.posts[0]!.deliveries.map((delivery) => delivery.status)).toEqual([
        "woken",
        "woken",
      ]);
      expect(sends.map((send) => send.threadId)).toEqual([reviewer, builder]);
    }).pipe(Effect.provide(layerBoardWith(faults).pipe(Layer.provide(liveLayer))));
  });

  live(
    "a pending delivery whose status write failed is relaunched on resend without a second wake or run",
    () => {
      const broken = { status: true };
      let statusAttempts = 0;
      const faults = failingRepository({
        setDeliveryStatus: () => {
          statusAttempts++;
          return broken.status;
        },
      });
      return Effect.gen(function* () {
        sends.length = 0;
        const board = yield* ProjectBoard.ProjectBoard;
        const bots = yield* ProjectBots.ProjectBots;
        const bot = yield* bots.create(ProjectBots.OWNER_ACTOR, botInput);
        yield* bots.setStatus(ProjectBots.OWNER_ACTOR, {
          projectId: projectA,
          botId: bot.botId,
          status: "paused",
        });
        const input = postInput("client-status", "check", [
          boardThreadParticipantId(reviewer),
          boardBotParticipantId(bot.botId),
        ]);
        const first = yield* board.post({ kind: "owner" }, input);
        yield* settled;

        expect(statusAttempts).toBeGreaterThan(1);
        const pending = yield* board.read({ projectId: projectA });
        expect(pending.posts[0]!.deliveries.map((delivery) => delivery.status)).toEqual([
          "pending",
          "pending",
        ]);

        broken.status = false;
        const second = yield* board.post({ kind: "owner" }, input);
        yield* settled;

        expect(second.postId).toBe(first.postId);
        const page = yield* board.read({ projectId: projectA });
        expect(page.posts[0]!.deliveries.map((delivery) => delivery.status)).toEqual([
          "woken",
          "woken",
        ]);
        expect(sends.map((send) => send.threadId)).toEqual([reviewer]);
        expect((yield* bots.snapshot(projectA)).runs).toHaveLength(1);
      }).pipe(Effect.provide(layerBoardWith(faults).pipe(Layer.provide(liveLayer))));
    },
  );

  live("a resend relaunches a pending delivery after its wake failed", () => {
    const broken = { status: true };
    const failingSends = new Set<ThreadId>([reviewer]);
    const faults = failingRepository({ setDeliveryStatus: () => broken.status });
    return Effect.gen(function* () {
      sends.length = 0;
      const board = yield* ProjectBoard.ProjectBoard;
      const input = postInput("client-wake", "check", [boardThreadParticipantId(reviewer)]);
      const first = yield* board.post({ kind: "owner" }, input);
      yield* settled;

      const pending = yield* board.read({ projectId: projectA });
      expect(pending.posts[0]!.deliveries.map((delivery) => delivery.status)).toEqual(["pending"]);
      expect(sends).toHaveLength(0);

      failingSends.delete(reviewer);
      broken.status = false;
      const second = yield* board.post({ kind: "owner" }, input);
      yield* settled;

      expect(second.postId).toBe(first.postId);
      const page = yield* board.read({ projectId: projectA });
      expect(page.posts[0]!.deliveries.map((delivery) => delivery.status)).toEqual(["woken"]);
      expect(sends.map((send) => send.threadId)).toEqual([reviewer]);
    }).pipe(Effect.provide(layerBoardWith(faults, failingSends).pipe(Layer.provide(liveLayer))));
  });

  live(
    "a resend while a delivery is in flight runs one follow-up pass for what it left pending",
    () => {
      const entered = Deferred.makeUnsafe<void>();
      const release = Deferred.makeUnsafe<void>();
      let statusAttempts = 0;
      // The first delivery's status write exhausts its retries; the chained pass's write succeeds.
      const faults = failingRepository({
        blockGet: (call) =>
          call === 1
            ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)))
            : undefined,
        setDeliveryStatus: () => ++statusAttempts <= 4,
      });
      return Effect.gen(function* () {
        sends.length = 0;
        wakeAttempts.length = 0;
        const board = yield* ProjectBoard.ProjectBoard;
        const input = postInput("client-race", "check", [boardThreadParticipantId(reviewer)]);

        const first = yield* board.post({ kind: "owner" }, input);
        yield* Deferred.await(entered);

        // The resend arrives while the first delivery is still in flight; the post must not wait for it.
        const resent = yield* board.post({ kind: "owner" }, input);
        expect(resent.postId).toBe(first.postId);

        // Joins the in-flight attempt instead of starting a pass, so the resend owns the only follow-up.
        const settling = yield* Effect.forkChild(settled, { startImmediately: true });
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(settling);

        const page = yield* board.read({ projectId: projectA });
        expect(page.posts[0]!.deliveries.map((delivery) => delivery.status)).toEqual(["woken"]);
        expect(sends.map((send) => send.threadId)).toEqual([reviewer]);
        const key = `board:${first.postId}:${reviewer}`;
        expect(wakeAttempts).toEqual([
          { threadId: reviewer, messageId: key },
          { threadId: reviewer, messageId: key },
        ]);
      }).pipe(Effect.provide(layerBoardWith(faults).pipe(Layer.provide(liveLayer))));
    },
  );
});
