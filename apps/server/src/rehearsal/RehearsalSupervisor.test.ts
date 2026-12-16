// @effect-diagnostics nodeBuiltinImport:off
import { expect, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  handleRehearsalSupervisorMessage,
  REHEARSAL_SUPERVISOR_LIMITS,
} from "./RehearsalSandbox.ts";

const runGit = (cwd: string, args: ReadonlyArray<string>) => {
  const result = NodeChildProcess.spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr ?? ""}`);
  }
};

it("rejects every supervisor IPC message other than a valid git read", async () => {
  for (const message of [
    { type: "spawn", command: "node", args: ["-e", "0"] },
    { type: "exec", command: "sh", args: ["-c", "echo hi"] },
    { type: "git-result", exitCode: 0 },
    null,
    "git",
    { type: "git" },
  ]) {
    const result = await handleRehearsalSupervisorMessage(message);
    expect(result.ok, JSON.stringify(message)).toBe(false);
    expect(result.error, JSON.stringify(message)).toMatch(/unsupported|invalid|git|message/i);
  }
});

it("rejects nonexistent or non-directory git cwd", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rehearsal-supervisor-"));
  try {
    const missing = NodePath.join(root, "missing");
    const file = NodePath.join(root, "file.txt");
    NodeFS.writeFileSync(file, "not a directory\n");
    for (const cwd of [missing, file, "", "/".repeat(1) + "does-not-exist-rehearsal"]) {
      const result = await handleRehearsalSupervisorMessage({
        type: "git",
        args: ["status", "--porcelain=v2"],
        cwd,
      });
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
      {
        type: "git",
        args: ["status", "--porcelain=v2"],
        cwd: repo,
      },
      { homeDir: root },
    );
    expect(ok.ok).toBe(true);
    expect(ok.exitCode).toBe(0);

    const oversized = await handleRehearsalSupervisorMessage(
      { type: "git", args: ["rev-parse", "--show-toplevel"], cwd: repo },
      { maxOutputBytes: 4, homeDir: root },
    );
    expect(oversized.ok).toBe(false);
    expect(oversized.error).toMatch(/output|size|large|limit/i);

    const disallowed = await handleRehearsalSupervisorMessage(
      {
        type: "git",
        args: ["fetch", "origin"],
        cwd: repo,
      },
      { homeDir: root },
    );
    expect(disallowed.ok).toBe(false);
    expect(disallowed.error).toMatch(/allow|denied|rejected|git/i);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
