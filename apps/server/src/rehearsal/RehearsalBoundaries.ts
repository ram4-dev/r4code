// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - supervisor IPC timeout uses a plain timer.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as RehearsalPolicy from "./RehearsalPolicy.ts";
import {
  buildRehearsalGitOperationArgs,
  REHEARSAL_GIT_DENIED,
  translateRehearsalGitArgs,
  validateRehearsalGitOperation,
  type RehearsalGitOperation,
  type RehearsalGitSubcommand,
} from "./RehearsalGitOperations.ts";

export { REHEARSAL_GIT_DENIED, validateRehearsalGitOperation };
export type { RehearsalGitOperation, RehearsalGitOption } from "./RehearsalGitOperations.ts";

const REHEARSAL_WRITABLE_STATE_DIRECTORIES = ["userdata", "tmp"] as const;

export const rehearsalWritableDirectories = (homeDir: string): ReadonlyArray<string> =>
  REHEARSAL_WRITABLE_STATE_DIRECTORIES.map((name) =>
    NodePath.join(NodePath.resolve(homeDir), name),
  );

export const isAllowedRehearsalProcess = (command: string, args: ReadonlyArray<string>) =>
  command === "git" && translateRehearsalGitArgs(args) !== undefined;

export interface RehearsalGitInvocation {
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
}

export interface RehearsalGitInvocationInput {
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
  readonly filterDrivers?: ReadonlyArray<string>;
  readonly homeDir: string;
}

const CLEAN_ENV_KEYS = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "SHELL",
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
]);

const cleanGitEnv = (env: NodeJS.ProcessEnv, homeDir: string): NodeJS.ProcessEnv => {
  const cleaned: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (key.startsWith("GIT_") || key.startsWith("NODE_")) continue;
    if (!CLEAN_ENV_KEYS.has(key)) continue;
    cleaned[key] = value;
  }
  cleaned.GIT_OPTIONAL_LOCKS = "0";
  cleaned.GIT_CONFIG_NOSYSTEM = "1";
  cleaned.GIT_CONFIG_GLOBAL = "/dev/null";
  cleaned.GIT_TERMINAL_PROMPT = "0";
  cleaned.GIT_ASKPASS = "/bin/false";
  cleaned.GIT_PAGER = "cat";
  cleaned.TMPDIR = NodePath.join(homeDir, "tmp");
  const ceiling = NodePath.dirname(NodePath.resolve(homeDir));
  if (ceiling !== NodePath.resolve(homeDir)) {
    cleaned.GIT_CEILING_DIRECTORIES = ceiling;
  }
  return cleaned;
};

const canonicalExistingPath = (value: string): string | undefined => {
  try {
    return NodeFS.realpathSync(value);
  } catch {
    return undefined;
  }
};

const isPathWithin = (target: string, root: string) =>
  target === root || target.startsWith(`${root}${NodePath.sep}`);

interface RehearsalGitPinnedEnv {
  readonly gitDir: string;
  readonly workTree?: string;
}

interface RehearsalGitRepositoryInfo {
  readonly home: string;
  readonly cwd: string;
  readonly gitDir: string;
  readonly commonDir: string;
  readonly workTree?: string;
  readonly bare: boolean;
  readonly pin: RehearsalGitPinnedEnv;
}

const withGitPin = (
  env: NodeJS.ProcessEnv,
  pin: RehearsalGitPinnedEnv | undefined,
): NodeJS.ProcessEnv => {
  if (pin === undefined) return env;
  return {
    ...env,
    GIT_DIR: pin.gitDir,
    ...(pin.workTree === undefined ? {} : { GIT_WORK_TREE: pin.workTree }),
  };
};

const rehearsalWritableRoots = (home: string): ReadonlyArray<string> => {
  const roots = new Set<string>();
  for (const root of rehearsalWritableDirectories(home)) {
    roots.add(root);
    const canonical = canonicalExistingPath(root);
    if (canonical !== undefined) roots.add(canonical);
  }
  return [...roots];
};

const isChildWritablePath = (target: string, home: string): boolean =>
  rehearsalWritableRoots(home).some((root) => isPathWithin(target, root));

const resolveRehearsalGitExecutable = (): string | undefined => {
  const pathValue = process.env.PATH ?? "";
  const extensions =
    HostProcess.Platform.defaultValue() === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";")
      : [""];
  for (const directory of pathValue.split(NodePath.delimiter)) {
    if (directory.length === 0) continue;
    const resolvedDirectory = NodePath.resolve(directory);
    for (const extension of extensions) {
      const candidate = NodePath.join(resolvedDirectory, `git${extension}`);
      try {
        if (!NodeFS.statSync(candidate).isFile()) continue;
        NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
        return candidate;
      } catch {
        // Try the next PATH entry.
      }
    }
  }
  return undefined;
};

const MAX_REHEARSAL_GIT_CONFIG_BYTES = 4 * 1024 * 1024;

const splitPhysicalPath = (value: string) => value.split("/").filter((part) => part.length > 0);

const canonicalPhysicalPath = (
  baseDirectory: string,
  rawValue: string,
  options: { readonly allowMissingFinal?: boolean } = {},
): string | undefined => {
  if (rawValue.length === 0 || rawValue.includes("\0")) return undefined;
  let current = rawValue.startsWith("/") ? "/" : baseDirectory;
  if (current.length === 0 || !current.startsWith("/")) return undefined;
  const pending = rawValue.startsWith("/")
    ? splitPhysicalPath(rawValue.slice(1))
    : splitPhysicalPath(rawValue);
  let links = 0;
  while (pending.length > 0) {
    const part = pending.shift();
    if (part === undefined || part === "" || part === ".") continue;
    if (part === "..") {
      current = NodePath.dirname(current);
      continue;
    }
    const candidate = NodePath.join(current, part);
    let stats: NodeFS.Stats;
    try {
      stats = NodeFS.lstatSync(candidate);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "ENOENT" && options.allowMissingFinal === true && pending.length === 0) {
        current = candidate;
        continue;
      }
      return undefined;
    }
    if (stats.isSymbolicLink()) {
      links += 1;
      if (links > 40) return undefined;
      let target: string;
      try {
        target = NodeFS.readlinkSync(candidate);
      } catch {
        return undefined;
      }
      if (target.length === 0) return undefined;
      if (target.startsWith("/")) {
        current = "/";
        pending.unshift(...splitPhysicalPath(target.slice(1)));
      } else {
        pending.unshift(...splitPhysicalPath(target));
      }
      continue;
    }
    if (pending.length > 0 && !stats.isDirectory()) return undefined;
    current = candidate;
  }
  return NodePath.resolve(current);
};

const resolvePhysicalGitConfigValue = (
  value: string,
  baseDirectory: string,
  environment: NodeJS.ProcessEnv,
  allowMissingFinal = false,
): string | undefined => {
  if (value.length === 0) return undefined;
  if (value === "~") return undefined;
  if (value.startsWith("~/")) {
    const homeValue = environment.HOME;
    if (homeValue === undefined || homeValue.length === 0) return undefined;
    return canonicalPhysicalPath("/", `${homeValue}/${value.slice(2)}`, { allowMissingFinal });
  }
  if (value.startsWith("~")) return undefined;
  if (value.startsWith("/")) return canonicalPhysicalPath("/", value, { allowMissingFinal });
  return canonicalPhysicalPath(baseDirectory, value, { allowMissingFinal });
};

const validateRehearsalGitConfigPath = (
  label: string,
  canonical: string | undefined,
  raw: string,
  home: string,
): { readonly canonical?: string; readonly error?: string } => {
  if (canonical === undefined) {
    return {
      error: `Rehearsal mode refused git config ${label} that cannot be resolved: ${raw}`,
    };
  }
  if (!isPathWithin(canonical, home)) {
    return {
      error: `Rehearsal mode refused git config ${label} outside the rehearsal home: ${raw}`,
    };
  }
  if (isChildWritablePath(canonical, home)) {
    return {
      error: `Rehearsal mode refused git config ${label} writable by the sandboxed child: ${raw}`,
    };
  }
  return { canonical };
};

const isRehearsalGitIncludeKey = (key: string): boolean => {
  const lower = key.toLowerCase();
  return lower === "include.path" || (lower.startsWith("includeif.") && lower.endsWith(".path"));
};

const auditRehearsalGitConfigPathValue = (
  key: string,
  value: string,
  repo: RehearsalGitRepositoryInfo,
  originDirectory: string,
): string | undefined => {
  const lower = key.toLowerCase();
  if (isRehearsalGitIncludeKey(key)) {
    const includeCanonical = resolvePhysicalGitConfigValue(value, originDirectory, process.env);
    const includeValidation = validateRehearsalGitConfigPath(
      "include",
      includeCanonical,
      value,
      repo.home,
    );
    if (includeValidation.error !== undefined) return includeValidation.error;
    try {
      if (!NodeFS.statSync(includeValidation.canonical!).isFile()) {
        return `Rehearsal mode refused git config include that cannot be resolved: ${value}`;
      }
    } catch {
      return `Rehearsal mode refused git config include that cannot be resolved: ${value}`;
    }
    return undefined;
  }
  if (lower === "core.attributesfile" || lower === "core.excludesfile") {
    const base = repo.workTree ?? repo.cwd;
    const canonical = resolvePhysicalGitConfigValue(value, base, process.env, true);
    const validation = validateRehearsalGitConfigPath(key, canonical, value, repo.home);
    if (validation.error !== undefined) return validation.error;
    return undefined;
  }
  if (lower === "core.hookspath") {
    const bases = [
      ...new Set(
        [repo.workTree, repo.gitDir, repo.cwd].filter((item): item is string => item !== undefined),
      ),
    ];
    for (const base of bases) {
      const canonical = resolvePhysicalGitConfigValue(value, base, process.env, true);
      const validation = validateRehearsalGitConfigPath(key, canonical, value, repo.home);
      if (validation.error !== undefined) return validation.error;
    }
    return undefined;
  }
  return undefined;
};

const auditRehearsalGitDirectorySymlinks = (
  directories: ReadonlyArray<string>,
  home: string,
  indexDirectories: ReadonlyArray<string>,
): string | undefined => {
  const visited = new Set<string>();
  const indexDirSet = new Set(indexDirectories);
  const visit = (directory: string): string | undefined => {
    const canonicalDirectory = canonicalExistingPath(directory);
    if (canonicalDirectory === undefined || !isPathWithin(canonicalDirectory, home)) {
      return `Rehearsal mode refused git directory outside the rehearsal home: ${directory}`;
    }
    if (isChildWritablePath(canonicalDirectory, home)) {
      return `Rehearsal mode refused git directory writable by the sandboxed child: ${directory}`;
    }
    if (visited.has(canonicalDirectory)) return undefined;
    visited.add(canonicalDirectory);
    let entries: ReadonlyArray<NodeFS.Dirent>;
    try {
      entries = NodeFS.readdirSync(directory, { withFileTypes: true });
    } catch {
      return `Rehearsal mode refused git directory that cannot be inspected: ${directory}`;
    }
    for (const entry of entries) {
      const full = NodePath.join(directory, entry.name);
      let stats: NodeFS.Stats;
      try {
        stats = NodeFS.lstatSync(full);
      } catch {
        return `Rehearsal mode refused git entry that cannot be inspected: ${full}`;
      }
      if (stats.isSymbolicLink()) {
        const isIndex = entry.name === "index" && indexDirSet.has(canonicalDirectory);
        const subject = isIndex ? "git index" : "git symlink";
        const target = canonicalExistingPath(full);
        if (target === undefined) {
          return `Rehearsal mode refused ${subject} that cannot be resolved: ${full}`;
        }
        if (!isPathWithin(target, home)) {
          return `Rehearsal mode refused ${subject} outside the rehearsal home: ${full}`;
        }
        if (isChildWritablePath(target, home)) {
          return `Rehearsal mode refused ${subject} writable by the sandboxed child: ${full}`;
        }
        let targetIsDirectory = false;
        try {
          targetIsDirectory = NodeFS.statSync(full).isDirectory();
        } catch {
          return `Rehearsal mode refused ${subject} that cannot be resolved: ${full}`;
        }
        if (targetIsDirectory) {
          const nested = visit(target);
          if (nested !== undefined) return nested;
        }
        continue;
      }
      if (stats.isDirectory()) {
        const nested = visit(full);
        if (nested !== undefined) return nested;
      }
    }
    return undefined;
  };
  for (const directory of directories) {
    const error = visit(directory);
    if (error !== undefined) return error;
  }
  return undefined;
};

const auditRehearsalGitConfig = (
  gitExecutable: string,
  repo: RehearsalGitRepositoryInfo,
): string | undefined => {
  const result = runRehearsalGitDiscovery(
    gitExecutable,
    repo.cwd,
    repo.home,
    ["config", "--includes", "--list", "--show-origin", "--null"],
    repo.pin,
    MAX_REHEARSAL_GIT_CONFIG_BYTES,
  );
  if (result.error !== undefined || result.status !== 0) {
    return "Rehearsal mode refused git config audit.";
  }
  const stdout = result.stdout ?? "";
  if (stdout.length >= MAX_REHEARSAL_GIT_CONFIG_BYTES) {
    return "Rehearsal mode refused git config audit: output exceeded limit.";
  }
  const parts = stdout.split("\0");
  if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  if (parts.length % 2 !== 0) {
    return "Rehearsal mode refused git config audit: malformed output.";
  }
  for (let index = 0; index < parts.length; index += 2) {
    const origin = parts[index]!;
    const entry = parts[index + 1]!;
    const separator = entry.indexOf("\n");
    if (separator < 0) {
      return "Rehearsal mode refused git config audit: malformed output.";
    }
    const key = entry.slice(0, separator);
    const value = entry.slice(separator + 1);
    const includesKey = isRehearsalGitIncludeKey(key);
    if (origin === "command line:") {
      if (includesKey) {
        return "Rehearsal mode refused git config include from an unsupported origin.";
      }
      continue;
    }
    if (!origin.startsWith("file:")) {
      return `Rehearsal mode refused git config origin: ${origin}`;
    }
    const rawOriginPath = origin.slice("file:".length);
    if (rawOriginPath.length === 0) {
      return `Rehearsal mode refused git config origin: ${origin}`;
    }
    const originCanonical = rawOriginPath.startsWith("/")
      ? canonicalPhysicalPath("/", rawOriginPath)
      : canonicalPhysicalPath(repo.cwd, rawOriginPath);
    const originValidation = validateRehearsalGitConfigPath(
      "origin",
      originCanonical,
      rawOriginPath,
      repo.home,
    );
    if (originValidation.error !== undefined) return originValidation.error;
    const originDirectory = NodePath.dirname(originValidation.canonical!);
    const pathError = auditRehearsalGitConfigPathValue(key, value, repo, originDirectory);
    if (pathError !== undefined) return pathError;
  }
  return undefined;
};

const MAX_REHEARSAL_GIT_ALTERNATES_BYTES = 1024 * 1024;
const MAX_REHEARSAL_GIT_ALTERNATES_DEPTH = 5;

const auditRehearsalGitAlternates = (repo: RehearsalGitRepositoryInfo): string | undefined => {
  const objectsDirectories = [
    ...new Set([NodePath.join(repo.commonDir, "objects"), NodePath.join(repo.gitDir, "objects")]),
  ];
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (objectsDirectory: string, depth: number): string | undefined => {
    if (depth > MAX_REHEARSAL_GIT_ALTERNATES_DEPTH) {
      return `Rehearsal mode refused git alternates: nesting exceeded depth limit: ${objectsDirectory}`;
    }
    const canonicalObjects = canonicalExistingPath(objectsDirectory);
    if (canonicalObjects === undefined) {
      try {
        NodeFS.lstatSync(objectsDirectory);
      } catch (error) {
        const code = error instanceof Error && "code" in error ? error.code : undefined;
        if (code === "ENOENT" || code === "ENOTDIR") return undefined;
        return `Rehearsal mode refused git alternates that cannot be inspected: ${objectsDirectory}`;
      }
      return `Rehearsal mode refused git alternates that cannot be resolved: ${objectsDirectory}`;
    }
    if (
      !isPathWithin(canonicalObjects, repo.home) ||
      isChildWritablePath(canonicalObjects, repo.home)
    ) {
      return `Rehearsal mode refused git objects directory: ${objectsDirectory}`;
    }
    const canonicalInfo = canonicalPhysicalPath(canonicalObjects, "info", {
      allowMissingFinal: true,
    });
    if (canonicalInfo === undefined) {
      return `Rehearsal mode refused git alternates that cannot be resolved: ${objectsDirectory}`;
    }
    const infoValidation = validateRehearsalGitConfigPath(
      "alternates",
      canonicalInfo,
      NodePath.join(objectsDirectory, "info"),
      repo.home,
    );
    if (infoValidation.error !== undefined) return infoValidation.error;
    const alternatesPath = NodePath.join(canonicalInfo, "alternates");
    let stats: NodeFS.Stats;
    try {
      stats = NodeFS.lstatSync(alternatesPath);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "ENOENT" || code === "ENOTDIR") return undefined;
      return `Rehearsal mode refused git alternates that cannot be inspected: ${alternatesPath}`;
    }
    if (!stats.isFile()) {
      return `Rehearsal mode refused git alternates that is not a regular file: ${alternatesPath}`;
    }
    if (stats.size > MAX_REHEARSAL_GIT_ALTERNATES_BYTES) {
      return `Rehearsal mode refused git alternates: file exceeded limit: ${alternatesPath}`;
    }
    if (visiting.has(canonicalObjects)) {
      return `Rehearsal mode refused git alternates cycle: ${canonicalObjects}`;
    }
    if (visited.has(canonicalObjects)) return undefined;
    let content: string;
    try {
      content = NodeFS.readFileSync(alternatesPath, "utf8");
    } catch {
      return `Rehearsal mode refused git alternates that cannot be read: ${alternatesPath}`;
    }
    visiting.add(canonicalObjects);
    try {
      for (const rawLine of content.split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line.length === 0) continue;
        if (line.includes("\0")) {
          return "Rehearsal mode refused git alternates entry with a NUL byte.";
        }
        const alternateCanonical = line.startsWith("/")
          ? canonicalPhysicalPath("/", line)
          : canonicalPhysicalPath(canonicalObjects, line);
        const validation = validateRehearsalGitConfigPath(
          "alternates",
          alternateCanonical,
          line,
          repo.home,
        );
        if (validation.error !== undefined) return validation.error;
        let alternateStats: NodeFS.Stats;
        try {
          alternateStats = NodeFS.statSync(validation.canonical!);
        } catch {
          return `Rehearsal mode refused git alternates that cannot be resolved: ${line}`;
        }
        if (!alternateStats.isDirectory()) {
          return `Rehearsal mode refused git alternates that is not a directory: ${line}`;
        }
        if (depth >= MAX_REHEARSAL_GIT_ALTERNATES_DEPTH) {
          return `Rehearsal mode refused git alternates: nesting exceeded depth limit: ${line}`;
        }
        const nested = visit(validation.canonical!, depth + 1);
        if (nested !== undefined) return nested;
      }
      return undefined;
    } finally {
      visiting.delete(canonicalObjects);
      visited.add(canonicalObjects);
    }
  };
  for (const objectsDirectory of objectsDirectories) {
    const error = visit(objectsDirectory, 0);
    if (error !== undefined) return error;
  }
  return undefined;
};

const runRehearsalGitDiscovery = (
  gitExecutable: string,
  cwd: string,
  homeDir: string,
  args: ReadonlyArray<string>,
  pin?: RehearsalGitPinnedEnv,
  maxBuffer = 1024 * 1024,
) =>
  NodeChildProcess.spawnSync(
    gitExecutable,
    [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "protocol.allow=never",
      "-c",
      "protocol.file.allow=never",
      ...args,
    ],
    {
      cwd,
      env: withGitPin(cleanGitEnv(process.env, homeDir), pin),
      encoding: "utf8",
      timeout: 10_000,
      maxBuffer,
    },
  );

const rehearsalGitRepositoryInfo = (
  cwd: string,
  homeDir: string,
  gitExecutable: string,
): { readonly info?: RehearsalGitRepositoryInfo; readonly error?: string } => {
  const home = canonicalExistingPath(homeDir);
  if (home === undefined) {
    return {
      error: `Rehearsal mode refused git because the rehearsal home cannot be resolved: ${homeDir}`,
    };
  }
  const canonicalCwd = canonicalExistingPath(cwd);
  if (canonicalCwd === undefined || !isPathWithin(canonicalCwd, home)) {
    return { error: `Rehearsal mode refused git cwd outside the rehearsal home: ${cwd}` };
  }
  if (isChildWritablePath(canonicalCwd, home)) {
    return {
      error: `Rehearsal mode refused git cwd writable by the sandboxed child: ${cwd}`,
    };
  }
  const layout = runRehearsalGitDiscovery(gitExecutable, canonicalCwd, home, [
    "rev-parse",
    "--path-format=absolute",
    "--absolute-git-dir",
    "--git-common-dir",
    "--is-bare-repository",
  ]);
  const lines = (layout.stdout ?? "").trim().split(/\r?\n/);
  if (layout.error !== undefined || layout.status !== 0 || lines.length < 3) {
    return {
      error: `Rehearsal mode refused git cwd that is not a repository inside the rehearsal home: ${cwd}`,
    };
  }
  const [gitDirRaw, commonDirRaw, bareRaw] = lines as [string, string, string];
  const gitDir = canonicalExistingPath(gitDirRaw);
  if (gitDir === undefined || !isPathWithin(gitDir, home)) {
    return { error: `Rehearsal mode refused git dir outside the rehearsal home: ${gitDirRaw}` };
  }
  if (isChildWritablePath(gitDir, home)) {
    return {
      error: `Rehearsal mode refused git dir writable by the sandboxed child: ${gitDirRaw}`,
    };
  }
  const commonDir = canonicalExistingPath(commonDirRaw);
  if (commonDir === undefined || !isPathWithin(commonDir, home)) {
    return {
      error: `Rehearsal mode refused git common dir outside the rehearsal home: ${commonDirRaw}`,
    };
  }
  if (isChildWritablePath(commonDir, home)) {
    return {
      error: `Rehearsal mode refused git common dir writable by the sandboxed child: ${commonDirRaw}`,
    };
  }
  const symlinkError = auditRehearsalGitDirectorySymlinks(
    gitDir === commonDir ? [gitDir] : [gitDir, commonDir],
    home,
    [gitDir, commonDir],
  );
  if (symlinkError !== undefined) return { error: symlinkError };
  const bare = bareRaw.trim() === "true";
  let workTree: string | undefined;
  if (!bare) {
    const toplevel = runRehearsalGitDiscovery(
      gitExecutable,
      canonicalCwd,
      home,
      ["rev-parse", "--show-toplevel"],
      { gitDir },
    );
    if (toplevel.error !== undefined || toplevel.status !== 0) {
      return {
        error: `Rehearsal mode refused git worktree outside the rehearsal home: ${cwd}`,
      };
    }
    const topRaw = (toplevel.stdout ?? "").trim();
    const top = topRaw.length === 0 ? undefined : canonicalExistingPath(topRaw);
    if (top === undefined || !isPathWithin(top, home)) {
      return {
        error: `Rehearsal mode refused git worktree outside the rehearsal home: ${topRaw || cwd}`,
      };
    }
    if (isChildWritablePath(top, home)) {
      return {
        error: `Rehearsal mode refused git worktree writable by the sandboxed child: ${topRaw}`,
      };
    }
    workTree = top;
  }
  const pin: RehearsalGitPinnedEnv = {
    gitDir,
    ...(workTree === undefined ? {} : { workTree }),
  };
  const info: RehearsalGitRepositoryInfo = {
    home,
    cwd: canonicalCwd,
    gitDir,
    commonDir,
    ...(workTree === undefined ? {} : { workTree }),
    bare,
    pin,
  };
  const configError = auditRehearsalGitConfig(gitExecutable, info);
  if (configError !== undefined) return { error: configError };
  const alternatesError = auditRehearsalGitAlternates(info);
  if (alternatesError !== undefined) return { error: alternatesError };
  return { info };
};

const HARDENED_CONFIG = [
  "core.fsmonitor=false",
  "core.hooksPath=/dev/null",
  "diff.external=",
  "log.showSignature=false",
  "gpg.program=/bin/false",
  "gpg.ssh.program=/bin/false",
  "gpg.x509.program=/bin/false",
  "submodule.recurse=false",
  "protocol.allow=never",
  "protocol.file.allow=never",
  "protocol.http.allow=never",
  "protocol.https.allow=never",
  "core.sshCommand=/bin/false",
  "core.pager=cat",
] as const;

const filterConfig = (filterDrivers: ReadonlyArray<string>) =>
  filterDrivers.flatMap((driver) => [
    `filter.${driver}.clean=`,
    `filter.${driver}.smudge=`,
    `filter.${driver}.process=`,
    `filter.${driver}.required=false`,
  ]);

const buildRehearsalGitInvocationForOperation = (
  operation: RehearsalGitOperation,
  input: {
    readonly env: NodeJS.ProcessEnv;
    readonly filterDrivers?: ReadonlyArray<string>;
    readonly homeDir: string;
  },
): RehearsalGitInvocation => {
  const configs = [...HARDENED_CONFIG, ...filterConfig(input.filterDrivers ?? [])];
  const configArgs = configs.flatMap((config) => ["-c", config]);
  return {
    args: ["--no-optional-locks", ...configArgs, ...buildRehearsalGitOperationArgs(operation)],
    env: cleanGitEnv(input.env, input.homeDir),
  };
};

export const buildRehearsalGitInvocation = (
  input: RehearsalGitInvocationInput,
): RehearsalGitInvocation | undefined => {
  const operation = translateRehearsalGitArgs(input.args);
  if (operation === undefined) return undefined;
  return buildRehearsalGitInvocationForOperation(operation, input);
};

const MAX_FILTER_CONFIG_BYTES = 1024 * 1024;

const readFilterDrivers = (
  gitExecutable: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  homeDir: string,
  pin: RehearsalGitPinnedEnv,
): { readonly drivers?: ReadonlyArray<string>; readonly error?: string } => {
  const result = NodeChildProcess.spawnSync(
    gitExecutable,
    [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      "config",
      "--name-only",
      "--includes",
      "--get-regexp",
      "^filter\\.",
    ],
    {
      cwd,
      env: withGitPin(cleanGitEnv(env, homeDir), pin),
      encoding: "utf8",
      timeout: 10_000,
      maxBuffer: MAX_FILTER_CONFIG_BYTES,
    },
  );
  if (result.error !== undefined) {
    return {
      error: `Rehearsal mode refused git filter driver enumeration: ${result.error.message}`,
    };
  }
  if (result.status === null || result.status > 1) {
    return { error: "Rehearsal mode refused git filter driver enumeration." };
  }
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  if (stdout.length >= MAX_FILTER_CONFIG_BYTES) {
    return {
      error: "Rehearsal mode refused git filter driver enumeration: output exceeded limit.",
    };
  }
  if (result.status === 1) {
    if (stdout.length === 0 && stderr.length === 0) return { drivers: [] };
    return { error: "Rehearsal mode refused git filter driver enumeration." };
  }
  const drivers = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    if (line.length === 0) continue;
    if (!line.startsWith("filter.")) {
      return { error: "Rehearsal mode refused git filter driver enumeration: malformed output." };
    }
    const lastDot = line.lastIndexOf(".");
    if (lastDot <= "filter.".length) {
      return { error: "Rehearsal mode refused git filter driver enumeration: malformed output." };
    }
    drivers.add(line.slice("filter.".length, lastDot));
  }
  return { drivers: [...drivers] };
};

export interface RehearsalGitReadInput {
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly homeDir: string;
  readonly maxOutputBytes?: number;
  readonly timeoutMs?: number;
  readonly gitExecutable?: string;
}

export interface RehearsalGitReadResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

let ipcRequestId = 0;
const ipcWaiting = new Map<number, (result: RehearsalGitReadResult) => void>();
let ipcListening = false;

const listenForSupervisorResponses = () => {
  if (ipcListening || typeof process.send !== "function") return;
  ipcListening = true;
  process.on("message", (message: unknown) => {
    if (!isRecord(message) || typeof message.requestId !== "number") return;
    const result = message.result;
    if (!isRecord(result)) return;
    const resolve = ipcWaiting.get(message.requestId);
    if (resolve === undefined) return;
    ipcWaiting.delete(message.requestId);
    resolve({
      exitCode: typeof result.exitCode === "number" ? result.exitCode : 1,
      stdout: typeof result.stdout === "string" ? result.stdout : "",
      stderr: typeof result.stderr === "string" ? result.stderr : "",
      ...(typeof result.error === "string" ? { error: result.error } : {}),
    });
  });
};

const runRehearsalGitReadViaSupervisor = (
  input: RehearsalGitReadInput,
  operation: RehearsalGitOperation,
): Promise<RehearsalGitReadResult> => {
  listenForSupervisorResponses();
  return new Promise((resolve) => {
    const send = process.send;
    if (typeof send !== "function") {
      resolve({ exitCode: 1, stdout: "", stderr: "", error: "Supervisor IPC is unavailable" });
      return;
    }
    const requestId = ++ipcRequestId;
    const timer = setTimeout(() => {
      ipcWaiting.delete(requestId);
      resolve({ exitCode: 1, stdout: "", stderr: "", error: "Git helper timed out" });
    }, input.timeoutMs ?? 35_000);
    ipcWaiting.set(requestId, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
    Reflect.apply(send, process, [
      {
        type: "git",
        operation,
        cwd: input.cwd,
        requestId,
        ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
        ...(input.maxOutputBytes === undefined ? {} : { maxOutputBytes: input.maxOutputBytes }),
      },
    ]);
  });
};

const INDEX_WRITING_SUBCOMMANDS = new Set(["diff", "diff-index", "diff-files"]);
let indexCopyCounter = 0;

const prepareRehearsalGitIndexOverride = (input: {
  readonly gitExecutable: string;
  readonly cwd: string;
  readonly homeDir: string;
  readonly command: RehearsalGitSubcommand;
  readonly repo: RehearsalGitRepositoryInfo;
}): { readonly env: NodeJS.ProcessEnv; readonly cleanup: () => void; readonly error?: string } => {
  if (!INDEX_WRITING_SUBCOMMANDS.has(input.command)) {
    return { env: {}, cleanup: () => {} };
  }
  const lookup = runRehearsalGitDiscovery(
    input.gitExecutable,
    input.repo.cwd,
    input.repo.home,
    ["rev-parse", "--path-format=absolute", "--git-path", "index"],
    input.repo.pin,
  );
  if (lookup.error !== undefined || lookup.status !== 0) {
    return {
      env: {},
      cleanup: () => {},
      error: "Rehearsal mode refused git index lookup inside the rehearsal home.",
    };
  }
  const indexPath = (lookup.stdout ?? "").trim();
  if (indexPath.length === 0 || indexPath.includes("\n") || indexPath.includes("\r")) {
    return {
      env: {},
      cleanup: () => {},
      error: "Rehearsal mode refused git index lookup inside the rehearsal home.",
    };
  }
  const canonicalIndex = canonicalExistingPath(indexPath);
  if (canonicalIndex === undefined) {
    let exists = false;
    try {
      NodeFS.lstatSync(indexPath);
      exists = true;
    } catch {
      exists = false;
    }
    if (exists) {
      return {
        env: {},
        cleanup: () => {},
        error: `Rehearsal mode refused git index outside the rehearsal home: ${indexPath}`,
      };
    }
    return {
      env: {},
      cleanup: () => {},
      error: `Rehearsal mode refused git index missing inside the rehearsal home: ${indexPath}`,
    };
  }
  if (!isPathWithin(canonicalIndex, input.repo.home)) {
    return {
      env: {},
      cleanup: () => {},
      error: `Rehearsal mode refused git index outside the rehearsal home: ${indexPath}`,
    };
  }
  if (isChildWritablePath(canonicalIndex, input.repo.home)) {
    return {
      env: {},
      cleanup: () => {},
      error: `Rehearsal mode refused git index writable by the sandboxed child: ${indexPath}`,
    };
  }
  const copyPath = NodePath.join(
    input.repo.home,
    `.r4code-rehearsal-index-${process.pid}-${++indexCopyCounter}-${NodeCrypto.randomUUID()}`,
  );
  try {
    NodeFS.copyFileSync(canonicalIndex, copyPath);
  } catch (error) {
    return {
      env: {},
      cleanup: () => {},
      error: `Rehearsal mode refused git index copy inside the rehearsal home: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  return {
    env: { GIT_INDEX_FILE: copyPath },
    cleanup: () => {
      try {
        NodeFS.rmSync(copyPath, { force: true });
      } catch {
        // The temporary copy inside the rehearsal home is best-effort cleanup.
      }
    },
  };
};

export interface RehearsalGitOperationReadInput {
  readonly cwd: string;
  readonly operation: RehearsalGitOperation;
  readonly homeDir: string;
  readonly maxOutputBytes?: number;
  readonly timeoutMs?: number;
  readonly gitExecutable?: string;
}

const runRehearsalGitOperationCore = async (
  input: RehearsalGitOperationReadInput,
): Promise<RehearsalGitReadResult> => {
  const operation = validateRehearsalGitOperation(input.operation);
  if (operation === undefined) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: REHEARSAL_GIT_DENIED,
      error: REHEARSAL_GIT_DENIED,
    };
  }
  const gitExecutable = input.gitExecutable ?? resolveRehearsalGitExecutable();
  if (gitExecutable === undefined) {
    const error = "Rehearsal mode refused git because no git executable was found on PATH.";
    return { exitCode: 1, stdout: "", stderr: error, error };
  }
  const repository = rehearsalGitRepositoryInfo(input.cwd, input.homeDir, gitExecutable);
  if (repository.info === undefined) {
    const error = repository.error ?? "Rehearsal mode refused this git repository.";
    return { exitCode: 1, stdout: "", stderr: error, error };
  }
  const repo = repository.info;
  const filter = readFilterDrivers(gitExecutable, repo.cwd, process.env, repo.home, repo.pin);
  if (filter.error !== undefined) {
    return { exitCode: 1, stdout: "", stderr: filter.error, error: filter.error };
  }
  const invocation = buildRehearsalGitInvocationForOperation(operation, {
    env: process.env,
    filterDrivers: filter.drivers ?? [],
    homeDir: repo.home,
  });
  const indexOverride = prepareRehearsalGitIndexOverride({
    gitExecutable,
    cwd: repo.cwd,
    homeDir: repo.home,
    command: operation.command,
    repo,
  });
  if (indexOverride.error !== undefined) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: indexOverride.error,
      error: indexOverride.error,
    };
  }
  try {
    const result = NodeChildProcess.spawnSync(gitExecutable, [...invocation.args], {
      cwd: repo.cwd,
      env: withGitPin({ ...invocation.env, ...indexOverride.env }, repo.pin),
      encoding: "utf8",
      timeout: input.timeoutMs ?? 30_000,
      maxBuffer: input.maxOutputBytes ?? 2 * 1024 * 1024,
    });
    if (result.error !== undefined) {
      const code = (result.error as NodeJS.ErrnoException).code;
      const error =
        code === "ENOBUFS"
          ? "Git output exceeded the size limit"
          : code === "ETIMEDOUT"
            ? "Git helper timed out"
            : `Git helper failed: ${result.error.message}`;
      return {
        exitCode: typeof result.status === "number" ? result.status : 1,
        stdout: result.stdout ?? "",
        stderr: result.error.message,
        error,
      };
    }
    return {
      exitCode: result.status ?? 1,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  } finally {
    indexOverride.cleanup();
  }
};

export const runRehearsalGitOperation = async (
  input: RehearsalGitOperationReadInput,
): Promise<RehearsalGitReadResult> => runRehearsalGitOperationCore(input);

export const runRehearsalGitRead = async (
  input: RehearsalGitReadInput,
): Promise<RehearsalGitReadResult> => {
  const operation = translateRehearsalGitArgs(input.args);
  if (operation === undefined) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: REHEARSAL_GIT_DENIED,
      error: REHEARSAL_GIT_DENIED,
    };
  }
  if (typeof process.send === "function" && process.env.R4CODE_REHEARSAL_SANDBOX_CHILD === "1") {
    return await runRehearsalGitReadViaSupervisor(input, operation);
  }
  return await runRehearsalGitOperationCore({
    cwd: input.cwd,
    operation,
    homeDir: input.homeDir,
    ...(input.maxOutputBytes === undefined ? {} : { maxOutputBytes: input.maxOutputBytes }),
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    ...(input.gitExecutable === undefined ? {} : { gitExecutable: input.gitExecutable }),
  });
};

export const makeRehearsalFileSystem = (
  fs: FileSystem.FileSystem,
  policy: RehearsalPolicy.RehearsalPolicyService,
  path: Path.Path,
): FileSystem.FileSystem => {
  if (!policy.active) return fs;
  const canonicalHome = path.resolve(policy.homeDir);
  const splitRawComponents = (value: string) =>
    value.split(path.sep).filter((part) => part.length > 0);

  const canonicalPath = Effect.fn("RehearsalBoundaries.canonicalPath")(function* (target: string) {
    const home = yield* fs.realPath(canonicalHome).pipe(Effect.orElseSucceed(() => canonicalHome));
    const writableRoots = rehearsalWritableDirectories(home);
    const absoluteRaw = path.isAbsolute(target) ? target : `${process.cwd()}${path.sep}${target}`;
    const root = path.parse(absoluteRaw).root;
    let current = root;
    const pending = splitRawComponents(absoluteRaw.slice(root.length));
    let links = 0;
    while (pending.length > 0) {
      const part = pending.shift();
      if (part === undefined || part === "" || part === ".") continue;
      if (part === "..") {
        current = path.dirname(current);
        continue;
      }
      const candidate = path.join(current, part);
      const info = yield* fs.lstat(candidate).pipe(Effect.option);
      if (Option.isNone(info)) {
        current = candidate;
        continue;
      }
      if (info.value.type !== "SymbolicLink") {
        current = candidate;
        continue;
      }
      links += 1;
      if (links > 40) {
        return {
          resolved: path.join(home, "..", "__rehearsal_symlink_loop__"),
          writableRoots,
        };
      }
      const linkTarget = yield* fs.readLink(candidate).pipe(Effect.orElseSucceed(() => ""));
      if (linkTarget.length === 0) {
        return {
          resolved: path.join(home, "..", "__rehearsal_unreadable_link__"),
          writableRoots,
        };
      }
      if (path.isAbsolute(linkTarget)) {
        current = path.parse(linkTarget).root;
        pending.unshift(...splitRawComponents(linkTarget.slice(current.length)));
      } else {
        pending.unshift(...splitRawComponents(linkTarget));
      }
    }
    return { resolved: path.resolve(current), writableRoots };
  });

  const assertWrite = (method: string, target: string) =>
    canonicalPath(target).pipe(
      Effect.flatMap(({ resolved, writableRoots }) =>
        writableRoots.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`))
          ? Effect.void
          : Effect.fail(
              PlatformError.systemError({
                _tag: "PermissionDenied",
                module: "FileSystem",
                method,
                description: `Rehearsal mode refuses ${method} outside the writable rehearsal state directories: ${target}`,
                pathOrDescriptor: target,
              }),
            ),
      ),
    );

  return {
    ...fs,
    writeFile: (target, data, options) =>
      assertWrite("writeFile", target).pipe(
        Effect.andThen(
          fs
            .makeDirectory(path.dirname(path.resolve(target)), { recursive: true })
            .pipe(Effect.orElseSucceed(() => undefined)),
        ),
        Effect.andThen(fs.writeFile(target, data, options)),
      ),
    writeFileString: (target, data, options) =>
      assertWrite("writeFileString", target).pipe(
        Effect.andThen(
          fs
            .makeDirectory(path.dirname(path.resolve(target)), { recursive: true })
            .pipe(Effect.orElseSucceed(() => undefined)),
        ),
        Effect.andThen(fs.writeFileString(target, data, options)),
      ),
    makeDirectory: (target, options) =>
      assertWrite("makeDirectory", target).pipe(Effect.andThen(fs.makeDirectory(target, options))),
    remove: (target, options) =>
      assertWrite("remove", target).pipe(Effect.andThen(fs.remove(target, options))),
    rename: (oldPath, newPath) =>
      assertWrite("rename", oldPath).pipe(
        Effect.andThen(assertWrite("rename", newPath)),
        Effect.andThen(fs.rename(oldPath, newPath)),
      ),
    copy: (fromPath, toPath, options) =>
      assertWrite("copy", toPath).pipe(Effect.andThen(fs.copy(fromPath, toPath, options))),
    copyFile: (fromPath, toPath) =>
      assertWrite("copyFile", toPath).pipe(Effect.andThen(fs.copyFile(fromPath, toPath))),
    chmod: (target, mode) =>
      assertWrite("chmod", target).pipe(Effect.andThen(fs.chmod(target, mode))),
    chown: (target, uid, gid) =>
      assertWrite("chown", target).pipe(Effect.andThen(fs.chown(target, uid, gid))),
    truncate: (target, length) =>
      assertWrite("truncate", target).pipe(Effect.andThen(fs.truncate(target, length))),
    utimes: (target, atime, mtime) =>
      assertWrite("utimes", target).pipe(Effect.andThen(fs.utimes(target, atime, mtime))),
    symlink: (fromPath, toPath) =>
      assertWrite("symlink", toPath).pipe(Effect.andThen(fs.symlink(fromPath, toPath))),
    link: (fromPath, toPath) =>
      assertWrite("link", fromPath).pipe(
        Effect.andThen(assertWrite("link", toPath)),
        Effect.andThen(fs.link(fromPath, toPath)),
      ),
    makeTempDirectory: (options) =>
      assertWrite("makeTempDirectory", options?.directory ?? path.join(canonicalHome, "..")).pipe(
        Effect.andThen(fs.makeTempDirectory(options)),
      ),
    makeTempDirectoryScoped: (options) =>
      assertWrite(
        "makeTempDirectoryScoped",
        options?.directory ?? path.join(canonicalHome, ".."),
      ).pipe(Effect.andThen(fs.makeTempDirectoryScoped(options))),
    makeTempFile: (options) =>
      assertWrite("makeTempFile", options?.directory ?? path.join(canonicalHome, "..")).pipe(
        Effect.andThen(fs.makeTempFile(options)),
      ),
    makeTempFileScoped: (options) =>
      assertWrite("makeTempFileScoped", options?.directory ?? path.join(canonicalHome, "..")).pipe(
        Effect.andThen(fs.makeTempFileScoped(options)),
      ),
    open: (target, options) => {
      const flag = options?.flag ?? "r";
      const writes = flag !== "r";
      return (writes ? assertWrite("open", target) : Effect.void).pipe(
        Effect.andThen(fs.open(target, options)),
      );
    },
    sink: (target, options) =>
      Sink.unwrap(assertWrite("sink", target).pipe(Effect.map(() => fs.sink(target, options)))),
  };
};

export const allowsRehearsalNetworkRequest = (
  policy: RehearsalPolicy.RehearsalPolicyService,
  target: string,
): boolean => {
  if (!policy.active) return true;
  if (policy.allows("network.outbound")) return true;
  void target;
  return false;
};
