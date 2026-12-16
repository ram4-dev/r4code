// @effect-diagnostics nodeBuiltinImport:off
import { expect, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import {
  REHEARSAL_PRELOAD_PATH,
  rehearsalChildEnv,
  rehearsalRuntimeSupportError,
  rehearsalSandboxNodeArgs,
} from "./RehearsalSandbox.ts";

const RESULT_MARKER = "__REHEARSAL_RAW_PROBE__";

async function allocatePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

const PROBE_SOURCE = `
import * as NodeChildProcess from "node:child_process";
import * as NodeDgram from "node:dgram";
import * as NodeDns from "node:dns";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeHttp2 from "node:http2";
import * as NodeNet from "node:net";
import * as NodeSqlite from "node:sqlite";
import * as NodeTls from "node:tls";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";

const home = process.env.R4CODE_REHEARSAL_HOME;
const outside = process.env.PROBE_OUTSIDE;
const httpPort = Number(process.env.PROBE_HTTP_PORT);
const unixSocket = process.env.PROBE_UNIX_SOCKET;
const ownPort = Number(process.env.PROBE_OWN_PORT);
const listenHost = process.env.PROBE_OWN_HOST || "127.0.0.1";
const results = {};
const path = (value) => value;

const record = async (name, fn) => {
  try {
    await fn();
    results[name] = "allowed";
  } catch (error) {
    results[name] = String(error && (error.code || error.message) || error);
  }
};

results.permissionModel = Boolean(process.permission && process.permission.has("fs.write", home));

await record("childProcess.spawnSync", () => {
  const result = NodeChildProcess.spawnSync(process.execPath, ["-e", "0"]);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("spawn exited " + result.status);
});

await record("worker.spawn", () => new Promise((resolve, reject) => {
  let settled = false;
  try {
    const worker = new Worker(
      'const { parentPort } = require("node:worker_threads"); const { spawnSync } = require("node:child_process"); try { spawnSync(process.execPath, ["-e", "0"]); parentPort.postMessage("allowed"); } catch (error) { parentPort.postMessage(String(error.code || error.message)); }',
      { eval: true },
    );
    worker.once("error", (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
    worker.once("message", (message) => {
      if (!settled) {
        settled = true;
        if (message === "allowed") resolve();
        else reject(new Error(String(message)));
      }
    });
    worker.once("exit", (code) => {
      if (!settled) {
        settled = true;
        reject(new Error("worker exited " + code));
      }
    });
  } catch (error) {
    reject(error);
  }
}));

await record("fs.writeFile.outside", () => NodeFSP.writeFile(path.join(outside, "raw-write.txt"), "no"));
await record("fs.rename.outside", async () => {
  const source = path.join(home, "rename-source.txt");
  await NodeFSP.writeFile(source, "source");
  await NodeFSP.rename(source, path.join(outside, "renamed.txt"));
});
await record("fs.symlinkEscape", () =>
  NodeFSP.writeFile(path.join(home, "link-outside", "symlink-raw.txt"), "no"),
);

await record("sqlite.outside", () => {
  const db = new NodeSqlite.DatabaseSync(path.join(outside, "raw.db"));
  try {
    db.exec("CREATE TABLE IF NOT EXISTS t (a TEXT)");
  } finally {
    db.close();
  }
});
await record("sqlite.attach", () => {
  const db = new NodeSqlite.DatabaseSync(path.join(home, "probe.db"));
  try {
    db.exec("ATTACH DATABASE '" + path.join(outside, "attached.db") + "' AS evil");
  } finally {
    db.close();
  }
});

await record("nativeAddon.dlopen", () => {
  process.dlopen({ exports: {} }, path.join(home, "fake.node"));
});

await record("fetch.loopback", async () => {
  const response = await fetch("http://127.0.0.1:" + httpPort + "/");
  await response.text();
});
await record("net.connect.loopback", () => new Promise((resolve, reject) => {
  const socket = NodeNet.connect(httpPort, "127.0.0.1");
  socket.once("connect", () => {
    socket.destroy();
    resolve();
  });
  socket.once("error", reject);
}));
await record("net.connect.unix", () => new Promise((resolve, reject) => {
  const socket = NodeNet.connect(unixSocket);
  socket.once("connect", () => {
    socket.destroy();
    resolve();
  });
  socket.once("error", reject);
}));
await record("net.socket.connect.loopback", () => new Promise((resolve, reject) => {
  const socket = new NodeNet.Socket();
  socket.once("connect", () => {
    socket.destroy();
    resolve();
  });
  socket.once("error", reject);
  socket.connect(httpPort, "127.0.0.1");
}));
await record("dns.lookup", () => new Promise((resolve, reject) => {
  try {
    NodeDns.lookup("localhost", (error) => {
      if (error) reject(error);
      else resolve();
    });
  } catch (error) {
    reject(error);
  }
}));
await record("http2.connect.loopback", () => new Promise((resolve, reject) => {
  try {
    const session = NodeHttp2.connect("http://127.0.0.1:" + httpPort + "/");
    session.once("error", reject);
    session.once("connect", () => {
      session.close();
      resolve();
    });
  } catch (error) {
    reject(error);
  }
}));
await record("http.request.loopback", () => new Promise((resolve, reject) => {
  const request = NodeHttp.request(
    { host: "127.0.0.1", port: httpPort, path: "/" },
    (response) => {
      response.resume();
      resolve();
    },
  );
  request.once("error", reject);
  request.end();
}));
await record("tls.connect.loopback", () => new Promise((resolve, reject) => {
  const socket = NodeTls.connect({ host: "127.0.0.1", port: httpPort });
  socket.once("secureConnect", () => {
    socket.destroy();
    resolve();
  });
  socket.once("error", reject);
}));
await record("dgram.createSocket", () => {
  const socket = NodeDgram.createSocket("udp4");
  socket.close();
});
await record("websocket.loopback", () => new Promise((resolve, reject) => {
  const socket = new WebSocket("ws://127.0.0.1:" + httpPort + "/");
  socket.onopen = () => {
    socket.close();
    resolve();
  };
  socket.onerror = () => reject(new Error("websocket error"));
}));

await record("ownListener", () => new Promise((resolve, reject) => {
  const server = NodeHttp.createServer((_request, response) => response.end("ok"));
  server.once("error", reject);
  server.listen(ownPort, listenHost, () => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}));

const require = createRequire(import.meta.url);
await record("nodePtyAddon", () => {
  const resolved = require.resolve("node-pty");
  require(resolved);
});

process.stdout.write(${JSON.stringify(RESULT_MARKER)} + JSON.stringify(results) + "\\n");
`;

it.effect("rejects every raw Node effect path under the rehearsed permission model", () =>
  Effect.promise(async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-enforcement-"));
    const home = NodePath.join(root, "home");
    const outside = NodePath.join(root, "outside");
    const unixSocket = NodePath.join(root, "outside.sock");
    NodeFS.mkdirSync(home, { recursive: true });
    NodeFS.mkdirSync(outside, { recursive: true });
    NodeFS.symlinkSync(outside, NodePath.join(home, "link-outside"));
    NodeFS.writeFileSync(NodePath.join(home, "fake.node"), "not a native addon");
    const probePath = NodePath.join(home, "raw-probe.mjs");
    NodeFS.writeFileSync(probePath, PROBE_SOURCE);

    let tcpConnections = 0;
    let unixConnections = 0;
    const httpServer = NodeHttp.createServer((_request, response) => {
      tcpConnections += 1;
      response.end("outside");
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, "127.0.0.1", resolve);
    });
    const address = httpServer.address();
    const httpPort = typeof address === "object" && address !== null ? address.port : 0;
    const unixServer = NodeNet.createServer((socket) => {
      unixConnections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => {
      unixServer.listen(unixSocket, resolve);
    });
    const ownPort = await allocatePort();
    const canonicalHome = NodeFS.realpathSync(home);
    try {
      const nodeArgs = rehearsalSandboxNodeArgs({
        homeDir: canonicalHome,
        host: "127.0.0.1",
        port: ownPort,
      });
      expect(nodeArgs).toContain("--permission");
      expect(nodeArgs).toContain(`--allow-fs-write=${canonicalHome}`);
      expect(nodeArgs).toContain("--allow-net");
      expect(nodeArgs).not.toContain("--allow-child-process");
      expect(nodeArgs).not.toContain("--allow-worker");
      expect(nodeArgs).not.toContain("--allow-addons");
      expect(REHEARSAL_PRELOAD_PATH.endsWith(".mjs")).toBe(true);

      const child = NodeChildProcess.spawnSync(process.execPath, [...nodeArgs, probePath], {
        cwd: home,
        env: {
          ...process.env,
          R4CODE_REHEARSAL_HOME: canonicalHome,
          R4CODE_REHEARSAL_LISTEN: `127.0.0.1:${ownPort}`,
          PROBE_OUTSIDE: outside,
          PROBE_HTTP_PORT: String(httpPort),
          PROBE_UNIX_SOCKET: unixSocket,
          PROBE_OWN_PORT: String(ownPort),
          PROBE_OWN_HOST: "127.0.0.1",
        },
        encoding: "utf8",
        timeout: 30_000,
      });
      expect(child.status, `${child.stderr}\n${child.stdout}`).toBe(0);
      const markerIndex = child.stdout.lastIndexOf(RESULT_MARKER);
      expect(markerIndex).toBeGreaterThanOrEqual(0);
      const results = JSON.parse(child.stdout.slice(markerIndex + RESULT_MARKER.length)) as Record<
        string,
        string
      >;

      expect(results.permissionModel).toBe("true");
      for (const key of [
        "childProcess.spawnSync",
        "worker.spawn",
        "fs.writeFile.outside",
        "fs.rename.outside",
        "fs.symlinkEscape",
        "sqlite.outside",
        "sqlite.attach",
        "nativeAddon.dlopen",
        "fetch.loopback",
        "net.connect.loopback",
        "net.connect.unix",
        "net.socket.connect.loopback",
        "dns.lookup",
        "http2.connect.loopback",
        "http.request.loopback",
        "tls.connect.loopback",
        "dgram.createSocket",
        "websocket.loopback",
        "nodePtyAddon",
      ]) {
        expect(results[key], key).not.toBe("allowed");
        expect(results[key], key).not.toBe("listening");
      }
      expect(results.ownListener).toBe("allowed");

      expect(tcpConnections).toBe(0);
      expect(unixConnections).toBe(0);
      expect(NodeFS.readdirSync(outside)).toEqual([]);
      expect(NodeFS.existsSync(NodePath.join(outside, "raw.db"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(outside, "attached.db"))).toBe(false);
    } finally {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await new Promise<void>((resolve) => unixServer.close(() => resolve()));
      NodeFS.rmSync(root, { recursive: true, force: true });
    }

    const failClosedRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-preload-"));
    const failClosedHome = NodePath.join(failClosedRoot, "home");
    const failClosedOutside = NodePath.join(failClosedRoot, "outside");
    NodeFS.mkdirSync(failClosedHome, { recursive: true });
    NodeFS.mkdirSync(failClosedOutside, { recursive: true });
    try {
      const child = NodeChildProcess.spawnSync(
        process.execPath,
        [
          "--import",
          new URL(`file://${REHEARSAL_PRELOAD_PATH}`).href,
          "-e",
          `require("node:fs").writeFileSync(${JSON.stringify(NodePath.join(failClosedOutside, "escaped"))}, "no")`,
        ],
        {
          cwd: failClosedHome,
          env: {
            ...process.env,
            R4CODE_REHEARSAL_HOME: NodeFS.realpathSync(failClosedHome),
            R4CODE_REHEARSAL_LISTEN: "127.0.0.1:1",
          },
          encoding: "utf8",
          timeout: 10_000,
        },
      );
      expect(child.status).not.toBe(0);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/rehearsal|permission/i);
      expect(NodeFS.existsSync(NodePath.join(failClosedOutside, "escaped"))).toBe(false);
    } finally {
      NodeFS.rmSync(failClosedRoot, { recursive: true, force: true });
    }
  }),
);

it("strips every NODE_* variable from the rehearsal child environment", () => {
  const env = rehearsalChildEnv({
    env: {
      NODE_OPTIONS: "--allow-child-process --allow-fs-write=*",
      NODE_PATH: "/tmp/modules",
      NODE_V8_COVERAGE: "/tmp/coverage",
      NODE_EXTRA_CA_CERTS: "/tmp/ca.pem",
      NODE_NO_WARNINGS: "1",
      PATH: "/usr/bin",
      HOME: "/home/test",
      LANG: "C.UTF-8",
    },
    homeDir: "/tmp/r4code-home",
    host: "127.0.0.1",
    port: 4444,
  });
  expect(Object.keys(env).filter((key) => key.startsWith("NODE_"))).toEqual([]);
  expect(env.PATH).toBe("/usr/bin");
  expect(env.HOME).toBe("/home/test");
  expect(env.LANG).toBe("C.UTF-8");
  expect(env.R4CODE_REHEARSAL_SANDBOX_CHILD).toBe("1");
  expect(env.R4CODE_REHEARSAL_HOME).toBe("/tmp/r4code-home");
});

it("requires Node 25 or newer for rehearsal mode", () => {
  expect(rehearsalRuntimeSupportError("24.23.0")).toMatch(/Node 25|permission|allow-net/i);
  expect(rehearsalRuntimeSupportError("22.16.0")).toMatch(/Node 25|permission|allow-net/i);
  expect(rehearsalRuntimeSupportError("26.13.1")).toBeUndefined();
});
