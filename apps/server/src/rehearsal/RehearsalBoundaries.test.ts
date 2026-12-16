import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  allowsRehearsalNetworkRequest,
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
  expect(isAllowedRehearsalProcess("/usr/bin/git", ["status", "--porcelain=v2"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["rev-parse", "--show-toplevel"])).toBe(true);
  expect(isAllowedRehearsalProcess("git", ["log", "-1", "--oneline"])).toBe(true);

  expect(isAllowedRehearsalProcess("git", ["fetch", "origin"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["pull"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["push"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["worktree", "add", "/tmp/wt"])).toBe(false);
  expect(isAllowedRehearsalProcess("git", ["status", "--output=/tmp/status"])).toBe(false);
  expect(isAllowedRehearsalProcess("codex", ["--version"])).toBe(false);
  expect(isAllowedRehearsalProcess("claude", ["--version"])).toBe(false);
  expect(isAllowedRehearsalProcess("cursor-agent", ["--version"])).toBe(false);
  expect(isAllowedRehearsalProcess("opencode", ["--version"])).toBe(false);
  expect(isAllowedRehearsalProcess("gh", ["auth", "token"])).toBe(false);
  expect(isAllowedRehearsalProcess("/bin/sh", ["-c", "echo hi"])).toBe(false);
  expect(isAllowedRehearsalProcess("node", ["script.ts"])).toBe(false);
  expect(isAllowedRehearsalProcess("node", ["-e", "console.log(1)"])).toBe(false);
});

it("denies outbound network requests in rehearsal and allows them in normal mode", () => {
  const rehearsal = makeRehearsalPolicy({ active: true, homeDir: "/tmp/r4code-home" });
  const normal = makeRehearsalPolicy({ active: false, homeDir: "/tmp/r4code-home" });

  expect(rehearsal.allows("network.outbound")).toBe(false);
  expect(allowsRehearsalNetworkRequest(rehearsal, "https://api.openai.com/v1/models")).toBe(false);
  expect(allowsRehearsalNetworkRequest(rehearsal, "http://169.254.169.254/latest/meta-data")).toBe(
    false,
  );
  expect(allowsRehearsalNetworkRequest(rehearsal, "https://github.com/ram4-dev/r4code")).toBe(
    false,
  );
  expect(allowsRehearsalNetworkRequest(rehearsal, "not a url")).toBe(false);
  expect(allowsRehearsalNetworkRequest(normal, "https://api.openai.com/v1/models")).toBe(true);
});
