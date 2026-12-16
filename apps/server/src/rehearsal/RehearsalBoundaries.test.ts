// @effect-diagnostics nodeBuiltinImport:off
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
import { makeRehearsalPolicy } from "./RehearsalPolicy.ts";

it.effect("confines filesystem writes to the rehearsal home and denies symlink escapes", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "rehearsal-boundaries-" });
    const home = path.join(root, "home");
    const outside = path.join(root, "outside");
    yield* fs.makeDirectory(home, { recursive: true });
    yield* fs.makeDirectory(outside, { recursive: true });

    const policy = makeRehearsalPolicy({ active: true, homeDir: home });
    const guarded = makeRehearsalFileSystem(fs, policy, path);

    const inside = path.join(home, "nested", "state.txt");
    yield* guarded.writeFileString(inside, "inside");
    expect(yield* fs.readFileString(inside)).toBe("inside");

    const outsideFile = path.join(outside, "escape.txt");
    const writeOutside = yield* guarded.writeFileString(outsideFile, "no").pipe(Effect.exit);
    expect(Exit.isFailure(writeOutside)).toBe(true);
    expect(yield* fs.exists(outsideFile)).toBe(false);

    const link = path.join(home, "link-to-outside");
    yield* fs.symlink(outside, link);
    const symlinkTarget = path.join(link, "symlink.txt");
    const writeSymlink = yield* guarded.writeFileString(symlinkTarget, "no").pipe(Effect.exit);
    expect(Exit.isFailure(writeSymlink)).toBe(true);
    expect(yield* fs.exists(path.join(outside, "symlink.txt"))).toBe(false);

    const danglingLink = path.join(home, "dangling-outside");
    yield* fs.symlink(path.join(outside, "missing-target"), danglingLink);
    const danglingWrite = yield* guarded.writeFileString(danglingLink, "no").pipe(Effect.exit);
    expect(Exit.isFailure(danglingWrite)).toBe(true);
    expect(yield* fs.exists(path.join(outside, "missing-target"))).toBe(false);

    const readable = path.join(outside, "readable.txt");
    yield* fs.writeFileString(readable, "read");
    expect(yield* guarded.readFileString(readable)).toBe("read");
    const hardLinkOutside = yield* guarded
      .link(readable, path.join(home, "hardlink.txt"))
      .pipe(Effect.exit);
    expect(Exit.isFailure(hardLinkOutside)).toBe(true);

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
      const forbiddenFormat = await runRehearsalGitRead({
        cwd: repo,
        args: ["log", "--max-count=1", "--format=%G?", "ssh-signed"],
        homeDir: root,
      });
      expect(forbiddenFormat.exitCode).not.toBe(0);
      expect(NodeFS.existsSync(sshGpgMarker)).toBe(false);
    } finally {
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
