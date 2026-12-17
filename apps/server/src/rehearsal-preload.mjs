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

const policyError = (what, target) => {
  const error = new Error(
    `Rehearsal mode refused ${what}${target === undefined ? "" : `: ${String(target)}`}`,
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

const checkInheritedFds = () => {
  let entries;
  try {
    entries = preloadFs.readdirSync("/proc/self/fd");
  } catch {
    throw policyError("inspect inherited file descriptors", "/proc/self/fd");
  }
  for (const entry of entries) {
    if (!/^[0-9]+$/.test(entry)) continue;
    const fd = Number(entry);
    if (fd <= 4) continue;
    let info;
    try {
      info = preloadFs.readFileSync("/proc/self/fdinfo/" + fd, "utf8");
    } catch {
      continue;
    }
    const match = /^flags:\s+([0-7]+)$/m.exec(info);
    if (!match) throw policyError("inspect inherited file descriptor", fd);
    const flags = parseInt(match[1], 8);
    if ((flags & 524288) === 0) throw policyError("inherited file descriptor", fd);
  }
};
checkInheritedFds();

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

const original = {
  openSync: preloadFs.openSync,
  closeSync: preloadFs.closeSync,
  open: preloadFs.open,
  writeFileSync: preloadFs.writeFileSync,
  appendFileSync: preloadFs.appendFileSync,
  mkdirSync: preloadFs.mkdirSync,
  mkdtempSync: preloadFs.mkdtempSync,
  mkdtempDisposableSync: preloadFs.mkdtempDisposableSync,
  rmSync: preloadFs.rmSync,
  rmdirSync: preloadFs.rmdirSync,
  unlinkSync: preloadFs.unlinkSync,
  truncateSync: preloadFs.truncateSync,
  chmodSync: preloadFs.chmodSync,
  lchmodSync: preloadFs.lchmodSync,
  chownSync: preloadFs.chownSync,
  lchownSync: preloadFs.lchownSync,
  utimesSync: preloadFs.utimesSync,
  lutimesSync: preloadFs.lutimesSync,
  renameSync: preloadFs.renameSync,
  copyFileSync: preloadFs.copyFileSync,
  cpSync: preloadFs.cpSync,
  symlinkSync: preloadFs.symlinkSync,
  linkSync: preloadFs.linkSync,
  lstatSync: preloadFs.lstatSync,
  statSync: preloadFs.statSync,
  readdirSync: preloadFs.readdirSync,
  realpathSync: preloadFs.realpathSync,
  createWriteStream: preloadFs.createWriteStream,
  writeSync: preloadFs.writeSync,
  write: preloadFs.write,
  writevSync: preloadFs.writevSync,
  writev: preloadFs.writev,
  fchmodSync: preloadFs.fchmodSync,
  fchownSync: preloadFs.fchownSync,
  ftruncateSync: preloadFs.ftruncateSync,
  futimesSync: preloadFs.futimesSync,
  fchmod: preloadFs.fchmod,
  fchown: preloadFs.fchown,
  ftruncate: preloadFs.ftruncate,
  futimes: preloadFs.futimes,
};

const fsConstants = preloadFs.constants;
const O_NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;
const WRITE_FLAGS = /[wa+]/;
const WRITE_OPEN_BITS =
  (fsConstants.O_WRONLY ?? 0) |
  (fsConstants.O_RDWR ?? 0) |
  (fsConstants.O_CREAT ?? 0) |
  (fsConstants.O_TRUNC ?? 0) |
  (fsConstants.O_APPEND ?? 0);

const isWriteFlags = (flags) =>
  typeof flags === "string"
    ? WRITE_FLAGS.test(flags)
    : typeof flags === "number"
      ? (flags & WRITE_OPEN_BITS) !== 0
      : false;

const toNumericFlags = (flags) => {
  if (typeof flags === "number") return flags | O_NOFOLLOW;
  if (typeof flags !== "string") return undefined;
  let result = 0;
  let plus = false;
  for (const character of flags) {
    switch (character) {
      case "r":
        result |= fsConstants.O_RDONLY;
        break;
      case "w":
        result |= fsConstants.O_CREAT | fsConstants.O_TRUNC | fsConstants.O_WRONLY;
        break;
      case "a":
        result |= fsConstants.O_CREAT | fsConstants.O_APPEND | fsConstants.O_WRONLY;
        break;
      case "+":
        plus = true;
        break;
      case "x":
        result |= fsConstants.O_CREAT | fsConstants.O_EXCL;
        break;
      case "s":
        result |= fsConstants.O_SYNC ?? 0;
        break;
      default:
        return undefined;
    }
  }
  if (plus) {
    result &= ~(fsConstants.O_WRONLY ?? 0);
    result |= fsConstants.O_RDWR;
  }
  return result | O_NOFOLLOW;
};

const originalOpenSync = original.openSync;
const trackedFds = new Set();

const openWritableFd = (what, target, flags, mode) => {
  const raw = assertWritable(what, target);
  const numeric = toNumericFlags(flags);
  if (numeric === undefined) throw boundaryError(what, raw);
  const fd = originalOpenSync(raw, numeric, mode);
  trackedFds.add(fd);
  return fd;
};

const writeFileThroughFd = (what, target, data, options, defaultFlag) => {
  const optionObject =
    typeof options === "string"
      ? { encoding: options }
      : options !== null && typeof options === "object"
        ? { ...options }
        : {};
  const flag = optionObject.flag ?? defaultFlag;
  const mode = optionObject.mode;
  delete optionObject.flag;
  delete optionObject.mode;
  const fd = openWritableFd(what, target, flag, mode);
  try {
    original.writeFileSync(fd, data, optionObject);
  } finally {
    original.closeSync(fd);
    trackedFds.delete(fd);
  }
};

const cpFilterIncludes = (options, source, destination) => {
  if (typeof options !== "object" || options === null || typeof options.filter !== "function") {
    return true;
  }
  const decision = options.filter(source, destination);
  if (decision && typeof decision.then === "function") {
    throw policyError("cp filter must be synchronous", source);
  }
  return Boolean(decision);
};

const assertNoSymlinkTree = (source, options, destination, visited = new Set()) => {
  const stats = original.lstatSync(source);
  if (stats.isSymbolicLink()) {
    throw policyError("cp source symlink", source);
  }
  if (!stats.isDirectory()) return;
  const real = original.realpathSync(source);
  if (visited.has(real)) {
    throw policyError("cp source directory cycle", source);
  }
  visited.add(real);
  for (const entry of original.readdirSync(source)) {
    const childSource = preloadPath.join(source, entry);
    const childDestination = preloadPath.join(destination, entry);
    if (!cpFilterIncludes(options, childSource, childDestination)) continue;
    assertNoSymlinkTree(childSource, options, childDestination, visited);
  }
  visited.delete(real);
};

const cpRecursive = (what, source, destination, options) => {
  const stats = original.lstatSync(source);
  if (stats.isSymbolicLink()) throw policyError("cp source symlink", source);
  assertWritable(what, destination);
  if (stats.isDirectory()) {
    if (options === null || typeof options !== "object" || options.recursive !== true) {
      const error = new Error(`Cannot copy a directory without recursive option: ${source}`);
      error.code = "ERR_FS_EISDIR";
      throw error;
    }
    const sourceReal = original.realpathSync(source);
    const destinationCanonical = canonicalPath(destination);
    if (
      destinationCanonical === sourceReal ||
      destinationCanonical.startsWith(`${sourceReal}${preloadPath.sep}`)
    ) {
      throw policyError("cp destination inside source", destination);
    }
    try {
      original.mkdirSync(destination);
    } catch (error) {
      const code = error && typeof error === "object" ? error.code : undefined;
      if (code === "EEXIST") {
        const existing = original.lstatSync(destination);
        if (!existing.isDirectory() || existing.isSymbolicLink()) {
          throw error;
        }
      } else {
        throw error;
      }
    }
    for (const entry of original.readdirSync(source)) {
      const childSource = preloadPath.join(source, entry);
      const childDestination = preloadPath.join(destination, entry);
      if (!cpFilterIncludes(options, childSource, childDestination)) continue;
      cpRecursive(what, childSource, childDestination, options);
    }
    if (options.preserveTimestamps) {
      assertWritable(what, destination);
      original.utimesSync(destination, stats.atime, stats.mtime);
    }
    return;
  }
  if (!cpFilterIncludes(options, source, destination)) return;
  assertWritable(what, destination);
  original.copyFileSync(source, destination);
  if (options && typeof options === "object" && options.preserveTimestamps) {
    original.utimesSync(destination, stats.atime, stats.mtime);
  }
};

const safeCpSync = (what, source, destination, options) => {
  const sourcePath = toPath(source);
  if (sourcePath === undefined) throw boundaryError(what, source);
  assertWritable(what, destination);
  const destinationPath = toPath(destination);
  if (destinationPath === undefined) throw boundaryError(what, destination);
  assertNoSymlinkTree(sourcePath, options, destinationPath);
  cpRecursive(what, sourcePath, destinationPath, options);
};

const callbackFrom = (rest) => {
  const last = rest[rest.length - 1];
  return typeof last === "function"
    ? { callback: last, args: rest.slice(0, -1) }
    : { callback: undefined, args: rest };
};

const runSyncForCallback = (rest, run) => {
  const { callback, args } = callbackFrom(rest);
  if (callback === undefined) return run(...args);
  try {
    const result = run(...args);
    process.nextTick(() => callback(null, result));
  } catch (error) {
    process.nextTick(() => callback(error));
  }
  return undefined;
};

const patchFsModule = (module) => {
  const syncPathFirst = (name) => (originalFn) =>
    function (target, ...rest) {
      assertWritable(name, target);
      return originalFn.call(this, target, ...rest);
    };

  for (const name of [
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
    if (typeof module[name] === "function") module[name] = syncPathFirst(name)(module[name]);
  }

  module.writeFileSync = function (target, data, options) {
    writeFileThroughFd("writeFileSync", target, data, options, "w");
  };
  module.appendFileSync = function (target, data, options) {
    writeFileThroughFd("appendFileSync", target, data, options, "a");
  };

  const asyncSyncMap = {
    mkdir: "mkdirSync",
    mkdtemp: "mkdtempSync",
    rm: "rmSync",
    rmdir: "rmdirSync",
    unlink: "unlinkSync",
    truncate: "truncateSync",
    chmod: "chmodSync",
    lchmod: "lchmodSync",
    chown: "chownSync",
    lchown: "lchownSync",
    utimes: "utimesSync",
    lutimes: "lutimesSync",
  };
  for (const [asyncName, syncName] of Object.entries(asyncSyncMap)) {
    if (typeof module[asyncName] !== "function" || typeof module[syncName] !== "function") continue;
    module[asyncName] = function (target, ...rest) {
      return runSyncForCallback(rest, (...args) => {
        assertWritable(asyncName, target);
        return original[syncName].call(module, target, ...args);
      });
    };
  }
  module.writeFile = function (target, data, ...rest) {
    return runSyncForCallback(rest, (...args) => {
      writeFileThroughFd("writeFile", target, data, args[0], "w");
    });
  };
  module.appendFile = function (target, data, ...rest) {
    return runSyncForCallback(rest, (...args) => {
      writeFileThroughFd("appendFile", target, data, args[0], "a");
    });
  };
  if (typeof module.mkdtempDisposable === "function") {
    const originalMkdtempDisposable = module.mkdtempDisposable;
    module.mkdtempDisposable = function (prefix, ...rest) {
      return runSyncForCallback(rest, (...args) => {
        assertWritable("mkdtempDisposable", prefix);
        return originalMkdtempDisposable.call(this, prefix, ...args);
      });
    };
  }

  if (typeof module.createWriteStream === "function") {
    module.createWriteStream = function (target, options) {
      assertWritable("createWriteStream", target);
      const optionObject = options !== null && typeof options === "object" ? { ...options } : {};
      const flag = optionObject.flag ?? "w";
      const mode = optionObject.mode;
      delete optionObject.flag;
      delete optionObject.mode;
      const fd = openWritableFd("createWriteStream", target, flag, mode);
      const stream = original.createWriteStream.call(this, target, {
        ...optionObject,
        fd,
        autoClose: optionObject.autoClose ?? true,
      });
      stream.once("close", () => {
        trackedFds.delete(fd);
      });
      return stream;
    };
  }

  for (const name of ["mkstemp", "mkstempSync"]) {
    if (typeof module[name] !== "function") continue;
    module[name] = function (prefix, ...rest) {
      const error = policyError(name, prefix);
      if (name === "mkstempSync") throw error;
      return runSyncForCallback(rest, () => {
        throw error;
      });
    };
  }

  if (typeof module.Utf8Stream === "function") {
    Object.defineProperty(module, "Utf8Stream", {
      configurable: true,
      enumerable: true,
      writable: true,
      value: function RehearsalDeniedUtf8Stream(options) {
        throw boundaryError("Utf8Stream", options && options.dest);
      },
    });
  }

  if (typeof module.openSync === "function") {
    module.openSync = function (target, flags, ...rest) {
      const writes = isWriteFlags(flags);
      if (writes) {
        return openWritableFd("openSync", target, flags, rest[0]);
      }
      const targetPath = toPath(target);
      const fd = originalOpenSync.call(this, target, flags, ...rest);
      if (targetPath !== undefined && isInsideWriteRoot(targetPath)) trackedFds.add(fd);
      return fd;
    };
  }

  if (typeof module.open === "function") {
    module.open = function (target, flags, ...rest) {
      const { callback, args } = callbackFrom(rest);
      const writes = isWriteFlags(flags);
      if (!writes) {
        const targetPath = toPath(target);
        if (callback === undefined) return original.open.call(this, target, flags, ...args);
        const track = targetPath !== undefined && isInsideWriteRoot(targetPath);
        return original.open.call(this, target, flags, ...args, function (error, fd) {
          if (!error && fd !== undefined && track) trackedFds.add(fd);
          return callback.call(this, error, fd);
        });
      }
      let fd;
      try {
        fd = openWritableFd("open", target, flags, args[0]);
      } catch (error) {
        if (callback !== undefined) {
          process.nextTick(() => callback(error));
          return undefined;
        }
        throw error;
      }
      if (callback !== undefined) {
        process.nextTick(() => callback(null, fd));
        return undefined;
      }
      return fd;
    };
  }

  const renameWithName = (what, from, to) => {
    assertWritable(what, from);
    assertWritable(what, to);
    let stats;
    try {
      stats = original.lstatSync(from);
    } catch {
      stats = undefined;
    }
    if (stats && (stats.isDirectory() || stats.isSymbolicLink())) {
      throw policyError("rename of directories or symlinks", from);
    }
    return original.renameSync(from, to);
  };
  module.renameSync = function (from, to) {
    return renameWithName("renameSync", from, to);
  };
  module.rename = function (from, to, ...rest) {
    return runSyncForCallback(rest, () => renameWithName("rename", from, to));
  };

  const copyFileWithName = (what, from, to) => {
    assertWritable(what, to);
    return original.copyFileSync(from, to);
  };
  module.copyFileSync = function (from, to) {
    return copyFileWithName("copyFileSync", from, to);
  };
  module.copyFile = function (from, to, ...rest) {
    return runSyncForCallback(rest, () => copyFileWithName("copyFile", from, to));
  };

  module.cpSync = function (from, to, options) {
    return safeCpSync("cpSync", from, to, options);
  };
  module.cp = function (from, to, ...rest) {
    return runSyncForCallback(rest, (...args) => {
      safeCpSync("cp", from, to, args[0]);
    });
  };

  module.symlinkSync = function (_from, to) {
    assertWritable("symlinkSync", to);
    throw policyError("symlink creation", to);
  };
  module.symlink = function (_from, to, ...rest) {
    return runSyncForCallback(rest, () => {
      assertWritable("symlink", to);
      throw policyError("symlink creation", to);
    });
  };

  const linkWithName = (what, from, to) => {
    assertWritable(what, from);
    assertWritable(what, to);
    let stats;
    try {
      stats = original.lstatSync(from);
    } catch {
      stats = undefined;
    }
    if (stats && (stats.isSymbolicLink() || stats.isDirectory())) {
      throw policyError("hard link of directories or symlinks", from);
    }
    return original.linkSync(from, to);
  };
  module.linkSync = function (from, to) {
    return linkWithName("linkSync", from, to);
  };
  module.link = function (from, to, ...rest) {
    return runSyncForCallback(rest, () => linkWithName("link", from, to));
  };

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

  if (typeof module.writeSync === "function") {
    module.writeSync = function (fd, ...rest) {
      if (typeof fd === "number" && fd > 2 && !trackedFds.has(fd))
        throw boundaryError("writeSync", fd);
      return original.writeSync.call(this, fd, ...rest);
    };
  }
  if (typeof module.write === "function") {
    module.write = function (fd, ...rest) {
      if (typeof fd === "number" && fd > 2 && !trackedFds.has(fd)) throw boundaryError("write", fd);
      return original.write.call(this, fd, ...rest);
    };
  }
  if (typeof module.writevSync === "function") {
    module.writevSync = function (fd, ...rest) {
      if (typeof fd === "number" && fd > 2 && !trackedFds.has(fd))
        throw boundaryError("writevSync", fd);
      return original.writevSync.call(this, fd, ...rest);
    };
  }
  if (typeof module.writev === "function") {
    module.writev = function (fd, ...rest) {
      if (typeof fd === "number" && fd > 2 && !trackedFds.has(fd))
        throw boundaryError("writev", fd);
      return original.writev.call(this, fd, ...rest);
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
    const originalFn = module[name];
    if (typeof originalFn !== "function") continue;
    module[name] = function (fd, ...rest) {
      if (typeof fd === "number" && fd > 2 && !trackedFds.has(fd)) {
        throw boundaryError(name, fd);
      }
      return originalFn.call(this, fd, ...rest);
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
  for (const name of [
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
  ]) {
    if (typeof promises[name] !== "function") continue;
    promises[name] = async function (target, ...rest) {
      assertWritable(name, target);
      const syncName = `${name}Sync`;
      const syncFn = original[syncName];
      if (typeof syncFn !== "function") {
        throw new Error(`Rehearsal mode missing ${syncName}`);
      }
      return syncFn.call(preloadFs, target, ...rest);
    };
  }
  promises.writeFile = async function (target, data, options) {
    writeFileThroughFd("writeFile", target, data, options, "w");
  };
  promises.appendFile = async function (target, data, options) {
    writeFileThroughFd("appendFile", target, data, options, "a");
  };
  if (typeof promises.mkdtempDisposable === "function") {
    promises.mkdtempDisposable = async function (prefix, options) {
      assertWritable("mkdtempDisposable", prefix);
      if (typeof original.mkdtempDisposableSync !== "function") {
        throw new Error("Rehearsal mode missing mkdtempDisposableSync");
      }
      return original.mkdtempDisposableSync.call(preloadFs, prefix, options);
    };
  }
  promises.rename = async function (from, to) {
    assertWritable("rename", from);
    assertWritable("rename", to);
    let stats;
    try {
      stats = original.lstatSync(from);
    } catch {
      stats = undefined;
    }
    if (stats && (stats.isDirectory() || stats.isSymbolicLink())) {
      throw policyError("rename of directories or symlinks", from);
    }
    original.renameSync(from, to);
  };
  promises.copyFile = async function (from, to) {
    assertWritable("copyFile", to);
    original.copyFileSync(from, to);
  };
  promises.cp = async function (from, to, options) {
    safeCpSync("cp", from, to, options);
  };
  promises.symlink = async function (_from, to) {
    assertWritable("symlink", to);
    throw policyError("symlink creation", to);
  };
  promises.link = async function (from, to) {
    assertWritable("link", from);
    assertWritable("link", to);
    let stats;
    try {
      stats = original.lstatSync(from);
    } catch {
      stats = undefined;
    }
    if (stats && (stats.isSymbolicLink() || stats.isDirectory())) {
      throw policyError("hard link of directories or symlinks", from);
    }
    original.linkSync(from, to);
  };
  if (typeof promises.open === "function") {
    const originalOpen = promises.open;
    promises.open = async function (target, flags, ...rest) {
      const writes = isWriteFlags(flags);
      if (writes) {
        assertWritable("open", target);
        const numeric = toNumericFlags(flags);
        if (numeric === undefined) throw boundaryError("open", target);
        return originalOpen.call(this, target, numeric, ...rest);
      }
      if (toPath(target) === undefined) assertWritable("open", target);
      return originalOpen.call(this, target, flags, ...rest);
    };
  }
};

patchFsModule(preloadFs);

const preloadFsPromises = require("node:fs/promises");
if (preloadFsPromises !== preloadFs.promises) patchFsPromises(preloadFsPromises);

process.kill = function RehearsalDeniedProcessKill(pid) {
  throw policyError("process.kill", pid);
};

const denyProcessPrimitive = (name) => {
  if (typeof process[name] !== "function") return;
  process[name] = function RehearsalDeniedProcessPrimitive(...args) {
    throw policyError(`process.${name}`, args[0]);
  };
};
for (const name of ["_kill", "_debugProcess", "execve"]) denyProcessPrimitive(name);

const nodeOs = require("node:os");
if (typeof nodeOs.setPriority === "function") {
  nodeOs.setPriority = function RehearsalDeniedSetPriority(pid) {
    throw policyError("os.setPriority", pid);
  };
}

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

const wrappedSqliteClasses = new WeakMap();
const unsafeSqlitePragmas = new Set(["temp_store_directory", "data_store_directory"]);
const createSqliteAuthorizer = () => (action, first) => {
  if (action === sqliteConstants.SQLITE_ATTACH || action === sqliteConstants.SQLITE_DETACH) {
    return sqliteConstants.SQLITE_DENY;
  }
  if (
    action === sqliteConstants.SQLITE_PRAGMA &&
    typeof first === "string" &&
    unsafeSqlitePragmas.has(first.toLowerCase())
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
};

const wrapDatabaseClass = (Original) => {
  if (typeof Original !== "function") return Original;
  const existingWrapper = wrappedSqliteClasses.get(Original);
  if (existingWrapper !== undefined) return existingWrapper;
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
  const RehearsalDatabaseSync = function DatabaseSync(location, options) {
    if (new.target === undefined) {
      throw new TypeError("Class constructor DatabaseSync cannot be invoked without 'new'");
    }
    assertSqliteLocation(location);
    const instance = Reflect.construct(
      Original,
      [location, { ...options, allowExtension: false }],
      new.target,
    );
    if (typeof nativeSetAuthorizer === "function") {
      nativeSetAuthorizer.call(instance, createSqliteAuthorizer());
    }
    return instance;
  };
  const RehearsalDatabasePrototype = Object.create(Original.prototype);
  Object.defineProperty(RehearsalDatabasePrototype, "constructor", {
    value: RehearsalDatabaseSync,
    writable: true,
    configurable: true,
    enumerable: false,
  });
  RehearsalDatabaseSync.prototype = RehearsalDatabasePrototype;
  Object.defineProperty(Original.prototype, "constructor", {
    value: RehearsalDatabaseSync,
    writable: true,
    configurable: true,
    enumerable: false,
  });
  Object.defineProperty(RehearsalDatabaseSync, "name", {
    value: Original.name || "DatabaseSync",
    configurable: true,
  });
  wrappedSqliteClasses.set(Original, RehearsalDatabaseSync);
  return RehearsalDatabaseSync;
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
const allowedSocketFds = new Set([0, 1, 2, 3, 4]);
nodeNet.Socket = new Proxy(nodeNet.Socket, {
  construct(target, args, newTarget) {
    const options = args[0];
    if (
      options !== null &&
      typeof options === "object" &&
      "fd" in options &&
      options.fd !== undefined &&
      (typeof options.fd !== "number" || !allowedSocketFds.has(options.fd))
    ) {
      throw denyNetwork("net.Socket({ fd })");
    }
    return Reflect.construct(target, args, newTarget);
  },
});
const nodeTty = require("node:tty");
if (typeof nodeTty.WriteStream === "function") {
  nodeTty.WriteStream = new Proxy(nodeTty.WriteStream, {
    construct(target, args, newTarget) {
      const fd = args[0];
      if (typeof fd !== "number" || fd < 0 || fd > 2) {
        throw policyError("tty.WriteStream", fd);
      }
      return Reflect.construct(target, args, newTarget);
    },
  });
}
const listenRaw = process.env.R4CODE_REHEARSAL_LISTEN ?? "";
const listenSeparator = listenRaw.lastIndexOf(":");
const ownHost = listenSeparator >= 0 ? listenRaw.slice(0, listenSeparator) : "";
const httpFdRaw = process.env.R4CODE_REHEARSAL_HTTP_FD;
const controlFdRaw = process.env.R4CODE_REHEARSAL_CONTROL_FD;
const osSandboxRaw = process.env.R4CODE_REHEARSAL_OS_SANDBOX;
const hasSandboxTransport =
  httpFdRaw !== undefined || controlFdRaw !== undefined || osSandboxRaw !== undefined;
if (hasSandboxTransport) {
  if (osSandboxRaw !== "linux-bwrap") {
    throw policyError("rehearsal OS sandbox marker", osSandboxRaw);
  }
  if (httpFdRaw !== "3") {
    throw policyError("rehearsal HTTP listener fd", httpFdRaw);
  }
  if (controlFdRaw !== undefined && controlFdRaw !== "4") {
    throw policyError("rehearsal control channel fd", controlFdRaw);
  }
}
const ownHttpFd = hasSandboxTransport ? 3 : undefined;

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
      fd: typeof first.fd === "number" ? first.fd : undefined,
    };
  }
  if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) {
    return {
      port: Number(first),
      host: typeof args[1] === "string" ? args[1] : undefined,
      path: undefined,
      fd: undefined,
    };
  }
  if (typeof first === "string") return { path: first, fd: undefined };
  return { fd: undefined };
};

const guardedHandles = new WeakSet();
const guardServerHandle = (handle) => {
  if (handle === null || typeof handle !== "object" || guardedHandles.has(handle)) return handle;
  const proxy = new Proxy(handle, {
    get(target, property) {
      if (property === "constructor") {
        return function RehearsalDeniedRawHandleConstructor() {
          throw denyNetwork("raw socket handle");
        };
      }
      if (property === "__proto__" || property === "prototype") {
        return undefined;
      }
      if (property === "bind" || property === "listen" || property === "connect") {
        return function RehearsalDeniedRawHandle() {
          throw denyNetwork("raw socket handle");
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, property, value) {
      return Reflect.set(target, property, value, target);
    },
    getPrototypeOf() {
      return Object.prototype;
    },
  });
  guardedHandles.add(proxy);
  return proxy;
};

const guardServerRawHandle = (server) => {
  if (server._handle === null || server._handle === undefined) return;
  if (!guardedHandles.has(server._handle)) {
    server._handle = guardServerHandle(server._handle);
  }
};

const originalListen = nodeNet.Server.prototype.listen;
nodeNet.Server.prototype.listen = function (...args) {
  const parsed = parseListenArgs(args);
  const target =
    parsed.fd !== undefined
      ? `fd:${parsed.fd}`
      : (parsed.path ?? `${parsed.host ?? ""}:${parsed.port ?? ""}`);
  if (ownHttpFd !== undefined) {
    if (
      parsed.fd !== ownHttpFd ||
      parsed.path !== undefined ||
      parsed.port !== undefined ||
      parsed.host !== undefined
    ) {
      throw boundaryError("net.Server.listen", target);
    }
  } else {
    throw boundaryError("net.Server.listen", target);
  }
  const result = originalListen.apply(this, args);
  guardServerRawHandle(this);
  process.nextTick(() => {
    try {
      guardServerRawHandle(this);
    } catch {
      // The server may have been closed before the deferred handle check.
    }
  });
  return result;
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
nodeDgram.Socket = function RehearsalDeniedDgramSocket() {
  throw denyNetwork("dgram");
};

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

if (controlFdRaw !== undefined && typeof process.send !== "function") {
  const controlSocket = new nodeNet.Socket({ fd: 4, readable: true, writable: true });
  let controlOpen = true;
  let controlBuffer = "";
  const closeControl = () => {
    controlOpen = false;
    try {
      process.connected = false;
    } catch {
      // process.connected is best-effort metadata for the supervisor shim.
    }
  };
  controlSocket.setEncoding("utf8");
  controlSocket.on("data", (chunk) => {
    controlBuffer += chunk;
    for (;;) {
      const newline = controlBuffer.indexOf("\n");
      if (newline < 0) break;
      const line = controlBuffer.slice(0, newline);
      controlBuffer = controlBuffer.slice(newline + 1);
      if (line.length === 0) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      process.emit("message", parsed);
    }
  });
  controlSocket.on("error", closeControl);
  controlSocket.on("close", closeControl);
  controlSocket.unref();
  process.send = function RehearsalSupervisorSend(message, ...args) {
    const callback = args.find((value) => typeof value === "function");
    if (!controlOpen) {
      if (typeof callback === "function") {
        process.nextTick(() => callback(new Error("Supervisor control channel is closed")));
      }
      return false;
    }
    let payload;
    try {
      payload = JSON.stringify(message);
    } catch (error) {
      if (typeof callback === "function") {
        process.nextTick(() => callback(error));
      }
      return false;
    }
    if (typeof payload !== "string") {
      if (typeof callback === "function") {
        process.nextTick(() => callback(new Error("Supervisor message is not serializable")));
      }
      return false;
    }
    try {
      controlSocket.write(`${payload}\n`, (error) => {
        if (typeof callback === "function") callback(error ?? null);
      });
    } catch (error) {
      if (typeof callback === "function") {
        process.nextTick(() => callback(error));
      }
      return false;
    }
    return true;
  };
  try {
    process.connected = true;
  } catch {
    // process.connected is best-effort metadata for the supervisor shim.
  }
}

NodeModule.syncBuiltinESMExports();

Object.defineProperty(globalThis, Symbol.for("r4code.rehearsal.preload.sentinel"), {
  value: true,
  enumerable: false,
  configurable: false,
  writable: false,
});
