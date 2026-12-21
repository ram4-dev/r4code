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

const HAS_PATH_REFERENCE =
  /(?:apps\/(?:mobile-nitro|mobile|web)(?![A-Za-z0-9_-])|(?:\.\.\/)+(?:mobile-nitro|mobile|web)(?![A-Za-z0-9_-]))/;
const PATH_REFERENCE =
  /(?:apps\/(?:mobile-nitro|mobile|web)(?![A-Za-z0-9_-])|(?:\.\.\/)+(?:mobile-nitro|mobile|web)(?![A-Za-z0-9_-]))(?:\/[A-Za-z0-9_@.*{}-]+)*/g;
const CODE_EXTENSIONS =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|swift|kt|kts|gradle|java|cpp|hpp|c|h|m|mm|json)$/;
const JS_EXTENSIONS = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;
const WORD_CHAR = /[A-Za-z0-9_$]/;
const WORD_START = /[A-Za-z_$]/;
const REGEX_PREFIX_KEYWORDS = new Set([
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);
const SKIPPED_FILE =
  /\.(?:md|png|jpe?g|gif|webp|heic|pdf|keystore|lock|a|so|o|dylib|tgz|gz|zip|wasm)$/i;
const MAX_SCANNED_FILE_BYTES = 2_000_000;
// The repo-wide scan does synchronous I/O and runs on shared CI hosts; keep a wide margin over 5 s.
const SCAN_TEST_TIMEOUT_MS = 60_000;

function stripComments(file: string, text: string) {
  if (file.endsWith(".sh") || file.endsWith(".cmake")) {
    return text
      .split("\n")
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");
  }
  if (!CODE_EXTENSIONS.test(file)) return text;
  const jsLike = JS_EXTENSIONS.test(file);
  const kotlin = /\.kts?$/.test(file);
  let stripped = "";
  let index = 0;

  function skipLineComment() {
    while (index < text.length && text.charAt(index) !== "\n") index++;
  }

  function skipBlockComment() {
    index += 2;
    while (index < text.length && !(text.charAt(index) === "*" && text.charAt(index + 1) === "/")) {
      index++;
    }
    if (index < text.length) index += 2;
    stripped += " ";
  }

  function copyRegex() {
    let end = index + 1;
    let escaped = false;
    let inClass = false;
    let closed = false;
    while (end < text.length) {
      const current = text.charAt(end);
      if (current === "\n" || current === "\r") break;
      if (escaped) {
        escaped = false;
        end++;
        continue;
      }
      if (current === "\\") {
        escaped = true;
        end++;
        continue;
      }
      if (current === "[") {
        inClass = true;
        end++;
        continue;
      }
      if (current === "]") {
        inClass = false;
        end++;
        continue;
      }
      if (current === "/" && !inClass) {
        end++;
        closed = true;
        break;
      }
      end++;
    }
    if (!closed) return false;
    while (end < text.length && /[a-z]/i.test(text.charAt(end))) end++;
    stripped += text.slice(index, end);
    index = end;
    return true;
  }

  function regexAllowedAfter(char: string) {
    return char === ">" && text.charAt(index - 2) === "=" ? true : !")]}<>".includes(char);
  }

  function scanQuoted(delimiter: string, kotlinTemplates: boolean) {
    const multiline = delimiter === '"""' || delimiter === "`";
    stripped += delimiter;
    index += delimiter.length;
    while (index < text.length) {
      if (text.charAt(index) === "\\" && index + 1 < text.length) {
        stripped += text.slice(index, index + 2);
        index += 2;
        continue;
      }
      if (kotlinTemplates && text.charAt(index) === "$" && text.charAt(index + 1) === "{") {
        stripped += "${";
        index += 2;
        scanKotlinExpression();
        continue;
      }
      if (text.startsWith(delimiter, index)) {
        stripped += delimiter;
        index += delimiter.length;
        break;
      }
      const current = text.charAt(index);
      stripped += current;
      index++;
      if (!multiline && current === "\n") break;
    }
  }

  function scanKotlinExpression() {
    let depth = 1;
    while (index < text.length && depth > 0) {
      const char = text.charAt(index);
      const next = text.charAt(index + 1);
      if (char === "/" && next === "/" && text.charAt(index - 1) !== ":") {
        skipLineComment();
        continue;
      }
      if (char === "/" && next === "*") {
        skipBlockComment();
        continue;
      }
      if (char === '"') {
        scanQuoted(text.startsWith('"""', index) ? '"""' : '"', true);
        continue;
      }
      if (char === "'") {
        scanQuoted("'", false);
        continue;
      }
      stripped += char;
      index++;
      if (char === "{") depth++;
      else if (char === "}") depth--;
    }
  }

  function scanTemplate() {
    stripped += "`";
    index++;
    while (index < text.length) {
      const char = text.charAt(index);
      if (char === "\\" && index + 1 < text.length) {
        stripped += text.slice(index, index + 2);
        index += 2;
        continue;
      }
      if (char === "`") {
        stripped += "`";
        index++;
        return;
      }
      if (char === "$" && text.charAt(index + 1) === "{") {
        stripped += "${";
        index += 2;
        scanTemplateExpression();
        continue;
      }
      stripped += char;
      index++;
    }
  }

  function scanTemplateExpression() {
    let depth = 1;
    let expressionRegexAllowed = true;
    while (index < text.length && depth > 0) {
      const char = text.charAt(index);
      const next = text.charAt(index + 1);
      if (char === "/" && next === "/" && text.charAt(index - 1) !== ":") {
        skipLineComment();
        continue;
      }
      if (char === "/" && next === "*") {
        skipBlockComment();
        continue;
      }
      if (char === "/" && expressionRegexAllowed && copyRegex()) {
        expressionRegexAllowed = false;
        continue;
      }
      if (WORD_START.test(char)) {
        let end = index + 1;
        while (end < text.length && WORD_CHAR.test(text.charAt(end))) end++;
        const word = text.slice(index, end);
        stripped += word;
        index = end;
        expressionRegexAllowed = REGEX_PREFIX_KEYWORDS.has(word);
        continue;
      }
      if (char >= "0" && char <= "9") {
        stripped += char;
        index++;
        expressionRegexAllowed = false;
        continue;
      }
      if (char === '"' || char === "'") {
        scanQuoted(char, false);
        expressionRegexAllowed = false;
        continue;
      }
      if (char === "`") {
        scanTemplate();
        expressionRegexAllowed = false;
        continue;
      }
      if (char === "{") {
        stripped += char;
        index++;
        depth++;
        expressionRegexAllowed = true;
        continue;
      }
      if (char === "}") {
        stripped += char;
        index++;
        depth--;
        expressionRegexAllowed = false;
        continue;
      }
      stripped += char;
      index++;
      if (char === " " || char === "\t" || char === "\n" || char === "\r") continue;
      expressionRegexAllowed = regexAllowedAfter(char);
    }
  }

  let regexAllowed = true;
  while (index < text.length) {
    const char = text.charAt(index);
    const next = text.charAt(index + 1);
    if (char === "/" && next === "/" && text.charAt(index - 1) !== ":") {
      skipLineComment();
      continue;
    }
    if (char === "/" && next === "*") {
      skipBlockComment();
      continue;
    }
    if (jsLike && char === "/" && regexAllowed && copyRegex()) {
      regexAllowed = false;
      continue;
    }
    if (WORD_START.test(char)) {
      let end = index + 1;
      while (end < text.length && WORD_CHAR.test(text.charAt(end))) end++;
      const word = text.slice(index, end);
      stripped += word;
      index = end;
      regexAllowed = REGEX_PREFIX_KEYWORDS.has(word);
      continue;
    }
    if (char >= "0" && char <= "9") {
      stripped += char;
      index++;
      regexAllowed = false;
      continue;
    }
    if (char === '"' || char === "'" || (jsLike && char === "`")) {
      if (jsLike && char === "`") {
        scanTemplate();
      } else {
        const delimiter = !jsLike && char === '"' && text.startsWith('"""', index) ? '"""' : char;
        scanQuoted(delimiter, kotlin && char === '"');
      }
      regexAllowed = false;
      continue;
    }
    stripped += char;
    index++;
    if (char === " " || char === "\t" || char === "\n" || char === "\r") continue;
    regexAllowed = regexAllowedAfter(char);
  }
  return stripped;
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
    const text = bytes.toString("utf8");
    if (!HAS_PATH_REFERENCE.test(text)) continue;
    for (const violation of textViolations(file, text, direction)) {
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

it("does not let a /** glob hide a later violation or turn comments into references", () => {
  const direction = DIRECTIONS[0]!;
  const violations = textViolations(
    "apps/mobile-nitro/probe.ts",
    'const globs = ["src/**", "../web/src/App", "lib/**/*.ts"];',
    direction,
  );
  assert.isTrue(
    violations.some((violation) => violation.includes("apps/web/src/App")),
    "a glob containing /** must not swallow a later reference",
  );
  assert.deepStrictEqual(
    textViolations("apps/mobile-nitro/probe.ts", '/* "../web/src/App" */', direction),
    [],
  );
});

it("finds a violation after a regex literal following an arrow", () => {
  const direction = DIRECTIONS[0]!;
  const violations = textViolations(
    "apps/mobile-nitro/probe.ts",
    'const matches = (value: string) => /[/*]/.test(value); import "../web/src/App";',
    direction,
  );
  assert.isTrue(
    violations.some((violation) => violation.includes("apps/web/src/App")),
    "a regex after => must not swallow a later reference",
  );
});

it("finds a violation after a Kotlin template with nested quotes", () => {
  const direction = DIRECTIONS[0]!;
  const violations = textViolations(
    "apps/mobile-nitro/probe.kt",
    'val pattern = "${matches("/*")}"\nimport "../web/src/App"',
    direction,
  );
  assert.isTrue(
    violations.some((violation) => violation.includes("apps/web/src/App")),
    "nested quotes in a Kotlin template must not open a comment",
  );
});

it("finds a violation after a nested template literal containing a glob", () => {
  const direction = DIRECTIONS[0]!;
  const violations = textViolations(
    "apps/mobile-nitro/probe.ts",
    'const pattern = `${count(`src/**`)}`; import "../web/src/App";',
    direction,
  );
  assert.isTrue(
    violations.some((violation) => violation.includes("apps/web/src/App")),
    "a glob inside a nested template must not swallow a later reference",
  );
});

it(
  "surfaces and shared mobile inputs never reference another app",
  () => {
    const listed = listRepoFiles();
    const violations = DIRECTIONS.flatMap((direction) =>
      findViolations(direction, listed).map((violation) => `${direction.label}: ${violation}`),
    );
    assert.deepStrictEqual(
      violations,
      [],
      "Share mobile inputs through packages/mobile-native instead of referencing another app",
    );
  },
  SCAN_TEST_TIMEOUT_MS,
);
