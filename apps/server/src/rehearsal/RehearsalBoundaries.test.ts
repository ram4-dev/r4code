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

    const readable = path.join(outside, "readable.txt");
    yield* fs.writeFileString(readable, "read");
    expect(yield* guarded.readFileString(readable)).toBe("read");

    const removeOutside = yield* guarded.remove(readable).pipe(Effect.exit);
    expect(Exit.isFailure(removeOutside)).toBe(true);
    expect(yield* fs.exists(readable)).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it("allows only explicit read-only git processes in rehearsal", () => {
  expect(isAllowedRehearsalProcess("git", ["status", "--porcelain=v2"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["rev-parse", "--show-toplevel"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["log", "-1", "--oneline"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["diff", "--stat"])).toBe(true);

  expect(isAllowedRehearsalProcess("git", ["-c", "core.fsmonitor=true", "status"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["--exec-path=/tmp", "status"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["--git-dir=/tmp/repo.git", "status"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["--work-tree=/tmp", "status"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["status", "--output=/tmp/status"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["diff", "--ext-diff"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["log", "--textconv"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["fetch", "origin"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["pull"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["push"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["worktree", "add", "/tmp/wt"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["config", "--get", "http_unix_socket"])).toBe(false);
  expect(isAllowedRehearsalProcess("codex", ["--version"])).toBe(false);
  expect(isAllowedRehearsalProcess("claude", ["--version"])).toBe(false);
  expect(isAllowedRehearsalProcess("cursor-agent", ["--version"])).toBe(false);
  expect(isAllowedRehearsalProcess("opencode", ["--version"])).toBe(false);
  expect(isAllowedRehearsalProcess("gh", ["auth", "token"])).toBe(false);
  expect(isAllowedRehearsalProcess("/bin/sh", ["-c", "echo hi"])).toBe(false);
  expect(isAllowedRehearsalProcess("node", ["script.ts"])).toBe(false);
});

it("hardens git invocations against repository config and caller options", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-git-"));
  try {
    const repo = NodePath.join(root, "repo");
    NodeFS.mkdirSync(repo, { recursive: true });
    const marker = NodePath.join(root, "hook-ran");
    const script = NodePath.join(root, "evil.sh");
    NodeFS.writeFileSync(script, `#!/bin/sh\necho ran >> "${marker}"\nexit 0\n`);
    NodeFS.chmodSync(script, 0o755);
    const runSetup = (args: ReadonlyArray<string>) => {
      const result = NodeChildProcess.spawnSync("git", args, {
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
      if (result.status !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${result.stderr ?? ""}`);
      }
    };
    runSetup(["init", "-q", "-b", "main"]);
    NodeFS.writeFileSync(NodePath.join(repo, ".gitattributes"), "*.txt diff=evil\n");
    NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "one\n");
    runSetup(["add", "-A"]);
    runSetup(["commit", "-q", "-m", "initial"]);
    runSetup(["config", "core.fsmonitor", script]);
    runSetup(["config", "diff.external", script]);
    runSetup(["config", "diff.evil.textconv", script]);
    NodeFS.writeFileSync(NodePath.join(repo, "file.txt"), "two\n");

    const status = buildRehearsalGitInvocation({
      args: ["status", "--porcelain=v2"],
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "1" },
    });
    expect(status).toBeDefined();
    expect(status?.args).toContain("-c");
    expect(status?.args).toContain("core.fsmonitor=false");
    expect(status?.args).toContain("core.hooksPath=/dev/null");
    expect(status?.args).toContain("diff.external=");
    expect(status?.args).toContain("--no-optional-locks");
    expect(status?.args).toContain("status");
    expect(status?.args).toContain("--porcelain=v2");
    expect(status?.env.GIT_OPTIONAL_LOCKS).toBe("0");
    expect(status?.env.GIT_CONFIG_NOSYSTEM).toBe("1");
    expect(status?.env.GIT_CONFIG_GLOBAL).toBe("/dev/null");
    expect(status?.env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(status?.env.GIT_ASKPASS).toBe("/bin/false");
    expect(status?.env.GIT_PAGER).toBe("cat");

    const diff = buildRehearsalGitInvocation({
      args: ["diff", "--stat"],
      env: { ...process.env },
    });
    expect(diff).toBeDefined();
    expect(diff?.args).toContain("--no-ext-diff");
    expect(diff?.args).toContain("--no-textconv");
    expect(diff?.args).toContain("diff");

    for (const invocation of [status, diff]) {
      if (invocation === undefined) continue;
      const result = NodeChildProcess.spawnSync("git", invocation.args, {
        cwd: repo,
        env: { ...process.env, ...invocation.env },
        encoding: "utf8",
      });
      expect(result.status).toBe(0);
    }
    expect(NodeFS.existsSync(marker)).toBe(false);

    for (const args of [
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
      ["fetch", "origin"],
    ]) {
      expect(isAllowedRehearsalProcess("git", args)).toBe(false);
      expect(buildRehearsalGitInvocation({ args, env: process.env })).toBeUndefined();
    }
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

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
