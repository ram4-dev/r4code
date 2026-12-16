import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const require = NodeModule.createRequire(import.meta.url);
const preloadFs = require("node:fs");
const preloadPath = NodePath;

const homeRaw = process.env.R4CODE_REHEARSAL_HOME;
if (typeof homeRaw !== "string" || homeRaw.length === 0) {
  throw new Error("Rehearsal mode preload requires R4CODE_REHEARSAL_HOME.");
}

const boundaryError = (what, target) => {
  const error = new Error(
    `Rehearsal mode refused ${what} outside the writable rehearsal state directories${target === undefined ? "" : `: ${String(target)}`}`,
  );
  error.code = "ERR_ACCESS_DENIED";
  return error;
};

const home = (() => {
  try {
    return preloadPath.resolve(preloadFs.realpathSync(homeRaw));
  } catch {
    return preloadPath.resolve(homeRaw);
  }
})();

const writableRoots = ["userdata", "tmp"].map((name) => preloadPath.join(home, name));
const isWithinWritableRoot = (resolved) =>
  writableRoots.some(
    (root) => resolved === root || resolved.startsWith(`${root}${preloadPath.sep}`),
  );

const splitRawComponents = (value) =>
  value.split(preloadPath.sep).filter((part) => part.length > 0);

const canonicalPath = (target) => {
  const absoluteRaw = preloadPath.isAbsolute(target)
    ? target
    : `${process.cwd()}${preloadPath.sep}${target}`;
  const root = preloadPath.parse(absoluteRaw).root;
  let current = root;
  const pending = splitRawComponents(absoluteRaw.slice(root.length));
  let links = 0;
  while (pending.length > 0) {
    const part = pending.shift();
    if (part === undefined || part === "" || part === ".") continue;
    if (part === "..") {
      current = preloadPath.dirname(current);
      continue;
    }
    const candidate = preloadPath.join(current, part);
    let stat;
    try {
      stat = preloadFs.lstatSync(candidate);
    } catch (error) {
      const code = error && typeof error === "object" ? error.code : undefined;
      if (code === "ENOENT" || code === "ENOTDIR") {
        current = candidate;
        continue;
      }
      throw error;
    }
    if (!stat.isSymbolicLink()) {
      current = candidate;
      continue;
    }
    links += 1;
    if (links > 40) throw boundaryError("symlink resolution", target);
    const linkTarget = preloadFs.readlinkSync(candidate);
    if (preloadPath.isAbsolute(linkTarget)) {
      current = preloadPath.parse(linkTarget).root;
      pending.unshift(...splitRawComponents(linkTarget.slice(current.length)));
    } else {
      pending.unshift(...splitRawComponents(linkTarget));
    }
  }
  return preloadPath.resolve(current);
};

const isInsideWriteRoot = (target) => isWithinWritableRoot(canonicalPath(target));

const toPath = (value) => {
  if (typeof value === "string") return value;
  if (value instanceof URL) return NodeURL.fileURLToPath(value);
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  return undefined;
};

const assertWritable = (what, value) => {
  const target = toPath(value);
  if (target === undefined) throw boundaryError(what, value);
  if (!isInsideWriteRoot(target)) throw boundaryError(what, target);
  return target;
};

const originalOpenSync = preloadFs.openSync;
const trackedFds = new Set();
const WRITE_FLAGS = /[wa+]/;
const WRITE_OPEN_BITS = 1 | 2 | 64 | 512 | 1024;
const isWriteFlags = (flags) =>
  typeof flags === "string"
    ? WRITE_FLAGS.test(flags)
    : typeof flags === "number"
      ? (flags & WRITE_OPEN_BITS) !== 0
      : false;

const patchFsModule = (module) => {
  const pathFirstSync = (name) => (original) =>
    function (target, ...rest) {
      assertWritable(name, target);
      return original.call(this, target, ...rest);
    };

  const pathFirstCallback = (name) => (original) =>
    function (target, ...rest) {
      try {
        assertWritable(name, target);
      } catch (error) {
        const callback = rest[rest.length - 1];
        if (typeof callback === "function") {
          process.nextTick(() => callback(error));
          return undefined;
        }
        throw error;
      }
      return original.call(this, target, ...rest);
    };

  for (const name of [
    "writeFileSync",
    "appendFileSync",
    "mkdirSync",
    "mkdtempSync",
    "rmSync",
    "rmdirSync",
    "unlinkSync",
    "truncateSync",
    "chmodSync",
    "lchmodSync",
    "chownSync",
    "lchownSync",
    "utimesSync",
    "lutimesSync",
    "mkdtempDisposableSync",
  ]) {
    if (typeof module[name] === "function") module[name] = pathFirstSync(name)(module[name]);
  }
  for (const name of [
    "writeFile",
    "appendFile",
    "mkdir",
    "mkdtemp",
    "rm",
    "rmdir",
    "unlink",
    "truncate",
    "chmod",
    "lchmod",
    "chown",
    "lchown",
    "utimes",
    "lutimes",
    "mkdtempDisposable",
  ]) {
    if (typeof module[name] === "function") module[name] = pathFirstCallback(name)(module[name]);
  }
  if (typeof module.createWriteStream === "function") {
    const originalCreateWriteStream = module.createWriteStream;
    module.createWriteStream = function (target, options) {
      assertWritable("createWriteStream", target);
      return originalCreateWriteStream.call(this, target, options);
    };
  }

  if (typeof module.openSync === "function") {
    module.openSync = function (target, flags, ...rest) {
      const writes = isWriteFlags(flags);
      const targetPath = toPath(target);
      if (writes || targetPath === undefined) assertWritable("openSync", target);
      const fd = originalOpenSync.call(this, target, flags, ...rest);
      if (writes || (targetPath !== undefined && isInsideWriteRoot(targetPath))) trackedFds.add(fd);
      return fd;
    };
  }

  if (typeof module.open === "function") {
    const originalOpen = module.open;
    module.open = function (target, flags, ...rest) {
      const callback =
        typeof rest[rest.length - 1] === "function" ? rest[rest.length - 1] : undefined;
      const writes = isWriteFlags(flags);
      const targetPath = toPath(target);
      if (writes || targetPath === undefined) assertWritable("open", target);
      const track = () => writes || (targetPath !== undefined && isInsideWriteRoot(targetPath));
      if (callback !== undefined) {
        return originalOpen.call(this, target, flags, ...rest.slice(0, -1), function (error, fd) {
          if (!error && fd !== undefined && track()) trackedFds.add(fd);
          return callback.call(this, error, fd);
        });
      }
      return originalOpen.call(this, target, flags, ...rest);
    };
  }

  for (const name of ["renameSync", "copyFileSync", "cpSync", "symlinkSync", "linkSync"]) {
    const original = module[name];
    if (typeof original !== "function") continue;
    module[name] = function (from, to, ...rest) {
      if (name === "renameSync" || name === "linkSync") assertWritable(name, from);
      assertWritable(name, to);
      return original.call(this, from, to, ...rest);
    };
  }
  for (const name of ["rename", "copyFile", "cp", "symlink", "link"]) {
    const original = module[name];
    if (typeof original !== "function") continue;
    module[name] = function (from, to, ...rest) {
      try {
        if (name === "rename" || name === "link") assertWritable(name, from);
        assertWritable(name, to);
      } catch (error) {
        const callback = rest[rest.length - 1];
        if (typeof callback === "function") {
          process.nextTick(() => callback(error));
          return undefined;
        }
        throw error;
      }
      return original.call(this, from, to, ...rest);
    };
  }

  // Node's permission model disables fsync even for allowed paths; rehearsal writes are disposable.
  for (const name of ["fsyncSync", "fdatasyncSync"]) {
    if (typeof module[name] === "function") module[name] = () => undefined;
  }
  for (const name of ["fsync", "fdatasync"]) {
    if (typeof module[name] === "function") {
      module[name] = function (_fd, callback) {
        if (typeof callback === "function") process.nextTick(() => callback(null));
      };
    }
  }

  const originalWriteSync = module.writeSync;
  if (typeof originalWriteSync === "function") {
    module.writeSync = function (fd, ...rest) {
      if (typeof fd === "number" && fd > 2 && !trackedFds.has(fd))
        throw boundaryError("writeSync", fd);
      return originalWriteSync.call(this, fd, ...rest);
    };
  }
  const originalWrite = module.write;
  if (typeof originalWrite === "function") {
    module.write = function (fd, ...rest) {
      if (typeof fd === "number" && fd > 2 && !trackedFds.has(fd)) throw boundaryError("write", fd);
      return originalWrite.call(this, fd, ...rest);
    };
  }
  const originalWritevSync = module.writevSync;
  if (typeof originalWritevSync === "function") {
    module.writevSync = function (fd, ...rest) {
      if (typeof fd === "number" && fd > 2 && !trackedFds.has(fd))
        throw boundaryError("writevSync", fd);
      return originalWritevSync.call(this, fd, ...rest);
    };
  }
  const originalWritev = module.writev;
  if (typeof originalWritev === "function") {
    module.writev = function (fd, ...rest) {
      if (typeof fd === "number" && fd > 2 && !trackedFds.has(fd))
        throw boundaryError("writev", fd);
      return originalWritev.call(this, fd, ...rest);
    };
  }

  for (const name of [
    "fchmodSync",
    "fchownSync",
    "ftruncateSync",
    "futimesSync",
    "fchmod",
    "fchown",
    "ftruncate",
    "futimes",
  ]) {
    const original = module[name];
    if (typeof original !== "function") continue;
    module[name] = function (fd, ...rest) {
      if (typeof fd === "number" && fd > 2 && !trackedFds.has(fd)) {
        throw boundaryError(name, fd);
      }
      return original.call(this, fd, ...rest);
    };
  }

  if (typeof module.closeSync === "function") {
    const originalCloseSync = module.closeSync;
    module.closeSync = function (fd) {
      trackedFds.delete(fd);
      return originalCloseSync.call(this, fd);
    };
  }
  if (typeof module.close === "function") {
    const originalClose = module.close;
    module.close = function (fd, ...rest) {
      trackedFds.delete(fd);
      return originalClose.call(this, fd, ...rest);
    };
  }

  if (module.promises !== undefined) {
    patchFsPromises(module.promises);
  }
};

const patchFsPromises = (promises) => {
  const wrapPathFirst = (name) => (original) =>
    async function (target, ...rest) {
      assertWritable(name, target);
      return original.call(this, target, ...rest);
    };

  for (const name of [
    "writeFile",
    "appendFile",
    "mkdir",
    "mkdtemp",
    "rm",
    "rmdir",
    "unlink",
    "truncate",
    "chmod",
    "lchmod",
    "chown",
    "lchown",
    "utimes",
    "lutimes",
    "mkdtempDisposable",
  ]) {
    if (typeof promises[name] === "function") promises[name] = wrapPathFirst(name)(promises[name]);
  }
  for (const name of ["rename", "copyFile", "cp", "symlink", "link"]) {
    const original = promises[name];
    if (typeof original !== "function") continue;
    promises[name] = async function (from, to, ...rest) {
      if (name === "rename" || name === "link") assertWritable(name, from);
      assertWritable(name, to);
      return original.call(this, from, to, ...rest);
    };
  }
  if (typeof promises.open === "function") {
    const originalOpen = promises.open;
    promises.open = async function (target, flags, ...rest) {
      const writes = isWriteFlags(flags);
      if (writes || toPath(target) === undefined) assertWritable("open", target);
      return originalOpen.call(this, target, flags, ...rest);
    };
  }
  if (typeof promises.readFile === "function") {
    // Reads stay allowed anywhere, including copied repository data.
  }
};

patchFsModule(preloadFs);

const preloadFsPromises = require("node:fs/promises");
if (preloadFsPromises !== preloadFs.promises) patchFsPromises(preloadFsPromises);

const sqlite = require("node:sqlite");
const sqliteConstants = sqlite.constants ?? {};
const assertSqliteLocation = (location) => {
  if (location === ":memory:" || location === "" || location === "file::memory:") return;
  let target;
  if (location instanceof URL) {
    if (location.protocol !== "file:") throw boundaryError("sqlite open", location.href);
    try {
      target = NodeURL.fileURLToPath(location);
    } catch {
      throw boundaryError("sqlite open", location.href);
    }
  } else if (typeof location === "string") {
    if (location.startsWith("file:")) throw boundaryError("sqlite open", location);
    target = location;
  } else {
    throw boundaryError("sqlite open", location === undefined ? "undefined" : String(location));
  }
  assertWritable("sqlite open", target);
};

const wrapDatabaseClass = (Original) => {
  if (typeof Original !== "function") return Original;
  const nativeSetAuthorizer = Original.prototype.setAuthorizer;
  const nativeOpen = Original.prototype.open;
  if (typeof nativeSetAuthorizer === "function") {
    Original.prototype.setAuthorizer = function () {
      throw boundaryError("sqlite authorizer change", "setAuthorizer");
    };
  }
  if (typeof nativeOpen === "function") {
    Original.prototype.open = function (location) {
      assertSqliteLocation(location);
      return nativeOpen.call(this, location);
    };
  }
  for (const name of ["enableLoadExtension", "loadExtension"]) {
    if (typeof Original.prototype[name] === "function") {
      Original.prototype[name] = function () {
        throw boundaryError("sqlite extension loading", "load_extension");
      };
    }
  }
  return class RehearsalDatabaseSync extends Original {
    constructor(location, options) {
      assertSqliteLocation(location);
      super(location, { ...options, allowExtension: false });
      if (typeof nativeSetAuthorizer === "function") {
        nativeSetAuthorizer.call(this, (action, first, _second) => {
          if (
            action === sqliteConstants.SQLITE_ATTACH ||
            action === sqliteConstants.SQLITE_DETACH
          ) {
            return sqliteConstants.SQLITE_DENY;
          }
          if (
            action === sqliteConstants.SQLITE_FUNCTION &&
            String(first).toLowerCase() === "load_extension"
          ) {
            return sqliteConstants.SQLITE_DENY;
          }
          return sqliteConstants.SQLITE_OK;
        });
      }
    }

    open(location) {
      assertSqliteLocation(location);
      return typeof nativeOpen === "function"
        ? nativeOpen.call(this, location)
        : super.open(location);
    }

    enableLoadExtension() {
      throw boundaryError("sqlite extension loading", "load_extension");
    }

    loadExtension() {
      throw boundaryError("sqlite extension loading", "load_extension");
    }
  };
};

if (typeof sqlite.DatabaseSync === "function") {
  sqlite.DatabaseSync = wrapDatabaseClass(sqlite.DatabaseSync);
}
if (typeof sqlite.Database === "function") {
  sqlite.Database = wrapDatabaseClass(sqlite.Database);
}
if (typeof sqlite.backup === "function") {
  const originalBackup = sqlite.backup;
  sqlite.backup = function (source, destination, ...rest) {
    assertSqliteLocation(destination);
    return originalBackup.call(this, source, destination, ...rest);
  };
}

const denyNetwork = (what) => {
  const error = new Error(`Rehearsal mode denies outbound network transport (${what}).`);
  error.code = "ERR_ACCESS_DENIED";
  return error;
};

const nodeNet = require("node:net");
const listenRaw = process.env.R4CODE_REHEARSAL_LISTEN ?? "";
const listenSeparator = listenRaw.lastIndexOf(":");
const ownHost = listenSeparator >= 0 ? listenRaw.slice(0, listenSeparator) : "";
const ownPort = listenSeparator >= 0 ? Number(listenRaw.slice(listenSeparator + 1)) : Number.NaN;

const parseListenArgs = (args) => {
  if (args.length === 0) return {};
  const first = args[0];
  if (first !== null && typeof first === "object" && !(first instanceof URL)) {
    return {
      port:
        typeof first.port === "number" || typeof first.port === "string"
          ? Number(first.port)
          : undefined,
      host: typeof first.host === "string" ? first.host : undefined,
      path: typeof first.path === "string" ? first.path : undefined,
    };
  }
  if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) {
    return {
      port: Number(first),
      host: typeof args[1] === "string" ? args[1] : undefined,
      path: undefined,
    };
  }
  if (typeof first === "string") return { path: first };
  return {};
};

const isWildcardHost = (host) => host === "0.0.0.0" || host === "::" || host === "";
const normalizedHost = (host) => (host === "localhost" ? "127.0.0.1" : host);

const originalListen = nodeNet.Server.prototype.listen;
nodeNet.Server.prototype.listen = function (...args) {
  const parsed = parseListenArgs(args);
  if (parsed.path !== undefined) throw boundaryError("net.Server.listen", parsed.path);
  const portMatches = Number.isFinite(ownPort) && parsed.port === ownPort;
  const host = parsed.host === undefined ? undefined : normalizedHost(parsed.host);
  const expectedHost = normalizedHost(ownHost);
  const hostMatches = host !== undefined ? host === expectedHost : isWildcardHost(expectedHost);
  if (!portMatches || !hostMatches) {
    throw boundaryError("net.Server.listen", `${parsed.host ?? ""}:${parsed.port ?? ""}`);
  }
  return originalListen.apply(this, args);
};

const denySocketConnect = function () {
  throw denyNetwork("Socket.connect");
};
nodeNet.Socket.prototype.connect = denySocketConnect;
nodeNet.connect = () => {
  throw denyNetwork("net.connect");
};
nodeNet.createConnection = () => {
  throw denyNetwork("net.createConnection");
};

const nodeTls = require("node:tls");
nodeTls.connect = () => {
  throw denyNetwork("tls.connect");
};
if (nodeTls.TLSSocket?.prototype) {
  nodeTls.TLSSocket.prototype.connect = denySocketConnect;
}

const nodeHttp = require("node:http");
nodeHttp.request = () => {
  throw denyNetwork("http.request");
};
nodeHttp.get = () => {
  throw denyNetwork("http.get");
};
const nodeHttps = require("node:https");
nodeHttps.request = () => {
  throw denyNetwork("https.request");
};
nodeHttps.get = () => {
  throw denyNetwork("https.get");
};
const nodeHttp2 = require("node:http2");
nodeHttp2.connect = () => {
  throw denyNetwork("http2.connect");
};

const nodeDgram = require("node:dgram");
const denyDgram = () => {
  throw denyNetwork("dgram");
};
nodeDgram.createSocket = denyDgram;
if (nodeDgram.Socket?.prototype) {
  for (const name of ["bind", "connect", "send"]) {
    nodeDgram.Socket.prototype[name] = denyDgram;
  }
}

const nodeDns = require("node:dns");
const originalLookup = nodeDns.lookup;
nodeDns.lookup = function (hostname, ...rest) {
  if (typeof hostname === "string" && hostname === ownHost) {
    return originalLookup.call(this, hostname, ...rest);
  }
  throw denyNetwork("dns.lookup");
};
for (const name of [
  "lookupService",
  "resolve",
  "resolve4",
  "resolve6",
  "resolveAny",
  "resolveCaa",
  "resolveCname",
  "resolveMx",
  "resolveNaptr",
  "resolveNs",
  "resolvePtr",
  "resolveSoa",
  "resolveSrv",
  "resolveTxt",
  "reverse",
]) {
  if (typeof nodeDns[name] === "function")
    nodeDns[name] = () => {
      throw denyNetwork(`dns.${name}`);
    };
}
if (nodeDns.promises !== undefined) {
  const originalPromisesLookup = nodeDns.promises.lookup;
  nodeDns.promises.lookup = async function (hostname, ...rest) {
    if (typeof hostname === "string" && hostname === ownHost) {
      return originalPromisesLookup.call(this, hostname, ...rest);
    }
    throw denyNetwork("dns.promises.lookup");
  };
  for (const name of [
    "lookupService",
    "resolve",
    "resolve4",
    "resolve6",
    "resolveAny",
    "resolveCaa",
    "resolveCname",
    "resolveMx",
    "resolveNaptr",
    "resolveNs",
    "resolvePtr",
    "resolveSoa",
    "resolveSrv",
    "resolveTxt",
    "reverse",
  ]) {
    if (typeof nodeDns.promises[name] === "function") {
      nodeDns.promises[name] = async () => {
        throw denyNetwork(`dns.promises.${name}`);
      };
    }
  }
}
const RESOLVER_METHODS = [
  "resolve",
  "resolve4",
  "resolve6",
  "resolveAny",
  "resolveCaa",
  "resolveCname",
  "resolveMx",
  "resolveNaptr",
  "resolveNs",
  "resolvePtr",
  "resolveSoa",
  "resolveSrv",
  "resolveTxt",
  "reverse",
  "setLocalAddress",
  "setServers",
  "cancel",
];
const patchResolverClass = (Constructor, label) => {
  if (typeof Constructor !== "function" || Constructor.prototype === undefined) return;
  for (const name of RESOLVER_METHODS) {
    if (typeof Constructor.prototype[name] === "function") {
      Constructor.prototype[name] = function () {
        throw denyNetwork(`${label}.${name}`);
      };
    }
  }
};
patchResolverClass(nodeDns.Resolver, "dns.Resolver");
if (nodeDns.promises !== undefined) {
  patchResolverClass(nodeDns.promises.Resolver, "dns.promises.Resolver");
}

globalThis.fetch = async () => {
  throw denyNetwork("fetch");
};
globalThis.WebSocket = function RehearsalDeniedWebSocket() {
  throw denyNetwork("WebSocket");
};

try {
  const undici = require("undici");
  if (typeof undici.setGlobalDispatcher === "function") {
    undici.setGlobalDispatcher({
      dispatch() {
        throw denyNetwork("undici.dispatch");
      },
      close() {
        return Promise.resolve();
      },
      destroy() {
        return Promise.resolve();
      },
    });
  }
  for (const name of [
    "fetch",
    "request",
    "stream",
    "Client",
    "Pool",
    "Agent",
    "ProxyAgent",
    "EnvHttpProxyAgent",
    "WebSocket",
  ]) {
    if (typeof undici[name] === "function") {
      undici[name] = () => {
        throw denyNetwork(`undici.${name}`);
      };
    }
  }
} catch {
  // Undici is optional in packaged builds; the transport and global guards still apply.
}

NodeModule.syncBuiltinESMExports();

Object.defineProperty(globalThis, Symbol.for("r4code.rehearsal.preload.sentinel"), {
  value: true,
  enumerable: false,
  configurable: false,
  writable: false,
});
