// @effect-diagnostics nodeBuiltinImport:off - reads the checkout to check paths outside the app.
/// <reference types="node" />

import { assert, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const repoRoot = NodePath.resolve(import.meta.dirname, "../../..");

const PATH_REFERENCE =
  /(?:apps\/(?:mobile|web)(?![A-Za-z0-9_-])|(?:\.\.\/)+(?:mobile|web)(?![A-Za-z0-9_-]))(?:\/[A-Za-z0-9_@.*{}-]+)*/g;
const CODE_EXTENSIONS =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|swift|kt|kts|gradle|java|cpp|hpp|c|h|m|mm|json)$/;

function stripComments(file: string, text: string) {
  if (file.endsWith(".sh") || file.endsWith(".cmake")) {
    return text
      .split("\n")
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");
  }
  if (!CODE_EXTENSIONS.test(file)) return text;
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/(^|[^:])\/\/.*$/, "$1"))
    .join("\n");
}

function isCrossAppPath(path: string) {
  return /^apps\/(?:mobile|web)(?:\/|$)/.test(path);
}

function resolveReference(file: string, reference: string) {
  if (!reference.startsWith(".")) return reference;
  return NodePath.posix.normalize(NodePath.posix.join(NodePath.posix.dirname(file), reference));
}

function findUnallowedReferences(): ReadonlyArray<string> {
  const listed = NodeChildProcess.execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "apps/mobile-nitro",
      "apps/mobile",
      "apps/web",
    ],
    { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter(Boolean);
  const violations = new Set<string>();

  for (const file of listed) {
    if (!file.startsWith("apps/mobile-nitro/") || /\.test\.[^.]+$/.test(file)) continue;
    const absolute = NodePath.join(repoRoot, file);
    const stat = NodeFS.lstatSync(absolute, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink()) {
      const target = NodeFS.readlinkSync(absolute).replaceAll("\\", "/");
      const resolved = NodePath.posix.normalize(
        NodePath.posix.join(NodePath.posix.dirname(file), target),
      );
      if (isCrossAppPath(resolved)) {
        violations.add(`${file} -> ${resolved}`);
      }
      continue;
    }
    if (!stat.isFile() || /\.(?:md|png|jpe?g|gif|webp|heic|pdf|keystore|lock)$/i.test(file)) {
      continue;
    }
    const bytes = NodeFS.readFileSync(absolute);
    if (bytes.includes(0)) continue;
    const text = stripComments(file, bytes.toString("utf8"));
    for (const match of text.matchAll(PATH_REFERENCE)) {
      const resolved = resolveReference(file, match[0]);
      if (isCrossAppPath(resolved)) violations.add(`${file}: ${match[0]} -> ${resolved}`);
    }
  }
  return [...violations].sort();
}

it("mobile_nitro never references apps/mobile or apps/web", () => {
  assert.deepStrictEqual(
    findUnallowedReferences(),
    [],
    "Share mobile inputs through packages/mobile-native instead of referencing apps/mobile or apps/web",
  );
});
