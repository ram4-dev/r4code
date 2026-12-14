import {
  type AuthEnvironmentScope,
  clientRpcRequiredScopes,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CommandId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2ShellStreamItem,
  ProjectId,
  type ProjectMemberRole,
  type ServerSettings,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as RpcTest from "effect/rpc/RpcTest";

import type { MemberEntry } from "./ProjectMemberGrants.ts";
import { PROJECT_MEMBER_SCOPES } from "./ProjectMemberGrants.ts";
import * as ProjectMemberRpc from "./ProjectMemberRpc.ts";
import * as RpcAuthorization from "./RpcAuthorization.ts";

const projectA = ProjectId.make("project:a");
const projectB = ProjectId.make("project:b");
const threadA = ThreadId.make("thread:a");
const threadB = ThreadId.make("thread:b");
const threadProjects = new Map([
  [threadA, projectA],
  [threadB, projectB],
]);

const memberContext = (
  roles: ReadonlyArray<readonly [ProjectId, ProjectMemberRole]> | undefined,
): ProjectMemberRpc.MemberRpcContext => ({
  member: () =>
    Effect.succeed(
      roles === undefined
        ? Option.none<MemberEntry>()
        : Option.some({
            name: "member",
            createdAt: "2026-01-01T00:00:00.000Z",
            roles: new Map(roles),
          }),
    ),
  threadProjects: (threadIds) =>
    Effect.succeed(
      new Map(
        threadIds.flatMap((threadId) => {
          const projectId = threadProjects.get(threadId);
          return projectId === undefined ? [] : [[threadId, projectId] as const];
        }),
      ),
    ),
});

const message = (threadId: ThreadId, extra: Partial<OrchestrationV2Command> = {}) =>
  ({
    type: "message.dispatch",
    commandId: CommandId.make(`send:${threadId}`),
    threadId,
    messageId: MessageId.make(`message:${threadId}`),
    text: "hello",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
    ...extra,
  }) as OrchestrationV2Command;

describe("member RPC authorization", () => {
  const tested = [
    ORCHESTRATION_V2_WS_METHODS.getTurnItem,
    ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
  ] as const;
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (
        tag,
      ): tag is Exclude<
        keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
        (typeof tested)[number]
      > => !(tested as ReadonlyArray<string>).includes(tag),
    ),
  );

  const actors = {
    // Two people sharing project A with different roles; only the editor also reaches B.
    editor: [
      [projectA, "editor"],
      [projectB, "viewer"],
    ],
    viewer: [[projectA, "viewer"]],
    removed: undefined,
  } satisfies Record<string, ReadonlyArray<readonly [ProjectId, ProjectMemberRole]> | undefined>;

  it.effect.each([
    { actor: "editor", threadId: threadA, read: true, operate: true },
    { actor: "editor", threadId: threadB, read: true, operate: false },
    { actor: "viewer", threadId: threadA, read: true, operate: false },
    { actor: "viewer", threadId: threadB, read: false, operate: false },
    { actor: "removed", threadId: threadA, read: false, operate: false },
    { actor: "editor", threadId: ThreadId.make("thread:deleted"), read: false, operate: false },
  ] as const)(
    "$actor on $threadId reads: $read, runs: $operate",
    ({ actor, threadId, read, operate }) =>
      Effect.gen(function* () {
        const handled: Array<string> = [];
        const context = memberContext(actors[actor]);
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.mergeAll(
              group.toLayerHandler(ORCHESTRATION_V2_WS_METHODS.getTurnItem, () =>
                Effect.sync(() => {
                  handled.push("read");
                  return { item: null };
                }),
              ),
              group.toLayerHandler(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, () =>
                Effect.sync(() => {
                  handled.push("operate");
                  return { sequence: 1 };
                }),
              ),
              RpcAuthorization.layer(PROJECT_MEMBER_SCOPES, undefined, (method, payload, scopes) =>
                ProjectMemberRpc.authorizeMemberRpc(context, method, payload, scopes),
              ),
            ),
          ),
        );

        const readResult = yield* client[ORCHESTRATION_V2_WS_METHODS.getTurnItem]({
          threadId,
          itemId: TurnItemId.make("turn-item:member"),
        }).pipe(Effect.flip, Effect.option);
        const operateResult = yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
          message(threadId),
        ).pipe(Effect.flip, Effect.option);

        expect(Option.isNone(readResult)).toBe(read);
        expect(Option.isNone(operateResult)).toBe(operate);
        if (!read) {
          expect(Option.getOrThrow(readResult)).toMatchObject({
            _tag: "EnvironmentAuthorizationError",
            requiredScope: AuthOrchestrationReadScope,
          });
        }
        if (!operate) {
          expect(Option.getOrThrow(operateResult)).toMatchObject({
            _tag: "EnvironmentAuthorizationError",
            requiredScope: AuthOrchestrationOperateScope,
          });
        }
        expect(handled).toEqual([...(read ? ["read"] : []), ...(operate ? ["operate"] : [])]);
      }).pipe(Effect.scoped),
  );

  it.effect("a viewer cannot answer a runtime request and an editor can", () =>
    Effect.gen(function* () {
      const handled: Array<string> = [];
      const clientFor = (roles: ReadonlyArray<readonly [ProjectId, ProjectMemberRole]>) =>
        RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.mergeAll(
              group.toLayerHandler(ORCHESTRATION_V2_WS_METHODS.getTurnItem, () =>
                Effect.succeed({ item: null }),
              ),
              group.toLayerHandler(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, () =>
                Effect.sync(() => {
                  handled.push("answer");
                  return { sequence: 1 };
                }),
              ),
              RpcAuthorization.layer(PROJECT_MEMBER_SCOPES, undefined, (method, payload, scopes) =>
                ProjectMemberRpc.authorizeMemberRpc(memberContext(roles), method, payload, scopes),
              ),
            ),
          ),
        );
      const answer = {
        type: "runtime-request.respond" as const,
        commandId: CommandId.make("command:answer"),
        threadId: threadA,
        requestId: RuntimeRequestId.make("request:approval"),
        decision: "accept" as const,
      };

      // A viewer reads the thread but changes nothing, so the answer never reaches its handler.
      const viewer = yield* clientFor(actors.viewer);
      const refused = yield* viewer[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](answer).pipe(
        Effect.flip,
      );
      expect(refused).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredScope: AuthOrchestrationOperateScope,
      });
      expect(handled).toEqual([]);

      const editor = yield* clientFor(actors.editor);
      yield* editor[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](answer);
      expect(handled).toEqual(["answer"]);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    { name: "a method no rule names", method: WS_METHODS.projectsMutate, payload: {} },
    {
      name: "a workflow script read, whose path no thread binds",
      method: ORCHESTRATION_V2_WS_METHODS.getWorkflowScript,
      payload: { threadId: threadA, scriptPath: "workflow.js" },
    },
    {
      name: "a metadata update that queues a continuation",
      method: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      payload: {
        type: "thread.metadata.update",
        commandId: CommandId.make("continue"),
        threadId: threadA,
        continuation: { messageId: MessageId.make("continue"), text: "go on" },
      },
    },
    {
      name: "a message sent on behalf of another thread",
      method: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      payload: message(threadA, { senderThreadId: threadB } as Partial<OrchestrationV2Command>),
    },
    {
      name: "a thread pinned to a checkout",
      method: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      payload: {
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId: ThreadId.make("thread:new"),
        projectId: projectA,
        worktreePath: "/elsewhere",
        branch: null,
      },
    },
    {
      name: "a launch into an existing worktree",
      method: ORCHESTRATION_V2_WS_METHODS.launchThread,
      payload: {
        projectId: projectA,
        workspaceStrategy: { type: "existing_worktree", worktreePath: "/elsewhere" },
      },
    },
  ])("refuses an editor $name", ({ method, payload }) =>
    Effect.gen(function* () {
      const error = yield* ProjectMemberRpc.authorizeMemberRpc(
        memberContext([[projectA, "editor"]]),
        method,
        payload,
        [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      ).pipe(Effect.flip);
      expect(error._tag).toBe("EnvironmentAuthorizationError");
    }),
  );

  it.effect("lets an editor launch a fresh thread only in its own project", () =>
    Effect.gen(function* () {
      const context = memberContext([[projectA, "editor"]]);
      const launch = (projectId: ProjectId) =>
        ProjectMemberRpc.authorizeMemberRpc(
          context,
          ORCHESTRATION_V2_WS_METHODS.launchThread,
          { projectId, workspaceStrategy: { type: "local" } },
          [AuthOrchestrationOperateScope],
        );
      yield* launch(projectA);
      expect((yield* launch(projectB).pipe(Effect.flip))._tag).toBe(
        "EnvironmentAuthorizationError",
      );
    }),
  );
});

describe("member shell filter", () => {
  const shell = (id: ThreadId, projectId: ProjectId) => ({ id, projectId }) as never;
  const project = (id: ProjectId) => ({ id }) as never;

  it("hides other projects and their thread updates and removals", () => {
    const narrow = ProjectMemberRpc.makeMemberShellFilter((projectId) => projectId === projectA);
    const snapshot = narrow({
      kind: "snapshot",
      snapshot: {
        projects: [project(projectA), project(projectB)],
        threads: [shell(threadA, projectA), shell(threadB, projectB)],
        archivedThreads: [],
      },
    } as unknown as OrchestrationV2ShellStreamItem);
    expect(snapshot).toMatchObject({
      snapshot: { projects: [{ id: projectA }], threads: [{ id: threadA }] },
    });
    expect(
      narrow({ kind: "thread.updated", thread: shell(threadB, projectB) } as never),
    ).toBeUndefined();
    expect(narrow({ kind: "thread.removed", threadId: threadB } as never)).toBeUndefined();
    expect(narrow({ kind: "project.removed", projectId: projectB } as never)).toBeUndefined();
    expect(narrow({ kind: "thread.removed", threadId: threadA } as never)).toBeDefined();
    expect(
      narrow({
        kind: "thread.updated",
        sequence: 7,
        location: "active",
        thread: shell(threadA, projectB),
      } as never),
    ).toEqual({ kind: "thread.removed", sequence: 7, location: "active", threadId: threadA });
  });

  it("keeps other projects' roots out of a resolved-identity snapshot", () => {
    const narrow = ProjectMemberRpc.makeMemberShellFilter((projectId) => projectId === projectA);
    const enrichment = narrow({
      kind: "snapshot",
      snapshot: {
        projects: [
          { id: projectA, workspaceRoot: "/work/shared" },
          { id: projectB, workspaceRoot: "/work/private" },
        ],
        threads: [],
        archivedThreads: [],
      },
      resolvedRepositoryIdentityRoots: ["/work/shared", "/work/private"],
    } as unknown as OrchestrationV2ShellStreamItem);
    expect(enrichment).toMatchObject({
      snapshot: { projects: [{ id: projectA }] },
      resolvedRepositoryIdentityRoots: ["/work/shared"],
    });
    expect(JSON.stringify(enrichment)).not.toContain("/work/private");
  });
});

describe("member settings", () => {
  it("keeps only the member's projects in project-keyed settings", () => {
    const settings = {
      projectAgentBrowserAccessOverrides: { [projectA]: true, [projectB]: true },
      projectScriptOverrides: { [projectA]: null, [projectB]: [] },
      projectAutoPullOverrides: { [projectB]: true },
      projectSettingsOverrides: { [projectA]: {}, [projectB]: {} },
    } as unknown as ServerSettings;
    const narrowed = ProjectMemberRpc.narrowSettingsForMember(settings, (id) => id === projectA);
    expect(Object.keys(narrowed.projectAgentBrowserAccessOverrides)).toEqual([projectA]);
    expect(Object.keys(narrowed.projectScriptOverrides)).toEqual([projectA]);
    expect(Object.keys(narrowed.projectAutoPullOverrides)).toEqual([]);
    expect(Object.keys(narrowed.projectSettingsOverrides)).toEqual([projectA]);
  });
});

describe("member thread streams", () => {
  const access = (threadProject: ProjectId): ProjectMemberRpc.MemberAccess => ({
    ...memberContext([[projectA, "viewer"]]),
    threadProjects: () => Effect.succeed(new Map([[threadA, threadProject]])),
    memberId: "ana",
    readableProjects: () => Effect.succeed(new Set([projectA])),
    awaitChange: Effect.never,
  });

  it.effect("ends an open stream once its thread moves to a project the member cannot read", () =>
    Effect.gen(function* () {
      const domainEvents = yield* Queue.unbounded<never>();
      const items = yield* Queue.unbounded<string>();
      const received: Array<string> = [];
      const first = yield* Deferred.make<void>();
      const fiber = yield* ProjectMemberRpc.streamWhileThreadReadable(
        access(projectA),
        threadA,
        Effect.succeed(Stream.fromQueue(domainEvents)),
        Stream.fromQueue(items),
      ).pipe(
        Stream.runForEach((item) =>
          Effect.sync(() => received.push(item)).pipe(
            Effect.andThen(Deferred.succeed(first, undefined)),
          ),
        ),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* Queue.offer(items, "before");
      yield* Deferred.await(first);
      yield* Queue.offer(domainEvents, {
        type: "thread.metadata-updated",
        threadId: threadA,
        payload: { id: threadA, projectId: projectB },
      } as never);
      yield* Fiber.join(fiber);
      expect(received).toEqual(["before"]);
    }).pipe(Effect.scoped),
  );

  it.effect("ends a stream whose thread moved while the stream was opening", () =>
    Effect.gen(function* () {
      const log: Array<unknown> = [];
      const move = {
        type: "thread.metadata-updated",
        threadId: threadA,
        payload: { id: threadA, projectId: projectB },
      };
      const items = yield* ProjectMemberRpc.streamWhileThreadReadable(
        {
          ...access(projectA),
          threadProjects: () =>
            Effect.sync(() => {
              log.push(move);
              return new Map([[threadA, projectA]]);
            }),
        },
        threadA,
        Effect.sync(() => {
          const cursor = log.length;
          return Stream.concat(
            Stream.suspend(() => Stream.fromIterable(log.slice(cursor) as never[])),
            Stream.never,
          );
        }),
        Stream.never,
      ).pipe(Stream.runCollect);
      expect([...items]).toEqual([]);
    }),
  );

  it.effect("fails the stream when its move watcher cannot start", () =>
    Effect.gen(function* () {
      const exit = yield* ProjectMemberRpc.streamWhileThreadReadable(
        access(projectA),
        threadA,
        Effect.fail("cursor unavailable"),
        Stream.make("item"),
      ).pipe(Stream.runCollect, Effect.flip);
      expect(exit).toBe("cursor unavailable");
    }),
  );

  it.effect("opens nothing for a thread that already left the member's projects", () =>
    Effect.gen(function* () {
      const items = yield* ProjectMemberRpc.streamWhileThreadReadable(
        access(projectB),
        threadA,
        Effect.succeed(Stream.never),
        Stream.make("leak"),
      ).pipe(Stream.runCollect);
      expect([...items]).toEqual([]);
    }),
  );
});

describe("member board authorization", () => {
  const roles = {
    editor: [[projectA, "editor"]],
    viewer: [[projectA, "viewer"]],
  } satisfies Record<string, ReadonlyArray<readonly [ProjectId, ProjectMemberRole]>>;

  it.effect.each([
    { actor: "editor", projectId: projectA, read: true, post: true },
    { actor: "viewer", projectId: projectA, read: true, post: false },
    { actor: "editor", projectId: projectB, read: false, post: false },
  ] as const)(
    "$actor on $projectId's board reads: $read, posts: $post",
    ({ actor, projectId, read, post }) =>
      Effect.gen(function* () {
        const context = memberContext(roles[actor]);
        const allowed = (method: string, scopes: ReadonlyArray<AuthEnvironmentScope>) =>
          ProjectMemberRpc.authorizeMemberRpc(context, method, { projectId }, scopes).pipe(
            Effect.as(true),
            Effect.catchTags({ EnvironmentAuthorizationError: () => Effect.succeed(false) }),
          );
        const reads = yield* Effect.all([
          allowed(WS_METHODS.projectBoardSubscribe, [AuthOrchestrationReadScope]),
          allowed(WS_METHODS.projectBoardRead, [AuthOrchestrationReadScope]),
          allowed(WS_METHODS.projectBoardParticipants, [AuthOrchestrationReadScope]),
        ]);
        expect(reads).toEqual([read, read, read]);
        expect(yield* allowed(WS_METHODS.projectBoardPost, [AuthOrchestrationOperateScope])).toBe(
          post,
        );
      }),
  );
});

describe("member call authorization", () => {
  const roles = {
    editor: [[projectA, "editor"]],
    viewer: [[projectA, "viewer"]],
  } satisfies Record<string, ReadonlyArray<readonly [ProjectId, ProjectMemberRole]>>;

  it.effect.each([
    { actor: "editor", threadId: threadA, call: true },
    { actor: "viewer", threadId: threadA, call: false },
    { actor: "editor", threadId: threadB, call: false },
  ] as const)("$actor on $threadId calls: $call", ({ actor, threadId, call }) =>
    Effect.gen(function* () {
      const context = memberContext(roles[actor]);
      const allowed = (method: string) =>
        ProjectMemberRpc.authorizeMemberRpc(
          context,
          method,
          { threadId },
          clientRpcRequiredScopes(method, { threadId }),
        ).pipe(
          Effect.as(true),
          Effect.catchTags({ EnvironmentAuthorizationError: () => Effect.succeed(false) }),
        );
      const calls = yield* Effect.all([
        allowed(WS_METHODS.threadCallStart),
        allowed(WS_METHODS.threadCallWatch),
        allowed(WS_METHODS.threadCallHangup),
      ]);
      expect(calls).toEqual([call, call, call]);
    }),
  );
});
