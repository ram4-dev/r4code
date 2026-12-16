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

export const REHEARSAL_GIT_DENIED = "Rehearsal mode refused this git command.";

const REHEARSAL_WRITABLE_STATE_DIRECTORIES = ["userdata", "tmp"] as const;

export const rehearsalWritableDirectories = (homeDir: string): ReadonlyArray<string> =>
  REHEARSAL_WRITABLE_STATE_DIRECTORIES.map((name) =>
    NodePath.join(NodePath.resolve(homeDir), name),
  );

const REHEARSAL_GIT_SUBCOMMANDS = new Set([
  "status",
  "rev-parse",
  "log",
  "diff",
  "branch",
  "show",
  "for-each-ref",
  "ls-files",
  "ls-tree",
  "cat-file",
  "merge-base",
  "rev-list",
  "show-ref",
  "blame",
  "describe",
  "symbolic-ref",
  "diff-tree",
  "diff-index",
  "diff-files",
  "grep",
]);

const COMMON_SAFE_OPTIONS = new Set(["--no-optional-locks", "--no-pager", "-P"]);

const SUBCOMMAND_OPTION_PATTERNS: Readonly<Record<string, ReadonlyArray<RegExp>>> = {
  status: [
    /^--porcelain(?:=v1|=v2)?$/,
    /^--short$/,
    /^--branch$/,
    /^--show-stash$/,
    /^--ahead-behind$/,
    /^--no-ahead-behind$/,
    /^--untracked-files(?:=no|=normal|=all)?$/,
    /^--ignored(?:=traditional|=no|=matching)?$/,
    /^--renames$/,
    /^--no-renames$/,
    /^--find-renames(?:=.*)?$/,
    /^--long$/,
    /^--column(?:=.*)?$/,
    /^--no-column$/,
    /^--ignore-submodules(?:=.*)?$/,
    /^-[sbz]$/,
    /^-[sbz]{2,3}$/,
  ],
  "rev-parse": [
    /^--show-toplevel$/,
    /^--git-dir$/,
    /^--git-common-dir$/,
    /^--absolute-git-dir$/,
    /^--show-superproject-working-tree$/,
    /^--show-prefix$/,
    /^--show-cdup$/,
    /^--is-inside-work-tree$/,
    /^--is-inside-git-dir$/,
    /^--is-bare-repository$/,
    /^--is-shallow-repository$/,
    /^--verify$/,
    /^--quiet$/,
    /^--short(?:=\d+)?$/,
    /^--abbrev-ref(?:=.*)?$/,
    /^--symbolic(?:-full-name)?$/,
    /^--all$/,
    /^--branches(?:=.*)?$/,
    /^--tags(?:=.*)?$/,
    /^--remotes(?:=.*)?$/,
    /^--default$/,
    /^--path-format=(?:absolute|relative)$/,
    /^--git-path$/,
    /^--show-object-format$/,
    /^--since(?:=.*)?$/,
    /^--until(?:=.*)?$/,
    /^--sq$/,
    /^--revs-only$/,
    /^--no-revs$/,
    /^--flags$/,
    /^--no-flags$/,
    /^--end-of-options$/,
  ],
  log: [
    /^--max-count(?:=.*)?$/,
    /^-n\d*$/,
    /^--oneline$/,
    /^--format(?:=.*)?$/,
    /^--pretty(?:=.*)?$/,
    /^--no-show-signature$/,
    /^--no-color$/,
    /^--color(?:=.*)?$/,
    /^--abbrev-commit$/,
    /^--abbrev(?:=\d+)?$/,
    /^--stat(?:=.*)?$/,
    /^--numstat$/,
    /^--shortstat$/,
    /^--name-only$/,
    /^--name-status$/,
    /^--first-parent$/,
    /^--merges$/,
    /^--no-merges$/,
    /^--all$/,
    /^--branches(?:=.*)?$/,
    /^--tags(?:=.*)?$/,
    /^--remotes(?:=.*)?$/,
    /^--decorate(?:=.*)?$/,
    /^--date(?:=.*)?$/,
    /^--author(?:=.*)?$/,
    /^--committer(?:=.*)?$/,
    /^--grep(?:=.*)?$/,
    /^--since(?:=.*)?$/,
    /^--until(?:=.*)?$/,
    /^--skip(?:=.*)?$/,
    /^--reverse$/,
    /^--follow$/,
    /^--raw$/,
    /^--patch$/,
    /^-p$/,
    /^--no-patch$/,
    /^--diff-filter(?:=.*)?$/,
    /^--full-history$/,
    /^--simplify-merges$/,
    /^--cherry-pick$/,
    /^--left-right$/,
    /^--graph$/,
    /^--relative-date$/,
    /^--no-renames$/,
    /^--find-renames(?:=.*)?$/,
    /^--no-ext-diff$/,
    /^--no-textconv$/,
    /^--ignore-submodules(?:=.*)?$/,
    /^--no-walk(?:=.*)?$/,
    /^--max-parents(?:=.*)?$/,
    /^--min-parents(?:=.*)?$/,
    /^--ancestry-path(?:=.*)?$/,
    /^--boundary$/,
    /^--topo-order$/,
    /^--date-order$/,
    /^--author-date-order$/,
    /^--unified(?:=\d+)?$/,
    /^-U\d*$/,
    /^-\d+$/,
  ],
  show: [
    /^--format(?:=.*)?$/,
    /^--pretty(?:=.*)?$/,
    /^--no-show-signature$/,
    /^--no-color$/,
    /^--color(?:=.*)?$/,
    /^--stat(?:=.*)?$/,
    /^--numstat$/,
    /^--shortstat$/,
    /^--name-only$/,
    /^--name-status$/,
    /^--first-parent$/,
    /^--abbrev-commit$/,
    /^--abbrev(?:=\d+)?$/,
    /^--no-patch$/,
    /^--patch$/,
    /^-p$/,
    /^--raw$/,
    /^--no-ext-diff$/,
    /^--no-textconv$/,
    /^--ignore-submodules(?:=.*)?$/,
    /^--no-renames$/,
    /^--find-renames(?:=.*)?$/,
    /^--diff-filter(?:=.*)?$/,
    /^--unified(?:=\d+)?$/,
    /^-U\d*$/,
    /^--date(?:=.*)?$/,
  ],
  diff: [
    /^--stat(?:=.*)?$/,
    /^--numstat$/,
    /^--shortstat$/,
    /^--name-only$/,
    /^--name-status$/,
    /^--no-ext-diff$/,
    /^--no-textconv$/,
    /^--ignore-submodules(?:=.*)?$/,
    /^--cached$/,
    /^--staged$/,
    /^--check$/,
    /^--exit-code$/,
    /^--quiet$/,
    /^--binary$/,
    /^--full-index$/,
    /^--abbrev(?:=\d+)?$/,
    /^--raw$/,
    /^--patch$/,
    /^-p$/,
    /^--unified(?:=\d+)?$/,
    /^-U\d*$/,
    /^--no-renames$/,
    /^--find-renames(?:=.*)?$/,
    /^--diff-filter(?:=.*)?$/,
    /^--color(?:=.*)?$/,
    /^--no-color$/,
    /^--word-diff(?:=.*)?$/,
    /^--submodule(?:=.*)?$/,
    /^--no-color$/,
    /^--relative(?:=.*)?$/,
  ],
  branch: [
    /^--show-current$/,
    /^--list$/,
    /^-a$/,
    /^--all$/,
    /^-r$/,
    /^--remotes$/,
    /^-v$/,
    /^-vv$/,
    /^--verbose$/,
    /^--contains$/,
    /^--no-contains$/,
    /^--merged$/,
    /^--no-merged$/,
    /^--format(?:=.*)?$/,
    /^--sort(?:=.*)?$/,
    /^--no-color$/,
    /^--color(?:=.*)?$/,
    /^--abbrev(?:=\d+)?$/,
    /^--points-at$/,
    /^--ignore-case$/,
    /^--column(?:=.*)?$/,
    /^--no-column$/,
  ],
  "for-each-ref": [
    /^--format(?:=.*)?$/,
    /^--sort(?:=.*)?$/,
    /^--count(?:=.*)?$/,
    /^--shell$/,
    /^--perl$/,
    /^--python$/,
    /^--tcl$/,
    /^--merged(?:=.*)?$/,
    /^--no-merged(?:=.*)?$/,
    /^--contains(?:=.*)?$/,
    /^--no-contains(?:=.*)?$/,
    /^--points-at(?:=.*)?$/,
    /^--ignore-case$/,
  ],
  "ls-files": [
    /^--cached$/,
    /^--others$/,
    /^--ignored$/,
    /^--exclude-standard$/,
    /^--modified$/,
    /^--deleted$/,
    /^--unmerged$/,
    /^--stage$/,
    /^--full-name$/,
    /^--name-only$/,
    /^--error-unmatch$/,
    /^--directory$/,
    /^--no-empty-directory$/,
    /^--deduplicate$/,
    /^--eol$/,
    /^--resolve-undo$/,
    /^--format(?:=.*)?$/,
    /^-[zctv]$/,
  ],
  "ls-tree": [
    /^-r$/,
    /^--name-only$/,
    /^--name-status$/,
    /^--full-name$/,
    /^--full-tree$/,
    /^-l$/,
    /^--long$/,
    /^-d$/,
    /^-z$/,
    /^--abbrev(?:=\d+)?$/,
    /^--object-only$/,
    /^--format(?:=.*)?$/,
  ],
  "cat-file": [
    /^-t$/,
    /^-s$/,
    /^-e$/,
    /^-p$/,
    /^--batch$/,
    /^--batch-check(?:=.*)?$/,
    /^--batch-all-objects$/,
    /^--buffer$/,
    /^--follow-symlinks$/,
    /^--path=.*$/,
  ],
  "merge-base": [/^--all$/, /^--octopus$/, /^--independent$/, /^--is-ancestor$/, /^--fork-point$/],
  "rev-list": [
    /^--count$/,
    /^--left-right$/,
    /^--cherry-pick$/,
    /^--max-count(?:=.*)?$/,
    /^-n\d*$/,
    /^--skip(?:=.*)?$/,
    /^--first-parent$/,
    /^--merges$/,
    /^--no-merges$/,
    /^--all$/,
    /^--branches(?:=.*)?$/,
    /^--tags(?:=.*)?$/,
    /^--remotes(?:=.*)?$/,
    /^--objects$/,
    /^--in-commit-order$/,
    /^--no-walk(?:=.*)?$/,
    /^--max-parents(?:=.*)?$/,
    /^--min-parents(?:=.*)?$/,
    /^--ancestry-path(?:=.*)?$/,
    /^--boundary$/,
    /^--reverse$/,
    /^--topo-order$/,
    /^--date-order$/,
    /^--author-date-order$/,
    /^--since(?:=.*)?$/,
    /^--until(?:=.*)?$/,
    /^--grep(?:=.*)?$/,
    /^--format(?:=.*)?$/,
    /^--pretty(?:=.*)?$/,
    /^--no-show-signature$/,
    /^--full-history$/,
    /^--simplify-merges$/,
    /^--left-right$/,
    /^--cherry-mark$/,
    /^--cherry$/,
  ],
  "show-ref": [
    /^--heads$/,
    /^--tags$/,
    /^--head$/,
    /^--verify$/,
    /^--hash(?:=\d+)?$/,
    /^--abbrev(?:=\d+)?$/,
    /^--dereference$/,
    /^-d$/,
    /^-s$/,
    /^--quiet$/,
    /^--branches(?:=.*)?$/,
    /^--tags(?:=.*)?$/,
  ],
  blame: [
    /^--line-porcelain$/,
    /^--porcelain$/,
    /^-s$/,
    /^-l$/,
    /^-e$/,
    /^--root$/,
    /^--show-stats$/,
    /^--date(?:=.*)?$/,
    /^--abbrev(?:=\d+)?$/,
    /^-L\d+(?:,\d+|\+\d+)?$/,
    /^--encoding=.*$/,
  ],
  describe: [
    /^--tags$/,
    /^--always$/,
    /^--long$/,
    /^--abbrev(?:=\d+)?$/,
    /^--match=.*$/,
    /^--exclude=.*$/,
    /^--all$/,
    /^--first-parent$/,
    /^--exact-match$/,
    /^--candidates=\d+$/,
  ],
  "symbolic-ref": [
    /^--quiet$/,
    /^-q$/,
    /^--short$/,
    /^--no-recurse$/,
    /^--recurse$/,
    /^--no-color$/,
    /^--color(?:=.*)?$/,
  ],
  "diff-tree": [
    /^-r$/,
    /^-z$/,
    /^-m$/,
    /^--no-commit-id$/,
    /^--root$/,
    /^--stat(?:=.*)?$/,
    /^--numstat$/,
    /^--name-only$/,
    /^--name-status$/,
    /^--raw$/,
    /^--patch$/,
    /^-p$/,
    /^--abbrev(?:=\d+)?$/,
    /^--no-ext-diff$/,
    /^--no-textconv$/,
    /^--ignore-submodules(?:=.*)?$/,
    /^--no-renames$/,
    /^--find-renames(?:=.*)?$/,
    /^--diff-filter(?:=.*)?$/,
  ],
  "diff-index": [
    /^-M(?:=\d+%?)?$/,
    /^-C(?:=\d+%?)?$/,
    /^--numstat$/,
    /^--stat(?:=.*)?$/,
    /^--name-only$/,
    /^--name-status$/,
    /^-z$/,
    /^--cached$/,
    /^--raw$/,
    /^--patch$/,
    /^-p$/,
    /^--abbrev(?:=\d+)?$/,
    /^--no-ext-diff$/,
    /^--no-textconv$/,
    /^--ignore-submodules(?:=.*)?$/,
    /^--no-renames$/,
    /^--find-renames(?:=.*)?$/,
    /^--diff-filter(?:=.*)?$/,
  ],
  "diff-files": [
    /^--numstat$/,
    /^--stat(?:=.*)?$/,
    /^--name-only$/,
    /^--name-status$/,
    /^-z$/,
    /^--raw$/,
    /^--patch$/,
    /^-p$/,
    /^--abbrev(?:=\d+)?$/,
    /^--no-ext-diff$/,
    /^--no-textconv$/,
    /^--ignore-submodules(?:=.*)?$/,
  ],
  grep: [
    /^--cached$/,
    /^--untracked$/,
    /^--no-index$/,
    /^--exclude-standard$/,
    /^--no-exclude-standard$/,
    /^--ignored$/,
    /^--threads(?:=.*)?$/,
    /^--break$/,
    /^--heading$/,
    /^--full-name$/,
    /^--line-number$/,
    /^-n$/,
    /^--column$/,
    /^--color(?:=.*)?$/,
    /^--no-color$/,
    /^--function-context$/,
    /^-W$/,
    /^--files-with-matches$/,
    /^-l$/,
    /^--files-without-match$/,
    /^-L$/,
    /^--count$/,
    /^-c$/,
    /^--word-regexp$/,
    /^-w$/,
    /^--invert-match$/,
    /^-v$/,
    /^--ignore-case$/,
    /^-i$/,
    /^--fixed-strings$/,
    /^-F$/,
    /^--extended-regexp$/,
    /^-E$/,
    /^--perl-regexp$/,
    /^-P$/,
    /^--max-count(?:=.*)?$/,
    /^-m\d*$/,
    /^-[nclwivFEP]+$/,
  ],
};

const SIGNATURE_PLACEHOLDER_PATTERN = /%G[?SGKFPT]/i;

const formatValue = (args: ReadonlyArray<string>, index: number): string | undefined => {
  const arg = args[index];
  if (arg === undefined) return undefined;
  if (arg.startsWith("--format=")) return arg.slice("--format=".length);
  if (arg.startsWith("--pretty=")) return arg.slice("--pretty=".length);
  if (arg === "--format" || arg === "--pretty") return args[index + 1];
  return undefined;
};

const BRANCH_LISTING_SELECTORS = new Set([
  "--list",
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--points-at",
]);

const GIT_OPTIONS_CONSUMING_VALUE = new Set(["--sort"]);

const validateGitArgs = (args: ReadonlyArray<string>): string | undefined => {
  const subcommand = args[0];
  if (subcommand === undefined || !REHEARSAL_GIT_SUBCOMMANDS.has(subcommand)) {
    return REHEARSAL_GIT_DENIED;
  }
  const patterns = SUBCOMMAND_OPTION_PATTERNS[subcommand] ?? [];
  const positionals: string[] = [];
  let afterSeparator = false;
  let branchListing = false;
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--") {
      if (subcommand === "branch" || subcommand === "symbolic-ref") {
        return REHEARSAL_GIT_DENIED;
      }
      afterSeparator = true;
      continue;
    }
    if (afterSeparator) {
      positionals.push(arg);
      continue;
    }
    const formatted = formatValue(args, index);
    if (formatted !== undefined && SIGNATURE_PLACEHOLDER_PATTERN.test(formatted)) {
      return REHEARSAL_GIT_DENIED;
    }
    if (formatted !== undefined && (arg === "--format" || arg === "--pretty")) {
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      if (COMMON_SAFE_OPTIONS.has(arg)) continue;
      if (
        arg === "-c" ||
        arg === "--ext-diff" ||
        arg === "--textconv" ||
        arg === "--show-signature" ||
        arg === "--filters" ||
        arg === "-O" ||
        arg === "--open-files-in-pager" ||
        arg.startsWith("--open-files-in-pager=") ||
        arg.startsWith("--exec-path") ||
        arg.startsWith("--git-dir") ||
        arg.startsWith("--work-tree") ||
        arg.startsWith("--config-env") ||
        arg.startsWith("--namespace") ||
        arg.startsWith("--super-prefix") ||
        arg.startsWith("--output") ||
        arg.startsWith("--no-index")
      ) {
        return REHEARSAL_GIT_DENIED;
      }
      if (!patterns.some((pattern) => pattern.test(arg))) {
        return REHEARSAL_GIT_DENIED;
      }
      if (subcommand === "branch" && BRANCH_LISTING_SELECTORS.has(arg)) {
        branchListing = true;
      }
      if (GIT_OPTIONS_CONSUMING_VALUE.has(arg)) {
        index += 1;
      }
      continue;
    }
    positionals.push(arg);
  }
  if (subcommand === "branch" && positionals.length > 0 && !branchListing) {
    return REHEARSAL_GIT_DENIED;
  }
  if (subcommand === "symbolic-ref" && positionals.length > 1) {
    return REHEARSAL_GIT_DENIED;
  }
  return undefined;
};

export const isAllowedRehearsalProcess = (command: string, args: ReadonlyArray<string>) =>
  command === "git" && validateGitArgs(args) === undefined;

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

const validateRehearsalGitConfigPath = (
  label: "origin" | "include",
  candidate: string,
  home: string,
): { readonly canonical?: string; readonly error?: string } => {
  const canonical = canonicalExistingPath(candidate);
  if (canonical === undefined) {
    return {
      error: `Rehearsal mode refused git config ${label} that cannot be resolved: ${candidate}`,
    };
  }
  if (!isPathWithin(canonical, home)) {
    return {
      error: `Rehearsal mode refused git config ${label} outside the rehearsal home: ${candidate}`,
    };
  }
  if (isChildWritablePath(canonical, home)) {
    return {
      error: `Rehearsal mode refused git config ${label} writable by the sandboxed child: ${candidate}`,
    };
  }
  return { canonical };
};

const resolveRehearsalGitIncludeCandidate = (
  value: string,
  originDirectory: string,
): string | undefined => {
  if (value.length === 0) return undefined;
  if (value === "~") return undefined;
  if (value.startsWith("~/")) {
    const home = process.env.HOME;
    if (home === undefined || home.length === 0) return undefined;
    return NodePath.join(home, value.slice(2));
  }
  if (value.startsWith("~")) return undefined;
  return NodePath.isAbsolute(value) ? value : NodePath.resolve(originDirectory, value);
};

const isRehearsalGitIncludeKey = (key: string): boolean => {
  const lower = key.toLowerCase();
  return lower === "include.path" || (lower.startsWith("includeif.") && lower.endsWith(".path"));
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
    const originCandidate = NodePath.isAbsolute(rawOriginPath)
      ? rawOriginPath
      : NodePath.resolve(repo.cwd, rawOriginPath);
    const originValidation = validateRehearsalGitConfigPath("origin", originCandidate, repo.home);
    if (originValidation.error !== undefined) return originValidation.error;
    if (includesKey) {
      const includeCandidate = resolveRehearsalGitIncludeCandidate(
        value,
        NodePath.dirname(originCandidate),
      );
      if (includeCandidate === undefined) {
        return `Rehearsal mode refused git config include that cannot be resolved: ${value}`;
      }
      const includeValidation = validateRehearsalGitConfigPath(
        "include",
        includeCandidate,
        repo.home,
      );
      if (includeValidation.error !== undefined) return includeValidation.error;
      try {
        if (!NodeFS.statSync(includeValidation.canonical!).isFile()) {
          return `Rehearsal mode refused git config include that cannot be resolved: ${includeCandidate}`;
        }
      } catch {
        return `Rehearsal mode refused git config include that cannot be resolved: ${includeCandidate}`;
      }
    }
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

const injectSafeSubcommandOptions = (args: ReadonlyArray<string>): ReadonlyArray<string> => {
  const subcommand = args[0] ?? "";
  const extra: string[] = [];
  if (
    subcommand === "diff" ||
    subcommand === "log" ||
    subcommand === "show" ||
    subcommand === "diff-tree" ||
    subcommand === "diff-index" ||
    subcommand === "diff-files"
  ) {
    extra.push("--no-ext-diff", "--no-textconv", "--ignore-submodules=all");
  }
  if (subcommand === "blame") {
    extra.push("--no-textconv");
  }
  if (subcommand === "status") {
    extra.push("--ignore-submodules=all");
  }
  if (subcommand === "log" || subcommand === "show" || subcommand === "rev-list") {
    extra.push("--no-show-signature");
  }
  if (extra.length === 0) return args;
  const separatorIndex = args.indexOf("--");
  if (separatorIndex === -1) return [...args, ...extra];
  return [...args.slice(0, separatorIndex), ...extra, ...args.slice(separatorIndex)];
};

export const buildRehearsalGitInvocation = (
  input: RehearsalGitInvocationInput,
): RehearsalGitInvocation | undefined => {
  if (validateGitArgs(input.args) !== undefined) return undefined;
  const configs = [...HARDENED_CONFIG, ...filterConfig(input.filterDrivers ?? [])];
  const configArgs = configs.flatMap((config) => ["-c", config]);
  return {
    args: ["--no-optional-locks", ...configArgs, ...injectSafeSubcommandOptions(input.args)],
    env: cleanGitEnv(input.env, input.homeDir),
  };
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
        args: [...input.args],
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
  readonly args: ReadonlyArray<string>;
  readonly repo: RehearsalGitRepositoryInfo;
}): { readonly env: NodeJS.ProcessEnv; readonly cleanup: () => void; readonly error?: string } => {
  if (!INDEX_WRITING_SUBCOMMANDS.has(input.args[0] ?? "")) {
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

export const runRehearsalGitRead = async (
  input: RehearsalGitReadInput,
): Promise<RehearsalGitReadResult> => {
  if (validateGitArgs(input.args) !== undefined) {
    return { exitCode: 1, stdout: "", stderr: REHEARSAL_GIT_DENIED };
  }
  if (typeof process.send === "function" && process.env.R4CODE_REHEARSAL_SANDBOX_CHILD === "1") {
    return await runRehearsalGitReadViaSupervisor(input);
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
  const invocation = buildRehearsalGitInvocation({
    args: input.args,
    env: process.env,
    filterDrivers: filter.drivers ?? [],
    homeDir: repo.home,
  });
  if (invocation === undefined) {
    return { exitCode: 1, stdout: "", stderr: REHEARSAL_GIT_DENIED };
  }
  const indexOverride = prepareRehearsalGitIndexOverride({
    gitExecutable,
    cwd: repo.cwd,
    homeDir: repo.home,
    args: input.args,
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
