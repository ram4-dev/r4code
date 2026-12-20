// @effect-diagnostics nodeBuiltinImport:off globalFetch:off
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  CommandId,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ProjectMemberId,
  ProviderInstanceId,
  type ServerSettingsPatch,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import type { E2eMember } from "./state.ts";
import { REPO_ROOT, SERVER_BIN } from "./state.ts";

const ERROR_TAIL_LIMIT = 2000;

function truncateTail(text: string): string {
  return text.length > ERROR_TAIL_LIMIT ? text.slice(-ERROR_TAIL_LIMIT) : text;
}

export function cliEnv(home: string): NodeJS.ProcessEnv {
  const userHome = NodePath.join(NodePath.dirname(home), "user-home");
  return {
    PATH: NodePath.join(home, "bin") + NodePath.delimiter + (process.env.PATH ?? ""),
    HOME: userHome,
    USERPROFILE: userHome,
    LANG: process.env.LANG ?? "C.UTF-8",
    R4CODE_HOME: home,
    T3CODE_HOME: home,
    T3CODE_DEV_SEED: "0",
    T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
    T3CODE_TELEMETRY_CHANNEL: "dev",
    OTEL_SDK_DISABLED: "true",
    NO_COLOR: "1",
  };
}

export function runServerCli(home: string, args: ReadonlyArray<string>): string {
  const result = NodeChildProcess.spawnSync(process.execPath, [SERVER_BIN, ...args], {
    cwd: REPO_ROOT,
    env: cliEnv(home),
    encoding: "utf8",
    timeout: 30_000,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    const stdout = truncateTail(result.stdout ?? "");
    const stderr = truncateTail(result.stderr ?? "");
    throw new Error(
      `Command failed (status ${result.status ?? "null"}): node ${SERVER_BIN} ${args.join(" ")}\nstdout:\n${stdout}\nstderr:\n${stderr}`,
    );
  }
  return result.stdout ?? "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function buildPairingUrl(origin: string, credential: string): string {
  const url = new URL("/pair", origin);
  url.hash = new URLSearchParams([["token", credential]]).toString();
  return url.toString();
}

function extractJsonObject(output: string): Record<string, unknown> {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start === -1 || end < start) {
    throw new Error(`Pairing command did not return JSON:\n${truncateTail(output)}`);
  }
  const parsed: unknown = JSON.parse(output.slice(start, end + 1));
  if (!isRecord(parsed)) {
    throw new Error("Pairing command returned non-object JSON");
  }
  return parsed;
}

export async function mintOwnerPairingUrl(home: string, origin: string): Promise<string> {
  const output = runServerCli(home, [
    "auth",
    "pairing",
    "create",
    "--base-dir",
    home,
    "--base-url",
    origin,
    "--json",
  ]);
  const parsed = extractJsonObject(output);
  if (typeof parsed.pairUrl === "string" && parsed.pairUrl.length > 0) {
    return parsed.pairUrl;
  }
  const credential = [parsed.credential, parsed.token].find(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  if (!credential) {
    throw new Error("Pairing command did not include a credential");
  }
  return buildPairingUrl(origin, credential);
}

function findMember(
  result: unknown,
  name: string,
): { readonly memberId: string; readonly name: string } | undefined {
  const list: ReadonlyArray<unknown> = Array.isArray(result)
    ? result
    : isRecord(result) && Array.isArray(result.members)
      ? result.members
      : isRecord(result) && Array.isArray(result.projectMembers)
        ? result.projectMembers
        : isRecord(result) && isRecord(result.member)
          ? [result.member]
          : [result];
  for (const candidate of list) {
    if (isRecord(candidate) && candidate.name === name && typeof candidate.memberId === "string") {
      return { memberId: candidate.memberId, name };
    }
  }
  return undefined;
}

function makeProtocolLayer(origin: string, ticket: string) {
  const wsUrl = `${origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(ticket)}`;
  return RpcClient.layerProtocolSocket().pipe(
    Layer.provide(Socket.layerWebSocket(wsUrl)),
    Layer.provide(RpcSerialization.layerJson),
    Layer.provide(NodeWS.layerWebSocketConstructor),
  );
}

async function mintWebSocketTicket(home: string, origin: string): Promise<string> {
  const token = runServerCli(home, [
    "auth",
    "session",
    "issue",
    "--base-dir",
    home,
    "--token-only",
    "--label",
    "e2e",
  ]).trim();
  const response = await fetch(`${origin}/api/auth/websocket-ticket`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw new Error(
      `Failed to mint websocket ticket: ${response.status} ${truncateTail(await response.text())}`,
    );
  }
  const bodyText = await response.text();
  let body: unknown = bodyText.trim();
  if (bodyText.trim().startsWith("{")) {
    try {
      body = JSON.parse(bodyText);
    } catch {
      body = bodyText.trim();
    }
  }
  const ticket =
    typeof body === "string"
      ? body
      : isRecord(body)
        ? [body.ticket, body.wsTicket, body.token].find(
            (value): value is string => typeof value === "string" && value.length > 0,
          )
        : undefined;
  if (!ticket) {
    throw new Error("Websocket ticket response did not include a ticket");
  }
  return ticket;
}

export async function seedMembers(
  home: string,
  origin: string,
  projectIds: ReadonlyArray<string>,
): Promise<ReadonlyArray<E2eMember>> {
  const ticket = await mintWebSocketTicket(home, origin);
  const protocolLayer = makeProtocolLayer(origin, ticket);

  const program = Effect.gen(function* () {
    const protocol = yield* Layer.build(protocolLayer);
    const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));

    const editorResult: unknown = yield* client[WS_METHODS.projectMembersUpsert]({
      name: "E2E Editor",
      grants: projectIds.map((projectId) => ({
        projectId: ProjectId.make(projectId),
        role: "editor" as const,
      })),
    });
    const editor = findMember(editorResult, "E2E Editor");
    if (!editor) {
      throw new Error("Could not find E2E Editor in projectMembersUpsert response");
    }

    const viewerResult: unknown = yield* client[WS_METHODS.projectMembersUpsert]({
      name: "E2E Viewer",
      grants: projectIds.map((projectId) => ({
        projectId: ProjectId.make(projectId),
        role: "viewer" as const,
      })),
    });
    const viewer = findMember(viewerResult, "E2E Viewer");
    if (!viewer) {
      throw new Error("Could not find E2E Viewer in projectMembersUpsert response");
    }

    return [
      { name: editor.name, memberId: editor.memberId, role: "editor" as const },
      { name: viewer.name, memberId: viewer.memberId, role: "viewer" as const },
    ] satisfies ReadonlyArray<E2eMember>;
  }).pipe(Effect.scoped, Effect.orDie);

  return Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)));
}

export async function updateServerSettings(
  home: string,
  origin: string,
  patch: ServerSettingsPatch,
): Promise<void> {
  const ticket = await mintWebSocketTicket(home, origin);
  const protocolLayer = makeProtocolLayer(origin, ticket);

  const program = Effect.gen(function* () {
    const protocol = yield* Layer.build(protocolLayer);
    const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
    yield* client[WS_METHODS.serverUpdateSettings]({ patch });
  }).pipe(Effect.scoped, Effect.orDie);

  await Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)));
}

export interface E2eProjectMember {
  readonly memberId: string;
  readonly name: string;
  readonly grants: ReadonlyArray<{
    readonly projectId: string;
    readonly role: "editor" | "viewer";
  }>;
}

export async function listProjectMembers(
  home: string,
  origin: string,
): Promise<ReadonlyArray<E2eProjectMember>> {
  const ticket = await mintWebSocketTicket(home, origin);
  const protocolLayer = makeProtocolLayer(origin, ticket);

  const program = Effect.gen(function* () {
    const protocol = yield* Layer.build(protocolLayer);
    const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
    const result: unknown = yield* client[WS_METHODS.projectMembersList]({});
    const members = isRecord(result) && Array.isArray(result.members) ? result.members : [];
    return members.filter(isRecord).map((member): E2eProjectMember => ({
      memberId: typeof member.memberId === "string" ? member.memberId : "",
      name: typeof member.name === "string" ? member.name : "",
      grants: Array.isArray(member.grants)
        ? member.grants.filter(isRecord).map((grant) => ({
            projectId: typeof grant.projectId === "string" ? grant.projectId : "",
            role: grant.role === "editor" ? ("editor" as const) : ("viewer" as const),
          }))
        : [],
    }));
  }).pipe(Effect.scoped, Effect.orDie);

  return Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)));
}

export async function upsertProjectMember(
  home: string,
  origin: string,
  input: {
    readonly memberId?: string;
    readonly name: string;
    readonly grants: ReadonlyArray<{
      readonly projectId: string;
      readonly role: "editor" | "viewer";
    }>;
  },
): Promise<string> {
  const ticket = await mintWebSocketTicket(home, origin);
  const protocolLayer = makeProtocolLayer(origin, ticket);

  const program = Effect.gen(function* () {
    const protocol = yield* Layer.build(protocolLayer);
    const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
    const result: unknown = yield* client[WS_METHODS.projectMembersUpsert]({
      ...(input.memberId === undefined ? {} : { memberId: ProjectMemberId.make(input.memberId) }),
      name: input.name,
      grants: input.grants.map((grant) => ({
        projectId: ProjectId.make(grant.projectId),
        role: grant.role,
      })),
    });
    const member = findMember(result, input.name);
    if (!member) {
      throw new Error("Could not find the member in projectMembersUpsert response");
    }
    return member.memberId;
  }).pipe(Effect.scoped, Effect.orDie);

  return Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)));
}

export async function removeProjectMember(
  home: string,
  origin: string,
  memberId: string,
): Promise<void> {
  const ticket = await mintWebSocketTicket(home, origin);
  const protocolLayer = makeProtocolLayer(origin, ticket);

  const program = Effect.gen(function* () {
    const protocol = yield* Layer.build(protocolLayer);
    const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
    yield* client[WS_METHODS.projectMembersRemove]({
      memberId: ProjectMemberId.make(memberId),
    });
  }).pipe(Effect.scoped, Effect.orDie);

  await Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)));
}

export function startE2eWorkflow(
  home: string,
  workflow: string,
  input: Record<string, unknown>,
  key: string,
): { readonly runId: string } {
  const output = runServerCli(home, [
    "workflow",
    "start",
    workflow,
    "--base-dir",
    home,
    "--input",
    JSON.stringify(input),
    "--key",
    key,
    "--json",
  ]);
  const parsed = extractJsonObject(output);
  const run = parsed.run;
  if (isRecord(run) && typeof run.runId === "string") {
    return { runId: run.runId };
  }
  throw new Error(`Workflow start did not return a run id:\n${truncateTail(output)}`);
}

export async function mintMemberPairingUrl(
  home: string,
  origin: string,
  memberId: string,
): Promise<string> {
  const ticket = await mintWebSocketTicket(home, origin);
  const protocolLayer = makeProtocolLayer(origin, ticket);

  const program = Effect.gen(function* () {
    const protocol = yield* Layer.build(protocolLayer);
    const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
    const result = yield* client[WS_METHODS.projectMembersCreatePairing]({
      memberId: ProjectMemberId.make(memberId),
    });
    return buildPairingUrl(origin, result.credential);
  }).pipe(Effect.scoped, Effect.orDie);

  return Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)));
}

export async function seedIdleThread(
  home: string,
  origin: string,
  projectId: string,
  title: string,
  model?: string,
  runtimeMode: "approval-required" | "full-access" = "full-access",
): Promise<string> {
  const ticket = await mintWebSocketTicket(home, origin);
  const protocolLayer = makeProtocolLayer(origin, ticket);

  const program = Effect.gen(function* () {
    const protocol = yield* Layer.build(protocolLayer);
    const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
    const result = yield* client[ORCHESTRATION_V2_WS_METHODS.launchThread]({
      commandId: CommandId.make(`e2e-${NodeCrypto.randomUUID()}`),
      creationSource: "web",
      projectId: ProjectId.make(projectId),
      title,
      modelSelection: {
        instanceId: ProviderInstanceId.make("devReplay"),
        model: model ?? "showcase",
      },
      runtimeMode,
      interactionMode: "default",
      workspaceStrategy: { type: "root" },
    });
    return String(result.threadId);
  }).pipe(Effect.scoped, Effect.orDie);

  return Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)));
}

export async function answerWorkflowQuestion(
  home: string,
  origin: string,
  input: {
    readonly runId: string;
    readonly name: string;
    readonly askedAt: string;
    readonly choice: string;
  },
): Promise<void> {
  const ticket = await mintWebSocketTicket(home, origin);
  const protocolLayer = makeProtocolLayer(origin, ticket);

  const program = Effect.gen(function* () {
    const protocol = yield* Layer.build(protocolLayer);
    const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
    yield* client[WS_METHODS.workflowsAnswer](input);
    for (let attempt = 0; attempt <= 200; attempt++) {
      const { run } = yield* client[WS_METHODS.workflowsGet]({ runId: input.runId });
      if (run.status === "completed") return;
      if (run.status !== "waiting" && run.status !== "running") {
        return yield* Effect.die(`Workflow run ${input.runId} ended as ${run.status}`);
      }
      yield* Effect.sleep("25 millis");
    }
    return yield* Effect.die(`Workflow run ${input.runId} did not complete after answering`);
  }).pipe(Effect.scoped, Effect.orDie);

  await Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)));
}
