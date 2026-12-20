// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalFetch:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import { cliEnv, mintOwnerPairingUrl } from "./server-api.ts";
import { REPO_ROOT } from "./state.ts";

export interface McpToolContentPart {
  readonly type: string | undefined;
  readonly text: string | undefined;
}

export interface McpToolCallResult {
  readonly isError: boolean;
  readonly content: ReadonlyArray<McpToolContentPart>;
  readonly structuredContent: unknown;
}

const RESULT_MARKER = "__E2E_MCP_RESULT__";
const TIMEOUT_MS = 30_000;
const ERROR_TAIL_LIMIT = 4000;
const SERVER_DIR = JSON.stringify(NodePath.join(REPO_ROOT, "apps/server"));
const RESULT_PREFIX = JSON.stringify(`\n${RESULT_MARKER}`);
const NEWLINE = JSON.stringify("\n");

const RUNNER = `
import * as NodePath from "node:path";
import { pathToFileURL } from "node:url";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";

const serverDir = ${SERVER_DIR};
const fromServer = (relative) => import(pathToFileURL(NodePath.join(serverDir, relative)).href);

const EnvironmentAuth = await fromServer("src/auth/EnvironmentAuth.ts");
const { resolveCliAuthConfig } = await fromServer("src/cli/config.ts");
const ServerConfig = await fromServer("src/config.ts");
const { mcpToolSession } = await fromServer("src/mcp/AcpMcpStdioBridge.ts");

let rawInput = "";
for await (const chunk of process.stdin) rawInput += chunk;
const input = JSON.parse(rawInput);

const program = Effect.gen(function* () {
  const config = yield* resolveCliAuthConfig(
    { baseDir: Option.some(input.home) },
    Option.some("Error"),
    { quietLogs: true },
  );
  return yield* Effect.gen(function* () {
    const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
    const issued = yield* Effect.acquireRelease(
      environmentAuth.issueMcpClientSession({
        label: input.linked === true ? "e2e-mcp-linked" : "e2e-mcp",
        access: "full-access",
        peerLink: input.linked === true,
        client: { deviceType: "bot" },
      }),
      (session) =>
        environmentAuth.revokeSession(session.sessionId).pipe(Effect.ignore({ log: true })),
    );
    const senderThreadHeader =
      input.senderThread === undefined
        ? undefined
        : [
            input.senderThread.environmentId,
            input.senderThread.threadId,
            input.senderThread.title,
          ]
            .map((part) => encodeURIComponent(part))
            .join("/");
    const fetchImplementation =
      senderThreadHeader === undefined
        ? undefined
        : (url, init) => {
            const headers = new Headers(init && init.headers);
            headers.set("t3-sender-thread", senderThreadHeader);
            return fetch(url, { ...init, headers });
          };
    const session = yield* mcpToolSession({
      endpoint: new URL("/mcp", input.origin).href,
      authorization: "Bearer " + issued.token,
      clientName: "e2e-mcp",
      ...(fetchImplementation === undefined ? {} : { fetchImplementation }),
    });
    return yield* session.call(input.tool, input.args);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, "Error")),
      ),
    ),
  );
});

const result = await Effect.runPromise(
  program.pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
      ),
    ),
  ),
);
process.stdout.write(${RESULT_PREFIX} + JSON.stringify(result) + ${NEWLINE});
`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseContentPart(value: unknown): McpToolContentPart | null {
  if (!isRecord(value)) return null;
  return {
    type: typeof value.type === "string" ? value.type : undefined,
    text: typeof value.text === "string" ? value.text : undefined,
  };
}

function parseToolResult(raw: unknown): McpToolCallResult {
  if (!isRecord(raw)) {
    throw new Error("MCP tool call returned a non-object result.");
  }
  const content = Array.isArray(raw.content)
    ? raw.content.flatMap((part) => {
        const parsed = parseContentPart(part);
        return parsed === null ? [] : [parsed];
      })
    : [];
  return {
    isError: raw.isError === true,
    content,
    structuredContent: raw.structuredContent,
  };
}

function redactSecrets(text: string): string {
  return text
    .replace(/Bearer\s+\S+/gi, "Bearer <redacted>")
    .replace(/([?&]token=)[^&\s]+/g, "$1<redacted>");
}

function tail(text: string): string {
  const redacted = redactSecrets(text);
  return redacted.length > ERROR_TAIL_LIMIT ? redacted.slice(-ERROR_TAIL_LIMIT) : redacted;
}

function runRunner(
  runnerPath: string,
  home: string,
  payload: string,
): Promise<{
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(process.execPath, [runnerPath], {
      cwd: NodePath.join(REPO_ROOT, "scripts"),
      env: cliEnv(home),
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let settled = false;
    const finish = (result: {
      readonly code: number | null;
      readonly signal: NodeJS.Signals | null;
      readonly stdout: string;
      readonly stderr: string;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error("Timed out waiting for the MCP tool call."));
    }, TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.stdin.on("error", () => {});
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      finish({
        code,
        signal,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });
    child.stdin.end(payload);
  });
}

/**
 * Calls one MCP tool against the running e2e server as an owner-approved
 * full-access MCP client, using the server's auth and MCP session modules.
 */
export async function callMcpTool(input: {
  readonly home: string;
  readonly origin: string;
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly linked?: boolean;
  readonly senderThread?: {
    readonly environmentId: string;
    readonly threadId: string;
    readonly title: string;
  };
}): Promise<McpToolCallResult> {
  const scratchRoot = NodePath.join(REPO_ROOT, "scripts", ".e2e");
  NodeFS.mkdirSync(scratchRoot, { recursive: true });
  const scratchDir = NodeFS.mkdtempSync(NodePath.join(scratchRoot, "mcp-"));
  const runnerPath = NodePath.join(scratchDir, "runner.mjs");
  try {
    NodeFS.writeFileSync(runnerPath, RUNNER);
    const result = await runRunner(
      runnerPath,
      input.home,
      JSON.stringify({
        home: input.home,
        origin: input.origin,
        tool: input.tool,
        args: input.args,
        linked: input.linked === true,
        ...(input.senderThread === undefined ? {} : { senderThread: input.senderThread }),
      }),
    );
    if (result.code !== 0) {
      throw new Error(
        `MCP tool ${input.tool} failed (code ${result.code ?? "null"}, signal ${result.signal ?? "null"}): ${tail(result.stderr || result.stdout)}`,
      );
    }
    const index = result.stdout.lastIndexOf(RESULT_MARKER);
    if (index === -1) {
      throw new Error(
        `MCP tool ${input.tool} returned no result: ${tail(result.stderr || result.stdout)}`,
      );
    }
    const raw: unknown = JSON.parse(result.stdout.slice(index + RESULT_MARKER.length).trim());
    return parseToolResult(raw);
  } finally {
    NodeFS.rmSync(scratchDir, { recursive: true, force: true });
  }
}

export interface E2eMcpToolResult {
  readonly isError: boolean;
  readonly structuredContent: unknown;
  readonly text: string;
}

export interface E2eMcpClient {
  readonly callTool: (name: string, args?: Record<string, unknown>) => Promise<E2eMcpToolResult>;
}

const jsonHeaders = { "content-type": "application/json", accept: "application/json" };

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function extractJsonObject(text: string): Record<string, unknown> {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) {
    throw new Error(`Expected a JSON object, got:\n${text.slice(-2000)}`);
  }
  const parsed: unknown = JSON.parse(text.slice(start, end + 1));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Expected a JSON object, got:\n${text.slice(-2000)}`);
  }
  return parsed as Record<string, unknown>;
}

async function readRpcBody(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${response.url}: ${text.slice(-2000)}`);
  }
  if (contentType.includes("text/event-stream")) {
    const data = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trim())
      .filter((line) => line.length > 0)
      .at(-1);
    if (data === undefined) {
      throw new Error(`SSE response had no data payload:\n${text.slice(-2000)}`);
    }
    return extractJsonObject(data);
  }
  return extractJsonObject(text);
}

function pairingApprovalCode(pairingUrl: string): string {
  const parsed = new URL(pairingUrl);
  const hash = new URLSearchParams(
    parsed.hash.startsWith("#") ? parsed.hash.slice(1) : parsed.hash,
  );
  const token = hash.get("token") ?? new URLSearchParams(parsed.search).get("token");
  if (token === null || token === "") {
    throw new Error("Pairing URL did not include a token");
  }
  return token;
}

export interface ConnectE2eMcpClientOptions {
  readonly access?: "full-access" | "read-only";
  readonly clientName?: string;
}

/** Signs in as an outside MCP client through the real OAuth + PKCE flow and returns a tool caller. */
export async function connectE2eMcpClient(
  home: string,
  origin: string,
  options: ConnectE2eMcpClientOptions = {},
): Promise<E2eMcpClient> {
  const redirectUri = "http://127.0.0.1/callback";
  const verifier = base64Url(NodeCrypto.randomBytes(32));
  const challenge = base64Url(NodeCrypto.createHash("sha256").update(verifier).digest());
  const resource = `${origin}/mcp`;

  const registrationResponse = await fetch(`${origin}/oauth/mcp/register`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      client_name: options.clientName ?? "E2E notch client",
      redirect_uris: [redirectUri],
    }),
  });
  const registration = await readRpcBody(registrationResponse);
  const clientId = registration.client_id;
  if (typeof clientId !== "string" || clientId === "") {
    throw new Error("MCP client registration did not return a client_id");
  }

  const authorization = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "e2e-state",
    resource,
  };
  const approvalCode = pairingApprovalCode(await mintOwnerPairingUrl(home, origin));
  const decisionResponse = await fetch(`${origin}/oauth/mcp/decision`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      authorization,
      decision: {
        _tag: "pairing-code",
        access: options.access ?? "full-access",
        code: approvalCode,
      },
    }),
  });
  const decision = await readRpcBody(decisionResponse);
  const redirectTo = decision.redirectTo;
  if (typeof redirectTo !== "string") {
    throw new Error("MCP approval did not return a redirect");
  }
  const code = new URL(redirectTo).searchParams.get("code");
  if (code === null || code === "") {
    throw new Error(`MCP approval redirect had no code: ${redirectTo}`);
  }

  const tokenResponse = await fetch(`${origin}/oauth/mcp/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
      resource,
    }),
  });
  const token = await readRpcBody(tokenResponse);
  const accessToken = token.access_token;
  if (typeof accessToken !== "string" || accessToken === "") {
    throw new Error("MCP token response did not include an access_token");
  }

  const rpcHeaders = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${accessToken}`,
  };
  const initializeResponse = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: rpcHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "e2e-notch-client", version: "1.0.0" },
      },
    }),
  });
  const sessionId = initializeResponse.headers.get("mcp-session-id");
  await readRpcBody(initializeResponse);
  if (sessionId === null || sessionId === "") {
    throw new Error("MCP initialize did not return an mcp-session-id");
  }
  const callHeaders = {
    ...rpcHeaders,
    "mcp-session-id": sessionId,
    "mcp-protocol-version": "2025-06-18",
  };
  let nextId = 2;

  return {
    callTool: async (name, args = {}) => {
      const response = await fetch(`${origin}/mcp`, {
        method: "POST",
        headers: callHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: nextId++,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      const rpc = await readRpcBody(response);
      if (rpc.error !== undefined) {
        throw new Error(`MCP ${name} failed: ${JSON.stringify(rpc.error)}`);
      }
      const result = rpc.result as
        | {
            readonly isError?: boolean;
            readonly structuredContent?: unknown;
            readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>;
          }
        | undefined;
      if (result === undefined) {
        throw new Error(`MCP ${name} had no result: ${JSON.stringify(rpc)}`);
      }
      const text =
        result.content
          ?.filter((entry) => entry.type === "text" && typeof entry.text === "string")
          .map((entry) => entry.text)
          .join("\n") ?? "";
      return {
        isError: result.isError === true,
        structuredContent: result.structuredContent ?? null,
        text,
      };
    },
  };
}
