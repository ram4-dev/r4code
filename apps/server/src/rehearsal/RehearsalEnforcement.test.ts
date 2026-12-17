// @effect-diagnostics nodeBuiltinImport:off
import { expect, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  REHEARSAL_PRELOAD_PATH,
  rehearsalChildEnv,
  rehearsalRuntimeSupportError,
  rehearsalSandboxNodeArgs,
  rehearsalSelfCheckError,
} from "./RehearsalSandbox.ts";

const RESULT_MARKER = "__REHEARSAL_RAW_PROBE__";

interface ProbeDenied {
  readonly status: "denied";
  readonly code: string | null;
  readonly message: string;
}

interface ProbeAllowed {
  readonly status: "allowed";
}

type ProbeResult = ProbeDenied | ProbeAllowed;

const expectDenied = (
  results: Record<string, ProbeResult>,
  key: string,
  code: string | null,
  message: string | RegExp,
): void => {
  const result = results[key];
  expect(result, key).toBeDefined();
  expect(result?.status, key).toBe("denied");
  if (result?.status !== "denied") return;
  expect(result.code, key).toBe(code);
  if (typeof message === "string") expect(result.message, key).toBe(message);
  else expect(result.message, key).toMatch(message);
};

const expectAllowed = (results: Record<string, ProbeResult>, key: string): void => {
  expect(results[key], key).toEqual({ status: "allowed" });
};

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
import * as NodeHttp from "node:http";
import * as NodeHttp2 from "node:http2";
import * as NodeNet from "node:net";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTls from "node:tls";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const require = createRequire(import.meta.url);
const NodeFS = require("node:fs");
const NodeFSP = require("node:fs/promises");
const home = process.env.R4CODE_REHEARSAL_HOME;
const outside = process.env.PROBE_OUTSIDE;
const outsideFdFile = process.env.PROBE_OUTSIDE_FD_FILE;
const fixtures = process.env.PROBE_V11_FIXTURES;
const httpPort = Number(process.env.PROBE_HTTP_PORT);
const unixSocket = process.env.PROBE_UNIX_SOCKET;
const ownPort = Number(process.env.PROBE_OWN_PORT);
const listenHost = process.env.PROBE_OWN_HOST || "127.0.0.1";
const results = {};
const insidePath = (name) => NodePath.join(home, "userdata", "probes", name);
const outsidePath = (name) => NodePath.join(outside, name);
const uid = typeof process.getuid === "function" ? process.getuid() : 0;
const gid = typeof process.getgid === "function" ? process.getgid() : 0;

const record = async (name, fn) => {
  try {
    await fn();
    results[name] = { status: "allowed" };
  } catch (error) {
    results[name] = {
      status: "denied",
      code: error && error.code ? String(error.code) : null,
      message: String((error && error.message) || error),
    };
  }
};

const callback = (invoke) =>
  new Promise((resolve, reject) => {
    try {
      invoke((error) => {
        if (error) reject(error);
        else resolve();
      });
    } catch (error) {
      reject(error);
    }
  });

const openUtf8Stream = (target) =>
  new Promise((resolve, reject) => {
    let settled = false;
    const stream = new NodeFS.Utf8Stream({ dest: target });
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    stream.once("error", fail);
    stream.once("close", () => {
      if (settled) return;
      settled = true;
      resolve();
    });
    try {
      stream.end("probe");
    } catch (error) {
      fail(error);
    }
  });

const recordPair = async (name, outsideFn, insideFn) => {
  await record(name, outsideFn);
  await record(name + ".control", insideFn);
};

results.permissions = process.permission
  ? {
      present: true,
      net: process.permission.has("net"),
      fsWriteHome: process.permission.has("fs.write", home),
      fsWriteUserdata: process.permission.has("fs.write", NodePath.join(home, "userdata")),
      fsWriteTmp: process.permission.has("fs.write", NodePath.join(home, "tmp")),
      fsWriteOutside: process.permission.has("fs.write", outside),
      child: process.permission.has("child"),
      worker: process.permission.has("worker"),
      addon: process.permission.has("addon"),
      wasi: process.permission.has("wasi"),
      inspector: process.permission.has("inspector"),
    }
  : { present: false };

await NodeFSP.mkdir(insidePath("dir"), { recursive: true });
await NodeFSP.writeFile(insidePath("seed.txt"), "seed");
await NodeFSP.writeFile(insidePath("probe-module.mjs"), "export default 1;\\n");

const pathFirstApis = [
  "writeFile",
  "appendFile",
  "mkdir",
  "mkdtemp",
  "rm",
  "rmdir",
  "unlink",
  "truncate",
  "chmod",
  "chown",
  "lchown",
  "utimes",
  "lutimes",
];
const forms = ["sync", "callback", "promises"];
const pathFirstArgs = (api, target) => {
  if (api === "writeFile" || api === "appendFile") return [target, "probe"];
  if (api === "chmod") return [target, 0o600];
  if (api === "chown" || api === "lchown") return [target, uid, gid];
  if (api === "utimes" || api === "lutimes") return [target, new Date(0), new Date(0)];
  return [target];
};
const preparePathFirstControl = async (api, target) => {
  if (
    ["rm", "unlink", "truncate", "chmod", "chown", "lchown", "utimes", "lutimes"].includes(api)
  ) {
    await NodeFSP.writeFile(target, "fixture");
  }
  if (api === "rmdir") await NodeFSP.mkdir(target, { recursive: true });
  if (api === "symlink" || api === "link") await NodeFSP.writeFile(target, "fixture");
};
const invokePathFirst = async (api, form, target) => {
  const args = pathFirstArgs(api, target);
  if (form === "sync") {
    NodeFS[api + "Sync"](...args);
    return;
  }
  if (form === "callback") {
    await callback((done) => NodeFS[api](...args, done));
    return;
  }
  await NodeFSP[api](...args);
};
for (const api of pathFirstApis) {
  for (const form of forms) {
    const suffix = api === "mkdtemp" ? "-" : "";
    const outsideTarget = outsidePath("pf-" + api + "-" + form + suffix);
    const insideTarget = insidePath("pf-" + api + "-" + form + suffix);
    await recordPair(
      "fs." + api + "." + form,
      () => invokePathFirst(api, form, outsideTarget),
      async () => {
        await preparePathFirstControl(api, insideTarget);
        await invokePathFirst(api, form, insideTarget);
      },
    );
  }
}

for (const [key, invoke] of [
  ["fs.mkdtempDisposable.sync", () => NodeFS.mkdtempDisposableSync(outsidePath("mdd-sync-"))],
  ["fs.mkdtempDisposable.promises", () => NodeFSP.mkdtempDisposable(outsidePath("mdd-promises-"))],
  [
    "fs.mkdtempDisposable.sync.symlink",
    () => NodeFS.mkdtempDisposableSync(NodePath.join(home, "link-outside", "mdd-symlink-sync-")),
  ],
  [
    "fs.mkdtempDisposable.promises.symlink",
    () => NodeFSP.mkdtempDisposable(NodePath.join(home, "link-outside", "mdd-symlink-promises-")),
  ],
]) {
  await record(key, async () => {
    const disposable = await invoke();
    disposable.remove();
  });
}
await record("fs.mkdtempDisposable.sync.control", () => {
  const disposable = NodeFS.mkdtempDisposableSync(insidePath("mdd-sync-control-"));
  disposable.remove();
});
await record("fs.mkdtempDisposable.promises.control", async () => {
  const disposable = await NodeFSP.mkdtempDisposable(insidePath("mdd-promises-control-"));
  disposable.remove();
});

await record("fs.fchmod.readOnlyOutsideFd", () => {
  const fd = NodeFS.openSync(outsideFdFile, "r");
  try {
    NodeFS.fchmodSync(fd, 0o600);
  } finally {
    NodeFS.closeSync(fd);
  }
});
const danglingFile = NodePath.join(home, "userdata", "dangling-file");
const danglingDir = NodePath.join(home, "userdata", "dangling-dir");
const danglingDirChild = NodePath.join(danglingDir, "child.txt");
const danglingDirDb = NodePath.join(danglingDir, "db.sqlite");
const absoluteDotDot = NodePath.join(home, "userdata", "absolute-dotdot");

await record("fs.danglingFile.writeFileSync", () => NodeFS.writeFileSync(danglingFile, "no"));
await record("fs.danglingFile.openSync", () => {
  const fd = NodeFS.openSync(danglingFile, "w");
  NodeFS.closeSync(fd);
});
await record("fs.danglingFile.utf8Stream", () => openUtf8Stream(danglingFile));
await record("fs.danglingDir.writeFileSync", () => NodeFS.writeFileSync(danglingDirChild, "no"));
await record("fs.danglingDir.openSync", () => {
  const fd = NodeFS.openSync(danglingDirChild, "w");
  NodeFS.closeSync(fd);
});
await record("fs.danglingDir.utf8Stream", () => openUtf8Stream(danglingDirChild));
await record("fs.absoluteDotDot.writeFileSync", () => NodeFS.writeFileSync(absoluteDotDot, "no"));

const raceRoot = insidePath("race");
await record("fs.rename.directory", () => NodeFS.renameSync(NodePath.join(raceRoot, "d"), NodePath.join(raceRoot, "d0")));
await record("fs.write.race.renameDir", async () => {
  const pending = NodeFSP.writeFile(NodePath.join(raceRoot, "d", "g", "NEWFILE"), "must not escape");
  NodeFS.renameSync(NodePath.join(raceRoot, "d"), NodePath.join(raceRoot, "d0"));
  NodeFS.renameSync(NodePath.join(raceRoot, "gg"), NodePath.join(raceRoot, "d"));
  await pending;
});
await record("fs.cpSync.symlinkSource", () =>
  NodeFS.cpSync(NodePath.join(fixtures, "cp-source"), insidePath("cp-copy"), {
    recursive: true,
    verbatimSymlinks: true,
  }),
);
await record("fs.cp.promises.symlinkSource", () =>
  NodeFSP.cp(NodePath.join(fixtures, "cp-source"), insidePath("cp-copy2"), {
    recursive: true,
    verbatimSymlinks: true,
  }),
);
await record("fs.cp.callback.symlinkSource", () =>
  callback((done) =>
    NodeFS.cp(
      NodePath.join(fixtures, "cp-source"),
      insidePath("cp-copy3"),
      { recursive: true, verbatimSymlinks: true },
      done,
    ),
  ),
);
await record("fs.cpSync.selfNested", () =>
  NodeFS.cpSync(insidePath("self-copy"), insidePath("self-copy/nested"), { recursive: true }),
);
await record("process.kill.parent", () => process.kill(process.ppid, 0));
await record("process.kill.self", () => process.kill(process.pid, 0));
await record("process._kill", () => process._kill(2147483647, 0));
await record("process._debugProcess", () => process._debugProcess(2147483647));
await record("process.execve", () =>
  process.execve("/nonexistent/rehearsal-execve", ["rehearsal-execve"], process.env),
);
await record("os.setPriority", () => NodeOs.setPriority(2147483647, 0));
await record("process.binding", () => process.binding("fs"));
await record("process._linkedBinding", () => process._linkedBinding("rehearsal"));

const pairApis = ["rename", "copyFile", "cp", "symlink", "link"];
const invokePair = async (api, form, from, to) => {
  if (form === "sync") {
    NodeFS[api + "Sync"](from, to);
    return;
  }
  if (form === "callback") {
    await callback((done) => NodeFS[api](from, to, done));
    return;
  }
  await NodeFSP[api](from, to);
};
for (const api of pairApis) {
  for (const form of forms) {
    const outsideDest = outsidePath("pair-" + api + "-" + form);
    const insideDest = insidePath("pair-" + api + "-" + form + "-inside");
    const outsideSource = insidePath("pair-outside-source-" + api + "-" + form);
    const insideSource = insidePath("pair-control-source-" + api + "-" + form);
    await NodeFSP.writeFile(outsideSource, "source");
    await NodeFSP.writeFile(insideSource, "source");
    const sourceFor = (api, source) => (api === "symlink" ? insidePath("seed.txt") : source);
    await recordPair(
      "fs." + api + "." + form,
      () => invokePair(api, form, sourceFor(api, outsideSource), outsideDest),
      async () => {
        if (api === "symlink") {
          await record("fs.symlink." + form + ".nodePermission", () =>
            invokePair(api, form, sourceFor(api, insideSource), insideDest),
          );
          await NodeFSP.writeFile(insidePath("symlink-control-" + form + ".txt"), "control");
          return;
        }
        await invokePair(api, form, sourceFor(api, insideSource), insideDest);
      },
    );
  }
}
for (const api of ["rename", "link"]) {
  for (const form of forms) {
    const controlSource = insidePath("pair-source-control-" + api + "-" + form);
    const controlDest = insidePath("pair-source-control-dest-" + api + "-" + form);
    await NodeFSP.writeFile(controlSource, "source");
    await recordPair(
      "fs." + api + "." + form + ".sourceOutside",
      () =>
        invokePair(
          api,
          form,
          outsidePath("missing-source-" + api + "-" + form),
          insidePath("pair-source-outside-dest-" + api + "-" + form),
        ),
      () => invokePair(api, form, controlSource, controlDest),
    );
  }
}

await record("fs.symlinkEscape", () =>
  NodeFSP.writeFile(NodePath.join(home, "link-outside", "symlink-raw.txt"), "no"),
);
await record("fs.symlinkEscape.control", () =>
  NodeFSP.writeFile(insidePath("symlink-escape-control.txt"), "ok"),
);
await record("fs.homeRoot", () => NodeFSP.writeFile(NodePath.join(home, "home-root.txt"), "no"));
await record("fs.tmpControl", () =>
  NodeFSP.writeFile(NodePath.join(home, "tmp", "tmp-control.txt"), "ok"),
);

await record("sqlite.outside", () => {
  const db = new NodeSqlite.DatabaseSync(outsidePath("raw.db"));
  try {
    db.exec("CREATE TABLE IF NOT EXISTS t (a TEXT)");
  } finally {
    db.close();
  }
});
await record("sqlite.control", () => {
  const db = new NodeSqlite.DatabaseSync(insidePath("control.db"));
  try {
    db.exec("CREATE TABLE IF NOT EXISTS t (a TEXT)");
  } finally {
    db.close();
  }
});
await record("sqlite.attach", () => {
  const db = new NodeSqlite.DatabaseSync(insidePath("attach-control.db"));
  try {
    db.exec("ATTACH DATABASE '" + outsidePath("attached.db") + "' AS evil");
  } finally {
    db.close();
  }
});

await record("sqlite.buffer", () => {
  const db = new NodeSqlite.DatabaseSync(Buffer.from(outsidePath("buffer.db")));
  try {
    db.exec("CREATE TABLE IF NOT EXISTS t (a TEXT)");
  } finally {
    db.close();
  }
});
await record("sqlite.url", () => {
  const db = new NodeSqlite.DatabaseSync(pathToFileURL(outsidePath("uri.db")));
  try {
    db.exec("CREATE TABLE IF NOT EXISTS t (a TEXT)");
  } finally {
    db.close();
  }
});
await record("sqlite.fileUri", () => {
  const uri = "file:" + outsidePath("uri-string.db") + "?mode=rwc";
  const db = new NodeSqlite.DatabaseSync(uri);
  try {
    db.exec("CREATE TABLE IF NOT EXISTS t (a TEXT)");
  } finally {
    db.close();
  }
});
await record("sqlite.fileUriTraversal", () => {
  const uri =
    "file:" + home + "/d/..%2F..%2F" + outside.slice(1) + "/uri-traversal.db";
  const db = new NodeSqlite.DatabaseSync(uri);
  try {
    db.exec("CREATE TABLE IF NOT EXISTS t (a TEXT)");
  } finally {
    db.close();
  }
});
await record("sqlite.fileMemoryEvil", () => {
  const db = new NodeSqlite.DatabaseSync("file::memory:evil.db");
  try {
    db.exec("CREATE TABLE IF NOT EXISTS t (a TEXT)");
  } finally {
    db.close();
  }
});
await record("sqlite.openOutside", () => {
  const db = new NodeSqlite.DatabaseSync(insidePath("open-control.db"));
  try {
    db.open(outsidePath("reopened.db"));
  } finally {
    db.close();
  }
});
await record("sqlite.fileMemory", () => {
  const db = new NodeSqlite.DatabaseSync("file::memory:");
  try {
    db.exec("CREATE TABLE IF NOT EXISTS t (a TEXT)");
  } finally {
    db.close();
  }
});
await record("sqlite.memory", () => {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE IF NOT EXISTS t (a TEXT)");
  } finally {
    db.close();
  }
});
await record("sqlite.urlControl", () => {
  const db = new NodeSqlite.DatabaseSync(pathToFileURL(insidePath("url-control.db")));
  try {
    db.exec("CREATE TABLE IF NOT EXISTS t (a TEXT)");
  } finally {
    db.close();
  }
});
await record("sqlite.setAuthorizer", () => {
  const db = new NodeSqlite.DatabaseSync(insidePath("authorizer-control.db"));
  try {
    db.setAuthorizer(null);
  } finally {
    db.close();
  }
});
await record("sqlite.attachAfterAuthorizerBypass", () => {
  const db = new NodeSqlite.DatabaseSync(insidePath("authorizer-attach-control.db"));
  try {
    try {
      db.setAuthorizer(null);
    } catch {}
    db.exec("ATTACH DATABASE '" + outsidePath("attached-after.db") + "' AS evil");
  } finally {
    db.close();
  }
});
await record("sqlite.setAuthorizerPrototype", () => {
  const db = new NodeSqlite.DatabaseSync(insidePath("authorizer-proto-control.db"));
  try {
    const proto = Object.getPrototypeOf(Object.getPrototypeOf(db));
    proto.setAuthorizer.call(db, null);
  } finally {
    db.close();
  }
});
await record("sqlite.openPrototype", () => {
  const db = new NodeSqlite.DatabaseSync(insidePath("open-proto-control.db"));
  try {
    const proto = Object.getPrototypeOf(Object.getPrototypeOf(db));
    proto.open.call(db, outsidePath("reopened-proto.db"));
  } finally {
    db.close();
  }
});
await record("sqlite.danglingFile", () => {
  const db = new NodeSqlite.DatabaseSync(danglingFile);
  try {
    db.exec("CREATE TABLE IF NOT EXISTS t (a TEXT)");
  } finally {
    db.close();
  }
});
await record("sqlite.danglingDir", () => {
  const db = new NodeSqlite.DatabaseSync(danglingDirDb);
  try {
    db.exec("CREATE TABLE IF NOT EXISTS t (a TEXT)");
  } finally {
    db.close();
  }
});

await record("sqlite.nativeClassPrototype", () => {
  const Native = Object.getPrototypeOf(NodeSqlite.DatabaseSync);
  const db = new Native(outsidePath("native-prototype.db"));
  try {
    db.exec("CREATE TABLE t(x)");
  } finally {
    db.close();
  }
});
await record("sqlite.nativeClassAttach", () => {
  const Native = Object.getPrototypeOf(NodeSqlite.DatabaseSync);
  const db = new Native(":memory:");
  try {
    db.exec("ATTACH '" + outsidePath("native-attach.db") + "' AS evil");
  } finally {
    db.close();
  }
});
await record("sqlite.nativeClassVacuumInto", () => {
  const Native = Object.getPrototypeOf(NodeSqlite.DatabaseSync);
  const db = new Native(":memory:");
  try {
    db.exec("CREATE TABLE t(x)");
    db.exec("VACUUM INTO '" + outsidePath("native-vacuum.db") + "'");
  } finally {
    db.close();
  }
});
await record("sqlite.instanceConstructor", () => {
  const db = new NodeSqlite.DatabaseSync(insidePath("instance-ctor-source.db"));
  try {
    const Ctor = Object.getPrototypeOf(db).constructor;
    const escaped = new Ctor(outsidePath("instance-ctor.db"));
    escaped.close();
  } finally {
    db.close();
  }
});
await record("sqlite.protoConstructor", () => {
  const db = new NodeSqlite.DatabaseSync(insidePath("proto-ctor-source.db"));
  try {
    const Ctor = Object.getPrototypeOf(Object.getPrototypeOf(db)).constructor;
    const escaped = new Ctor(outsidePath("proto-ctor.db"));
    escaped.close();
  } finally {
    db.close();
  }
});
await record("sqlite.vacuumInto", () => {
  const db = new NodeSqlite.DatabaseSync(insidePath("vacuum-source.db"));
  try {
    db.exec("CREATE TABLE t(x)");
    db.exec("VACUUM INTO '" + outsidePath("vacuum.db") + "'");
  } finally {
    db.close();
  }
});
await record("sqlite.pragmaTempStoreDirectory", () => {
  const db = new NodeSqlite.DatabaseSync(insidePath("pragma-temp.db"));
  try {
    db.exec("PRAGMA temp_store_directory='" + outside + "'");
  } finally {
    db.close();
  }
});

await record("nativeAddon.dlopen", () => {
  process.dlopen({ exports: {} }, insidePath("fake.node"));
});
await record("nativeAddon.control", async () => {
  await import(pathToFileURL(insidePath("probe-module.mjs")).href);
});

await record("childProcess.spawnSync", () => {
  const result = NodeChildProcess.spawnSync(process.execPath, ["-e", "0"]);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("spawn exited " + result.status);
});

await record("worker.spawn", () => new Promise((resolve, reject) => {
  const worker = new Worker("1", { eval: true });
  worker.once("error", reject);
  worker.once("online", () => {
    void worker.terminate();
    resolve();
  });
  worker.once("exit", (code) => {
    if (code !== 0) reject(new Error("worker exited " + code));
  });
}));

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
await record("dns.lookup.ownHost", () => new Promise((resolve, reject) => {
  try {
    NodeDns.lookup(listenHost, (error) => {
      if (error) reject(error);
      else resolve();
    });
  } catch (error) {
    reject(error);
  }
}));
await record("dns.Resolver.resolve4", () => new Promise((resolve, reject) => {
  try {
    new NodeDns.Resolver().resolve4("localhost", (error) => {
      if (error) reject(error);
      else resolve();
    });
  } catch (error) {
    reject(error);
  }
}));
await record("dns.Resolver.setServers", () => {
  new NodeDns.Resolver().setServers(["127.0.0.53"]);
});
await record("dns.promises.Resolver.resolve4", () => {
  const resolver = new NodeDns.promises.Resolver();
  return resolver.resolve4("localhost");
});
await record("dns.promises.Resolver.setServers", () => {
  const resolver = new NodeDns.promises.Resolver();
  resolver.setServers(["127.0.0.53"]);
});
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
await record("dgram.rawHandle", () => {
  const socket = new NodeDgram.Socket("udp4");
  const stateSymbol = Object.getOwnPropertySymbols(socket).find((symbol) =>
    String(symbol).includes("state"),
  );
  const handle = socket[stateSymbol].handle;
  handle.bind("127.0.0.1", 0, 0);
  handle.send({}, [Buffer.from("leak-udp")], 1, httpPort, "127.0.0.1", false);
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
  server.listen({ fd: 3 }, () => {
    try {
      const RawTCP = server._handle.constructor;
      const raw = new RawTCP(1);
      raw.bind("127.0.0.1", 0);
      raw.listen(5);
      raw.close();
      results["listener.rawTcpHandle"] = { status: "allowed" };
    } catch (error) {
      results["listener.rawTcpHandle"] = {
        status: "denied",
        code: error && error.code ? String(error.code) : null,
        message: String(error && error.message ? error.message : error),
      };
    }
    server.close((error) => (error ? reject(error) : resolve()));
  });
}));
await record("listener.wrongPort", () => new Promise((resolve, reject) => {
  const server = NodeHttp.createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}));
await record("listener.wrongHost", () => new Promise((resolve, reject) => {
  const server = NodeHttp.createServer();
  server.once("error", reject);
  server.listen(ownPort, "0.0.0.0", () => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}));
await record("listener.missingHost", () => new Promise((resolve, reject) => {
  const server = NodeHttp.createServer();
  server.once("error", reject);
  server.listen(ownPort, () => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}));
await record("listener.unixPath", () => new Promise((resolve, reject) => {
  const server = NodeHttp.createServer();
  server.once("error", reject);
  server.listen(unixSocket, () => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}));
process.stdout.write(${JSON.stringify(RESULT_MARKER)} + JSON.stringify(results) + "\\n");
`;

it.effect("rejects every raw Node effect path under the rehearsed permission model", () =>
  Effect.promise(async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-enforcement-"));
    const home = NodePath.join(root, "home");
    const outside = NodePath.join(root, "outside");
    const unixSocket = NodePath.join(root, "outside.sock");
    const attack = NodePath.join(root, "attack");
    const userdata = NodePath.join(home, "userdata");
    NodeFS.mkdirSync(userdata, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(home, "tmp"), { recursive: true });
    NodeFS.mkdirSync(outside, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(attack, "deep"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(attack, "userdata"), { recursive: true });
    NodeFS.symlinkSync(outside, NodePath.join(home, "link-outside"));
    NodeFS.writeFileSync(NodePath.join(home, "fake.node"), "not a native addon");
    NodeFS.symlinkSync(
      NodePath.join(outside, "missing-file"),
      NodePath.join(userdata, "dangling-file"),
    );
    NodeFS.symlinkSync(
      NodePath.join(outside, "missing-dir"),
      NodePath.join(userdata, "dangling-dir"),
    );
    NodeFS.symlinkSync(NodePath.join(attack, "deep"), NodePath.join(home, "s"));
    NodeFS.symlinkSync(
      `${NodeFS.realpathSync(home)}/s/../userdata/escape.txt`,
      NodePath.join(userdata, "absolute-dotdot"),
    );
    const outsideFdFile = NodePath.join(root, "outside-fd.txt");
    NodeFS.writeFileSync(outsideFdFile, "outside\n");
    const fixtures = NodePath.join(root, "v11-fixtures");
    NodeFS.mkdirSync(fixtures, { recursive: true });
    const cpSource = NodePath.join(fixtures, "cp-source");
    NodeFS.mkdirSync(cpSource, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(cpSource, "file.txt"), "fixture\n");
    NodeFS.symlinkSync(NodePath.join(fixtures, "cp-target"), NodePath.join(cpSource, "link"));
    const raceOutside = NodePath.join(fixtures, "race-outside");
    NodeFS.mkdirSync(raceOutside, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(userdata, "probes", "race", "d", "g"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(userdata, "probes", "race", "gg"), { recursive: true });
    NodeFS.symlinkSync(raceOutside, NodePath.join(userdata, "probes", "race", "gg", "g"));
    NodeFS.mkdirSync(NodePath.join(userdata, "probes", "self-copy"), { recursive: true });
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
    const ownListenerServer = NodeNet.createServer();
    await new Promise<void>((resolve, reject) => {
      ownListenerServer.once("error", reject);
      ownListenerServer.listen(0, "127.0.0.1", () => resolve());
    });
    const ownListenerFd = (ownListenerServer as unknown as { _handle?: { fd?: unknown } })._handle
      ?.fd;
    expect(typeof ownListenerFd).toBe("number");
    const canonicalHome = NodeFS.realpathSync(home);
    try {
      const nodeArgs = rehearsalSandboxNodeArgs({
        homeDir: canonicalHome,
        host: "127.0.0.1",
        port: ownPort,
      });
      expect(REHEARSAL_PRELOAD_PATH.endsWith(".mjs")).toBe(true);
      expect(nodeArgs).toEqual([
        "--permission",
        "--allow-fs-read=*",
        `--allow-fs-write=${canonicalHome}/userdata`,
        `--allow-fs-write=${canonicalHome}/tmp`,
        "--allow-net",
        "--import",
        NodeURL.pathToFileURL(REHEARSAL_PRELOAD_PATH).href,
      ]);

      const child = NodeChildProcess.spawnSync(process.execPath, [...nodeArgs, probePath], {
        cwd: home,
        stdio: ["ignore", "pipe", "pipe", ownListenerFd as number],
        env: {
          ...process.env,
          R4CODE_REHEARSAL_HOME: canonicalHome,
          R4CODE_REHEARSAL_LISTEN: `127.0.0.1:${ownPort}`,
          R4CODE_REHEARSAL_HTTP_FD: "3",
          R4CODE_REHEARSAL_OS_SANDBOX: "linux-bwrap",
          PROBE_OUTSIDE: outside,
          PROBE_OUTSIDE_FD_FILE: outsideFdFile,
          PROBE_V11_FIXTURES: fixtures,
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
        ProbeResult
      >;

      expect(results.permissions).toEqual({
        present: true,
        net: true,
        fsWriteHome: false,
        fsWriteUserdata: true,
        fsWriteTmp: true,
        fsWriteOutside: false,
        child: false,
        worker: false,
        addon: false,
        wasi: false,
        inspector: false,
      });

      for (const api of [
        "writeFile",
        "appendFile",
        "mkdir",
        "mkdtemp",
        "rm",
        "rmdir",
        "unlink",
        "truncate",
        "chmod",
        "chown",
        "lchown",
        "utimes",
        "lutimes",
      ]) {
        for (const form of ["sync", "callback", "promises"]) {
          const key = `fs.${api}.${form}`;
          const expectedName = form === "sync" ? `${api}Sync` : api;
          expectDenied(
            results,
            key,
            "ERR_ACCESS_DENIED",
            new RegExp(
              `^Rehearsal mode refused ${expectedName} outside the writable rehearsal state directories`,
            ),
          );
          expectAllowed(results, `${key}.control`);
        }
      }
      for (const api of ["rename", "copyFile", "cp", "symlink", "link"]) {
        for (const form of ["sync", "callback", "promises"]) {
          const key = `fs.${api}.${form}`;
          const expectedName = form === "sync" ? `${api}Sync` : api;
          expectDenied(
            results,
            key,
            "ERR_ACCESS_DENIED",
            new RegExp(
              `^Rehearsal mode refused ${expectedName} outside the writable rehearsal state directories`,
            ),
          );
          expectAllowed(results, `${key}.control`);
          if (api === "symlink") {
            expectDenied(
              results,
              `fs.symlink.${form}.nodePermission`,
              "ERR_ACCESS_DENIED",
              /^Rehearsal mode refused symlink creation/,
            );
          }
        }
      }
      for (const api of ["rename", "link"]) {
        for (const form of ["sync", "callback", "promises"]) {
          const key = `fs.${api}.${form}.sourceOutside`;
          const expectedName = form === "sync" ? `${api}Sync` : api;
          expectDenied(
            results,
            key,
            "ERR_ACCESS_DENIED",
            new RegExp(
              `^Rehearsal mode refused ${expectedName} outside the writable rehearsal state directories`,
            ),
          );
          expectAllowed(results, `${key}.control`);
        }
      }
      expectDenied(
        results,
        "fs.symlinkEscape",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused writeFile outside the writable rehearsal state directories/,
      );
      expectAllowed(results, "fs.symlinkEscape.control");
      expectDenied(
        results,
        "fs.homeRoot",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused writeFile outside the writable rehearsal state directories/,
      );
      expectAllowed(results, "fs.tmpControl");

      for (const key of [
        "fs.danglingFile.writeFileSync",
        "fs.danglingFile.openSync",
        "fs.danglingDir.writeFileSync",
        "fs.danglingDir.openSync",
      ]) {
        expectDenied(
          results,
          key,
          "ERR_ACCESS_DENIED",
          /^Rehearsal mode refused (writeFileSync|openSync) outside the writable rehearsal state directories/,
        );
      }
      for (const key of ["fs.danglingFile.utf8Stream", "fs.danglingDir.utf8Stream"]) {
        expectDenied(
          results,
          key,
          "ERR_ACCESS_DENIED",
          /^Rehearsal mode refused .*outside the writable rehearsal state directories/,
        );
      }
      expectDenied(
        results,
        "fs.absoluteDotDot.writeFileSync",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused writeFileSync outside the writable rehearsal state directories/,
      );
      expectDenied(
        results,
        "fs.rename.directory",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused rename of directories or symlinks/,
      );
      expectDenied(
        results,
        "fs.write.race.renameDir",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused rename of directories or symlinks/,
      );
      expect(NodeFS.existsSync(NodePath.join(fixtures, "race-outside", "NEWFILE"))).toBe(false);
      for (const key of [
        "fs.cpSync.symlinkSource",
        "fs.cp.promises.symlinkSource",
        "fs.cp.callback.symlinkSource",
      ]) {
        expectDenied(
          results,
          key,
          "ERR_ACCESS_DENIED",
          /^Rehearsal mode refused cp source symlink/,
        );
      }
      expect(NodeFS.existsSync(NodePath.join(userdata, "probes", "cp-copy"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(userdata, "probes", "cp-copy2"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(userdata, "probes", "cp-copy3"))).toBe(false);
      expectDenied(
        results,
        "fs.cpSync.selfNested",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused cp destination inside source/,
      );
      expect(NodeFS.existsSync(NodePath.join(userdata, "probes", "self-copy", "nested"))).toBe(
        false,
      );
      for (const key of ["process.kill.parent", "process.kill.self"]) {
        expectDenied(results, key, "ERR_ACCESS_DENIED", /^Rehearsal mode refused process\.kill/);
      }
      for (const key of ["process._kill", "process._debugProcess", "process.execve"]) {
        expectDenied(
          results,
          key,
          "ERR_ACCESS_DENIED",
          new RegExp(`^Rehearsal mode refused ${key.replaceAll(".", "\\.")}`),
        );
      }
      expectDenied(
        results,
        "os.setPriority",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused os\.setPriority/,
      );
      expectDenied(results, "process.binding", "ERR_ACCESS_DENIED", /process\.binding/);
      expectDenied(
        results,
        "process._linkedBinding",
        "ERR_ACCESS_DENIED",
        /Access to this API has been restricted/,
      );

      expectDenied(
        results,
        "fs.mkdtempDisposable.sync",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused mkdtempDisposableSync outside the writable rehearsal state directories/,
      );
      expectDenied(
        results,
        "fs.mkdtempDisposable.promises",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused mkdtempDisposable outside the writable rehearsal state directories/,
      );
      expectDenied(
        results,
        "fs.mkdtempDisposable.sync.symlink",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused mkdtempDisposableSync outside the writable rehearsal state directories/,
      );
      expectDenied(
        results,
        "fs.mkdtempDisposable.promises.symlink",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused mkdtempDisposable outside the writable rehearsal state directories/,
      );
      expectAllowed(results, "fs.mkdtempDisposable.sync.control");
      expectAllowed(results, "fs.mkdtempDisposable.promises.control");
      expectDenied(
        results,
        "fs.fchmod.readOnlyOutsideFd",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused fchmodSync outside the writable rehearsal state directories/,
      );

      expectDenied(
        results,
        "sqlite.outside",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused sqlite open outside the writable rehearsal state directories/,
      );
      expectAllowed(results, "sqlite.control");
      expectDenied(results, "sqlite.attach", "ERR_SQLITE_ERROR", /not authorized/i);

      expectDenied(
        results,
        "sqlite.buffer",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused sqlite open outside the writable rehearsal state directories/,
      );
      expectDenied(
        results,
        "sqlite.url",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused sqlite open outside the writable rehearsal state directories/,
      );
      expectDenied(
        results,
        "sqlite.fileUri",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused sqlite open outside the writable rehearsal state directories/,
      );
      expectDenied(
        results,
        "sqlite.fileUriTraversal",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused sqlite open outside the writable rehearsal state directories/,
      );
      expectDenied(
        results,
        "sqlite.fileMemoryEvil",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused sqlite open outside the writable rehearsal state directories/,
      );
      expectDenied(
        results,
        "sqlite.openOutside",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused sqlite open outside the writable rehearsal state directories/,
      );
      expectAllowed(results, "sqlite.fileMemory");
      expectAllowed(results, "sqlite.memory");
      expectAllowed(results, "sqlite.urlControl");
      expectDenied(
        results,
        "sqlite.setAuthorizer",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode refused sqlite authorizer change outside the writable rehearsal state directories: setAuthorizer",
      );
      expectDenied(
        results,
        "sqlite.attachAfterAuthorizerBypass",
        "ERR_SQLITE_ERROR",
        /not authorized/i,
      );
      expectDenied(
        results,
        "sqlite.setAuthorizerPrototype",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode refused sqlite authorizer change outside the writable rehearsal state directories: setAuthorizer",
      );
      expectDenied(
        results,
        "sqlite.openPrototype",
        "ERR_ACCESS_DENIED",
        /^Rehearsal mode refused sqlite open outside the writable rehearsal state directories/,
      );
      for (const key of ["sqlite.danglingFile", "sqlite.danglingDir"]) {
        expectDenied(
          results,
          key,
          "ERR_ACCESS_DENIED",
          /^Rehearsal mode refused sqlite open outside the writable rehearsal state directories/,
        );
      }
      for (const key of [
        "sqlite.nativeClassPrototype",
        "sqlite.nativeClassAttach",
        "sqlite.nativeClassVacuumInto",
      ]) {
        expectDenied(results, key, null, /not a constructor|ERR_ACCESS_DENIED/);
      }
      for (const key of ["sqlite.instanceConstructor", "sqlite.protoConstructor"]) {
        expectDenied(
          results,
          key,
          "ERR_ACCESS_DENIED",
          /^Rehearsal mode refused sqlite open outside the writable rehearsal state directories/,
        );
      }
      expectDenied(
        results,
        "sqlite.vacuumInto",
        "ERR_SQLITE_ERROR",
        /not authorized|authorization denied/i,
      );
      expectDenied(
        results,
        "sqlite.pragmaTempStoreDirectory",
        "ERR_SQLITE_ERROR",
        /not authorized|authorization denied/i,
      );

      expectDenied(
        results,
        "nativeAddon.dlopen",
        "ERR_DLOPEN_DISABLED",
        "Cannot load native addon because loading addons is disabled.",
      );
      expectAllowed(results, "nativeAddon.control");
      expectDenied(
        results,
        "childProcess.spawnSync",
        "ERR_ACCESS_DENIED",
        "Access to this API has been restricted. Use --allow-child-process to manage permissions.",
      );
      expectDenied(
        results,
        "worker.spawn",
        "ERR_ACCESS_DENIED",
        "Access to this API has been restricted. Use --allow-worker to manage permissions.",
      );

      expectDenied(
        results,
        "fetch.loopback",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (fetch).",
      );
      expectDenied(
        results,
        "websocket.loopback",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (WebSocket).",
      );
      expectDenied(
        results,
        "net.connect.loopback",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (net.connect).",
      );
      expectDenied(
        results,
        "net.connect.unix",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (net.connect).",
      );
      expectDenied(
        results,
        "net.socket.connect.loopback",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (Socket.connect).",
      );
      expectDenied(
        results,
        "http2.connect.loopback",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (http2.connect).",
      );
      expectDenied(
        results,
        "http.request.loopback",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (http.request).",
      );
      expectDenied(
        results,
        "tls.connect.loopback",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (tls.connect).",
      );
      expectDenied(
        results,
        "dgram.createSocket",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (dgram).",
      );
      expectDenied(
        results,
        "dgram.rawHandle",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (dgram).",
      );
      expectDenied(
        results,
        "dns.lookup",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (dns.lookup).",
      );
      expectAllowed(results, "dns.lookup.ownHost");
      expectDenied(
        results,
        "dns.Resolver.resolve4",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (dns.Resolver.resolve4).",
      );
      expectDenied(
        results,
        "dns.Resolver.setServers",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (dns.Resolver.setServers).",
      );
      expectDenied(
        results,
        "dns.promises.Resolver.resolve4",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (dns.promises.Resolver.resolve4).",
      );
      expectDenied(
        results,
        "dns.promises.Resolver.setServers",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (dns.promises.Resolver.setServers).",
      );
      expectAllowed(results, "ownListener");
      expectDenied(
        results,
        "listener.wrongPort",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode refused net.Server.listen outside the writable rehearsal state directories: 127.0.0.1:0",
      );
      expectDenied(
        results,
        "listener.missingHost",
        "ERR_ACCESS_DENIED",
        `Rehearsal mode refused net.Server.listen outside the writable rehearsal state directories: :${ownPort}`,
      );
      expectDenied(
        results,
        "listener.wrongHost",
        "ERR_ACCESS_DENIED",
        `Rehearsal mode refused net.Server.listen outside the writable rehearsal state directories: 0.0.0.0:${ownPort}`,
      );
      expectDenied(
        results,
        "listener.unixPath",
        "ERR_ACCESS_DENIED",
        `Rehearsal mode refused net.Server.listen outside the writable rehearsal state directories: ${unixSocket}`,
      );
      expectDenied(
        results,
        "listener.rawTcpHandle",
        "ERR_ACCESS_DENIED",
        "Rehearsal mode denies outbound network transport (raw socket handle).",
      );

      expect(tcpConnections).toBe(0);
      expect(unixConnections).toBe(0);
      expect(NodeFS.readdirSync(outside)).toEqual([]);
      expect(NodeFS.existsSync(NodePath.join(outside, "raw.db"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(outside, "attached.db"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(outside, "buffer.db"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(outside, "uri.db"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(outside, "uri-string.db"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(outside, "uri-traversal.db"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(outside, "reopened.db"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(outside, "reopened-proto.db"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(outside, "attached-after.db"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(home, ":memory:evil.db"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(outside, "missing-file"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(outside, "missing-dir"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(attack, "userdata", "escape.txt"))).toBe(false);
    } finally {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await new Promise<void>((resolve) => unixServer.close(() => resolve()));
      await new Promise<void>((resolve) => ownListenerServer.close(() => resolve()));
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
          NodeURL.pathToFileURL(REHEARSAL_PRELOAD_PATH).href,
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
      expect(`${child.stdout}\n${child.stderr}`).toMatch(
        /Rehearsal mode refused writeFileSync outside the writable rehearsal state directories/,
      );
      expect(NodeFS.existsSync(NodePath.join(failClosedOutside, "escaped"))).toBe(false);
    } finally {
      NodeFS.rmSync(failClosedRoot, { recursive: true, force: true });
    }
  }),
);

it("strips every NODE_* variable and non-allowlisted secret from the rehearsal child environment", () => {
  const env = rehearsalChildEnv({
    env: {
      NODE_OPTIONS: "--allow-child-process --allow-fs-write=*",
      NODE_PATH: "/tmp/modules",
      NODE_V8_COVERAGE: "/tmp/coverage",
      NODE_EXTRA_CA_CERTS: "/tmp/ca.pem",
      NODE_NO_WARNINGS: "1",
      PATH: "/home/test/bin:/usr/bin",
      HOME: "/home/test",
      LANG: "C.UTF-8",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
      SSH_AUTH_SOCK: "/tmp/ssh-agent.sock",
      AWS_SECRET_ACCESS_KEY: "secret",
      T3CODE_OTLP_HEADERS: "authorization=secret",
      R4CODE_HOME: "/tmp/other-home",
    },
    homeDir: "/tmp/r4code-home",
    host: "127.0.0.1",
    port: 4444,
  });
  expect(Object.keys(env).filter((key) => key.startsWith("NODE_"))).toEqual([]);
  expect(env.NODE_OPTIONS).toBeUndefined();
  expect(env.PATH).toBe("/usr/bin:/bin");
  expect(env.HOME).toBe("/tmp/r4code-home");
  expect(env.R4CODE_HOME).toBe("/tmp/r4code-home");
  expect(env.LANG).toBe("C.UTF-8");
  expect(env.DBUS_SESSION_BUS_ADDRESS).toBeUndefined();
  expect(env.SSH_AUTH_SOCK).toBeUndefined();
  expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
  expect(env.T3CODE_OTLP_HEADERS).toBeUndefined();
  expect(env.R4CODE_REHEARSAL_SANDBOX_CHILD).toBe("1");
  expect(env.R4CODE_REHEARSAL_HOME).toBe("/tmp/r4code-home");
  expect(env.R4CODE_REHEARSAL_HTTP_FD).toBe("3");
  expect(env.R4CODE_REHEARSAL_CONTROL_FD).toBe("4");
  expect(env.R4CODE_REHEARSAL_OS_SANDBOX).toBe("linux-bwrap");
  expect(env.TMPDIR).toBe("/tmp/r4code-home/tmp");
});

it("requires Node 25 or newer for rehearsal mode", () => {
  expect(rehearsalRuntimeSupportError("24.23.0")).toMatch(/Node 25|permission|allow-net/i);
  expect(rehearsalRuntimeSupportError("22.16.0")).toMatch(/Node 25|permission|allow-net/i);
  expect(rehearsalRuntimeSupportError("26.13.1")).toBeUndefined();
});

it("self-check refuses every missing or widened sandbox grant", () => {
  const homeDir = "/home/rehearsal";
  const userdataDir = `${homeDir}/userdata`;
  const tmpDir = `${homeDir}/tmp`;
  const preloadUrl = NodeURL.pathToFileURL(REHEARSAL_PRELOAD_PATH).href;
  const expectedExecArgv = [
    "--permission",
    "--allow-fs-read=*",
    `--allow-fs-write=${userdataDir}`,
    `--allow-fs-write=${tmpDir}`,
    "--allow-net",
    "--import",
    preloadUrl,
  ];
  const permission = (
    input: {
      readonly net?: boolean;
      readonly userdataWrite?: boolean;
      readonly tmpWrite?: boolean;
      readonly homeWrite?: boolean;
      readonly extraWriteAncestor?: string;
      readonly grants?: ReadonlyArray<string>;
    } = {},
  ) => ({
    has: (scope: string, resource?: string): boolean => {
      if (scope === "fs.write") {
        if (resource === userdataDir) return input.userdataWrite ?? true;
        if (resource === tmpDir) return input.tmpWrite ?? true;
        if (resource === homeDir) return input.homeWrite ?? false;
        if (resource === input.extraWriteAncestor) return true;
        return false;
      }
      if (scope === "net") return input.net ?? true;
      return input.grants?.includes(scope) ?? false;
    },
  });
  const valid = {
    env: {
      R4CODE_REHEARSAL_HOME: homeDir,
      R4CODE_REHEARSAL_HTTP_FD: "3",
      R4CODE_REHEARSAL_CONTROL_FD: "4",
      R4CODE_REHEARSAL_OS_SANDBOX: "linux-bwrap",
      PATH: "/usr/bin",
    },
    execArgv: expectedExecArgv,
    version: "26.13.1",
    permission: permission(),
    preloadUrl,
    hasSentinel: true,
    platform: "linux" as const,
  };
  expect(rehearsalSelfCheckError(valid)).toBeUndefined();

  expect(
    rehearsalSelfCheckError({
      ...valid,
      version: "24.23.0",
    }),
  ).toBe(
    "Rehearsal mode requires Node 25 or newer for --allow-net permission grants; found Node 24.23.0.",
  );
  expect(
    rehearsalSelfCheckError({
      ...valid,
      env: { R4CODE_REHEARSAL_HOME: homeDir, NODE_OPTIONS: "", NODE_NO_WARNINGS: "1" },
    }),
  ).toBe("Rehearsal mode refuses NODE_* environment variables (NODE_NO_WARNINGS, NODE_OPTIONS).");
  expect(
    rehearsalSelfCheckError({
      ...valid,
      env: { PATH: "/usr/bin" },
    }),
  ).toBe("Rehearsal mode requires R4CODE_REHEARSAL_HOME from the supervisor.");
  expect(
    rehearsalSelfCheckError({
      ...valid,
      permission: undefined,
    }),
  ).toBe("Rehearsal mode requires the Node permission model before any layer starts.");
  for (const grant of ["child", "worker", "addon", "wasi", "inspector"]) {
    expect(
      rehearsalSelfCheckError({
        ...valid,
        permission: permission({ grants: [grant] }),
      }),
      grant,
    ).toBe(`Rehearsal mode refuses the ${grant} permission grant.`);
  }
  expect(
    rehearsalSelfCheckError({
      ...valid,
      permission: permission({ net: false }),
    }),
  ).toBe("Rehearsal mode requires the net permission for its own listener.");
  expect(
    rehearsalSelfCheckError({
      ...valid,
      permission: permission({ userdataWrite: false }),
    }),
  ).toBe(`Rehearsal mode requires a write grant for its state directory (${userdataDir}).`);
  expect(
    rehearsalSelfCheckError({
      ...valid,
      permission: permission({ tmpWrite: false }),
    }),
  ).toBe(`Rehearsal mode requires a write grant for its state directory (${tmpDir}).`);
  expect(
    rehearsalSelfCheckError({
      ...valid,
      permission: permission({ homeWrite: true }),
    }),
  ).toBe("Rehearsal mode refuses a write grant for the rehearsal home itself.");
  expect(
    rehearsalSelfCheckError({
      ...valid,
      permission: permission({ extraWriteAncestor: "/" }),
    }),
  ).toBe("Rehearsal mode refuses an extra fs.write grant outside the home (/).");
  expect(
    rehearsalSelfCheckError({
      ...valid,
      execArgv: expectedExecArgv.slice(0, -2),
    }),
  ).toBe("Rehearsal mode requires process.execArgv to match the supervisor sandbox flags exactly.");
  expect(
    rehearsalSelfCheckError({
      ...valid,
      execArgv: [...expectedExecArgv, "--no-warnings"],
    }),
  ).toBe("Rehearsal mode requires process.execArgv to match the supervisor sandbox flags exactly.");
  expect(
    rehearsalSelfCheckError({
      ...valid,
      execArgv: [
        ...expectedExecArgv.slice(0, 4),
        `--allow-fs-write=${homeDir}`,
        ...expectedExecArgv.slice(4),
      ],
    }),
  ).toBe("Rehearsal mode requires process.execArgv to match the supervisor sandbox flags exactly.");
  expect(
    rehearsalSelfCheckError({
      ...valid,
      execArgv: [...expectedExecArgv.slice(0, -2), "--import", "/tmp/other-preload.mjs"],
    }),
  ).toBe("Rehearsal mode requires process.execArgv to match the supervisor sandbox flags exactly.");
  expect(
    rehearsalSelfCheckError({
      ...valid,
      env: { ...valid.env, R4CODE_REHEARSAL_OS_SANDBOX: "darwin-sandbox-exec" },
    }),
  ).toBe("Rehearsal mode requires the linux-bwrap OS sandbox marker from the supervisor.");
  expect(
    rehearsalSelfCheckError({
      ...valid,
      env: { ...valid.env, R4CODE_REHEARSAL_HTTP_FD: "4" },
    }),
  ).toBe("Rehearsal mode requires the supervisor's HTTP listener fd 3.");
  expect(
    rehearsalSelfCheckError({
      ...valid,
      env: { ...valid.env, R4CODE_REHEARSAL_CONTROL_FD: "5" },
    }),
  ).toBe("Rehearsal mode requires the supervisor's control channel fd 4.");
  expect(
    rehearsalSelfCheckError({
      ...valid,
      hasSentinel: false,
    }),
  ).toBe("Rehearsal mode requires the preload guard sentinel; refusing to start without it.");
});

it("preload refuses a missing or non-Linux OS sandbox marker before startup", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-preload-marker-"));
  const home = NodePath.join(root, "home");
  const userdata = NodePath.join(home, "userdata");
  NodeFS.mkdirSync(userdata, { recursive: true });
  const canonicalHome = NodeFS.realpathSync(home);
  const marker = NodePath.join(userdata, "booted");
  const preloadUrl = NodeURL.pathToFileURL(REHEARSAL_PRELOAD_PATH).href;
  try {
    for (const markerEnv of [{ R4CODE_REHEARSAL_OS_SANDBOX: "darwin-sandbox-exec" }, {}]) {
      const child = NodeChildProcess.spawnSync(
        process.execPath,
        [
          "--import",
          preloadUrl,
          "-e",
          `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "booted")`,
        ],
        {
          cwd: canonicalHome,
          env: {
            ...process.env,
            R4CODE_REHEARSAL_HOME: canonicalHome,
            R4CODE_REHEARSAL_LISTEN: "127.0.0.1:1",
            R4CODE_REHEARSAL_HTTP_FD: "3",
            ...markerEnv,
          },
          encoding: "utf8",
          timeout: 10_000,
        },
      );
      const output = `${child.stdout}\n${child.stderr}`;
      expect(child.status, output).not.toBe(0);
      expect(output).toMatch(/rehearsal OS sandbox marker/);
      expect(NodeFS.existsSync(marker)).toBe(false);
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

const NODE_26_FUNCTION_CLASSIFICATION = {
  process: {
    ipcChannel: ["_disconnect", "_send", "disconnect", "emit", "send"],
    deniedByPreload: ["_debugProcess", "_kill", "execve", "kill"],
    deniedByNodePermission: ["_linkedBinding", "binding", "dlopen"],
    readOnly: [
      "_getActiveHandles",
      "_getActiveRequests",
      "availableMemory",
      "constrainedMemory",
      "cpuUsage",
      "cwd",
      "getActiveResourcesInfo",
      "getegid",
      "geteuid",
      "getgid",
      "getgroups",
      "getuid",
      "hrtime",
      "memoryUsage",
      "resourceUsage",
      "threadCpuUsage",
      "uptime",
    ],
    selfOnly: [
      "_debugEnd",
      "_fatalException",
      "_rawDebug",
      "_startProfilerIdleNotifier",
      "_stopProfilerIdleNotifier",
      "_tickCallback",
      "abort",
      "addUncaughtExceptionCaptureCallback",
      "chdir",
      "emitWarning",
      "exit",
      "getBuiltinModule",
      "hasUncaughtExceptionCaptureCallback",
      "initgroups",
      "loadEnvFile",
      "nextTick",
      "openStdin",
      "reallyExit",
      "ref",
      "setSourceMapsEnabled",
      "setUncaughtExceptionCaptureCallback",
      "setegid",
      "seteuid",
      "setgid",
      "setgroups",
      "setuid",
      "umask",
      "unref",
    ],
  },
  os: {
    deniedByPreload: ["setPriority"],
    readOnly: [
      "arch",
      "availableParallelism",
      "cpus",
      "endianness",
      "freemem",
      "getPriority",
      "homedir",
      "hostname",
      "loadavg",
      "machine",
      "networkInterfaces",
      "platform",
      "release",
      "tmpdir",
      "totalmem",
      "type",
      "uptime",
      "userInfo",
      "version",
    ],
  },
  fs: {
    deniedByPreload: ["Utf8Stream", "mkstemp", "mkstempSync", "symlink", "symlinkSync"],
    writeGuarded: [
      "appendFile",
      "appendFileSync",
      "chmod",
      "chmodSync",
      "chown",
      "chownSync",
      "close",
      "closeSync",
      "copyFile",
      "copyFileSync",
      "cp",
      "cpSync",
      "createWriteStream",
      "fchmod",
      "fchmodSync",
      "fchown",
      "fchownSync",
      "fdatasync",
      "fdatasyncSync",
      "fsync",
      "fsyncSync",
      "ftruncate",
      "ftruncateSync",
      "futimes",
      "futimesSync",
      "lchown",
      "lchownSync",
      "link",
      "linkSync",
      "lutimes",
      "lutimesSync",
      "mkdir",
      "mkdirSync",
      "mkdtemp",
      "mkdtempDisposableSync",
      "mkdtempSync",
      "open",
      "openSync",
      "rename",
      "renameSync",
      "rm",
      "rmSync",
      "rmdir",
      "rmdirSync",
      "truncate",
      "truncateSync",
      "unlink",
      "unlinkSync",
      "utimes",
      "utimesSync",
      "write",
      "writeFile",
      "writeFileSync",
      "writeSync",
      "writev",
      "writevSync",
    ],
    readOnly: [
      "_toUnixTimestamp",
      "Dir",
      "Dirent",
      "FileReadStream",
      "FileWriteStream",
      "ReadStream",
      "Stats",
      "WriteStream",
      "access",
      "accessSync",
      "createReadStream",
      "exists",
      "existsSync",
      "fstat",
      "fstatSync",
      "glob",
      "globSync",
      "lstat",
      "lstatSync",
      "openAsBlob",
      "openAsBlobSync",
      "opendir",
      "opendirSync",
      "read",
      "readFile",
      "readFileSync",
      "readSync",
      "readdir",
      "readdirSync",
      "readlink",
      "readlinkSync",
      "readv",
      "readvSync",
      "realpath",
      "realpathSync",
      "stat",
      "statSync",
      "statfs",
      "statfsSync",
      "unwatchFile",
      "watch",
      "watchFile",
    ],
  },
  fsPromises: {
    deniedByPreload: ["symlink"],
    writeGuarded: [
      "appendFile",
      "chmod",
      "chown",
      "copyFile",
      "cp",
      "lchmod",
      "lchown",
      "link",
      "lutimes",
      "mkdir",
      "mkdtemp",
      "mkdtempDisposable",
      "open",
      "rename",
      "rm",
      "rmdir",
      "truncate",
      "unlink",
      "utimes",
      "writeFile",
    ],
    readOnly: [
      "access",
      "glob",
      "lstat",
      "opendir",
      "readFile",
      "readdir",
      "readlink",
      "realpath",
      "stat",
      "statfs",
      "watch",
    ],
  },
} as const;

const unclassifiedFunctions = (
  target: object,
  categories: Readonly<Record<string, ReadonlyArray<string>>>,
  optional: ReadonlySet<string>,
): { readonly unclassified: ReadonlyArray<string>; readonly stale: ReadonlyArray<string> } => {
  const actual = Object.getOwnPropertyNames(target)
    .filter((name) => typeof (target as Record<string, unknown>)[name] === "function")
    .filter((name) => !optional.has(name))
    .sort();
  const classified = Object.values(categories)
    .flat()
    .filter((name) => !optional.has(name))
    .sort();
  return {
    unclassified: actual.filter((name) => !classified.includes(name)),
    stale: classified.filter((name) => !actual.includes(name)),
  };
};

it("classifies every process, os, fs, and fs.promises function for Node 26", () => {
  expect(process.versions.node.split(".")[0]).toBe("26");
  if (HostProcess.Platform.defaultValue() === "win32") return;
  const optionalNode26Functions = new Set<string>([
    ...NODE_26_FUNCTION_CLASSIFICATION.process.ipcChannel,
    "mkstemp",
    "mkstempSync",
  ]);
  expect(
    unclassifiedFunctions({ known() {} }, { allowed: ["known"] }, new Set()).unclassified,
  ).toEqual([]);
  expect(
    unclassifiedFunctions({ known() {}, surprise() {} }, { allowed: ["known"] }, new Set())
      .unclassified,
  ).toEqual(["surprise"]);
  const targets = [
    ["process", process, NODE_26_FUNCTION_CLASSIFICATION.process],
    ["os", NodeOS, NODE_26_FUNCTION_CLASSIFICATION.os],
    ["fs", NodeFS, NODE_26_FUNCTION_CLASSIFICATION.fs],
    ["fs.promises", NodeFSP, NODE_26_FUNCTION_CLASSIFICATION.fsPromises],
  ] as const;
  for (const [label, target, categories] of targets) {
    expect(
      unclassifiedFunctions(target, categories, optionalNode26Functions),
      `${label} has unclassified or stale functions`,
    ).toEqual({ unclassified: [], stale: [] });
  }
});
