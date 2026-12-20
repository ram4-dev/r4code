// @effect-diagnostics nodeBuiltinImport:off - reads the checkout to check paths outside the app.
/// <reference types="node" />

import { assert, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const repoRoot = NodePath.resolve(import.meta.dirname, "../../..");

interface Direction {
  readonly label: string;
  readonly source: string;
  readonly forbidden: ReadonlyArray<string>;
  readonly mutationFile: string;
  readonly mutationText: string;
}

const DIRECTIONS: ReadonlyArray<Direction> = [
  {
    label: "mobile_nitro -> apps/mobile|apps/web",
    source: "apps/mobile-nitro",
    forbidden: ["apps/mobile", "apps/web"],
    mutationFile: "apps/mobile-nitro/probe.ts",
    mutationText: 'import "../mobile/src/App"; import "../web/src/App";',
  },
  {
    label: "mobile_native -> apps",
    source: "packages/mobile-native",
    forbidden: ["apps/mobile", "apps/mobile-nitro", "apps/web"],
    mutationFile: "packages/mobile-native/probe.ts",
    mutationText:
      'import "../../apps/mobile/src/App"; import "../../apps/mobile-nitro/src/App"; import "../../apps/web/src/App";',
  },
  {
    label: "mobile -> mobile_nitro",
    source: "apps/mobile",
    forbidden: ["apps/mobile-nitro"],
    mutationFile: "apps/mobile/probe.ts",
    mutationText: 'import "../mobile-nitro/src/App";',
  },
  {
    label: "web -> mobile",
    source: "apps/web",
    forbidden: ["apps/mobile"],
    mutationFile: "apps/web/probe.ts",
    mutationText: 'import "../mobile/src/App";',
  },
];

const SCAN_ROOTS = ["apps/mobile-nitro", "apps/mobile", "apps/web", "packages/mobile-native"];

const PATH_REFERENCE =
  /(?:apps\/(?:mobile-nitro|mobile|web)(?![A-Za-z0-9_-])|(?:\.\.\/)+(?:mobile-nitro|mobile|web)(?![A-Za-z0-9_-]))(?:\/[A-Za-z0-9_@.*{}-]+)*/g;
const CODE_EXTENSIONS =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|swift|kt|kts|gradle|java|cpp|hpp|c|h|m|mm|json)$/;
const SKIPPED_FILE =
  /\.(?:md|png|jpe?g|gif|webp|heic|pdf|keystore|lock|a|so|o|dylib|tgz|gz|zip|wasm)$/i;
const MAX_SCANNED_FILE_BYTES = 2_000_000;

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

function isForbiddenPath(path: string, direction: Direction) {
  return direction.forbidden.some((app) => path === app || path.startsWith(`${app}/`));
}

function resolveReference(file: string, reference: string) {
  if (!reference.startsWith(".")) return reference;
  return NodePath.posix.normalize(NodePath.posix.join(NodePath.posix.dirname(file), reference));
}

function textViolations(file: string, text: string, direction: Direction): ReadonlyArray<string> {
  const violations: Array<string> = [];
  for (const match of stripComments(file, text).matchAll(PATH_REFERENCE)) {
    const resolved = resolveReference(file, match[0]);
    if (isForbiddenPath(resolved, direction))
      violations.push(`${file}: ${match[0]} -> ${resolved}`);
  }
  return violations;
}

function findViolations(direction: Direction, listed: ReadonlyArray<string>) {
  const violations = new Set<string>();
  for (const file of listed) {
    if (!file.startsWith(`${direction.source}/`) || /\.test\.[^.]+$/.test(file)) continue;
    const absolute = NodePath.join(repoRoot, file);
    const stat = NodeFS.lstatSync(absolute, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink()) {
      const target = NodeFS.readlinkSync(absolute).replaceAll("\\", "/");
      const resolved = NodePath.posix.normalize(
        NodePath.posix.join(NodePath.posix.dirname(file), target),
      );
      if (isForbiddenPath(resolved, direction)) violations.add(`${file} -> ${resolved}`);
      continue;
    }
    if (!stat.isFile() || SKIPPED_FILE.test(file) || stat.size > MAX_SCANNED_FILE_BYTES) {
      continue;
    }
    const bytes = NodeFS.readFileSync(absolute);
    if (bytes.includes(0)) continue;
    for (const violation of textViolations(file, bytes.toString("utf8"), direction)) {
      violations.add(violation);
    }
  }
  return [...violations].sort();
}

function listRepoFiles() {
  return NodeChildProcess.execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...SCAN_ROOTS],
    { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter(Boolean);
}

it.each(DIRECTIONS.map((direction) => [direction.label, direction] as const))(
  "%s detects a mutation in that direction",
  (_label, direction) => {
    const violations = textViolations(direction.mutationFile, direction.mutationText, direction);
    for (const app of direction.forbidden) {
      assert.isTrue(
        violations.some((violation) => {
          const resolved = violation.split(" -> ")[1] ?? "";
          return resolved === app || resolved.startsWith(`${app}/`);
        }),
        `${direction.label}: mutation for ${app} was not detected`,
      );
    }
  },
);

it("surfaces and shared mobile inputs never reference another app", () => {
  const listed = listRepoFiles();
  const violations = DIRECTIONS.flatMap((direction) =>
    findViolations(direction, listed).map((violation) => `${direction.label}: ${violation}`),
  );
  assert.deepStrictEqual(
    violations,
    [],
    "Share mobile inputs through packages/mobile-native instead of referencing another app",
  );
});
