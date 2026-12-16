// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalFetch:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { cliEnv } from "./server-api.ts";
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
