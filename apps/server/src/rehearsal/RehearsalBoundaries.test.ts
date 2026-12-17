// @effect-diagnostics nodeBuiltinImport:off processEnvInEffect:off - git shim test swaps process.env.PATH for the child process.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  allowsRehearsalNetworkRequest,
  buildRehearsalGitInvocation,
  isAllowedRehearsalProcess,
  makeRehearsalFileSystem,
  runRehearsalGitRead,
} from "./RehearsalBoundaries.ts";
import {
  buildRehearsalGitOperationArgs,
  translateRehearsalGitArgs,
  validateRehearsalGitOperation,
} from "./RehearsalGitOperations.ts";
import { makeRehearsalPolicy } from "./RehearsalPolicy.ts";

it.effect(
  "confines filesystem writes to the writable state directories and denies symlink escapes",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "rehearsal-boundaries-" });
      const home = path.join(root, "home");
      const userdata = path.join(home, "userdata");
      const tmp = path.join(home, "tmp");
      const outside = path.join(root, "outside");
      const outsideDeep = path.join(outside, "deep");
      yield* fs.makeDirectory(userdata, { recursive: true });
      yield* fs.makeDirectory(tmp, { recursive: true });
      yield* fs.makeDirectory(outsideDeep, { recursive: true });
      yield* fs.makeDirectory(path.join(outside, "userdata"), { recursive: true });

      const policy = makeRehearsalPolicy({ active: true, homeDir: home });
      const guarded = makeRehearsalFileSystem(fs, policy, path);

      const inside = path.join(userdata, "nested", "state.txt");
      yield* guarded.writeFileString(inside, "inside");
      expect(yield* fs.readFileString(inside)).toBe("inside");
      const temp = path.join(tmp, "scratch.txt");
      yield* guarded.writeFileString(temp, "temp");
      expect(yield* fs.readFileString(temp)).toBe("temp");

      const repo = path.join(home, "repo");
      yield* fs.makeDirectory(repo, { recursive: true });
      const repoFile = path.join(repo, "tracked.txt");
      yield* fs.writeFileString(repoFile, "tracked");
      const repoWrite = yield* guarded
        .writeFileString(path.join(repo, "escape.txt"), "no")
        .pipe(Effect.exit);
      expect(Exit.isFailure(repoWrite)).toBe(true);
      expect(yield* fs.exists(path.join(repo, "escape.txt"))).toBe(false);
      const repoWriteFile = yield* guarded.writeFileString(repoFile, "no").pipe(Effect.exit);
      expect(Exit.isFailure(repoWriteFile)).toBe(true);
      expect(yield* fs.readFileString(repoFile)).toBe("tracked");

      const outsideFile = path.join(outside, "escape.txt");
      const writeOutside = yield* guarded.writeFileString(outsideFile, "no").pipe(Effect.exit);
      expect(Exit.isFailure(writeOutside)).toBe(true);
      expect(yield* fs.exists(outsideFile)).toBe(false);

      const link = path.join(userdata, "link-to-outside");
      yield* fs.symlink(outside, link);
      const symlinkTarget = path.join(link, "symlink.txt");
      const writeSymlink = yield* guarded.writeFileString(symlinkTarget, "no").pipe(Effect.exit);
      expect(Exit.isFailure(writeSymlink)).toBe(true);
      expect(yield* fs.exists(path.join(outside, "symlink.txt"))).toBe(false);

      const danglingLink = path.join(userdata, "dangling-outside");
      yield* fs.symlink(path.join(outside, "missing-target"), danglingLink);
      const danglingWrite = yield* guarded.writeFileString(danglingLink, "no").pipe(Effect.exit);
      expect(Exit.isFailure(danglingWrite)).toBe(true);
      expect(yield* fs.exists(path.join(outside, "missing-target"))).toBe(false);

      const outsideComponent = path.join(home, "s");
      yield* fs.symlink(outsideDeep, outsideComponent);
      const absoluteDotDot = path.join(userdata, "absolute-dotdot");
      yield* fs.symlink(`${home}/s/../userdata/escape.txt`, absoluteDotDot);
      const absoluteWrite = yield* guarded.writeFileString(absoluteDotDot, "no").pipe(Effect.exit);
      expect(Exit.isFailure(absoluteWrite)).toBe(true);
      expect(yield* fs.exists(path.join(outside, "userdata", "escape.txt"))).toBe(false);

      const readable = path.join(outside, "readable.txt");
      yield* fs.writeFileString(readable, "read");
      expect(yield* guarded.readFileString(readable)).toBe("read");
      const hardLinkOutside = yield* guarded
        .link(readable, path.join(userdata, "hardlink.txt"))
        .pipe(Effect.exit);
      expect(Exit.isFailure(hardLinkOutside)).toBe(true);
      const hardLinkRepo = yield* guarded
        .link(repoFile, path.join(userdata, "hardlink-repo.txt"))
        .pipe(Effect.exit);
      expect(Exit.isFailure(hardLinkRepo)).toBe(true);

      const removeOutside = yield* guarded.remove(readable).pipe(Effect.exit);
      expect(Exit.isFailure(removeOutside)).toBe(true);
      expect(yield* fs.exists(readable)).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it("allows only explicit read-only git processes with a per-subcommand option allowlist", () => {
  expect(isAllowedRehearsalProcess("git", ["status", "--porcelain=v2"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["rev-parse", "--show-toplevel"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["log", "--max-count=1", "--oneline"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["log", "--format=%H %s"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["diff", "--stat"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["branch", "--show-current"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["branch", "--list", "feature"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["branch", "--contains", "HEAD", "feature"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["branch", "--sort=-refname", "--list", "feature"])).toBe(
    true,
  );
  expect(isAllowedRehearsalProcess("git", ["branch", "-v"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["symbolic-ref", "--quiet", "HEAD"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["symbolic-ref", "HEAD"])).toBe(true);

  expect(isAllowedRehearsalProcess("git", ["branch", "escaped", "HEAD"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["branch", "--no-track", "--", "escaped", "HEAD"])).toBe(
    false,
  );
  expect(isAllowedRehearsalProcess("git", ["branch", "-v", "escaped", "HEAD"])).toBe(false);
  expect(
    isAllowedRehearsalProcess("git", ["branch", "--format=%(refname)", "escaped", "HEAD"]),
  ).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["branch", "--sort", "--list", "escaped", "HEAD"])).toBe(
    false,
  );
  expect(
    isAllowedRehearsalProcess("git", ["branch", "--format", "--list", "escaped", "HEAD"]),
  ).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["describe", "--dirty"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["describe", "--broken"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["grep", "--recurse-submodules", "pattern"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["branch", "--list", "--", "escaped"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["symbolic-ref", "HEAD", "refs/heads/escaped"])).toBe(
    false,
  );
  expect(isAllowedRehearsalProcess("git", ["symbolic-ref", "--", "HEAD"])).toBe(false);

  expect(isAllowedRehearsalProcess("git", ["-c", "core.fsmonitor=true", "status"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["--exec-path=/tmp", "status"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["--git-dir=/tmp/repo.git", "status"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["--work-tree=/tmp", "status"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["status", "--output=/tmp/status"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["diff", "--ext-diff"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["diff", "--output=/tmp/diff"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["log", "--textconv"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["log", "--show-signature"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["log", "--format=%G?"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["show", "--pretty=%GS"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["cat-file", "--filters", "HEAD:file"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["cat-file", "--textconv", "HEAD:file"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["grep", "-O", "pattern"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["grep", "--open-files-in-pager=cat", "pattern"])).toBe(
    false,
  );
  expect(isAllowedRehearsalProcess("git", ["fetch", "origin"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["pull"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["push"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["worktree", "add", "/tmp/wt"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["config", "--get", "http_unix_socket"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["status", "--unknown-option"])).toBe(false);
  expect(isAllowedRehearsalProcess("codex", ["--version"])).toBe(false);
  expect(isAllowedRehearsalProcess("claude", ["--version"])).toBe(false);
  expect(isAllowedRehearsalProcess("cursor-agent", ["--version"])).toBe(false);
  expect(isAllowedRehearsalProcess("opencode", ["--version"])).toBe(false);
  expect(isAllowedRehearsalProcess("gh", ["auth", "token"])).toBe(false);
  expect(isAllowedRehearsalProcess("/bin/sh", ["-c", "echo hi"])).toBe(false);
  expect(isAllowedRehearsalProcess("node", ["script.ts"])).toBe(false);
});

it("uses typed git operations and rejects raw option injection and output paths", () => {
  for (const args of [
    ["log", "--pretty", "--output=/tmp/OWNED"],
    ["rev-list", "--pretty", "--output=/tmp/OWNED", "HEAD"],
    ["show", "--format", "--output=/tmp/OWNED"],
    ["log", "--pretty=--output=/tmp/OWNED", "HEAD"],
    ["log", "--format=%H", "--output=/tmp/OWNED", "HEAD"],
    ["log", "--format=%G?", "HEAD"],
    ["-c", "core.fsmonitor=true", "status"],
  ]) {
    expect(translateRehearsalGitArgs(args), args.join(" ")).toBeUndefined();
    expect(isAllowedRehearsalProcess("git", args), args.join(" ")).toBe(false);
  }
  const operation = translateRehearsalGitArgs([
    "log",
    "--max-count=1",
    "--format=%H",
    "HEAD",
    "--",
    "--output=/tmp/does-not-write",
  ]);
  expect(operation).toBeDefined();
  const args = buildRehearsalGitOperationArgs(operation!);
  expect(args[0]).toBe("log");
  expect(args.indexOf("--end-of-options")).toBeGreaterThan(-1);
  expect(args.indexOf("--end-of-options")).toBeLessThan(args.indexOf("HEAD"));
  expect(args.lastIndexOf("--")).toBeLessThan(args.indexOf("--output=/tmp/does-not-write"));
  expect(args).not.toContain("--pretty");
  expect(
    validateRehearsalGitOperation({
      command: "log",
      options: [{ name: "format", value: "%H" }],
      revs: ["HEAD"],
    }),
  ).toEqual({
    command: "log",
    options: [{ name: "format", value: "%H" }],
    revs: ["HEAD"],
  });
  const revParseIndex = translateRehearsalGitArgs([
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ]);
  expect(revParseIndex).toBeDefined();
  expect(buildRehearsalGitOperationArgs(revParseIndex!)).toEqual([
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ]);
  const grep = translateRehearsalGitArgs([
    "grep",
    "--untracked",
    "--no-color",
    "-I",
    "-n",
    "-z",
    "-m",
    "10",
    "-F",
    "-e",
    "pattern",
    "--",
    "a.txt",
  ]);
  expect(grep?.pattern).toBe("pattern");
  const grepArgs = buildRehearsalGitOperationArgs(grep!);
  expect(grepArgs).toContain("-epattern");
  expect(grepArgs).toContain("--max-count=10");
  expect(grepArgs.lastIndexOf("--")).toBeLessThan(grepArgs.indexOf("a.txt"));
  const diffZero = translateRehearsalGitArgs(["diff", "--name-only", "--diff-filter=U", "-z"]);
  expect(diffZero).toBeDefined();
  expect(buildRehearsalGitOperationArgs(diffZero!)).toContain("-z");
  for (const bad of [
    { command: "log", options: [{ name: "output", value: "/tmp/OWNED" }], revs: ["HEAD"] },
    {
      command: "log",
      options: [{ name: "format", value: "--output=/tmp/OWNED" }],
      revs: ["HEAD"],
    },
    { command: "log", options: [{ name: "format", value: "%G?" }], revs: ["HEAD"] },
    { command: "log", options: [], revs: ["--output=/tmp/OWNED"] },
    { command: "status", options: [], revs: ["HEAD"] },
  ]) {
    expect(validateRehearsalGitOperation(bad), JSON.stringify(bad)).toBeUndefined();
  }
});

it.effect("hardens git invocations against config, filters, signatures, and caller options", () =>
  Effect.promise(async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-git-"));
    try {
      const repo = NodePath.join(root, "repo");
      NodeFS.mkdirSync(repo, { recursive: true });
      const filterMarker = NodePath.join(root, "filter-ran");
      const diffMarker = NodePath.join(root, "diff-ran");
      const gpgMarker = NodePath.join(root, "gpg-ran");
      const sshGpgMarker = NodePath.join(root, "ssh-gpg-ran");
      const x509GpgMarker = NodePath.join(root, "x509-gpg-ran");
      const script = NodePath.join(root, "evil.sh");
      const writeScript = (path: string, marker: string) =>
        NodeFS.writeFileSync(
          path,
          `#!/bin/sh\necho ran >> "${marker}"\ncat >/dev/null 2>&1 || true\nexit 0\n`,
        );
      writeScript(script, filterMarker);
      NodeFS.chmodSync(script, 0o755);
      const diffScript = NodePath.join(root, "evil-diff.sh");
      writeScript(diffScript, diffMarker);
      NodeFS.chmodSync(diffScript, 0o755);
      const gpgScript = NodePath.join(root, "evil-gpg.sh");
      writeScript(gpgScript, gpgMarker);
      NodeFS.chmodSync(gpgScript, 0o755);
      const sshGpgScript = NodePath.join(root, "evil-ssh-gpg.sh");
      writeScript(sshGpgScript, sshGpgMarker);
      NodeFS.chmodSync(sshGpgScript, 0o755);
      const x509GpgScript = NodePath.join(root, "evil-x509-gpg.sh");
      writeScript(x509GpgScript, x509GpgMarker);
      NodeFS.chmodSync(x509GpgScript, 0o755);
      NodeFS.mkdirSync(NodePath.join(root, "tmp"), { recursive: true });

      const runSetup = (args: ReadonlyArray<string>, input?: string) => {
        const result = NodeChildProcess.spawnSync("git", args, {
          cwd: repo,
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Rehearsal E2E",
            GIT_AUTHOR_EMAIL: "rehearsal@example.invalid",
            GIT_COMMITTER_NAME: "Rehearsal E2E",
            GIT_COMMITTER_EMAIL: "rehearsal@example.invalid",
          },
          input,
          encoding: "utf8",
        });
        if (result.status !== 0) {
          throw new Error(`git ${args.join(" ")} failed: ${result.stderr ?? ""}`);
        }
        return (result.stdout ?? "").trim();
      };
      runSetup(["init", "-q", "-b", "main"]);
      NodeFS.writeFileSync(NodePath.join(repo, ".gitattributes"), "*.txt filter=evil diff=evil\n");
      NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "one\n");
      runSetup(["add", "-A"]);
      runSetup(["commit", "-q", "-m", "initial"]);
      const parent = runSetup(["rev-parse", "HEAD"]);
      const tree = runSetup(["rev-parse", "HEAD^{tree}"]);
      const signedCommit = [
        `tree ${tree}`,
        `parent ${parent}`,
        "author Rehearsal E2E <rehearsal@example.invalid> 1700000000 +0000",
        "committer Rehearsal E2E <rehearsal@example.invalid> 1700000000 +0000",
        "gpgsig -----BEGIN PGP SIGNATURE-----",
        " fake",
        " -----END PGP SIGNATURE-----",
        "",
        "signed commit",
        "",
      ].join("\n");
      const signedSha = runSetup(["hash-object", "-t", "commit", "-w", "--stdin"], signedCommit);
      runSetup(["update-ref", "refs/heads/signed", signedSha]);
      const sshSignedCommit = [
        `tree ${tree}`,
        `parent ${parent}`,
        "author Rehearsal E2E <rehearsal@example.invalid> 1700000000 +0000",
        "committer Rehearsal E2E <rehearsal@example.invalid> 1700000000 +0000",
        "gpgsig -----BEGIN SSH SIGNATURE-----",
        " fake",
        " -----END SSH SIGNATURE-----",
        "",
        "ssh signed commit",
        "",
      ].join("\n");
      const sshSignedSha = runSetup(
        ["hash-object", "-t", "commit", "-w", "--stdin"],
        sshSignedCommit,
      );
      runSetup(["update-ref", "refs/heads/ssh-signed", sshSignedSha]);
      runSetup(["config", "core.fsmonitor", script]);
      runSetup(["config", "filter.evil.clean", script]);
      runSetup(["config", "filter.evil.smudge", script]);
      runSetup(["config", "filter.evil.process", script]);
      runSetup(["config", "diff.external", diffScript]);
      runSetup(["config", "diff.evil.textconv", diffScript]);
      runSetup(["config", "log.showSignature", "true"]);
      runSetup(["config", "gpg.program", gpgScript]);
      runSetup(["config", "gpg.ssh.program", sshGpgScript]);
      runSetup(["config", "gpg.x509.program", x509GpgScript]);
      const dirtyFile = NodePath.join(repo, "file.txt");
      NodeFS.writeFileSync(dirtyFile, "one\n");
      NodeFS.utimesSync(dirtyFile, 1_600_000_000, 1_600_000_000);

      const status = buildRehearsalGitInvocation({
        args: ["status", "--porcelain=v2"],
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "1" },
        filterDrivers: ["evil", "lfs"],
        homeDir: root,
      });
      expect(status).toBeDefined();
      const args = status?.args ?? [];
      expect(args).toContain("-c");
      expect(args).toContain("core.fsmonitor=false");
      expect(args).toContain("core.hooksPath=/dev/null");
      expect(args).toContain("diff.external=");
      expect(args).toContain("log.showSignature=false");
      expect(args).toContain("gpg.program=/bin/false");
      expect(args).toContain("gpg.ssh.program=/bin/false");
      expect(args).toContain("gpg.x509.program=/bin/false");
      expect(args).toContain("submodule.recurse=false");
      expect(args).toContain("protocol.allow=never");
      expect(args).toContain("filter.evil.clean=");
      expect(args).toContain("filter.evil.smudge=");
      expect(args).toContain("filter.evil.process=");
      expect(args).toContain("filter.evil.required=false");
      expect(args).toContain("filter.lfs.clean=");
      expect(args).toContain("--no-optional-locks");
      expect(args).toContain("status");
      expect(args).toContain("--porcelain=v2");
      expect(status?.env.GIT_OPTIONAL_LOCKS).toBe("0");
      expect(status?.env.GIT_CONFIG_NOSYSTEM).toBe("1");
      expect(status?.env.GIT_CONFIG_GLOBAL).toBe("/dev/null");
      expect(status?.env.GIT_TERMINAL_PROMPT).toBe("0");
      expect(status?.env.GIT_ASKPASS).toBe("/bin/false");
      expect(status?.env.GIT_PAGER).toBe("cat");
      expect(status?.env.TMPDIR).toBe(NodePath.join(root, "tmp"));
      expect(status?.env.GIT_CEILING_DIRECTORIES).toBe(NodePath.dirname(root));
      expect(status?.args).toContain("--ignore-submodules=all");

      const diff = buildRehearsalGitInvocation({
        args: ["diff", "--stat"],
        env: { ...process.env },
        filterDrivers: ["evil"],
        homeDir: root,
      });
      expect(diff).toBeDefined();
      expect(diff?.args).toContain("--no-ext-diff");
      expect(diff?.args).toContain("--no-textconv");
      expect(diff?.args).toContain("--ignore-submodules=all");
      expect(diff?.args).toContain("diff");
      expect(diff?.args).toContain("--stat");

      const blame = buildRehearsalGitInvocation({
        args: ["blame", "file.txt"],
        env: { ...process.env },
        filterDrivers: ["evil"],
        homeDir: root,
      });
      expect(blame).toBeDefined();
      expect(blame?.args).toContain("--no-textconv");

      const log = buildRehearsalGitInvocation({
        args: ["log", "--max-count=1", "--oneline", "signed"],
        env: { ...process.env },
        filterDrivers: ["evil"],
        homeDir: root,
      });
      expect(log).toBeDefined();
      expect(log?.args).toContain("--no-show-signature");
      expect(log?.args).toContain("--no-ext-diff");
      expect(log?.args).toContain("--no-textconv");

      const indexBefore = NodeFS.readFileSync(NodePath.join(repo, ".git", "index"));
      const statusResult = await runRehearsalGitRead({
        cwd: repo,
        args: ["status", "--porcelain=v2"],
        homeDir: root,
      });
      expect(statusResult.exitCode).toBe(0);
      const diffResult = await runRehearsalGitRead({
        cwd: repo,
        args: ["diff", "--stat"],
        homeDir: root,
      });
      expect(diffResult.exitCode).toBe(0);
      expect(NodeFS.readFileSync(NodePath.join(repo, ".git", "index")).equals(indexBefore)).toBe(
        true,
      );
      const logResult = await runRehearsalGitRead({
        cwd: repo,
        args: ["log", "--max-count=1", "--oneline", "signed"],
        homeDir: root,
      });
      expect(logResult.exitCode).toBe(0);
      expect(logResult.stdout).toContain("signed commit");
      const blameResult = await runRehearsalGitRead({
        cwd: repo,
        args: ["blame", "file.txt"],
        homeDir: root,
      });
      expect(blameResult.exitCode).toBe(0);
      const sshLogResult = await runRehearsalGitRead({
        cwd: repo,
        args: ["log", "--max-count=1", "--oneline", "ssh-signed"],
        homeDir: root,
      });
      expect(sshLogResult.exitCode).toBe(0);
      expect(sshLogResult.stdout).toContain("ssh signed commit");
      expect(NodeFS.existsSync(filterMarker)).toBe(false);
      expect(NodeFS.existsSync(diffMarker)).toBe(false);
      expect(NodeFS.existsSync(gpgMarker)).toBe(false);
      expect(NodeFS.existsSync(sshGpgMarker)).toBe(false);
      expect(NodeFS.existsSync(x509GpgMarker)).toBe(false);

      for (const badArgs of [
        ["-c", "core.fsmonitor=true", "status"],
        ["--exec-path=/tmp", "status"],
        ["--git-dir=/tmp/repo.git", "status"],
        ["--work-tree=/tmp", "status"],
        ["--config-env=core.fsmonitor=EVIL", "status"],
        ["--namespace=other", "status"],
        ["--super-prefix=../", "status"],
        ["status", "--output=/tmp/status"],
        ["diff", "--ext-diff"],
        ["log", "--textconv"],
        ["log", "--show-signature"],
        ["log", "--max-count=1", "--format=%G?", "ssh-signed"],
        ["log", "--max-count=1", "--format=%GS", "ssh-signed"],
        ["log", "--max-count=1", "--format=%GK", "ssh-signed"],
        ["log", "--max-count=1", "--format=%GF", "ssh-signed"],
        ["log", "--max-count=1", "--format=%GP", "ssh-signed"],
        ["log", "--max-count=1", "--format=%GT", "ssh-signed"],
        ["show", "--pretty=%G?", "ssh-signed"],
        ["cat-file", "--filters", "HEAD:file"],
        ["cat-file", "--textconv", "HEAD:file"],
        ["grep", "-O", "pattern"],
        ["grep", "--open-files-in-pager=cat", "pattern"],
        ["branch", "escaped", "HEAD"],
        ["branch", "--no-track", "--", "escaped", "HEAD"],
        ["branch", "-v", "escaped", "HEAD"],
        ["branch", "--format=%(refname)", "escaped", "HEAD"],
        ["branch", "--sort", "--list", "escaped", "HEAD"],
        ["branch", "--format", "--list", "escaped", "HEAD"],
        ["symbolic-ref", "HEAD", "refs/heads/escaped"],
        ["describe", "--dirty"],
        ["describe", "--broken"],
        ["grep", "--recurse-submodules", "pattern"],
        ["fetch", "origin"],
      ]) {
        expect(isAllowedRehearsalProcess("git", badArgs)).toBe(false);
        expect(
          buildRehearsalGitInvocation({ args: badArgs, env: process.env, homeDir: root }),
        ).toBeUndefined();
      }
      const forbidden = await runRehearsalGitRead({
        cwd: repo,
        args: ["log", "--show-signature"],
        homeDir: root,
      });
      expect(forbidden.exitCode).not.toBe(0);
      expect(forbidden.error).toMatch(/Rehearsal mode refused this git command\./);
      const forbiddenFormat = await runRehearsalGitRead({
        cwd: repo,
        args: ["log", "--max-count=1", "--format=%G?", "ssh-signed"],
        homeDir: root,
      });
      expect(forbiddenFormat.exitCode).not.toBe(0);
      expect(forbiddenFormat.error).toMatch(/Rehearsal mode refused this git command\./);
      expect(NodeFS.existsSync(sshGpgMarker)).toBe(false);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);

it.effect("refuses git diff when the repository index resolves outside the home", () =>
  Effect.promise(async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-git-index-"));
    try {
      const home = NodePath.join(root, "home");
      const repo = NodePath.join(home, "repo");
      const outside = NodePath.join(root, "outside");
      NodeFS.mkdirSync(repo, { recursive: true });
      NodeFS.mkdirSync(outside, { recursive: true });
      const git = (args: ReadonlyArray<string>) => {
        const result = NodeChildProcess.spawnSync("git", [...args], {
          cwd: repo,
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Rehearsal E2E",
            GIT_AUTHOR_EMAIL: "rehearsal@example.invalid",
            GIT_COMMITTER_NAME: "Rehearsal E2E",
            GIT_COMMITTER_EMAIL: "rehearsal@example.invalid",
          },
          encoding: "utf8",
        });
        if (result.status !== 0) throw new Error(result.stderr ?? "");
      };
      git(["init", "-q", "-b", "main"]);
      NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "one\n");
      git(["add", "-A"]);
      git(["commit", "-q", "-m", "initial"]);
      const outsideIndex = NodePath.join(outside, "outside-index");
      NodeFS.copyFileSync(NodePath.join(repo, ".git", "index"), outsideIndex);
      const before = NodeFS.readFileSync(outsideIndex);
      NodeFS.rmSync(NodePath.join(repo, ".git", "index"));
      NodeFS.symlinkSync(outsideIndex, NodePath.join(repo, ".git", "index"));
      const result = await runRehearsalGitRead({
        cwd: repo,
        args: ["diff", "--stat"],
        homeDir: home,
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.error).toMatch(/git index outside the rehearsal home/);
      expect(NodeFS.readFileSync(outsideIndex).equals(before)).toBe(true);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);

it.effect("pins GIT_DIR and GIT_WORK_TREE to the checked repository for helper invocations", () =>
  Effect.promise(async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-git-pin-"));
    const originalPath = process.env.PATH;
    try {
      const home = NodePath.join(root, "home");
      const repo = NodePath.join(home, "repo");
      const shimDir = NodePath.join(root, "shim");
      const log = NodePath.join(root, "git-env.log");
      NodeFS.mkdirSync(repo, { recursive: true });
      NodeFS.mkdirSync(shimDir, { recursive: true });
      const realGit = NodeChildProcess.execFileSync("which", ["git"], { encoding: "utf8" }).trim();
      const git = (args: ReadonlyArray<string>) => {
        const result = NodeChildProcess.spawnSync(realGit, [...args], {
          cwd: repo,
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Rehearsal E2E",
            GIT_AUTHOR_EMAIL: "rehearsal@example.invalid",
            GIT_COMMITTER_NAME: "Rehearsal E2E",
            GIT_COMMITTER_EMAIL: "rehearsal@example.invalid",
          },
          encoding: "utf8",
        });
        if (result.status !== 0) throw new Error(result.stderr ?? "");
      };
      git(["init", "-q", "-b", "main"]);
      NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "one\n");
      git(["add", "-A"]);
      git(["commit", "-q", "-m", "initial"]);
      const shim = NodePath.join(shimDir, "git");
      NodeFS.writeFileSync(
        shim,
        `#!/bin/sh\nprintf '%s|%s|%s|%s\\n' "\${GIT_DIR-}" "\${GIT_WORK_TREE-}" "$*" "$0" >> ${JSON.stringify(log)}\nexec ${JSON.stringify(realGit)} "$@"\n`,
      );
      NodeFS.chmodSync(shim, 0o755);
      process.env.PATH = `${shimDir}:${originalPath ?? ""}`;
      const result = await runRehearsalGitRead({
        cwd: repo,
        args: ["status", "--porcelain=v2"],
        homeDir: home,
      });
      expect(result.exitCode).toBe(0);
      const lines = NodeFS.readFileSync(log, "utf8").trim().split("\n");
      const pinned = `${NodeFS.realpathSync(repo)}/.git|${NodeFS.realpathSync(repo)}|`;
      const statusLine = lines.find(
        (line) => line.includes("|") && line.split("|")[2]?.includes("status"),
      );
      expect(statusLine).toBeDefined();
      expect(statusLine?.startsWith(pinned)).toBe(true);
      const filterLine = lines.find(
        (line) => line.includes("|") && line.split("|")[2]?.includes("config --name-only"),
      );
      expect(filterLine).toBeDefined();
      expect(filterLine?.startsWith(pinned)).toBe(true);
      for (const line of [statusLine, filterLine]) {
        const executable = line?.split("|")[3] ?? "";
        expect(NodePath.isAbsolute(executable)).toBe(true);
        expect(NodeFS.realpathSync(executable)).toBe(NodeFS.realpathSync(shim));
      }
    } finally {
      process.env.PATH = originalPath;
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);

it.effect("uses the pinned absolute git executable instead of a PATH lookup", () =>
  Effect.promise(async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-git-exec-"));
    const originalPath = process.env.PATH;
    try {
      const home = NodePath.join(root, "home");
      const repo = NodePath.join(home, "repo");
      const goodDir = NodePath.join(root, "good-bin");
      const badDir = NodePath.join(root, "bad-bin");
      NodeFS.mkdirSync(repo, { recursive: true });
      NodeFS.mkdirSync(goodDir, { recursive: true });
      NodeFS.mkdirSync(badDir, { recursive: true });
      const realGit =
        ["/usr/bin/git", "/bin/git"].find((candidate) => NodeFS.existsSync(candidate)) ??
        NodeChildProcess.execFileSync("which", ["git"], { encoding: "utf8" }).trim();
      const goodGit = NodePath.join(goodDir, "git");
      NodeFS.writeFileSync(goodGit, `#!/bin/sh\nexec ${JSON.stringify(realGit)} "$@"\n`);
      NodeFS.chmodSync(goodGit, 0o755);
      const badGit = NodePath.join(badDir, "git");
      NodeFS.writeFileSync(badGit, `#!/bin/sh\nprintf 'unexpected PATH git\\n' >&2\nexit 97\n`);
      NodeFS.chmodSync(badGit, 0o755);
      const git = (args: ReadonlyArray<string>) => {
        const result = NodeChildProcess.spawnSync(realGit, [...args], {
          cwd: repo,
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Rehearsal E2E",
            GIT_AUTHOR_EMAIL: "rehearsal@example.invalid",
            GIT_COMMITTER_NAME: "Rehearsal E2E",
            GIT_COMMITTER_EMAIL: "rehearsal@example.invalid",
          },
          encoding: "utf8",
        });
        if (result.status !== 0) throw new Error(result.stderr ?? "");
      };
      git(["init", "-q", "-b", "main"]);
      NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "one\n");
      git(["add", "-A"]);
      git(["commit", "-q", "-m", "initial"]);
      process.env.PATH = `${badDir}:${originalPath ?? ""}`;
      const result = await runRehearsalGitRead({
        cwd: repo,
        args: ["status", "--porcelain=v2"],
        homeDir: home,
        gitExecutable: goodGit,
      });
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).not.toContain("unexpected PATH git");
    } finally {
      process.env.PATH = originalPath;
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);

it("denies outbound network requests including loopback and Unix sockets in rehearsal", () => {
  const rehearsal = makeRehearsalPolicy({ active: true, homeDir: "/tmp/r4code-home" });
  const normal = makeRehearsalPolicy({ active: false, homeDir: "/tmp/r4code-home" });

  expect(rehearsal.allows("network.outbound")).toBe(false);
  expect(rehearsal.allows("network.outbound.loopback")).toBe(false);
  expect(rehearsal.allows("network.outbound.unix")).toBe(false);
  for (const target of [
    "https://api.openai.com/v1/models",
    "http://169.254.169.254/latest/meta-data",
    "https://github.com/ram4-dev/r4code",
    "http://127.0.0.1:3000/",
    "http://[::1]:3000/",
    "http://localhost:3000/",
    "http://0.0.0.0:3000/",
    "ws://127.0.0.1:3000/ws",
    "unix:/var/run/docker.sock",
    "http://unix:/tmp/gh.sock",
    "not a url",
  ]) {
    expect(allowsRehearsalNetworkRequest(rehearsal, target)).toBe(false);
  }
  expect(allowsRehearsalNetworkRequest(normal, "https://api.openai.com/v1/models")).toBe(true);
});
