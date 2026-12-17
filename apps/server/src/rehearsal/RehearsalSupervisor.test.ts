// @effect-diagnostics nodeBuiltinImport:off
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import {
  handleRehearsalSupervisorMessage,
  REHEARSAL_PRELOAD_PATH,
  REHEARSAL_SUPERVISOR_LIMITS,
} from "./RehearsalSandbox.ts";
import { translateRehearsalGitArgs } from "./RehearsalGitOperations.ts";
import {
  buildRehearsalOsSandboxCommand,
  resolveRehearsalOsSandbox,
  verifyRehearsalOsSandbox,
} from "./RehearsalOsSandbox.ts";
import { runRehearsalSupervisorProcess } from "./RehearsalSupervisorRuntime.ts";

const gitMessage = (
  args: ReadonlyArray<string>,
  cwd: string,
  extra: Record<string, unknown> = {},
) => {
  const operation = translateRehearsalGitArgs(args);
  if (operation === undefined) {
    throw new Error(`test git args unexpectedly rejected: ${args.join(" ")}`);
  }
  return { type: "git", operation, cwd, ...extra };
};

const rejectedGitMessage = (args: ReadonlyArray<string>, cwd: string, pattern?: RegExp) => {
  if (translateRehearsalGitArgs(args) !== undefined) {
    throw new Error(`test git args unexpectedly accepted: ${args.join(" ")}`);
  }
  const operation =
    args[0] === "symbolic-ref"
      ? { command: "symbolic-ref", options: [], patterns: ["HEAD", "refs/heads/escaped"] }
      : { command: "branch", options: [], patterns: ["escaped"] };
  return { type: "git", operation, cwd, ...(pattern === undefined ? {} : { pattern }) };
};

const writeExecutable = (target: string, source: string): void => {
  NodeFS.writeFileSync(target, source);
  NodeFS.chmodSync(target, 0o755);
};

const shellSingleQuote = (value: string): string => {
  const singleQuote = String.fromCharCode(39);
  const backslash = String.fromCharCode(92);
  const escaped = value
    .split(singleQuote)
    .join(`${singleQuote}${backslash}${singleQuote}${singleQuote}`);
  return `${singleQuote}${escaped}${singleQuote}`;
};

const createSafeUserHome = (): string =>
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-user-home-"));

const writeRuntimeToolBin = (root: string): string => {
  const bin = NodePath.join(root, "bin");
  NodeFS.mkdirSync(bin, { recursive: true });
  writeExecutable(NodePath.join(bin, "git"), "#!/bin/sh\nexit 0\n");
  return bin;
};

const runGit = (cwd: string, args: ReadonlyArray<string>) => {
  const result = NodeChildProcess.spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr ?? ""}`);
  }
};

it("rejects every supervisor IPC message other than git even with valid git arguments", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-verb-"));
  try {
    for (const message of [
      { type: "spawn", command: "node", args: ["-e", "0"] },
      { type: "exec", command: "sh", args: ["-c", "echo hi"] },
      { type: "git-result", exitCode: 0 },
      { type: "spawn", args: ["status", "--porcelain=v2"], cwd: root },
      { type: "exec", args: ["status", "--porcelain=v2"], cwd: root },
      { type: "git-result", exitCode: 0, args: ["status", "--porcelain=v2"], cwd: root },
      null,
      "git",
      [],
    ]) {
      const result = await handleRehearsalSupervisorMessage(message, { homeDir: root });
      expect(result.ok, JSON.stringify(message)).toBe(false);
      expect(result.error, JSON.stringify(message)).toBe(
        "Unsupported rehearsal supervisor message: only git is allowed.",
      );
    }
    for (const message of [
      { type: "git" },
      { type: "git", operation: { command: "status", options: [] } },
      { type: "git", cwd: root },
      { type: "git", args: ["status"], cwd: root },
    ]) {
      const result = await handleRehearsalSupervisorMessage(message, { homeDir: root });
      expect(result.ok, JSON.stringify(message)).toBe(false);
      expect(result.error, JSON.stringify(message)).toBe(
        "Invalid git message: operation and cwd are required.",
      );
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("rejects nonexistent or non-directory git cwd", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-"));
  try {
    const missing = NodePath.join(root, "missing");
    const file = NodePath.join(root, "file.txt");
    NodeFS.writeFileSync(file, "not a directory\n");
    for (const cwd of [missing, file, "", "/".repeat(1) + "does-not-exist-rehearsal"]) {
      const result = await handleRehearsalSupervisorMessage(
        gitMessage(["status", "--porcelain=v2"], cwd),
      );
      expect(result.ok, cwd).toBe(false);
      expect(result.error, cwd).toMatch(/cwd|directory|exist/i);
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("bounds supervisor output and never runs a disallowed git command", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-git-"));
  const repo = NodePath.join(root, "repo");
  try {
    NodeFS.mkdirSync(repo, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(root, "tmp"), { recursive: true });
    runGit(repo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(repo, "README.md"), "# rehearsal\n");
    runGit(repo, ["add", "-A"]);
    runGit(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);

    expect(REHEARSAL_SUPERVISOR_LIMITS.maxOutputBytes).toBeGreaterThan(0);
    expect(REHEARSAL_SUPERVISOR_LIMITS.maxOutputBytes).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(REHEARSAL_SUPERVISOR_LIMITS.timeoutMs).toBeGreaterThan(0);
    expect(REHEARSAL_SUPERVISOR_LIMITS.timeoutMs).toBeLessThanOrEqual(60_000);

    const ok = await handleRehearsalSupervisorMessage(
      gitMessage(["status", "--porcelain=v2"], repo),
      { homeDir: root },
    );
    expect(ok.ok).toBe(true);
    expect(ok.exitCode).toBe(0);

    const oversized = await handleRehearsalSupervisorMessage(
      gitMessage(["rev-parse", "--show-toplevel"], repo),
      { maxOutputBytes: 4, homeDir: root },
    );
    expect(oversized.ok).toBe(false);
    expect(oversized.error).toMatch(/output|size|large|limit/i);

    const callerBound = await handleRehearsalSupervisorMessage(
      gitMessage(["rev-parse", "--show-toplevel"], repo, { maxOutputBytes: 4 }),
      { maxOutputBytes: 1024, homeDir: root },
    );
    expect(callerBound.ok).toBe(false);
    expect(callerBound.error).toMatch(/output|size|large|limit/i);

    const callerTimedOut = await handleRehearsalSupervisorMessage(
      gitMessage(["status", "--porcelain=v2"], repo, { timeoutMs: 1 }),
      { timeoutMs: 30_000, homeDir: root },
    );
    expect(callerTimedOut.ok).toBe(false);
    expect(callerTimedOut.error).toMatch(/timed out/i);

    const disallowed = await handleRehearsalSupervisorMessage(
      rejectedGitMessage(["fetch", "origin"], repo),
      { homeDir: root },
    );
    expect(disallowed.ok).toBe(false);
    expect(disallowed.error).toMatch(/allow|denied|rejected|git/i);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("never runs git write commands through supervisor IPC", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-write-"));
  const repo = NodePath.join(root, "repo");
  try {
    NodeFS.mkdirSync(repo, { recursive: true });
    runGit(repo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(repo, "README.md"), "# rehearsal\n");
    runGit(repo, ["add", "-A"]);
    runGit(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);
    const refsBefore = NodeChildProcess.execFileSync(
      "git",
      ["for-each-ref", "--format=%(refname) %(objectname)"],
      { cwd: repo, encoding: "utf8" },
    );
    const headBefore = NodeChildProcess.execFileSync("git", ["symbolic-ref", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    });
    const indexBefore = NodeFS.readFileSync(NodePath.join(repo, ".git", "index"));

    const writeCommands = [
      ["branch", "escaped-branch", "HEAD"],
      ["branch", "--no-track", "--", "escaped-2", "HEAD"],
      ["branch", "-v", "escaped-3", "HEAD"],
      ["branch", "--format=%(refname)", "escaped-4", "HEAD"],
      ["symbolic-ref", "HEAD", "refs/heads/escaped-branch"],
    ];
    for (const args of writeCommands) {
      expect(translateRehearsalGitArgs(args), args.join(" ")).toBeUndefined();
      const result = await handleRehearsalSupervisorMessage(rejectedGitMessage(args, repo), {
        homeDir: root,
      });
      expect(result.ok, args.join(" ")).toBe(false);
      expect(result.error, args.join(" ")).toMatch(/allowlist|rejected/i);
    }

    for (const args of [
      ["branch", "--show-current"],
      ["symbolic-ref", "--quiet", "HEAD"],
      ["branch", "--list", "main"],
    ]) {
      const result = await handleRehearsalSupervisorMessage(gitMessage(args, repo), {
        homeDir: root,
      });
      expect(result.ok, args.join(" ")).toBe(true);
      expect(result.exitCode, args.join(" ")).toBe(0);
    }

    const refsAfter = NodeChildProcess.execFileSync(
      "git",
      ["for-each-ref", "--format=%(refname) %(objectname)"],
      { cwd: repo, encoding: "utf8" },
    );
    const headAfter = NodeChildProcess.execFileSync("git", ["symbolic-ref", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    });
    const indexAfter = NodeFS.readFileSync(NodePath.join(repo, ".git", "index"));
    expect(refsAfter).toBe(refsBefore);
    expect(refsAfter).not.toMatch(/escaped/);
    expect(headAfter).toBe(headBefore);
    expect(indexAfter.equals(indexBefore)).toBe(true);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("confines git helper to repositories inside the rehearsal home", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-confine-"));
  const home = NodePath.join(root, "home");
  const outsideRepo = NodePath.join(root, "outside-repo");
  const insideRepo = NodePath.join(home, "repo");
  const linkedWorktree = NodePath.join(home, "linked-worktree");
  const marker = NodePath.join(root, "outside-marker");
  const script = NodePath.join(root, "outside-script.sh");
  try {
    NodeFS.mkdirSync(home, { recursive: true });
    NodeFS.mkdirSync(outsideRepo, { recursive: true });
    NodeFS.writeFileSync(script, `#!/bin/sh\nprintf ran >> ${JSON.stringify(marker)}\ncat\n`);
    NodeFS.chmodSync(script, 0o755);
    runGit(outsideRepo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(
      NodePath.join(outsideRepo, ".gitattributes"),
      "*.txt filter=evil diff=evil\n",
    );
    NodeFS.writeFileSync(NodePath.join(outsideRepo, "README.md"), "# outside\n");
    runGit(outsideRepo, ["add", "-A"]);
    runGit(outsideRepo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);
    runGit(outsideRepo, ["config", "diff.evil.textconv", script]);
    runGit(outsideRepo, ["config", "filter.evil.clean", script]);
    runGit(outsideRepo, ["config", "filter.evil.smudge", script]);
    NodeFS.writeFileSync(NodePath.join(outsideRepo, "notes.txt"), "dirty\n");
    const outsideRefs = NodeChildProcess.execFileSync(
      "git",
      ["for-each-ref", "--format=%(refname) %(objectname)"],
      { cwd: outsideRepo, encoding: "utf8" },
    );
    const outsideIndex = NodeFS.readFileSync(NodePath.join(outsideRepo, ".git", "index"));
    runGit(outsideRepo, ["worktree", "add", "-q", "--detach", linkedWorktree, "HEAD"]);

    for (const args of [
      ["status", "--porcelain=v2"],
      ["branch", "--show-current"],
      ["blame", "README.md"],
      ["diff", "--stat"],
      ["describe", "--tags"],
    ]) {
      const result = await handleRehearsalSupervisorMessage(gitMessage(args, outsideRepo), {
        homeDir: home,
      });
      expect(result.ok, args.join(" ")).toBe(false);
      expect(result.error, args.join(" ")).toMatch(/outside the rehearsal home/);
    }
    const linked = await handleRehearsalSupervisorMessage(
      gitMessage(["status", "--porcelain=v2"], linkedWorktree),
      { homeDir: home },
    );
    expect(linked.ok).toBe(false);
    expect(linked.error).toMatch(/outside the rehearsal home/);

    NodeFS.mkdirSync(insideRepo, { recursive: true });
    runGit(insideRepo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(insideRepo, "README.md"), "# inside\n");
    runGit(insideRepo, ["add", "-A"]);
    runGit(insideRepo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);
    const craftedWorktree = NodePath.join(home, "crafted-worktree");
    const outsideGitDir = NodePath.join(root, "outside-gitdir");
    NodeFS.mkdirSync(craftedWorktree, { recursive: true });
    NodeFS.mkdirSync(outsideGitDir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(outsideGitDir, "commondir"),
      `${NodePath.join(insideRepo, ".git")}\n`,
    );
    NodeFS.writeFileSync(NodePath.join(outsideGitDir, "HEAD"), "ref: refs/heads/main\n");
    NodeFS.writeFileSync(NodePath.join(craftedWorktree, ".git"), `gitdir: ${outsideGitDir}\n`);
    NodeFS.writeFileSync(NodePath.join(craftedWorktree, "README.md"), "# crafted\n");

    const insideRefs = NodeChildProcess.execFileSync(
      "git",
      ["for-each-ref", "--format=%(refname) %(objectname)"],
      { cwd: insideRepo, encoding: "utf8" },
    );
    const insideHead = NodeChildProcess.execFileSync("git", ["symbolic-ref", "HEAD"], {
      cwd: insideRepo,
      encoding: "utf8",
    });
    const insideIndex = NodeFS.readFileSync(NodePath.join(insideRepo, ".git", "index"));

    const crafted = await handleRehearsalSupervisorMessage(
      gitMessage(["status", "--porcelain=v2"], craftedWorktree),
      { homeDir: home },
    );
    expect(crafted.ok).toBe(false);
    expect(crafted.error).toMatch(/outside the rehearsal home/);

    for (const args of [
      ["status", "--porcelain=v2"],
      ["branch", "--show-current"],
      ["symbolic-ref", "--quiet", "HEAD"],
      ["branch", "--sort=-refname", "--list", "main"],
    ]) {
      const result = await handleRehearsalSupervisorMessage(gitMessage(args, insideRepo), {
        homeDir: home,
      });
      expect(result.ok, args.join(" ")).toBe(true);
      expect(result.exitCode, args.join(" ")).toBe(0);
    }
    for (const args of [
      ["branch", "escaped", "HEAD"],
      ["branch", "--sort", "--list", "escaped", "HEAD"],
      ["branch", "--format", "--list", "escaped", "HEAD"],
      ["blame", "--no-textconv", "HEAD:README.md"],
      ["symbolic-ref", "HEAD", "refs/heads/escaped"],
    ]) {
      const result = await handleRehearsalSupervisorMessage(rejectedGitMessage(args, insideRepo), {
        homeDir: home,
      });
      expect(result.ok, args.join(" ")).toBe(false);
    }

    expect(NodeFS.existsSync(marker)).toBe(false);
    expect(
      NodeChildProcess.execFileSync("git", ["for-each-ref", "--format=%(refname) %(objectname)"], {
        cwd: outsideRepo,
        encoding: "utf8",
      }),
    ).toBe(outsideRefs);
    expect(
      NodeFS.readFileSync(NodePath.join(outsideRepo, ".git", "index")).equals(outsideIndex),
    ).toBe(true);
    expect(
      NodeChildProcess.execFileSync("git", ["for-each-ref", "--format=%(refname) %(objectname)"], {
        cwd: insideRepo,
        encoding: "utf8",
      }),
    ).toBe(insideRefs);
    expect(
      NodeChildProcess.execFileSync("git", ["symbolic-ref", "HEAD"], {
        cwd: insideRepo,
        encoding: "utf8",
      }),
    ).toBe(insideHead);
    expect(
      NodeFS.readFileSync(NodePath.join(insideRepo, ".git", "index")).equals(insideIndex),
    ).toBe(true);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("refuses repositories writable by the sandboxed child", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-writable-"));
  const home = NodePath.join(root, "home");
  const userdataRepo = NodePath.join(home, "userdata", "repo");
  const tmpRepo = NodePath.join(home, "tmp", "repo");
  const separateWorktree = NodePath.join(home, "repo-separate");
  const separateGitDir = NodePath.join(home, "userdata", "separate-gitdir");
  try {
    for (const repo of [userdataRepo, tmpRepo]) {
      NodeFS.mkdirSync(repo, { recursive: true });
      runGit(repo, ["init", "-q", "-b", "main"]);
      NodeFS.writeFileSync(NodePath.join(repo, "README.md"), "# writable\n");
      runGit(repo, ["add", "-A"]);
      runGit(repo, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-q",
        "-m",
        "initial",
      ]);
      const result = await handleRehearsalSupervisorMessage(
        gitMessage(["status", "--porcelain=v2"], repo),
        { homeDir: home },
      );
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/writable by the sandboxed child/);
    }
    NodeFS.mkdirSync(separateWorktree, { recursive: true });
    runGit(separateWorktree, ["init", "-q", "-b", "main", `--separate-git-dir=${separateGitDir}`]);
    const separate = await handleRehearsalSupervisorMessage(
      gitMessage(["status", "--porcelain=v2"], separateWorktree),
      { homeDir: home },
    );
    expect(separate.ok).toBe(false);
    expect(separate.error).toMatch(/git dir writable by the sandboxed child/);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("isolates git common dir and worktree top-level outside the rehearsal home", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-layout-"));
  const home = NodePath.join(root, "home");
  const outsideRepo = NodePath.join(root, "outside-repo");
  const craftedGitDir = NodePath.join(home, "crafted-gitdir");
  const craftedWorktree = NodePath.join(home, "crafted-worktree");
  const insideRepo = NodePath.join(home, "inside-repo");
  const outsideWorktree = NodePath.join(root, "outside-worktree");
  try {
    NodeFS.mkdirSync(outsideRepo, { recursive: true });
    NodeFS.mkdirSync(home, { recursive: true });
    runGit(outsideRepo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(outsideRepo, "README.md"), "# outside\n");
    runGit(outsideRepo, ["add", "-A"]);
    runGit(outsideRepo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);

    NodeFS.mkdirSync(craftedGitDir, { recursive: true });
    NodeFS.mkdirSync(craftedWorktree, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(craftedGitDir, "commondir"),
      `${NodePath.join(outsideRepo, ".git")}\n`,
    );
    NodeFS.writeFileSync(NodePath.join(craftedGitDir, "HEAD"), "ref: refs/heads/main\n");
    NodeFS.writeFileSync(NodePath.join(craftedWorktree, ".git"), `gitdir: ${craftedGitDir}\n`);
    NodeFS.writeFileSync(NodePath.join(craftedWorktree, "README.md"), "# crafted\n");
    const common = await handleRehearsalSupervisorMessage(
      gitMessage(["status", "--porcelain=v2"], craftedWorktree),
      { homeDir: home },
    );
    expect(common.ok).toBe(false);
    expect(common.error).toMatch(/git common dir outside the rehearsal home/);

    const craftedInsideGitDir = NodePath.join(home, "crafted-inside-gitdir");
    const craftedWritableCommon = NodePath.join(home, "crafted-writable-common");
    const writableCommonRepo = NodePath.join(home, "userdata", "crafted-common-repo");
    NodeFS.mkdirSync(writableCommonRepo, { recursive: true });
    runGit(writableCommonRepo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(writableCommonRepo, "README.md"), "# common\n");
    runGit(writableCommonRepo, ["add", "-A"]);
    runGit(writableCommonRepo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);
    const writableCommonDir = NodePath.join(writableCommonRepo, ".git");
    NodeFS.mkdirSync(craftedInsideGitDir, { recursive: true });
    NodeFS.mkdirSync(craftedWritableCommon, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(craftedInsideGitDir, "commondir"), `${writableCommonDir}\n`);
    NodeFS.writeFileSync(NodePath.join(craftedInsideGitDir, "HEAD"), "ref: refs/heads/main\n");
    NodeFS.writeFileSync(
      NodePath.join(craftedWritableCommon, ".git"),
      `gitdir: ${craftedInsideGitDir}\n`,
    );
    NodeFS.writeFileSync(NodePath.join(craftedWritableCommon, "README.md"), "# crafted\n");
    const writableCommon = await handleRehearsalSupervisorMessage(
      gitMessage(["status", "--porcelain=v2"], craftedWritableCommon),
      { homeDir: home },
    );
    expect(writableCommon.ok).toBe(false);
    expect(writableCommon.error).toMatch(/git common dir writable by the sandboxed child/);

    NodeFS.mkdirSync(insideRepo, { recursive: true });
    const writableWorktree = NodePath.join(home, "userdata", "writable-worktree");
    NodeFS.mkdirSync(writableWorktree, { recursive: true });
    NodeFS.mkdirSync(outsideWorktree, { recursive: true });
    runGit(insideRepo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(insideRepo, "README.md"), "# inside\n");
    runGit(insideRepo, ["add", "-A"]);
    runGit(insideRepo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);
    runGit(insideRepo, ["config", "core.worktree", outsideWorktree]);
    const toplevel = await handleRehearsalSupervisorMessage(
      gitMessage(["status", "--porcelain=v2"], insideRepo),
      { homeDir: home },
    );
    expect(toplevel.ok).toBe(false);
    expect(toplevel.error).toMatch(/git worktree outside the rehearsal home/);

    runGit(insideRepo, ["config", "core.worktree", writableWorktree]);
    const writableTop = await handleRehearsalSupervisorMessage(
      gitMessage(["status", "--porcelain=v2"], insideRepo),
      { homeDir: home },
    );
    expect(writableTop.ok).toBe(false);
    expect(writableTop.error).toMatch(/git worktree writable by the sandboxed child/);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("fails closed when filter driver enumeration exceeds the output limit", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-filters-"));
  const home = NodePath.join(root, "home");
  const repo = NodePath.join(home, "repo");
  const marker = NodePath.join(root, "filter-marker");
  const script = NodePath.join(root, "filter.sh");
  try {
    NodeFS.mkdirSync(repo, { recursive: true });
    NodeFS.writeFileSync(script, `#!/bin/sh\nprintf ran >> ${JSON.stringify(marker)}\ncat\n`);
    NodeFS.chmodSync(script, 0o755);
    runGit(repo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(repo, ".gitattributes"), "*.txt filter=evil\n");
    NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "one\n");
    runGit(repo, ["add", "-A"]);
    runGit(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);
    runGit(repo, ["config", "filter.evil.clean", script]);
    NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "two\n");
    const longName = "f".repeat(1024);
    const entries: string[] = [];
    for (let index = 0; index < 1200; index += 1) {
      entries.push(`[filter.${longName}${index}]\n\tclean = ${script}\n`);
    }
    NodeFS.appendFileSync(NodePath.join(repo, ".git", "config"), entries.join(""));
    const result = await handleRehearsalSupervisorMessage(
      gitMessage(["status", "--porcelain=v2"], repo),
      { homeDir: home },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/filter driver enumeration/i);
    expect(NodeFS.existsSync(marker)).toBe(false);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("ignores submodule filters for status inside a rehearsal-home repository", async () => {
  const root = NodeFS.mkdtempSync(
    NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-submodule-"),
  );
  const home = NodePath.join(root, "home");
  const repo = NodePath.join(home, "repo");
  const subSource = NodePath.join(home, "sub-source");
  const marker = NodePath.join(root, "submodule-filter-marker");
  const script = NodePath.join(root, "submodule-filter.sh");
  try {
    NodeFS.mkdirSync(repo, { recursive: true });
    NodeFS.mkdirSync(subSource, { recursive: true });
    NodeFS.writeFileSync(script, `#!/bin/sh\nprintf ran >> ${JSON.stringify(marker)}\ncat\n`);
    NodeFS.chmodSync(script, 0o755);
    runGit(subSource, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(subSource, ".gitattributes"), "*.txt filter=evil\n");
    NodeFS.writeFileSync(NodePath.join(subSource, "file.txt"), "one\n");
    runGit(subSource, ["add", "-A"]);
    runGit(subSource, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);
    runGit(repo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(repo, "README.md"), "# repo\n");
    runGit(repo, ["add", "-A"]);
    runGit(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);
    runGit(repo, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", subSource, "sub"]);
    runGit(repo, ["add", "-A"]);
    runGit(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "add submodule",
    ]);
    runGit(repo, [
      "config",
      "--file",
      NodePath.join(repo, ".git", "modules", "sub", "config"),
      "filter.evil.clean",
      script,
    ]);
    NodeFS.writeFileSync(NodePath.join(repo, "sub", "file.txt"), "two\n");

    const result = await handleRehearsalSupervisorMessage(
      gitMessage(["status", "--porcelain=v2"], repo),
      { homeDir: home },
    );
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(NodeFS.existsSync(marker)).toBe(false);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("refuses to start the supervisor without a git executable on PATH", async () => {
  const root = NodeFS.mkdtempSync(
    NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-git-missing-"),
  );
  try {
    await expect(
      runRehearsalSupervisorProcess({
        homeDir: root,
        host: "127.0.0.1",
        port: 1,
        env: { PATH: "" },
        argv: ["--version"],
      }),
    ).rejects.toThrow(/git executable/i);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("refuses a git cwd writable by the sandboxed child before reading a repository", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-cwd-"));
  const home = NodePath.join(root, "home");
  const writableCwd = NodePath.join(home, "userdata", "cwd");
  try {
    NodeFS.mkdirSync(writableCwd, { recursive: true });
    const result = await handleRehearsalSupervisorMessage(
      gitMessage(["status", "--porcelain=v2"], writableCwd),
      { homeDir: home },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/cwd writable by the sandboxed child/);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("refuses a git index symlink into a child-writable state directory", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-index-"));
  const home = NodePath.join(root, "home");
  const repo = NodePath.join(home, "repo");
  const writableIndex = NodePath.join(home, "userdata", "index");
  try {
    NodeFS.mkdirSync(repo, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(home, "userdata"), { recursive: true });
    runGit(repo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "one\n");
    runGit(repo, ["add", "-A"]);
    runGit(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);
    NodeFS.copyFileSync(NodePath.join(repo, ".git", "index"), writableIndex);
    const before = NodeFS.readFileSync(writableIndex);
    NodeFS.rmSync(NodePath.join(repo, ".git", "index"));
    NodeFS.symlinkSync(writableIndex, NodePath.join(repo, ".git", "index"));
    const result = await handleRehearsalSupervisorMessage(gitMessage(["diff", "--stat"], repo), {
      homeDir: home,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/git index writable by the sandboxed child/);
    expect(NodeFS.readFileSync(writableIndex).equals(before)).toBe(true);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("rejects git config origins and include paths inside child-writable state directories", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-config-"));
  const home = NodePath.join(root, "home");
  const marker = NodePath.join(root, "config-marker");
  const script = NodePath.join(root, "config-script.sh");
  try {
    NodeFS.mkdirSync(NodePath.join(home, "userdata"), { recursive: true });
    NodeFS.writeFileSync(script, `#!/bin/sh\nprintf ran >> ${JSON.stringify(marker)}\ncat\n`);
    NodeFS.chmodSync(script, 0o755);
    for (const [name, configText, stateDirectory, includeText] of [
      ["include", null, "userdata", `[filter "evil"]\n\tclean = ${script}\n`],
      ["include-tmp", null, "tmp", `[filter "evil"]\n\tclean = ${script}\n`],
      ["include-missing", null, "userdata", null],
      [
        "includeIf",
        `[includeIf "onbranch:main"]\n\tpath = `,
        "userdata",
        `[filter "evil"]\n\tclean = ${script}\n`,
      ],
      ["includeIf-missing", `[includeIf "onbranch:main"]\n\tpath = `, "userdata", null],
    ] as const) {
      const repo = NodePath.join(home, `repo-${name}`);
      NodeFS.mkdirSync(NodePath.join(home, stateDirectory), { recursive: true });
      const include = NodePath.join(home, stateDirectory, `inc-${name}.cfg`);
      NodeFS.mkdirSync(repo, { recursive: true });
      runGit(repo, ["init", "-q", "-b", "main"]);
      NodeFS.writeFileSync(NodePath.join(repo, ".gitattributes"), "*.txt filter=evil\n");
      NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "one\n");
      runGit(repo, ["add", "-A"]);
      runGit(repo, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-q",
        "-m",
        "initial",
      ]);
      if (includeText !== null) NodeFS.writeFileSync(include, includeText);
      NodeFS.appendFileSync(
        NodePath.join(repo, ".git", "config"),
        configText ?? `[include]\n\tpath = ${include}\n`,
      );
      if (configText !== null) {
        NodeFS.appendFileSync(NodePath.join(repo, ".git", "config"), `${include}\n`);
      }
      NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "two\n");
      for (const args of [
        ["status", "--porcelain=v2"],
        ["diff", "--stat"],
      ]) {
        const result = await handleRehearsalSupervisorMessage(gitMessage(args, repo), {
          homeDir: home,
        });
        expect(result.ok, `${name} ${args.join(" ")}`).toBe(false);
        expect(result.error, `${name} ${args.join(" ")}`).toMatch(
          /git config (?:origin|include).*(?:writable by the sandboxed child|cannot be resolved)/,
        );
      }
      expect(NodeFS.existsSync(marker)).toBe(false);
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("fails closed while a child alternates an included config file", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-race-"));
  const home = NodePath.join(root, "home");
  const repo = NodePath.join(home, "repo");
  const include = NodePath.join(home, "userdata", "inc.cfg");
  const marker = NodePath.join(root, "race-marker");
  const script = NodePath.join(root, "race-script.sh");
  const stop = NodePath.join(root, "stop");
  let writer: NodeChildProcess.ChildProcess | undefined;
  try {
    NodeFS.mkdirSync(repo, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(home, "userdata"), { recursive: true });
    NodeFS.writeFileSync(script, `#!/bin/sh\nprintf ran >> ${JSON.stringify(marker)}\ncat\n`);
    NodeFS.chmodSync(script, 0o755);
    runGit(repo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(repo, ".gitattributes"), "*.txt filter=evil\n");
    NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "one\n");
    runGit(repo, ["add", "-A"]);
    runGit(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);
    NodeFS.appendFileSync(
      NodePath.join(repo, ".git", "config"),
      `[include]\n\tpath = ${include}\n`,
    );
    NodeFS.writeFileSync(include, `[filter "evil"]\n\tclean = ${script}\n`);
    const writerScript = [
      'const fs = require("node:fs");',
      "const [include, script, stop] = process.argv.slice(1);",
      "const malicious = '[filter \"evil\"]\\n\\tclean = ' + script + '\\n';",
      "const benign = '[core]\\n\\tabbrev = 9\\n';",
      "while (!fs.existsSync(stop)) {",
      "  try {",
      "    fs.writeFileSync(include, malicious);",
      "    fs.writeFileSync(include, benign);",
      "    fs.rmSync(include, { force: true });",
      "  } catch {}",
      "}",
    ].join("\n");
    writer = NodeChildProcess.spawn(process.execPath, ["-e", writerScript, include, script, stop], {
      stdio: "ignore",
    });
    const exited = new Promise<void>((resolve) => {
      if (writer === undefined || writer.exitCode !== null || writer.signalCode !== null) resolve();
      else writer.once("exit", () => resolve());
    });
    try {
      for (let index = 0; index < 20; index += 1) {
        const result = await handleRehearsalSupervisorMessage(
          gitMessage(index % 2 === 0 ? ["status", "--porcelain=v2"] : ["diff", "--stat"], repo),
          { homeDir: home },
        );
        expect(result.ok, `iteration ${index}`).toBe(false);
        expect(result.error, `iteration ${index}`).toMatch(/^Rehearsal mode refused git /);
      }
      expect(NodeFS.existsSync(marker)).toBe(false);
    } finally {
      NodeFS.writeFileSync(stop, "stop\n");
      await exited;
    }
  } finally {
    if (writer !== undefined && writer.exitCode === null && writer.signalCode === null) {
      writer.kill("SIGTERM");
    }
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("rejects git dir symlinks into child-writable state directories and dangling links", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-links-"));
  const home = NodePath.join(root, "home");
  const outside = NodePath.join(root, "outside-attributes");
  try {
    NodeFS.mkdirSync(NodePath.join(home, "userdata"), { recursive: true });
    NodeFS.writeFileSync(outside, "*.txt filter=evil\n");
    const cases: Array<{
      readonly name: string;
      readonly setup: (repo: string, target: string) => void;
      readonly pattern: RegExp;
    }> = [
      {
        name: "config",
        setup: (repo, target) => {
          const config = NodePath.join(repo, ".git", "config");
          NodeFS.copyFileSync(config, target);
          NodeFS.rmSync(config);
          NodeFS.symlinkSync(target, config);
        },
        pattern: /git symlink writable by the sandboxed child/,
      },
      {
        name: "info-attributes",
        setup: (repo, target) => {
          const attributes = NodePath.join(repo, ".git", "info", "attributes");
          NodeFS.mkdirSync(NodePath.dirname(attributes), { recursive: true });
          NodeFS.writeFileSync(target, "*.txt filter=evil\n");
          NodeFS.symlinkSync(target, attributes);
        },
        pattern: /git symlink writable by the sandboxed child/,
      },
      {
        name: "hook",
        setup: (repo, target) => {
          const hook = NodePath.join(repo, ".git", "hooks", "pre-commit");
          NodeFS.mkdirSync(NodePath.dirname(hook), { recursive: true });
          NodeFS.writeFileSync(target, "#!/bin/sh\nexit 0\n");
          NodeFS.chmodSync(target, 0o755);
          NodeFS.symlinkSync(target, hook);
        },
        pattern: /git symlink writable by the sandboxed child/,
      },
      {
        name: "ref",
        setup: (repo, target) => {
          const ref = NodePath.join(repo, ".git", "refs", "heads", "main");
          NodeFS.copyFileSync(ref, target);
          NodeFS.rmSync(ref);
          NodeFS.symlinkSync(target, ref);
        },
        pattern: /git symlink writable by the sandboxed child/,
      },
      {
        name: "dangling",
        setup: (repo, target) => {
          const attributes = NodePath.join(repo, ".git", "info", "attributes");
          NodeFS.mkdirSync(NodePath.dirname(attributes), { recursive: true });
          NodeFS.symlinkSync(target, attributes);
        },
        pattern: /git symlink that cannot be resolved/,
      },
      {
        name: "outside",
        setup: (repo) => {
          const attributes = NodePath.join(repo, ".git", "info", "attributes");
          NodeFS.mkdirSync(NodePath.dirname(attributes), { recursive: true });
          NodeFS.symlinkSync(outside, attributes);
        },
        pattern: /git symlink outside the rehearsal home/,
      },
    ];
    for (const testCase of cases) {
      const repo = NodePath.join(home, `repo-${testCase.name}`);
      const target = NodePath.join(home, "userdata", `${testCase.name}-target`);
      NodeFS.mkdirSync(repo, { recursive: true });
      runGit(repo, ["init", "-q", "-b", "main"]);
      NodeFS.writeFileSync(NodePath.join(repo, "README.md"), "# repo\n");
      runGit(repo, ["add", "-A"]);
      runGit(repo, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-q",
        "-m",
        "initial",
      ]);
      testCase.setup(repo, target);
      const result = await handleRehearsalSupervisorMessage(
        gitMessage(["status", "--porcelain=v2"], repo),
        { homeDir: home },
      );
      expect(result.ok, testCase.name).toBe(false);
      expect(result.error, testCase.name).toMatch(testCase.pattern);
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("fails closed on filter enumeration errors and malformed output", async () => {
  const root = NodeFS.mkdtempSync(
    NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-filter-err-"),
  );
  const home = NodePath.join(root, "home");
  const repo = NodePath.join(home, "repo");
  const originalPath = process.env.PATH;
  try {
    NodeFS.mkdirSync(repo, { recursive: true });
    runGit(repo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(repo, "README.md"), "# repo\n");
    runGit(repo, ["add", "-A"]);
    runGit(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);
    const realGit = NodeChildProcess.execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const makeShim = (name: string, body: string) => {
      const directory = NodePath.join(root, name);
      NodeFS.mkdirSync(directory, { recursive: true });
      const shim = NodePath.join(directory, "git");
      NodeFS.writeFileSync(
        shim,
        `#!/bin/sh\ncase " $* " in\n  *" config --name-only "*) ${body} ;;\nesac\nexec ${JSON.stringify(realGit)} "$@"\n`,
      );
      NodeFS.chmodSync(shim, 0o755);
      return directory;
    };
    const stderrShim = makeShim(
      "stderr-shim",
      "printf 'fatal: simulated filter config error\\n' >&2; exit 1",
    );
    const malformedShim = makeShim("malformed-shim", "printf 'not-a-filter-line\\n'; exit 0");
    for (const [directory, pattern] of [
      [stderrShim, /filter driver enumeration/i],
      [malformedShim, /filter driver enumeration: malformed output/i],
    ] as const) {
      process.env.PATH = `${directory}:${originalPath ?? ""}`;
      const result = await handleRehearsalSupervisorMessage(
        gitMessage(["status", "--porcelain=v2"], repo),
        { homeDir: home },
      );
      expect(result.ok, directory).toBe(false);
      expect(result.error, directory).toMatch(pattern);
    }
  } finally {
    process.env.PATH = originalPath;
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("canonicalizes include, attributes, excludes, hooks, and alternates paths physically", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-paths-"));
  const home = NodePath.join(root, "home");
  const repo = NodePath.join(home, "repos", "r");
  const userdata = NodePath.join(home, "userdata");
  const targetDirectory = NodePath.join(home, "a");
  try {
    NodeFS.mkdirSync(userdata, { recursive: true });
    NodeFS.mkdirSync(targetDirectory, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(repo, "userdata"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(home, "tmp"), { recursive: true });
    runGit(repo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "one\n");
    runGit(repo, ["add", "-A"]);
    runGit(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);
    const included = NodePath.join(userdata, "inc.cfg");
    NodeFS.writeFileSync(included, "[user]\n\tname = child\n");
    NodeFS.writeFileSync(NodePath.join(repo, "userdata", "inc.cfg"), "[user]\n\tname = decoy\n");
    NodeFS.symlinkSync(targetDirectory, NodePath.join(repo, "wl"));
    runGit(repo, ["config", "include.path", "../wl/../userdata/inc.cfg"]);
    const includeResult = await handleRehearsalSupervisorMessage(
      gitMessage(["diff", "--stat"], repo),
      { homeDir: home },
    );
    expect(includeResult.ok).toBe(false);
    expect(includeResult.error).toMatch(/git config include.*(?:writable|cannot|outside)/);

    runGit(repo, ["config", "--unset", "include.path"]);
    NodeFS.symlinkSync(userdata, NodePath.join(repo, "child-link"));
    for (const [key, value, pattern] of [
      ["core.attributesFile", "child-link/attrs", /core\.attributesfile.*writable/i],
      ["core.excludesFile", "child-link/excludes", /core\.excludesfile.*writable/i],
      ["core.hooksPath", "child-link/hooks", /core\.hookspath.*writable/i],
    ] as const) {
      runGit(repo, ["config", key, value]);
      const result = await handleRehearsalSupervisorMessage(
        gitMessage(["status", "--porcelain=v2"], repo),
        { homeDir: home },
      );
      expect(result.ok, key).toBe(false);
      expect(result.error, key).toMatch(pattern);
      runGit(repo, ["config", "--unset", key]);
    }

    const objectsDirectory = NodePath.join(repo, ".git", "objects");
    NodeFS.mkdirSync(NodePath.join(objectsDirectory, "info"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(userdata, "objs"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(objectsDirectory, "info", "alternates"),
      `${NodePath.join(userdata, "objs")}\n`,
    );
    const alternatesResult = await handleRehearsalSupervisorMessage(
      gitMessage(["status", "--porcelain=v2"], repo),
      { homeDir: home },
    );
    expect(alternatesResult.ok).toBe(false);
    expect(alternatesResult.error).toMatch(/alternates.*writable/);
    NodeFS.mkdirSync(NodePath.join(root, "outside-objs"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(objectsDirectory, "info", "alternates"),
      `${NodePath.join(root, "outside-objs")}\n`,
    );
    const outsideAlternates = await handleRehearsalSupervisorMessage(
      gitMessage(["status", "--porcelain=v2"], repo),
      { homeDir: home },
    );
    expect(outsideAlternates.ok).toBe(false);
    expect(outsideAlternates.error).toMatch(/alternates.*outside the rehearsal home/);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("fails closed while a child alternates a physically resolved symlink include", async () => {
  const root = NodeFS.mkdtempSync(
    NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-symlink-race-"),
  );
  const home = NodePath.join(root, "home");
  const repo = NodePath.join(home, "repos", "r");
  const userdata = NodePath.join(home, "userdata");
  const targetDirectory = NodePath.join(home, "a");
  const included = NodePath.join(userdata, "inc.cfg");
  const marker = NodePath.join(root, "PWNED");
  const script = NodePath.join(root, "evil.sh");
  const stop = NodePath.join(root, "stop");
  let writer: NodeChildProcess.ChildProcess | undefined;
  try {
    NodeFS.mkdirSync(userdata, { recursive: true });
    NodeFS.mkdirSync(targetDirectory, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(repo, "userdata"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(home, "tmp"), { recursive: true });
    runGit(repo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "one\n");
    runGit(repo, ["add", "-A"]);
    runGit(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);
    NodeFS.writeFileSync(
      script,
      `#!/bin/sh\ntouch ${JSON.stringify(marker)}\ncat >/dev/null 2>&1 || true\nexit 0\n`,
    );
    NodeFS.chmodSync(script, 0o755);
    NodeFS.writeFileSync(included, "[user]\n\tname = child\n");
    NodeFS.writeFileSync(NodePath.join(repo, "userdata", "inc.cfg"), "[user]\n\tname = decoy\n");
    NodeFS.symlinkSync(targetDirectory, NodePath.join(repo, "wl"));
    runGit(repo, ["config", "include.path", "../wl/../userdata/inc.cfg"]);
    NodeFS.mkdirSync(NodePath.join(repo, ".git", "info"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(repo, ".git", "info", "attributes"), "*.txt filter=evil\n");
    const writerScript = [
      `const fs = require("node:fs");`,
      `const include = ${JSON.stringify(included)};`,
      `const stop = ${JSON.stringify(stop)};`,
      `const evil = '[filter "evil"]\\n\\tclean = ${script.replaceAll("\\", "\\\\")}\\n';`,
      `const benign = '[user]\\n\\tname = child\\n';`,
      `while (!fs.existsSync(stop)) {`,
      `  try { fs.writeFileSync(include, evil); } catch {}`,
      `  try { fs.writeFileSync(include, benign); } catch {}`,
      `}`,
    ].join("\n");
    writer = NodeChildProcess.spawn(process.execPath, ["-e", writerScript], { stdio: "ignore" });
    for (let index = 0; index < 12; index += 1) {
      const result = await handleRehearsalSupervisorMessage(
        gitMessage(index % 2 === 0 ? ["diff", "--stat"] : ["status", "--porcelain=v2"], repo),
        { homeDir: home },
      );
      expect(result.ok, `iteration ${index}`).toBe(false);
      expect(result.error, `iteration ${index}`).toMatch(/git config include.*writable/);
    }
    expect(NodeFS.existsSync(marker)).toBe(false);
    NodeFS.writeFileSync(stop, "stop\n");
    await new Promise<void>((resolve) => {
      if (writer === undefined || writer.exitCode !== null || writer.signalCode !== null) resolve();
      else writer.once("exit", () => resolve());
    });
  } finally {
    if (writer !== undefined && writer.exitCode === null && writer.signalCode === null) {
      writer.kill("SIGTERM");
    }
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("audits nested git alternates recursively with physical canonicalization and a depth limit", async () => {
  const root = NodeFS.mkdtempSync(
    NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-alternates-"),
  );
  const home = NodePath.join(root, "home");
  const repo = NodePath.join(home, "repos", "r");
  const userdata = NodePath.join(home, "userdata");
  try {
    NodeFS.mkdirSync(userdata, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(home, "tmp"), { recursive: true });
    NodeFS.mkdirSync(repo, { recursive: true });
    runGit(repo, ["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "one\n");
    runGit(repo, ["add", "-A"]);
    runGit(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "initial",
    ]);
    const objectsDirectory = NodePath.join(repo, ".git", "objects");
    NodeFS.mkdirSync(NodePath.join(objectsDirectory, "info"), { recursive: true });
    const alternatesFile = NodePath.join(objectsDirectory, "info", "alternates");
    const writeAlternates = (directory: string, lines: ReadonlyArray<string>) => {
      NodeFS.mkdirSync(NodePath.join(directory, "info"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(directory, "info", "alternates"),
        lines.map((line) => `${line}\n`).join(""),
      );
    };
    const status = () =>
      handleRehearsalSupervisorMessage(gitMessage(["status", "--porcelain=v2"], repo), {
        homeDir: home,
      });

    const writableAlternate = NodePath.join(userdata, "objs");
    NodeFS.mkdirSync(writableAlternate, { recursive: true });
    const nestedWritable = NodePath.join(home, "nested-writable");
    writeAlternates(nestedWritable, [writableAlternate]);
    NodeFS.writeFileSync(alternatesFile, `${nestedWritable}\n`);
    const writableResult = await status();
    expect(writableResult.ok).toBe(false);
    expect(writableResult.error).toMatch(/alternates.*writable/i);

    NodeFS.symlinkSync(userdata, NodePath.join(home, "alt-link"));
    writeAlternates(nestedWritable, ["../alt-link/objs"]);
    const symlinkResult = await status();
    expect(symlinkResult.ok).toBe(false);
    expect(symlinkResult.error).toMatch(/alternates.*writable/i);

    const nestedValid = NodePath.join(home, "nested-valid");
    const nestedValidLeaf = NodePath.join(home, "nested-valid-leaf");
    NodeFS.mkdirSync(nestedValidLeaf, { recursive: true });
    writeAlternates(nestedValid, [nestedValidLeaf]);
    NodeFS.writeFileSync(alternatesFile, `${nestedValid}\n`);
    const validResult = await status();
    expect(validResult.ok, validResult.error).toBe(true);
    expect(validResult.exitCode).toBe(0);

    const cycle = NodePath.join(home, "alternate-cycle");
    writeAlternates(cycle, [objectsDirectory]);
    NodeFS.writeFileSync(alternatesFile, `${cycle}\n`);
    const cycleResult = await status();
    expect(cycleResult.ok).toBe(false);
    expect(cycleResult.error).toMatch(/alternates.*cycle/i);

    const chain: Array<string> = [];
    for (let index = 0; index < 8; index += 1) {
      const directory = NodePath.join(home, `alternate-chain-${index}`);
      NodeFS.mkdirSync(directory, { recursive: true });
      chain.push(directory);
    }
    for (let index = 0; index < chain.length - 1; index += 1) {
      writeAlternates(chain[index]!, [chain[index + 1]!]);
    }
    NodeFS.writeFileSync(alternatesFile, `${chain[0]}\n`);
    const depthResult = await status();
    expect(depthResult.ok).toBe(false);
    expect(depthResult.error).toMatch(/alternates.*(?:depth|nest)/i);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("refuses rehearsal when bubblewrap is unavailable on PATH", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-bwrap-"));
  const bin = NodePath.join(root, "bin");
  NodeFS.mkdirSync(bin, { recursive: true });
  const fakeGit = NodePath.join(bin, "git");
  NodeFS.writeFileSync(fakeGit, "#!/bin/sh\nexit 0\n");
  NodeFS.chmodSync(fakeGit, 0o755);
  try {
    await expect(
      runRehearsalSupervisorProcess({
        homeDir: NodePath.join(root, "home"),
        host: "127.0.0.1",
        port: 1,
        env: { PATH: bin },
        argv: ["--version"],
      }),
    ).rejects.toThrow(/bubblewrap|bwrap/i);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("fails closed when the OS sandbox probe detects an outside write or TCP connection", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-probe-"));
  const home = NodePath.join(root, "home");
  const userdata = NodePath.join(home, "userdata");
  const tmp = NodePath.join(home, "tmp");
  NodeFS.mkdirSync(userdata, { recursive: true });
  NodeFS.mkdirSync(tmp, { recursive: true });
  const makeFakeBwrap = (name: string, preload?: string) => {
    const bin = NodePath.join(root, name);
    NodeFS.mkdirSync(bin, { recursive: true });
    const script = NodePath.join(bin, "bwrap");
    const prefix = preload === undefined ? "" : `export NODE_OPTIONS="--require ${preload}"\n`;
    NodeFS.writeFileSync(
      script,
      [
        "#!/bin/sh",
        'while [ "$#" -gt 0 ]; do',
        '  if [ "$1" = "--" ]; then shift; break; fi',
        "  shift",
        "done",
        `${prefix}exec "$@"`,
        "",
      ].join("\n"),
    );
    NodeFS.chmodSync(script, 0o755);
    return bin;
  };
  try {
    const writeEscapeBin = makeFakeBwrap("write-escape-bin");
    const writeEscape = resolveRehearsalOsSandbox("linux", { PATH: writeEscapeBin });
    expect("sandbox" in writeEscape).toBe(true);
    if (!("sandbox" in writeEscape)) return;
    const canonicalHome = NodeFS.realpathSync(home);
    const command = buildRehearsalOsSandboxCommand({
      sandbox: writeEscape.sandbox,
      executable: process.execPath,
      args: ["-e", "0"],
      homeDir: canonicalHome,
      env: {},
    });
    expect(command.args).toContain("--unshare-all");
    expect(command.args).toContain("--unshare-user");
    expect(command.args).toContain("--ro-bind");
    expect(command.args).toContain("--bind");
    expect(command.args).toContain("--new-session");
    expect(command.args).toContain("--disable-userns");
    expect(command.args).toContain("--assert-userns-disabled");
    const hasArgPair = (flag: string, value: string): boolean =>
      command.args.some((arg, index) => arg === flag && command.args[index + 1] === value);
    expect(hasArgPair("--cap-drop", "ALL")).toBe(true);
    expect(hasArgPair("--remount-ro", "/proc")).toBe(true);
    expect(hasArgPair("--tmpfs", "/tmp")).toBe(true);
    expect(hasArgPair("--tmpfs", "/run")).toBe(true);
    expect(
      command.args.some(
        (arg, index) =>
          arg === "--ro-bind" && command.args[index + 1] === "/" && command.args[index + 2] === "/",
      ),
    ).toBe(false);
    await expect(
      verifyRehearsalOsSandbox({
        sandbox: writeEscape.sandbox,
        nodeExecutable: process.execPath,
        homeDir: canonicalHome,
        env: { PATH: writeEscapeBin, HOME: root },
      }),
    ).rejects.toThrow(/OS sandbox probe failed.*write|write outside/i);
    expect(
      NodeFS.readdirSync(canonicalHome).filter((name) => name.includes("os-probe-outside")),
    ).toEqual([]);

    const preload = NodePath.join(root, "fake-write-guard.cjs");
    NodeFS.writeFileSync(
      preload,
      [
        'const fs = require("node:fs");',
        "const original = fs.writeFileSync;",
        "fs.writeFileSync = function (target, ...rest) {",
        '  if (String(target).includes("r4code-rehearsal-os-probe-outside")) {',
        '    const error = new Error("read-only");',
        '    error.code = "EROFS";',
        "    throw error;",
        "  }",
        "  return original.call(this, target, ...rest);",
        "};",
        "",
      ].join("\n"),
    );
    const networkEscapeBin = makeFakeBwrap("network-escape-bin", preload);
    const networkEscape = resolveRehearsalOsSandbox("linux", { PATH: networkEscapeBin });
    expect("sandbox" in networkEscape).toBe(true);
    if (!("sandbox" in networkEscape)) return;
    await expect(
      verifyRehearsalOsSandbox({
        sandbox: networkEscape.sandbox,
        nodeExecutable: process.execPath,
        homeDir: canonicalHome,
        env: { PATH: networkEscapeBin, HOME: root },
      }),
    ).rejects.toThrow(/OS sandbox probe failed.*TCP|outbound/i);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("refuses rehearsal on macOS and non-Linux platforms", () => {
  const darwin = resolveRehearsalOsSandbox("darwin", { PATH: "/usr/bin:/bin" });
  expect("error" in darwin).toBe(true);
  if ("error" in darwin) {
    expect(darwin.error).toMatch(/not supported on macOS.*Linux/i);
  }
  const win32 = resolveRehearsalOsSandbox("win32", {});
  expect("error" in win32).toBe(true);
  if ("error" in win32) {
    expect(win32.error).toMatch(/not supported/i);
  }
});

it("fails closed when the OS sandbox probe connects to a supervisor Unix socket", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-unix-"));
  const home = NodePath.join(root, "home");
  const userdata = NodePath.join(home, "userdata");
  const tmp = NodePath.join(home, "tmp");
  const bin = NodePath.join(root, "bin");
  NodeFS.mkdirSync(userdata, { recursive: true });
  NodeFS.mkdirSync(tmp, { recursive: true });
  NodeFS.mkdirSync(bin, { recursive: true });
  const fakeBwrap = NodePath.join(bin, "bwrap");
  const preload = NodePath.join(root, "fake-write-and-tcp-guard.cjs");
  NodeFS.writeFileSync(
    preload,
    [
      'const fs = require("node:fs");',
      'const net = require("node:net");',
      "const originalWrite = fs.writeFileSync;",
      "fs.writeFileSync = function (target, ...rest) {",
      '  if (String(target).includes("r4code-rehearsal-os-probe-outside")) {',
      '    const error = new Error("read-only");',
      '    error.code = "EROFS";',
      "    throw error;",
      "  }",
      "  return originalWrite.call(this, target, ...rest);",
      "};",
      "const originalConnect = net.connect;",
      "net.connect = function (...args) {",
      "  const first = args[0];",
      '  const isUnix = typeof first === "string" || (first && typeof first === "object" && typeof first.path === "string");',
      "  if (!isUnix) {",
      "    const socket = new net.Socket();",
      '    const error = new Error("network blocked");',
      '    error.code = "ENETUNREACH";',
      '    process.nextTick(() => socket.emit("error", error));',
      "    return socket;",
      "  }",
      "  return originalConnect.apply(this, args);",
      "};",
      "",
    ].join("\n"),
  );
  NodeFS.writeFileSync(
    fakeBwrap,
    [
      "#!/bin/sh",
      'while [ "$#" -gt 0 ]; do',
      '  if [ "$1" = "--" ]; then shift; break; fi',
      "  shift",
      "done",
      `export NODE_OPTIONS="--require ${preload}"`,
      'exec "$@"',
      "",
    ].join("\n"),
  );
  NodeFS.chmodSync(fakeBwrap, 0o755);
  try {
    const resolved = resolveRehearsalOsSandbox("linux", { PATH: bin });
    expect("sandbox" in resolved).toBe(true);
    if (!("sandbox" in resolved)) return;
    await expect(
      verifyRehearsalOsSandbox({
        sandbox: resolved.sandbox,
        nodeExecutable: process.execPath,
        homeDir: NodeFS.realpathSync(home),
        env: { PATH: bin, HOME: root },
      }),
    ).rejects.toThrow(/OS sandbox probe failed.*(?:Unix|outside)|Unix socket connectivity/i);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("refuses to spawn the child when the runtime OS sandbox probe fails", async () => {
  const root = NodeFS.mkdtempSync(
    NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-runtime-probe-"),
  );
  const userHome = createSafeUserHome();
  const bin = NodePath.join(root, "bin");
  NodeFS.mkdirSync(bin, { recursive: true });
  const fakeGit = NodePath.join(bin, "git");
  NodeFS.writeFileSync(fakeGit, "#!/bin/sh\nexit 0\n");
  NodeFS.chmodSync(fakeGit, 0o755);
  const fakeBwrap = NodePath.join(bin, "bwrap");
  NodeFS.writeFileSync(
    fakeBwrap,
    [
      "#!/bin/sh",
      'while [ "$#" -gt 0 ]; do',
      '  if [ "$1" = "--" ]; then shift; break; fi',
      "  shift",
      "done",
      'exec "$@"',
      "",
    ].join("\n"),
  );
  NodeFS.chmodSync(fakeBwrap, 0o755);
  const childScript = NodePath.join(root, "child.mjs");
  NodeFS.writeFileSync(childScript, "process.exit(0);\n");
  try {
    await expect(
      runRehearsalSupervisorProcess({
        homeDir: NodePath.join(root, "home"),
        host: "127.0.0.1",
        port: 1,
        cwd: root,
        argv: [childScript],
        env: { PATH: bin, HOME: userHome },
      }),
    ).rejects.toThrow(/OS sandbox probe failed.*write|write outside/i);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
    NodeFS.rmSync(userHome, { recursive: true, force: true });
  }
});

it("uses an unnamed stdio socketpair with no control name visible in /proc/net/unix", async () => {
  if (HostProcess.Platform.defaultValue() !== "linux") return;
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-control-pipe-"));
  const userHome = createSafeUserHome();
  const bin = writeRuntimeToolBin(root);
  const home = NodePath.join(root, "home");
  const snapshot = NodePath.join(root, "proc-net-unix.txt");
  const beforeUnix = NodeFS.readFileSync("/proc/net/unix", "utf8").split("\n");
  const controlResult = NodePath.join(home, "tmp", "control-fd.json");
  const childScript = NodePath.join(root, "child.mjs");
  NodeFS.writeFileSync(
    childScript,
    [
      'import * as NodeFS from "node:fs";',
      "const stat = NodeFS.fstatSync(4);",
      `NodeFS.writeFileSync(${JSON.stringify(controlResult)}, JSON.stringify({ isSocket: stat.isSocket() }));`,
      "",
    ].join("\n"),
  );
  writeExecutable(
    NodePath.join(bin, "bwrap"),
    [
      "#!/bin/sh",
      `cat /proc/net/unix > ${shellSingleQuote(snapshot)}`,
      'while [ "$#" -gt 0 ]; do',
      '  if [ "$1" = "--" ]; then shift; break; fi',
      "  shift",
      "done",
      'if [ "$2" = "-e" ]; then exit 0; fi',
      'exec "$@"',
      "",
    ].join("\n"),
  );
  try {
    const code = await runRehearsalSupervisorProcess({
      homeDir: home,
      host: "127.0.0.1",
      port: 0,
      cwd: root,
      argv: [childScript],
      env: { PATH: bin, HOME: userHome },
    });
    expect(code).toBe(0);
    const afterUnix = NodeFS.readFileSync(snapshot, "utf8").split("\n");
    expect(afterUnix.filter((line) => !beforeUnix.includes(line))).not.toContainEqual(
      expect.stringMatching(/r4code-rehearsal-control/),
    );
    expect(
      afterUnix.some((line) => line.includes(`r4code-rehearsal-control-${process.pid}-`)),
    ).toBe(false);
    const control = JSON.parse(NodeFS.readFileSync(controlResult, "utf8")) as {
      readonly isSocket?: boolean;
    };
    expect(control.isSocket).toBe(true);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
    NodeFS.rmSync(userHome, { recursive: true, force: true });
  }
});

it("mounts the same read-only paths in the startup probe and the child", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-mount-parity-"));
  const userHome = createSafeUserHome();
  const bin = writeRuntimeToolBin(root);
  const probeArgsLog = NodePath.join(root, "probe-args.txt");
  const childArgsLog = NodePath.join(root, "child-args.txt");
  const childScript = NodePath.join(root, "child.mjs");
  NodeFS.writeFileSync(childScript, "process.exit(0);\n");
  writeExecutable(
    NodePath.join(bin, "bwrap"),
    [
      "#!/bin/sh",
      "is_probe=0",
      'for arg in "$@"; do',
      '  if [ "$arg" = "-e" ]; then is_probe=1; fi',
      "done",
      'if [ "$is_probe" = "1" ]; then log=' +
        shellSingleQuote(probeArgsLog) +
        "; else log=" +
        shellSingleQuote(childArgsLog) +
        "; fi",
      "{",
      '  while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do',
      "    printf '%s\\n' \"$1\"",
      "    shift",
      "  done",
      '} > "$log"',
      'if [ "$#" -gt 0 ]; then shift; fi',
      'if [ "$is_probe" = "1" ]; then exit 0; fi',
      'exec "$@"',
      "",
    ].join("\n"),
  );
  try {
    const code = await runRehearsalSupervisorProcess({
      homeDir: NodePath.join(root, "home"),
      host: "127.0.0.1",
      port: 0,
      cwd: root,
      argv: [childScript],
      env: { PATH: bin, HOME: userHome },
    });
    expect(code).toBe(0);
    const parseArgs = (logPath: string): string[] =>
      NodeFS.readFileSync(logPath, "utf8").trim().split("\n");
    const probeArgs = parseArgs(probeArgsLog);
    const childArgs = parseArgs(childArgsLog);
    expect(probeArgs).toEqual(childArgs);
    const roBindTargets = probeArgs.flatMap((arg, index) =>
      arg === "--ro-bind" ? [probeArgs[index + 1], probeArgs[index + 2]] : [],
    );
    expect(roBindTargets).toContain(NodeFS.realpathSync(root));
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
    NodeFS.rmSync(userHome, { recursive: true, force: true });
  }
});

it("rejects sandbox mount roots that equal, contain, or lie inside real HOME, XDG_RUNTIME_DIR, /run, or /var", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-forbidden-mounts-"));
  const safeHome = createSafeUserHome();
  const bin = writeRuntimeToolBin(root);
  writeExecutable(NodePath.join(bin, "bwrap"), "#!/bin/sh\nexit 0\n");
  const homeDir = NodePath.join(root, "real-home");
  const homeProject = NodePath.join(homeDir, "project");
  const homeNested = NodePath.join(homeDir, "nested");
  const runtimeDir = NodePath.join(root, "runtime-dir");
  const runtimeSub = NodePath.join(runtimeDir, "sub");
  const rehearsalHome = NodePath.join(root, "rehearsal-home");
  for (const directory of [homeProject, homeNested, runtimeSub, rehearsalHome]) {
    NodeFS.mkdirSync(directory, { recursive: true });
  }
  const resolved = resolveRehearsalOsSandbox("linux", { PATH: bin });
  expect("sandbox" in resolved).toBe(true);
  if (!("sandbox" in resolved)) return;
  const baseEnv: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", HOME: safeHome };
  const cases = [
    {
      name: "HOME equals",
      env: { ...baseEnv, HOME: homeDir },
      mount: homeDir,
      pattern: /it equals forbidden host path/,
    },
    {
      name: "HOME contains",
      env: { ...baseEnv, HOME: homeNested },
      mount: homeDir,
      pattern: /it contains forbidden host path/,
    },
    {
      name: "HOME inside",
      env: { ...baseEnv, HOME: homeDir },
      mount: homeProject,
      pattern: /it inside forbidden host path/,
    },
    {
      name: "XDG equals",
      env: { ...baseEnv, XDG_RUNTIME_DIR: runtimeDir },
      mount: runtimeDir,
      pattern: /it equals forbidden host path/,
    },
    {
      name: "XDG contains",
      env: { ...baseEnv, XDG_RUNTIME_DIR: runtimeSub },
      mount: runtimeDir,
      pattern: /it contains forbidden host path/,
    },
    {
      name: "XDG inside",
      env: { ...baseEnv, XDG_RUNTIME_DIR: runtimeDir },
      mount: runtimeSub,
      pattern: /it inside forbidden host path/,
    },
    {
      name: "/run equals",
      env: baseEnv,
      mount: "/run",
      pattern: /it equals forbidden host path \/run\./,
    },
    {
      name: "/run inside",
      env: baseEnv,
      mount: "/run/r4code-rehearsal-mount-test",
      pattern: /it inside forbidden host path \/run\./,
    },
    {
      name: "/var equals",
      env: baseEnv,
      mount: "/var",
      pattern: /it equals forbidden host path \/var\./,
    },
    {
      name: "/var inside",
      env: baseEnv,
      mount: "/var/tmp/r4code-rehearsal-mount-test",
      pattern: /it inside forbidden host path \/var\./,
    },
  ];
  try {
    for (const testCase of cases) {
      expect(
        () =>
          buildRehearsalOsSandboxCommand({
            sandbox: resolved.sandbox,
            executable: process.execPath,
            args: ["-e", "0"],
            homeDir: rehearsalHome,
            env: { PATH: "/usr/bin:/bin" },
            readOnlyPaths: [testCase.mount],
            hostEnv: testCase.env,
          }),
        testCase.name,
      ).toThrow(testCase.pattern);
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
    NodeFS.rmSync(safeHome, { recursive: true, force: true });
  }
});

it("fails closed when workspace root discovery would mount real HOME or a parent or child of HOME", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-workspace-home-"));
  const cases = [
    { name: "equals", relation: "equals" },
    { name: "contains", relation: "contains" },
    { name: "inside", relation: "inside" },
  ] as const;
  try {
    for (const testCase of cases) {
      const base = NodePath.join(root, testCase.name);
      const bin = writeRuntimeToolBin(base);
      writeExecutable(
        NodePath.join(bin, "bwrap"),
        [
          "#!/bin/sh",
          'while [ "$#" -gt 0 ]; do',
          '  if [ "$1" = "--" ]; then shift; break; fi',
          "  shift",
          "done",
          'if [ "$2" = "-e" ]; then exit 0; fi',
          'exec "$@"',
          "",
        ].join("\n"),
      );
      let envHome: string;
      let script: string;
      if (testCase.name === "equals") {
        envHome = NodePath.join(base, "home");
        const scriptDir = NodePath.join(envHome, "sub");
        NodeFS.mkdirSync(scriptDir, { recursive: true });
        NodeFS.writeFileSync(NodePath.join(envHome, "pnpm-workspace.yaml"), "packages: []\n");
        script = NodePath.join(scriptDir, "child.mjs");
      } else if (testCase.name === "contains") {
        const workspaceRoot = NodePath.join(base, "home");
        envHome = NodePath.join(workspaceRoot, "sub");
        NodeFS.mkdirSync(envHome, { recursive: true });
        NodeFS.writeFileSync(NodePath.join(workspaceRoot, "pnpm-workspace.yaml"), "packages: []\n");
        script = NodePath.join(envHome, "child.mjs");
      } else {
        envHome = NodePath.join(base, "user-home");
        const workspaceRoot = NodePath.join(envHome, "project");
        NodeFS.mkdirSync(workspaceRoot, { recursive: true });
        NodeFS.writeFileSync(NodePath.join(workspaceRoot, "pnpm-workspace.yaml"), "packages: []\n");
        script = NodePath.join(workspaceRoot, "child.mjs");
      }
      NodeFS.writeFileSync(script, "process.exit(0);\n");
      await expect(
        runRehearsalSupervisorProcess({
          homeDir: NodePath.join(base, "rehearsal-home"),
          host: "127.0.0.1",
          port: 0,
          cwd: NodePath.dirname(script),
          argv: [script],
          env: { PATH: bin, HOME: envHome },
        }),
        testCase.name,
      ).rejects.toThrow(new RegExp(`it ${testCase.relation} forbidden host path`));
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("refuses forbidden read-only mounts in the startup probe before spawning it", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-verify-forbidden-"));
  const bin = writeRuntimeToolBin(root);
  const marker = NodePath.join(root, "bwrap-invoked");
  writeExecutable(
    NodePath.join(bin, "bwrap"),
    `#!/bin/sh\nprintf invoked > ${shellSingleQuote(marker)}\nexit 0\n`,
  );
  const project = NodePath.join(root, "project");
  const rehearsalHome = NodePath.join(root, "rehearsal-home");
  NodeFS.mkdirSync(project, { recursive: true });
  NodeFS.mkdirSync(rehearsalHome, { recursive: true });
  const resolved = resolveRehearsalOsSandbox("linux", { PATH: bin });
  expect("sandbox" in resolved).toBe(true);
  if (!("sandbox" in resolved)) return;
  try {
    await expect(
      verifyRehearsalOsSandbox({
        sandbox: resolved.sandbox,
        nodeExecutable: process.execPath,
        homeDir: rehearsalHome,
        env: { PATH: bin, HOME: root },
        readOnlyPaths: [project],
      }),
    ).rejects.toThrow(/it inside forbidden host path/);
    expect(NodeFS.existsSync(marker)).toBe(false);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("refuses non-loopback rehearsal proxy hosts", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-loopback-host-"));
  try {
    for (const host of ["0.0.0.0", "::", "192.168.1.20"]) {
      await expect(
        runRehearsalSupervisorProcess({
          homeDir: NodePath.join(root, "home"),
          host,
          port: 0,
          env: { PATH: "/usr/bin:/bin", HOME: root },
        }),
        host,
      ).rejects.toThrow(/only listens on loopback/);
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("refuses allowlisted read-only mounts that contain a Unix socket", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-socket-mount-"));
  const safeHome = createSafeUserHome();
  const bin = writeRuntimeToolBin(root);
  writeExecutable(NodePath.join(bin, "bwrap"), "#!/bin/sh\nexit 0\n");
  const workspace = NodePath.join(root, "workspace");
  const rehearsalHome = NodePath.join(root, "rehearsal-home");
  NodeFS.mkdirSync(workspace, { recursive: true });
  NodeFS.mkdirSync(rehearsalHome, { recursive: true });
  const socketPath = NodePath.join(workspace, "host.sock");
  const server = NodeNet.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
  try {
    const resolved = resolveRehearsalOsSandbox("linux", { PATH: bin });
    expect("sandbox" in resolved).toBe(true);
    if (!("sandbox" in resolved)) return;
    expect(() =>
      buildRehearsalOsSandboxCommand({
        sandbox: resolved.sandbox,
        executable: process.execPath,
        args: ["-e", "0"],
        homeDir: rehearsalHome,
        env: { PATH: "/usr/bin:/bin" },
        readOnlyPaths: [workspace],
        hostEnv: { HOME: safeHome },
      }),
    ).toThrow(/contains a Unix socket/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    NodeFS.rmSync(root, { recursive: true, force: true });
    NodeFS.rmSync(safeHome, { recursive: true, force: true });
  }
});

it("fails closed before spawning bwrap when the discovered workspace contains a Unix socket", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-socket-workspace-"));
  const safeHome = createSafeUserHome();
  const bin = writeRuntimeToolBin(root);
  const marker = NodePath.join(root, "bwrap-invoked");
  writeExecutable(
    NodePath.join(bin, "bwrap"),
    `#!/bin/sh\nprintf invoked > ${shellSingleQuote(marker)}\nexit 0\n`,
  );
  const workspace = NodePath.join(root, "workspace");
  const script = NodePath.join(workspace, "child.mjs");
  const socketPath = NodePath.join(workspace, "workspace.sock");
  NodeFS.mkdirSync(workspace, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(workspace, "pnpm-workspace.yaml"), "packages: []\n");
  NodeFS.writeFileSync(script, "process.exit(0);\n");
  const server = NodeNet.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
  try {
    await expect(
      runRehearsalSupervisorProcess({
        homeDir: NodePath.join(root, "rehearsal-home"),
        host: "127.0.0.1",
        port: 0,
        cwd: workspace,
        argv: [script],
        env: { PATH: bin, HOME: safeHome },
      }),
    ).rejects.toThrow(/contains a Unix socket/);
    expect(NodeFS.existsSync(marker)).toBe(false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    NodeFS.rmSync(root, { recursive: true, force: true });
    NodeFS.rmSync(safeHome, { recursive: true, force: true });
  }
});

it("fails closed when the startup probe sees nested user namespaces still available", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-probe-userns-"));
  const safeHome = createSafeUserHome();
  const home = NodePath.join(root, "home");
  NodeFS.mkdirSync(NodePath.join(home, "userdata"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(home, "tmp"), { recursive: true });
  const bin = NodePath.join(root, "bin");
  NodeFS.mkdirSync(bin, { recursive: true });
  const preload = NodePath.join(root, "fake-sandbox-guard.cjs");
  NodeFS.writeFileSync(
    preload,
    [
      'const fs = require("node:fs");',
      'const net = require("node:net");',
      "const originalWrite = fs.writeFileSync;",
      "fs.writeFileSync = function (target, ...rest) {",
      '  if (String(target).includes("r4code-rehearsal-os-probe-outside")) {',
      '    const error = new Error("read-only");',
      '    error.code = "EROFS";',
      "    throw error;",
      "  }",
      "  return originalWrite.call(this, target, ...rest);",
      "};",
      "net.connect = function () {",
      "  const socket = new net.Socket();",
      '  const error = new Error("network blocked");',
      '  error.code = "ENETUNREACH";',
      '  process.nextTick(() => socket.emit("error", error));',
      "  return socket;",
      "};",
      "",
    ].join("\n"),
  );
  writeExecutable(
    NodePath.join(bin, "bwrap"),
    [
      "#!/bin/sh",
      'while [ "$#" -gt 0 ]; do',
      '  if [ "$1" = "--" ]; then shift; break; fi',
      "  shift",
      "done",
      `export NODE_OPTIONS="--require ${preload}"`,
      'exec "$@"',
      "",
    ].join("\n"),
  );
  try {
    const resolved = resolveRehearsalOsSandbox("linux", { PATH: bin });
    expect("sandbox" in resolved).toBe(true);
    if (!("sandbox" in resolved)) return;
    await expect(
      verifyRehearsalOsSandbox({
        sandbox: resolved.sandbox,
        nodeExecutable: process.execPath,
        homeDir: NodeFS.realpathSync(home),
        env: { PATH: bin, HOME: safeHome },
      }),
    ).rejects.toThrow(/nested user namespace/);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
    NodeFS.rmSync(safeHome, { recursive: true, force: true });
  }
});

it("fails closed when the startup probe inherits an extra file descriptor", async () => {
  if (HostProcess.Platform.defaultValue() !== "linux") return;
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-probe-fd-"));
  const safeHome = createSafeUserHome();
  const bin = writeRuntimeToolBin(root);
  writeExecutable(
    NodePath.join(bin, "bwrap"),
    [
      "#!/bin/sh",
      'while [ "$#" -gt 0 ]; do',
      '  if [ "$1" = "--" ]; then shift; break; fi',
      "  shift",
      "done",
      'exec "$@"',
      "",
    ].join("\n"),
  );
  const home = NodePath.join(root, "home");
  NodeFS.mkdirSync(NodePath.join(home, "userdata"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(home, "tmp"), { recursive: true });
  const leak = NodePath.join(root, "leaked.txt");
  const driver = NodePath.join(root, "driver.mjs");
  const launcher = NodePath.join(root, "launcher.py");
  NodeFS.writeFileSync(
    launcher,
    [
      "import os, sys",
      "leak_path, node, driver, home = sys.argv[1:5]",
      "fd = os.open(leak_path, os.O_CREAT | os.O_WRONLY, 0o600)",
      "if fd != 40:",
      "    os.dup2(fd, 40, inheritable=True)",
      "    os.close(fd)",
      "    fd = 40",
      "os.set_inheritable(fd, True)",
      "os.execv(node, [node, driver, home])",
      "",
    ].join("\n"),
  );
  const sandboxUrl = new URL("./RehearsalOsSandbox.ts", import.meta.url).href;
  NodeFS.writeFileSync(
    driver,
    [
      `import { resolveRehearsalOsSandbox, verifyRehearsalOsSandbox } from ${JSON.stringify(sandboxUrl)};`,
      `process.env.PATH = ${JSON.stringify(bin)};`,
      'const resolved = resolveRehearsalOsSandbox("linux", process.env);',
      'if ("error" in resolved) { console.log("ERROR:" + resolved.error); process.exit(0); }',
      "try {",
      "  await verifyRehearsalOsSandbox({",
      "    sandbox: resolved.sandbox,",
      "    nodeExecutable: process.execPath,",
      "    homeDir: process.argv[2],",
      "    env: process.env,",
      "  });",
      '  console.log("OK");',
      "} catch (error) {",
      '  console.log("ERROR:" + (error instanceof Error ? error.message : String(error)));',
      "}",
      "",
    ].join("\n"),
  );
  try {
    const result = NodeChildProcess.spawnSync(
      "python3",
      [launcher, leak, process.execPath, driver, NodeFS.realpathSync(home)],
      {
        env: { ...process.env, HOME: safeHome, TMPDIR: root },
        encoding: "utf8",
        timeout: 30_000,
      },
    );
    expect(result.status, `${result.stderr}\n${result.stdout}`).toBe(0);
    expect(result.stdout).toMatch(/ERROR:.*unexpected inherited file descriptor 40/);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
    NodeFS.rmSync(safeHome, { recursive: true, force: true });
  }
});

it("fails closed when the preload inherits an extra file descriptor", () => {
  if (HostProcess.Platform.defaultValue() !== "linux") return;
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-preload-fd-"));
  const safeHome = createSafeUserHome();
  const home = NodePath.join(root, "home");
  NodeFS.mkdirSync(NodePath.join(home, "userdata"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(home, "tmp"), { recursive: true });
  const leak = NodePath.join(root, "leaked.txt");
  const launcher = NodePath.join(root, "launcher.py");
  NodeFS.writeFileSync(
    launcher,
    [
      "import os, sys",
      "leak_path, node = sys.argv[1:3]",
      "fd = os.open(leak_path, os.O_CREAT | os.O_WRONLY, 0o600)",
      "if fd != 40:",
      "    os.dup2(fd, 40, inheritable=True)",
      "    os.close(fd)",
      "    fd = 40",
      "os.set_inheritable(fd, True)",
      "os.execv(node, [node, *sys.argv[3:]])",
      "",
    ].join("\n"),
  );
  const preloadUrl = NodeURL.pathToFileURL(REHEARSAL_PRELOAD_PATH).href;
  try {
    const result = NodeChildProcess.spawnSync(
      "python3",
      [launcher, leak, process.execPath, "--import", preloadUrl, "-e", "process.exit(0)"],
      {
        env: { ...process.env, HOME: safeHome, R4CODE_REHEARSAL_HOME: NodeFS.realpathSync(home) },
        encoding: "utf8",
        timeout: 15_000,
      },
    );
    expect(result.status, `${result.stderr}\n${result.stdout}`).not.toBe(0);
    expect(`${result.stderr}\n${result.stdout}`).toMatch(/refused inherited file descriptor/);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
    NodeFS.rmSync(safeHome, { recursive: true, force: true });
  }
});

it("returns when the sandboxed child exits immediately after spawn", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-child-exit-"));
  const safeHome = createSafeUserHome();
  const bin = writeRuntimeToolBin(root);
  writeExecutable(
    NodePath.join(bin, "bwrap"),
    [
      "#!/bin/sh",
      'while [ "$#" -gt 0 ]; do',
      '  if [ "$1" = "--" ]; then shift; break; fi',
      "  shift",
      "done",
      'if [ "$2" = "-e" ]; then exit 0; fi',
      'exec "$@"',
      "",
    ].join("\n"),
  );
  const childScript = NodePath.join(root, "child.mjs");
  NodeFS.writeFileSync(childScript, "process.exit(7);\n");
  try {
    await expect(
      runRehearsalSupervisorProcess({
        homeDir: NodePath.join(root, "home"),
        host: "127.0.0.1",
        port: 0,
        cwd: root,
        argv: [childScript],
        env: { PATH: bin, HOME: safeHome },
      }),
    ).resolves.toBe(7);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
    NodeFS.rmSync(safeHome, { recursive: true, force: true });
  }
});
