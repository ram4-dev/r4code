// @effect-diagnostics nodeBuiltinImport:off
export const REHEARSAL_GIT_DENIED = "Rehearsal mode refused this git command.";

const REHEARSAL_GIT_SUBCOMMANDS = [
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
] as const;

export type RehearsalGitSubcommand = (typeof REHEARSAL_GIT_SUBCOMMANDS)[number];

export interface RehearsalGitOption {
  readonly name: string;
  readonly value?: string;
}

export interface RehearsalGitOperation {
  readonly command: RehearsalGitSubcommand;
  readonly options: ReadonlyArray<RehearsalGitOption>;
  readonly revs?: ReadonlyArray<string>;
  readonly paths?: ReadonlyArray<string>;
  readonly patterns?: ReadonlyArray<string>;
  readonly pattern?: string;
}

const FIXED_FORMATS = new Set([
  "",
  "%B",
  "%H",
  "%H %P",
  "%H %T %ct %P%n%B",
  "%H %gD %gs",
  "%H %gd %gs",
  "%H %s",
  "%H%x00%s%x00%cI",
  "%P",
  "%P %ct",
  "%ct",
  "%ct %P",
  "%s",
  "format:%H",
  "format:%s",
  "oneline",
  "short",
  "medium",
  "full",
  "fuller",
  "raw",
  "reference",
  "email",
  "mboxrd",
  "%(objectmode)",
  "%(objectname)",
  "%(refname)",
  "%(refname) %(objectname)",
  "%(refname)%00%(objectname)",
  "%(refname)%00%(objectname)%00%(symref)%00%(upstream)%00%(upstream:track,nobracket)",
  "%(refname)%00%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)",
  "%(refname)%00%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(objectname)",
  "%(refname)%00%(worktreepath)%00",
  "%(refname)%09%(committerdate:unix)%09%(symref)%09%(upstream)",
  "%(refname)\t%(upstream:remotename)\t%(upstream:remoteref)",
  "%(refname:lstrip=2)",
  "%(refname:lstrip=2)\t%(upstream)",
  "%(refname:short)",
  "%(refname:strip=2)",
  "%(upstream)",
  "%(upstream:remotename)",
  "%(upstream:short)",
]);

const stringValue = (value: string) =>
  value.length > 0 && !value.includes("\0") && !value.includes("\r") && !value.includes("\n");

const digits = (value: string) => /^\d+$/.test(value);
const enumValue =
  (...allowed: ReadonlyArray<string>) =>
  (value: string) =>
    allowed.includes(value);

const SIMPLE_FLAG_VALUE = (value: string) => /^[A-Za-z0-9._:/@+-]+$/.test(value);
const SAFE_VALUE = (value: string) => /^[^\0\r\n]+$/.test(value);
const SORT_VALUE = (value: string) =>
  /^-?[A-Za-z][A-Za-z0-9:_-]*(?:,-?[A-Za-z][A-Za-z0-9:_-]*)*$/.test(value);

type OptionSpec =
  | {
      readonly kind: "flag";
      readonly name: string;
      readonly tokens: ReadonlyArray<string>;
      readonly emit: string;
    }
  | {
      readonly kind: "value";
      readonly name: string;
      readonly tokens: ReadonlyArray<string>;
      readonly emit: string;
      readonly validate: (value: string) => boolean;
      readonly separate?: "required" | "optional";
      readonly attached?: boolean;
      readonly emitAttached?: boolean;
      readonly emitSeparate?: boolean;
    }
  | {
      readonly kind: "optional";
      readonly name: string;
      readonly tokens: ReadonlyArray<string>;
      readonly emit: string;
      readonly validate: (value: string) => boolean;
      readonly separate?: boolean;
      readonly attached?: boolean;
      readonly emitAttached?: boolean;
      readonly emitSeparate?: boolean;
    }
  | {
      readonly kind: "format";
      readonly name: "format" | "pretty";
      readonly tokens: ReadonlyArray<string>;
      readonly emit: string;
    };

const flagName = (token: string) => token.replace(/^-+/, "");

const flag = (token: string, name = flagName(token)): OptionSpec => ({
  kind: "flag",
  name,
  tokens: [token],
  emit: token,
});

const flags = (...tokens: ReadonlyArray<string>): ReadonlyArray<OptionSpec> =>
  tokens.map((token) => flag(token));

const value = (
  name: string,
  token: string | ReadonlyArray<string>,
  emit: string,
  validate: (value: string) => boolean,
  options: {
    readonly separate?: "required" | "optional";
    readonly attached?: boolean;
    readonly emitAttached?: boolean;
    readonly emitSeparate?: boolean;
  } = {},
): OptionSpec => ({
  kind: "value",
  name,
  tokens: typeof token === "string" ? [token] : token,
  emit,
  validate,
  ...options,
});

const optional = (
  name: string,
  token: string | ReadonlyArray<string>,
  emit: string,
  validate: (value: string) => boolean,
  options: {
    readonly separate?: boolean;
    readonly attached?: boolean;
    readonly emitAttached?: boolean;
    readonly emitSeparate?: boolean;
  } = {},
): OptionSpec => ({
  kind: "optional",
  name,
  tokens: typeof token === "string" ? [token] : token,
  emit,
  validate,
  ...options,
});

const formatSpec = (name: "format" | "pretty"): OptionSpec => ({
  kind: "format",
  name,
  tokens: [`--${name}`],
  emit: `--${name}`,
});

const STATUS_SPECS: ReadonlyArray<OptionSpec> = [
  ...flags(
    "--short",
    "-s",
    "--branch",
    "-b",
    "--show-stash",
    "--ahead-behind",
    "--no-ahead-behind",
    "--long",
    "--no-column",
    "--renames",
    "--no-renames",
    "-z",
    "--no-color",
  ),
  optional("porcelain", "--porcelain", "--porcelain", enumValue("v1", "v2")),
  optional(
    "untracked-files",
    "--untracked-files",
    "--untracked-files",
    enumValue("no", "normal", "all"),
  ),
  optional("ignored", "--ignored", "--ignored", enumValue("traditional", "no", "matching")),
  optional("find-renames", "--find-renames", "--find-renames", (v) => /^\d+%?$/.test(v)),
  optional("column", "--column", "--column", enumValue("always", "never", "auto", "plain")),
  optional(
    "ignore-submodules",
    "--ignore-submodules",
    "--ignore-submodules",
    enumValue("none", "untracked", "dirty", "all"),
  ),
  optional("color", "--color", "--color", enumValue("always", "never", "auto")),
];

const REV_PARSE_SPECS: ReadonlyArray<OptionSpec> = [
  ...flags(
    "--show-toplevel",
    "--git-dir",
    "--git-common-dir",
    "--absolute-git-dir",
    "--show-superproject-working-tree",
    "--show-prefix",
    "--show-cdup",
    "--is-inside-work-tree",
    "--is-inside-git-dir",
    "--is-bare-repository",
    "--is-shallow-repository",
    "--verify",
    "--quiet",
    "--symbolic",
    "--symbolic-full-name",
    "--all",
    "--default",
    "--show-object-format",
    "--sq",
    "--revs-only",
    "--no-revs",
    "--flags",
    "--no-flags",
  ),
  optional("short", "--short", "--short", digits),
  optional("abbrev-ref", "--abbrev-ref", "--abbrev-ref", enumValue("strict", "loose")),
  optional("branches", "--branches", "--branches", SAFE_VALUE),
  optional("tags", "--tags", "--tags", SAFE_VALUE),
  optional("remotes", "--remotes", "--remotes", SAFE_VALUE),
  optional("since", "--since", "--since", SAFE_VALUE),
  optional("until", "--until", "--until", SAFE_VALUE),
  value("git-path", "--git-path", "--git-path", stringValue, {
    separate: "required",
    emitSeparate: true,
  }),
  value("path-format", "--path-format", "--path-format", enumValue("absolute", "relative")),
];

const DIFF_FILTER = (value: string) => /^[A-Za-z*]+$/.test(value);
const RENAMES = (value: string) => /^\d+%?$/.test(value);
const STAT_WIDTH = (value: string) => /^[\d,]+$/.test(value);
const SM_SUBMODULE = enumValue("none", "untracked", "dirty", "all");
const DATE_VALUE = (value: string) => /^[A-Za-z0-9_-]+$/.test(value);
const COLOR_VALUE = enumValue("always", "never", "auto");
const DECORATE_VALUE = enumValue("short", "full", "auto", "no");
const WORD_DIFF = enumValue("color", "plain", "porcelain", "none");
const SUBMODULE_VALUE = enumValue("log", "short", "diff");
const NO_WALK_VALUE = enumValue("sorted", "unsorted", "no");

const LOG_SPECS: ReadonlyArray<OptionSpec> = [
  formatSpec("format"),
  formatSpec("pretty"),
  ...flags(
    "--oneline",
    "--no-show-signature",
    "--no-color",
    "--abbrev-commit",
    "--numstat",
    "--shortstat",
    "--name-only",
    "--name-status",
    "--first-parent",
    "--merges",
    "--no-merges",
    "--all",
    "--reverse",
    "--follow",
    "--raw",
    "--patch",
    "-p",
    "--no-patch",
    "--full-history",
    "--simplify-merges",
    "--cherry-pick",
    "--left-right",
    "--graph",
    "--relative-date",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
    "--boundary",
    "--topo-order",
    "--date-order",
    "--author-date-order",
    "--no-notes",
    "--walk-reflogs",
    "--parents",
    "--not",
  ),
  value("max-count", ["--max-count", "-n"], "--max-count", digits, {
    separate: "required",
    attached: true,
  }),
  optional("abbrev", "--abbrev", "--abbrev", digits),
  optional("stat", "--stat", "--stat", STAT_WIDTH),
  optional("branches", "--branches", "--branches", SAFE_VALUE),
  optional("tags", "--tags", "--tags", SAFE_VALUE),
  optional("remotes", "--remotes", "--remotes", SAFE_VALUE),
  optional("decorate", "--decorate", "--decorate", DECORATE_VALUE),
  optional("date", "--date", "--date", DATE_VALUE),
  optional("author", "--author", "--author", SAFE_VALUE),
  optional("committer", "--committer", "--committer", SAFE_VALUE),
  optional("grep", "--grep", "--grep", SAFE_VALUE),
  optional("since", "--since", "--since", SAFE_VALUE),
  optional("until", "--until", "--until", SAFE_VALUE),
  optional("skip", "--skip", "--skip", digits),
  optional("color", "--color", "--color", COLOR_VALUE),
  optional("diff-filter", "--diff-filter", "--diff-filter", DIFF_FILTER),
  optional("ignore-submodules", "--ignore-submodules", "--ignore-submodules", SM_SUBMODULE),
  optional("find-renames", "--find-renames", "--find-renames", RENAMES),
  optional("no-walk", "--no-walk", "--no-walk", NO_WALK_VALUE),
  optional("max-parents", "--max-parents", "--max-parents", digits),
  optional("min-parents", "--min-parents", "--min-parents", digits),
  optional("ancestry-path", "--ancestry-path", "--ancestry-path", SAFE_VALUE),
  optional("unified", ["--unified", "-U"], "--unified", digits, { attached: true }),
  optional("max-age", "--max-age", "--max-age", digits),
];

const SHOW_SPECS: ReadonlyArray<OptionSpec> = [
  formatSpec("format"),
  formatSpec("pretty"),
  ...flags(
    "--no-show-signature",
    "--no-color",
    "--numstat",
    "--shortstat",
    "--name-only",
    "--name-status",
    "--first-parent",
    "--abbrev-commit",
    "--no-patch",
    "-s",
    "--patch",
    "-p",
    "--raw",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--no-notes",
  ),
  optional("abbrev", "--abbrev", "--abbrev", digits),
  optional("stat", "--stat", "--stat", STAT_WIDTH),
  optional("ignore-submodules", "--ignore-submodules", "--ignore-submodules", SM_SUBMODULE),
  optional("find-renames", "--find-renames", "--find-renames", RENAMES),
  optional("diff-filter", "--diff-filter", "--diff-filter", DIFF_FILTER),
  optional("unified", ["--unified", "-U"], "--unified", digits, { attached: true }),
  optional("date", "--date", "--date", DATE_VALUE),
  optional("color", "--color", "--color", COLOR_VALUE),
  value("max-count", ["--max-count", "-n"], "--max-count", digits, {
    separate: "required",
    attached: true,
  }),
];

const DIFF_SPECS: ReadonlyArray<OptionSpec> = [
  ...flags(
    "--numstat",
    "--shortstat",
    "--name-only",
    "--name-status",
    "--no-ext-diff",
    "--no-textconv",
    "--cached",
    "--staged",
    "--check",
    "--exit-code",
    "--quiet",
    "--binary",
    "--full-index",
    "--raw",
    "--patch",
    "-p",
    "--no-renames",
    "--no-color",
    "-z",
  ),
  optional("stat", "--stat", "--stat", STAT_WIDTH),
  optional("ignore-submodules", "--ignore-submodules", "--ignore-submodules", SM_SUBMODULE),
  optional("abbrev", "--abbrev", "--abbrev", digits),
  optional("unified", ["--unified", "-U"], "--unified", digits, { attached: true }),
  optional("find-renames", "--find-renames", "--find-renames", RENAMES),
  optional("diff-filter", "--diff-filter", "--diff-filter", DIFF_FILTER),
  optional("color", "--color", "--color", COLOR_VALUE),
  optional("word-diff", "--word-diff", "--word-diff", WORD_DIFF),
  optional("submodule", "--submodule", "--submodule", SUBMODULE_VALUE),
  optional("relative", "--relative", "--relative", SAFE_VALUE),
];

const BRANCH_SELECTOR = (value: string) => stringValue(value) && !value.startsWith("-");
const BRANCH_SPECS: ReadonlyArray<OptionSpec> = [
  ...flags(
    "--show-current",
    "--list",
    "-a",
    "--all",
    "-r",
    "--remotes",
    "-v",
    "-vv",
    "--verbose",
    "--ignore-case",
    "--no-column",
    "--no-color",
  ),
  optional("contains", "--contains", "--contains", BRANCH_SELECTOR, { separate: true }),
  optional("no-contains", "--no-contains", "--no-contains", BRANCH_SELECTOR, { separate: true }),
  optional("merged", "--merged", "--merged", BRANCH_SELECTOR, { separate: true }),
  optional("no-merged", "--no-merged", "--no-merged", BRANCH_SELECTOR, { separate: true }),
  optional("points-at", "--points-at", "--points-at", BRANCH_SELECTOR, { separate: true }),
  formatSpec("format"),
  value("sort", "--sort", "--sort", (v) => SORT_VALUE(v), { separate: "required" }),
  optional("color", "--color", "--color", COLOR_VALUE),
  optional("abbrev", "--abbrev", "--abbrev", digits),
  optional("column", "--column", "--column", enumValue("always", "never", "auto", "plain")),
];

const FOR_EACH_REF_SPECS: ReadonlyArray<OptionSpec> = [
  formatSpec("format"),
  value("sort", "--sort", "--sort", (v) => SORT_VALUE(v), { separate: "required" }),
  optional("count", "--count", "--count", digits),
  ...flags("--shell", "--perl", "--python", "--tcl", "--ignore-case"),
  optional("merged", "--merged", "--merged", BRANCH_SELECTOR, { separate: true }),
  optional("no-merged", "--no-merged", "--no-merged", BRANCH_SELECTOR, { separate: true }),
  optional("contains", "--contains", "--contains", BRANCH_SELECTOR, { separate: true }),
  optional("no-contains", "--no-contains", "--no-contains", BRANCH_SELECTOR, { separate: true }),
  optional("points-at", "--points-at", "--points-at", BRANCH_SELECTOR, { separate: true }),
];

const LS_FILES_SPECS: ReadonlyArray<OptionSpec> = [
  formatSpec("format"),
  ...flags(
    "--cached",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--modified",
    "--deleted",
    "--unmerged",
    "--stage",
    "--full-name",
    "--name-only",
    "--error-unmatch",
    "--directory",
    "--no-empty-directory",
    "--deduplicate",
    "--eol",
    "--resolve-undo",
    "--sparse",
    "-z",
    "-c",
    "-t",
    "-v",
    "-s",
  ),
  value("with-tree", "--with-tree", "--with-tree", stringValue),
];

const LS_TREE_SPECS: ReadonlyArray<OptionSpec> = [
  formatSpec("format"),
  ...flags(
    "-r",
    "--name-only",
    "--name-status",
    "--full-name",
    "--full-tree",
    "-l",
    "--long",
    "-d",
    "-z",
    "--object-only",
  ),
  optional("abbrev", "--abbrev", "--abbrev", digits),
];

const CAT_FILE_SPECS: ReadonlyArray<OptionSpec> = [
  ...flags(
    "-t",
    "-s",
    "-e",
    "-p",
    "--batch",
    "--batch-all-objects",
    "--buffer",
    "--follow-symlinks",
  ),
  optional("batch-check", "--batch-check", "--batch-check", SAFE_VALUE),
  value("path", "--path", "--path", stringValue),
];

const MERGE_BASE_SPECS: ReadonlyArray<OptionSpec> = [
  ...flags("--all", "--octopus", "--independent", "--is-ancestor", "--fork-point"),
];

const REV_LIST_SPECS: ReadonlyArray<OptionSpec> = [
  formatSpec("format"),
  formatSpec("pretty"),
  ...flags(
    "--count",
    "--left-right",
    "--cherry-pick",
    "--first-parent",
    "--merges",
    "--no-merges",
    "--all",
    "--objects",
    "--in-commit-order",
    "--boundary",
    "--reverse",
    "--topo-order",
    "--date-order",
    "--author-date-order",
    "--no-show-signature",
    "--full-history",
    "--simplify-merges",
    "--cherry-mark",
    "--cherry",
    "--parents",
    "--not",
  ),
  value("max-count", ["--max-count", "-n"], "--max-count", digits, {
    separate: "required",
    attached: true,
  }),
  optional("skip", "--skip", "--skip", digits),
  optional("branches", "--branches", "--branches", SAFE_VALUE),
  optional("tags", "--tags", "--tags", SAFE_VALUE),
  optional("remotes", "--remotes", "--remotes", SAFE_VALUE),
  optional("no-walk", "--no-walk", "--no-walk", NO_WALK_VALUE),
  optional("max-parents", "--max-parents", "--max-parents", digits),
  optional("min-parents", "--min-parents", "--min-parents", digits),
  optional("ancestry-path", "--ancestry-path", "--ancestry-path", SAFE_VALUE),
  optional("since", "--since", "--since", SAFE_VALUE),
  optional("until", "--until", "--until", SAFE_VALUE),
  optional("grep", "--grep", "--grep", SAFE_VALUE),
];

const SHOW_REF_SPECS: ReadonlyArray<OptionSpec> = [
  ...flags("--heads", "--tags", "--head", "--verify", "--dereference", "-d", "-s", "--quiet"),
  optional("hash", "--hash", "--hash", digits),
  optional("abbrev", "--abbrev", "--abbrev", digits),
  optional("branches", "--branches", "--branches", SAFE_VALUE),
  optional("tags-pattern", "--tags", "--tags", SAFE_VALUE),
];

const BLAME_SPECS: ReadonlyArray<OptionSpec> = [
  ...flags("--line-porcelain", "--porcelain", "-s", "-l", "-e", "--root", "--show-stats"),
  optional("date", "--date", "--date", DATE_VALUE),
  optional("abbrev", "--abbrev", "--abbrev", digits),
  value("line-range", "-L", "-L", (v) => /^\d+(?:,\d+|\+\d+)?$/.test(v), {
    attached: true,
    emitAttached: true,
  }),
  value("encoding", "--encoding", "--encoding", (v) => SIMPLE_FLAG_VALUE(v)),
];

const DESCRIBE_SPECS: ReadonlyArray<OptionSpec> = [
  ...flags("--tags", "--always", "--long", "--all", "--first-parent", "--exact-match"),
  optional("abbrev", "--abbrev", "--abbrev", digits),
  value("match", "--match", "--match", SAFE_VALUE),
  value("exclude", "--exclude", "--exclude", SAFE_VALUE),
  value("candidates", "--candidates", "--candidates", digits),
];

const SYMBOLIC_REF_SPECS: ReadonlyArray<OptionSpec> = [
  ...flags("--quiet", "-q", "--short", "--no-recurse", "--recurse", "--no-color"),
  optional("color", "--color", "--color", COLOR_VALUE),
];

const DIFF_TREE_SPECS: ReadonlyArray<OptionSpec> = [
  ...flags(
    "-r",
    "-z",
    "-m",
    "--no-commit-id",
    "--root",
    "--numstat",
    "--name-only",
    "--name-status",
    "--raw",
    "--patch",
    "-p",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
  ),
  optional("stat", "--stat", "--stat", STAT_WIDTH),
  optional("abbrev", "--abbrev", "--abbrev", digits),
  optional("ignore-submodules", "--ignore-submodules", "--ignore-submodules", SM_SUBMODULE),
  optional("find-renames", "--find-renames", "--find-renames", RENAMES),
  optional("diff-filter", "--diff-filter", "--diff-filter", DIFF_FILTER),
  optional("find-renames-short", "-M", "-M", RENAMES, { attached: true, emitAttached: true }),
];

const DIFF_INDEX_SPECS: ReadonlyArray<OptionSpec> = [
  ...flags(
    "--numstat",
    "--name-only",
    "--name-status",
    "-z",
    "--cached",
    "--raw",
    "--patch",
    "-p",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
  ),
  optional("stat", "--stat", "--stat", STAT_WIDTH),
  optional("abbrev", "--abbrev", "--abbrev", digits),
  optional("ignore-submodules", "--ignore-submodules", "--ignore-submodules", SM_SUBMODULE),
  optional("find-renames", "--find-renames", "--find-renames", RENAMES),
  optional("diff-filter", "--diff-filter", "--diff-filter", DIFF_FILTER),
  optional("find-renames-short", "-M", "-M", RENAMES, { attached: true, emitAttached: true }),
  optional("copy-short", "-C", "-C", RENAMES, { attached: true, emitAttached: true }),
];

const DIFF_FILES_SPECS: ReadonlyArray<OptionSpec> = [
  ...flags(
    "--numstat",
    "--name-only",
    "--name-status",
    "-z",
    "--raw",
    "--patch",
    "-p",
    "--no-ext-diff",
    "--no-textconv",
  ),
  optional("stat", "--stat", "--stat", STAT_WIDTH),
  optional("abbrev", "--abbrev", "--abbrev", digits),
  optional("ignore-submodules", "--ignore-submodules", "--ignore-submodules", SM_SUBMODULE),
];

const GREP_SPECS: ReadonlyArray<OptionSpec> = [
  ...flags(
    "--cached",
    "--untracked",
    "--exclude-standard",
    "--no-exclude-standard",
    "--ignored",
    "--break",
    "--heading",
    "--full-name",
    "--line-number",
    "-n",
    "--column",
    "--no-color",
    "--function-context",
    "-W",
    "--files-with-matches",
    "-l",
    "--files-without-match",
    "-L",
    "--count",
    "-c",
    "--word-regexp",
    "-w",
    "--invert-match",
    "-v",
    "--ignore-case",
    "-i",
    "--fixed-strings",
    "-F",
    "--extended-regexp",
    "-E",
    "--perl-regexp",
    "-P",
    "-I",
    "-z",
    "-o",
  ),
  optional("color", "--color", "--color", COLOR_VALUE),
  optional("threads", "--threads", "--threads", digits),
  value("max-count", ["--max-count", "-m"], "--max-count", digits, {
    separate: "required",
    attached: true,
  }),
];

const COMMAND_SPECS: Readonly<Record<RehearsalGitSubcommand, ReadonlyArray<OptionSpec>>> = {
  status: STATUS_SPECS,
  "rev-parse": REV_PARSE_SPECS,
  log: LOG_SPECS,
  diff: DIFF_SPECS,
  branch: BRANCH_SPECS,
  show: SHOW_SPECS,
  "for-each-ref": FOR_EACH_REF_SPECS,
  "ls-files": LS_FILES_SPECS,
  "ls-tree": LS_TREE_SPECS,
  "cat-file": CAT_FILE_SPECS,
  "merge-base": MERGE_BASE_SPECS,
  "rev-list": REV_LIST_SPECS,
  "show-ref": SHOW_REF_SPECS,
  blame: BLAME_SPECS,
  describe: DESCRIBE_SPECS,
  "symbolic-ref": SYMBOLIC_REF_SPECS,
  "diff-tree": DIFF_TREE_SPECS,
  "diff-index": DIFF_INDEX_SPECS,
  "diff-files": DIFF_FILES_SPECS,
  grep: GREP_SPECS,
};

const BRANCH_LISTING_OPTIONS = new Set([
  "list",
  "contains",
  "merged",
  "points-at",
  "no-contains",
  "no-merged",
]);

const isSubcommand = (value: string): value is RehearsalGitSubcommand =>
  (REHEARSAL_GIT_SUBCOMMANDS as ReadonlyArray<string>).includes(value);

const specByName = (command: RehearsalGitSubcommand, name: string): OptionSpec | undefined =>
  COMMAND_SPECS[command].find((spec) => spec.name === name);

const parseShortCluster = (
  command: RehearsalGitSubcommand,
  token: string,
): ReadonlyArray<RehearsalGitOption> | undefined => {
  if (!/^-[A-Za-z]{2,4}$/.test(token)) return undefined;
  const chars = token.slice(1);
  const options: RehearsalGitOption[] = [];
  for (const char of chars) {
    if (command === "status" && "sbz".includes(char)) {
      options.push({ name: `-${char}` });
      continue;
    }
    if (command === "grep" && "nclwivFEPIzo".includes(char)) {
      options.push({ name: `-${char}` });
      continue;
    }
    if (command === "branch" && char === "v") {
      options.push({ name: `-${char}` });
      continue;
    }
    if (command === "ls-files" && "zctvs".includes(char)) {
      options.push({ name: `-${char}` });
      continue;
    }
    return undefined;
  }
  return options;
};

const parseOptionToken = (
  command: RehearsalGitSubcommand,
  args: ReadonlyArray<string>,
  index: number,
):
  | { readonly options: ReadonlyArray<RehearsalGitOption>; readonly nextIndex: number }
  | undefined => {
  const arg = args[index]!;
  const specs = COMMAND_SPECS[command];

  for (const spec of specs) {
    if (spec.kind === "flag") {
      if (spec.tokens.includes(arg)) return { options: [{ name: spec.name }], nextIndex: index };
      continue;
    }
    if (spec.kind === "format") {
      for (const token of spec.tokens) {
        if (arg.startsWith(`${token}=`)) {
          const value = arg.slice(token.length + 1);
          if (!FIXED_FORMATS.has(value)) return undefined;
          return { options: [{ name: spec.name, value }], nextIndex: index };
        }
      }
      continue;
    }
    for (const token of spec.tokens) {
      if (arg.startsWith(`${token}=`)) {
        const optionValue = arg.slice(token.length + 1);
        if (!spec.validate(optionValue)) return undefined;
        return { options: [{ name: spec.name, value: optionValue }], nextIndex: index };
      }
      if (spec.attached && arg.startsWith(token) && arg.length > token.length) {
        const optionValue = arg.slice(token.length);
        if (!spec.validate(optionValue)) return undefined;
        return { options: [{ name: spec.name, value: optionValue }], nextIndex: index };
      }
      if (arg !== token) continue;
      if (spec.kind === "optional") {
        if (spec.separate === true) {
          const next = args[index + 1];
          if (next !== undefined && next !== "--" && !next.startsWith("-")) {
            if (!spec.validate(next)) return undefined;
            return {
              options: [{ name: spec.name, value: next }],
              nextIndex: index + 1,
            };
          }
        }
        return { options: [{ name: spec.name }], nextIndex: index };
      }
      if (spec.kind === "value") {
        if (spec.separate !== undefined) {
          const next = args[index + 1];
          if (next === undefined) return undefined;
          if (next === "--" || (spec.separate === "optional" && next.startsWith("-"))) {
            if (spec.separate === "required") return undefined;
            return { options: [{ name: spec.name }], nextIndex: index };
          }
          if (!spec.validate(next)) return undefined;
          return { options: [{ name: spec.name, value: next }], nextIndex: index + 1 };
        }
      }
      return undefined;
    }
  }

  if (command === "log" && /^-\d+$/.test(arg)) {
    const value = arg.slice(1);
    return { options: [{ name: "max-count", value }], nextIndex: index };
  }
  const cluster = parseShortCluster(command, arg);
  if (cluster !== undefined) return { options: cluster, nextIndex: index };
  return undefined;
};

const operandValid = (value: string) =>
  value.length > 0 && !value.includes("\0") && !value.includes("\r") && !value.includes("\n");

const revisionValid = (value: string) => operandValid(value) && !value.startsWith("-");

const pushOperand = (
  target: string[],
  value: string,
  validate: (value: string) => boolean,
): boolean => {
  if (!validate(value)) return false;
  target.push(value);
  return true;
};

export const translateRehearsalGitArgs = (
  args: ReadonlyArray<string>,
): RehearsalGitOperation | undefined => {
  const command = args[0];
  if (command === undefined || !isSubcommand(command)) return undefined;
  const options: RehearsalGitOption[] = [];
  const revs: string[] = [];
  const paths: string[] = [];
  const patterns: string[] = [];
  let pattern: string | undefined;
  let afterSeparator = false;
  let branchListing = false;

  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--") {
      if (command === "branch" || command === "symbolic-ref") return undefined;
      afterSeparator = true;
      continue;
    }
    if (arg.length === 0) return undefined;
    if (
      command === "grep" &&
      !afterSeparator &&
      (arg === "-e" || arg === "--regexp" || arg.startsWith("--regexp="))
    ) {
      if (pattern !== undefined) return undefined;
      const patternValue =
        arg === "-e" || arg === "--regexp" ? args[index + 1] : arg.slice("--regexp=".length);
      if (patternValue === undefined || !operandValid(patternValue)) return undefined;
      pattern = patternValue;
      if (arg === "-e" || arg === "--regexp") index += 1;
      continue;
    }
    if (!afterSeparator && arg.startsWith("-")) {
      const parsed = parseOptionToken(command, args, index);
      if (parsed === undefined) return undefined;
      for (const option of parsed.options) {
        options.push(option);
        if (command === "branch" && BRANCH_LISTING_OPTIONS.has(option.name)) {
          branchListing = true;
        }
      }
      index = parsed.nextIndex;
      continue;
    }

    const isPreSeparator = !afterSeparator;
    switch (command) {
      case "status":
      case "ls-files":
      case "diff-files":
        if (!pushOperand(paths, arg, operandValid)) return undefined;
        break;
      case "rev-parse":
      case "cat-file":
      case "merge-base":
      case "describe":
      case "show-ref":
        if (!pushOperand(revs, arg, revisionValid)) return undefined;
        break;
      case "branch":
        if (!branchListing) return undefined;
        if (!pushOperand(patterns, arg, revisionValid)) return undefined;
        break;
      case "for-each-ref":
        if (!pushOperand(patterns, arg, operandValid)) return undefined;
        break;
      case "symbolic-ref":
        if (!pushOperand(patterns, arg, revisionValid)) return undefined;
        break;
      case "ls-tree":
        if (isPreSeparator) {
          if (!pushOperand(revs, arg, revisionValid)) return undefined;
        } else if (!pushOperand(paths, arg, operandValid)) {
          return undefined;
        }
        break;
      case "log":
      case "show":
      case "diff":
      case "diff-tree":
      case "diff-index":
      case "rev-list":
      case "blame":
        if (isPreSeparator) {
          if (!pushOperand(revs, arg, revisionValid)) return undefined;
        } else if (!pushOperand(paths, arg, operandValid)) {
          return undefined;
        }
        break;
      case "grep":
        if (isPreSeparator) {
          if (pattern === undefined) {
            if (!operandValid(arg) && arg.length > 0) return undefined;
            pattern = arg;
          } else if (!pushOperand(revs, arg, revisionValid)) {
            return undefined;
          }
        } else if (!pushOperand(paths, arg, operandValid)) {
          return undefined;
        }
        break;
    }
  }

  if (command === "branch" && patterns.length > 0 && !branchListing) return undefined;
  if (command === "symbolic-ref" && patterns.length > 1) return undefined;
  if (command === "grep" && pattern === undefined) return undefined;
  if (command === "ls-tree" && revs.length === 0 && paths.length > 0) return undefined;

  const operation: RehearsalGitOperation = {
    command,
    options,
    ...(revs.length === 0 ? {} : { revs }),
    ...(paths.length === 0 ? {} : { paths }),
    ...(patterns.length === 0 ? {} : { patterns }),
    ...(pattern === undefined ? {} : { pattern }),
  };
  return validateRehearsalGitOperation(operation);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const ALLOWED_COMMAND_FIELDS: Readonly<Record<RehearsalGitSubcommand, ReadonlySet<string>>> = {
  status: new Set(["paths"]),
  "rev-parse": new Set(["revs"]),
  log: new Set(["revs", "paths"]),
  diff: new Set(["revs", "paths"]),
  branch: new Set(["patterns"]),
  show: new Set(["revs", "paths"]),
  "for-each-ref": new Set(["patterns"]),
  "ls-files": new Set(["paths"]),
  "ls-tree": new Set(["revs", "paths"]),
  "cat-file": new Set(["revs"]),
  "merge-base": new Set(["revs"]),
  "rev-list": new Set(["revs", "paths"]),
  "show-ref": new Set(["revs"]),
  blame: new Set(["revs", "paths"]),
  describe: new Set(["revs"]),
  "symbolic-ref": new Set(["patterns"]),
  "diff-tree": new Set(["revs", "paths"]),
  "diff-index": new Set(["revs", "paths"]),
  "diff-files": new Set(["paths"]),
  grep: new Set(["revs", "paths", "pattern"]),
};

export const validateRehearsalGitOperation = (
  value: unknown,
): RehearsalGitOperation | undefined => {
  if (!isRecord(value)) return undefined;
  for (const key of Object.keys(value)) {
    if (!["command", "options", "revs", "paths", "patterns", "pattern"].includes(key))
      return undefined;
  }
  if (typeof value.command !== "string" || !isSubcommand(value.command)) return undefined;
  const command = value.command;
  const allowedFields = ALLOWED_COMMAND_FIELDS[command];
  if (value.revs !== undefined && !isStringArray(value.revs)) return undefined;
  if (value.paths !== undefined && !isStringArray(value.paths)) return undefined;
  if (value.patterns !== undefined && !isStringArray(value.patterns)) return undefined;
  if (value.pattern !== undefined && typeof value.pattern !== "string") return undefined;
  if (value.revs !== undefined && !allowedFields.has("revs")) return undefined;
  if (value.paths !== undefined && !allowedFields.has("paths")) return undefined;
  if (value.patterns !== undefined && !allowedFields.has("patterns")) return undefined;
  if (value.pattern !== undefined && !allowedFields.has("pattern")) return undefined;
  if (!Array.isArray(value.options)) return undefined;

  const normalizedOptions: RehearsalGitOption[] = [];
  for (const entry of value.options) {
    if (!isRecord(entry)) return undefined;
    for (const key of Object.keys(entry)) {
      if (key !== "name" && key !== "value") return undefined;
    }
    if (typeof entry.name !== "string") return undefined;
    const spec = specByName(command, entry.name);
    if (spec === undefined) return undefined;
    if (entry.value !== undefined && typeof entry.value !== "string") return undefined;
    if (spec.kind === "flag") {
      if (entry.value !== undefined) return undefined;
    } else if (spec.kind === "value") {
      if (entry.value === undefined || !spec.validate(entry.value)) return undefined;
    } else if (spec.kind === "optional") {
      if (entry.value !== undefined && !spec.validate(entry.value)) return undefined;
    } else {
      if (entry.value === undefined || !FIXED_FORMATS.has(entry.value)) return undefined;
    }
    normalizedOptions.push(
      entry.value === undefined ? { name: entry.name } : { name: entry.name, value: entry.value },
    );
  }

  const revs = value.revs;
  const paths = value.paths;
  const patterns = value.patterns;
  if (revs !== undefined && !revs.every((item) => revisionValid(item))) return undefined;
  if (paths !== undefined && !paths.every((item) => operandValid(item))) return undefined;
  if (patterns !== undefined && !patterns.every((item) => operandValid(item))) return undefined;
  if (value.pattern !== undefined && !operandValid(value.pattern)) return undefined;
  if (command === "symbolic-ref" && (patterns?.length ?? 0) > 1) return undefined;
  if (command === "branch") {
    const branchListing = normalizedOptions.some((option) =>
      BRANCH_LISTING_OPTIONS.has(option.name),
    );
    if ((patterns?.length ?? 0) > 0 && !branchListing) return undefined;
    if (patterns !== undefined && !patterns.every((item) => revisionValid(item))) return undefined;
  }
  if (command === "grep" && value.pattern === undefined) return undefined;
  if (command === "ls-tree" && (revs?.length ?? 0) === 0 && (paths?.length ?? 0) > 0)
    return undefined;
  if (
    command === "for-each-ref" &&
    patterns !== undefined &&
    !patterns.every((item) => revisionValid(item))
  ) {
    return undefined;
  }

  return {
    command,
    options: normalizedOptions,
    ...(revs === undefined ? {} : { revs }),
    ...(paths === undefined ? {} : { paths }),
    ...(patterns === undefined ? {} : { patterns }),
    ...(value.pattern === undefined ? {} : { pattern: value.pattern }),
  };
};

const emitOption = (
  command: RehearsalGitSubcommand,
  option: RehearsalGitOption,
): ReadonlyArray<string> => {
  const spec = specByName(command, option.name);
  if (spec === undefined) throw new Error(REHEARSAL_GIT_DENIED);
  if (spec.kind === "flag") return [spec.emit];
  if (spec.kind === "format") {
    if (option.value === undefined || !FIXED_FORMATS.has(option.value)) {
      throw new Error(REHEARSAL_GIT_DENIED);
    }
    return [`${spec.emit}=${option.value}`];
  }
  if (option.value === undefined) {
    if (spec.kind === "value") throw new Error(REHEARSAL_GIT_DENIED);
    return [spec.emit];
  }
  if (!spec.validate(option.value)) throw new Error(REHEARSAL_GIT_DENIED);
  if ("emitSeparate" in spec && spec.emitSeparate === true) {
    return [spec.emit, option.value];
  }
  if ("emitAttached" in spec && spec.emitAttached === true) return [`${spec.emit}${option.value}`];
  return [`${spec.emit}=${option.value}`];
};

const REHEARSAL_GIT_SAFE_SUBCOMMAND_OPTIONS: Readonly<
  Partial<Record<RehearsalGitSubcommand, ReadonlyArray<string>>>
> = {
  diff: ["--no-ext-diff", "--no-textconv", "--ignore-submodules=all"],
  log: ["--no-ext-diff", "--no-textconv", "--ignore-submodules=all", "--no-show-signature"],
  show: ["--no-ext-diff", "--no-textconv", "--ignore-submodules=all", "--no-show-signature"],
  "diff-tree": ["--no-ext-diff", "--no-textconv", "--ignore-submodules=all"],
  "diff-index": ["--no-ext-diff", "--no-textconv", "--ignore-submodules=all"],
  "diff-files": ["--no-ext-diff", "--no-textconv", "--ignore-submodules=all"],
  blame: ["--no-textconv"],
  status: ["--ignore-submodules=all"],
  "rev-list": ["--no-show-signature"],
};

export const buildRehearsalGitOperationArgs = (
  operation: RehearsalGitOperation,
): ReadonlyArray<string> => {
  const normalized = validateRehearsalGitOperation(operation);
  if (normalized === undefined) throw new Error(REHEARSAL_GIT_DENIED);
  const command = normalized.command;
  const args: string[] = [command];
  for (const option of normalized.options) args.push(...emitOption(command, option));
  args.push(...(REHEARSAL_GIT_SAFE_SUBCOMMAND_OPTIONS[command] ?? []));

  if (command === "grep" && normalized.pattern !== undefined) {
    args.push(`-e${normalized.pattern}`);
  }

  const revs = normalized.revs ?? [];
  const paths = normalized.paths ?? [];
  const patterns = normalized.patterns ?? [];

  if (command === "blame") {
    args.push(...revs);
    if (paths.length > 0) {
      args.push("--end-of-options", "--", ...paths);
    }
    return args;
  }

  if (command === "rev-parse") {
    if (revs.length > 0) {
      if (normalized.options.some((option) => option.name === "verify")) {
        args.push("--end-of-options", ...revs);
      } else {
        args.push(...revs);
      }
    }
    return args;
  }

  if (command === "branch") {
    args.push(...patterns);
    return args;
  }

  if (command === "for-each-ref") {
    if (patterns.length > 0) args.push("--end-of-options", ...patterns);
    return args;
  }

  if (command === "symbolic-ref") {
    if (patterns.length > 0) args.push("--end-of-options", ...patterns);
    return args;
  }

  if (
    command === "cat-file" ||
    command === "merge-base" ||
    command === "describe" ||
    command === "show-ref"
  ) {
    if (revs.length > 0) args.push("--end-of-options", ...revs);
    return args;
  }

  if (command === "status" || command === "ls-files" || command === "diff-files") {
    if (paths.length > 0) args.push("--end-of-options", "--", ...paths);
    return args;
  }

  if (revs.length > 0 || paths.length > 0) {
    args.push("--end-of-options", ...revs);
    if (paths.length > 0) args.push("--", ...paths);
  }
  return args;
};
