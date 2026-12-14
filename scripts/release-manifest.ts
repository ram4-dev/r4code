#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off globalTimers:off globalFetch:off preferUnsafeConstructor:off - Release tooling drives real server processes, files, timers and HTTP deliveries.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);
const repoRoot = NodePath.resolve(import.meta.dirname, "..");
const shaPattern = /^[0-9a-f]{40}$/;
const evidenceShaPattern = /^[0-9a-f]{7,40}$/;
const allowedStatus = ["candidate", "released"];

interface Flags {
  readonly path: string;
  readonly json: boolean;
}

function parseArgs(argv: readonly string[]): Flags {
  let manifestPath = "docs/r4code/release-manifest.json";
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--path") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("--path requires a value");
      manifestPath = value;
      index += 1;
    } else if (arg === "--check") {
      continue;
    } else if (arg === "--json") {
      json = true;
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  return { path: manifestPath, json };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

async function readHighestMigration(): Promise<string> {
  const dir = NodePath.join(repoRoot, "apps/server/src/persistence/Migrations");
  const entries = await NodeFSP.readdir(dir);
  let best: { readonly number: number; readonly stem: string } | undefined;
  for (const entry of entries) {
    const match = /^(\d+)_/.exec(entry);
    if (match === null) continue;
    const number = Number(match[1]);
    const stem = entry.replace(/\.ts$/, "");
    if (best === undefined || number > best.number) best = { number, stem };
  }
  if (best === undefined) throw new Error(`No migrations found in ${dir}`);
  return best.stem;
}

async function isAncestor(sha: string): Promise<boolean> {
  try {
    await execFileAsync("git", ["merge-base", "--is-ancestor", sha, "HEAD"], { cwd: repoRoot });
    return true;
  } catch {
    return false;
  }
}

const excludedStageIds = new Set(["V1", "G1", "D1", "P1", "P2", "R1"]);

async function readRequiredCapabilities(): Promise<Map<number, string>> {
  const plan = await NodeFSP.readFile(NodePath.join(repoRoot, "docs/r4code/plan.md"), "utf8");
  const required = new Map<number, string>();
  for (const line of plan.split(/\r?\n/)) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").map((cell) => cell.trim());
    const idCell = cells[1] ?? "";
    for (const match of idCell.matchAll(/\[([A-Z]\d+)\]\([^)]*issues\/(\d+)\)/g)) {
      const stage = match[1]!;
      const issue = Number(match[2]);
      if (excludedStageIds.has(stage)) continue;
      if (!required.has(issue)) required.set(issue, stage);
    }
  }
  if (required.size === 0) {
    throw new Error("could not read any delivery stages from docs/r4code/plan.md");
  }
  return required;
}

async function exists(relativePath: string): Promise<boolean> {
  try {
    await NodeFSP.access(NodePath.resolve(repoRoot, relativePath));
    return true;
  } catch {
    return false;
  }
}

async function validate(manifest: unknown): Promise<string[]> {
  const failures: string[] = [];
  if (!isRecord(manifest)) return ["manifest must be a JSON object"];

  if (manifest.schemaVersion !== 1) failures.push("schemaVersion must be 1");
  if (!isNonEmptyString(manifest.release)) failures.push("release must be a non-empty string");
  if (!allowedStatus.includes(manifest.status as string)) {
    failures.push(`status must be one of ${allowedStatus.join(", ")}`);
  }

  const sha = readString(manifest, "sha");
  if (sha === undefined || !shaPattern.test(sha)) {
    failures.push("sha must be a full 40-character lowercase hex string");
  } else if (!(await isAncestor(sha))) {
    failures.push(`sha ${sha} is not an ancestor of HEAD`);
  }

  const serverPackage = JSON.parse(
    await NodeFSP.readFile(NodePath.join(repoRoot, "apps/server/package.json"), "utf8"),
  ) as { version?: unknown };
  if (manifest.serverVersion !== serverPackage.version) {
    failures.push(`serverVersion must be ${String(serverPackage.version)}`);
  }

  if (manifest.orchestrationProtocolVersion !== ORCHESTRATION_PROTOCOL_VERSION) {
    failures.push(`orchestrationProtocolVersion must be ${ORCHESTRATION_PROTOCOL_VERSION}`);
  }

  const highestMigration = await readHighestMigration();
  if (manifest.databaseMigration !== highestMigration) {
    failures.push(`databaseMigration must be ${highestMigration}`);
  }

  const lastCompatibleClient = manifest.lastCompatibleClient;
  if (!isRecord(lastCompatibleClient)) {
    failures.push("lastCompatibleClient must be an object");
  } else {
    if (!isNonEmptyString(lastCompatibleClient.version)) {
      failures.push("lastCompatibleClient.version must be a non-empty string");
    }
    if (lastCompatibleClient.orchestrationProtocolVersion !== ORCHESTRATION_PROTOCOL_VERSION) {
      failures.push(
        `lastCompatibleClient.orchestrationProtocolVersion must be ${ORCHESTRATION_PROTOCOL_VERSION}`,
      );
    }
    if (!isNonEmptyString(lastCompatibleClient.reason)) {
      failures.push("lastCompatibleClient.reason must be a non-empty string");
    }
  }

  const requiredCapabilities = await readRequiredCapabilities();
  const capabilities = manifest.capabilities;
  if (!Array.isArray(capabilities) || capabilities.length === 0) {
    failures.push("capabilities must be a non-empty array");
  } else {
    const seenIssues = new Set<number>();
    for (const [index, capability] of capabilities.entries()) {
      const label = `capabilities[${index}]`;
      if (!isRecord(capability)) {
        failures.push(`${label} must be an object`);
        continue;
      }
      if (!isInteger(capability.issue)) {
        failures.push(`${label}.issue must be an integer`);
      } else {
        if (seenIssues.has(capability.issue)) {
          failures.push(`${label}.issue ${capability.issue} is listed more than once`);
        }
        seenIssues.add(capability.issue);
      }
      if (!isNonEmptyString(capability.name)) {
        failures.push(`${label}.name must be a non-empty string`);
      }
      if (!isInteger(capability.pr)) failures.push(`${label}.pr must be an integer`);
      const capabilitySha = readString(capability, "sha");
      if (capabilitySha === undefined || !evidenceShaPattern.test(capabilitySha)) {
        failures.push(`${label}.sha must match /^[0-9a-f]{7,40}$/`);
      } else if (!(await isAncestor(capabilitySha))) {
        failures.push(`${label}.sha ${capabilitySha} is not an ancestor of HEAD`);
      }
    }
    for (const [issue, stage] of [...requiredCapabilities.entries()].sort(
      (left, right) => left[0] - right[0],
    )) {
      if (!seenIssues.has(issue)) {
        failures.push(`capabilities is missing ${stage} (issue ${issue}) from docs/r4code/plan.md`);
      }
    }
    for (const issue of seenIssues) {
      if (!requiredCapabilities.has(issue)) {
        failures.push(
          `capabilities lists issue ${issue}, which is not a delivery stage in docs/r4code/plan.md`,
        );
      }
    }
  }

  const evidence = manifest.evidence;
  if (!isRecord(evidence)) {
    failures.push("evidence must be an object");
  } else {
    const paths: Array<[string, unknown]> = [
      [
        "evidence.walkthrough.script",
        isRecord(evidence.walkthrough) ? evidence.walkthrough.script : undefined,
      ],
      ["evidence.load.script", isRecord(evidence.load) ? evidence.load.script : undefined],
      ["evidence.operations", evidence.operations],
    ];
    for (const [label, value] of paths) {
      if (!isNonEmptyString(value)) {
        failures.push(`${label} must be a non-empty path string`);
      } else if (!(await exists(value))) {
        failures.push(`${label} path does not exist: ${value}`);
      }
    }
  }

  return failures;
}

async function main(): Promise<void> {
  const flags = parseArgs(process.argv.slice(2));
  const manifestPath = NodePath.resolve(repoRoot, flags.path);
  const manifest: unknown = JSON.parse(await NodeFSP.readFile(manifestPath, "utf8"));

  if (flags.json) {
    console.log(JSON.stringify(manifest, null, 2));
    process.exitCode = 0;
    return;
  }

  const failures = await validate(manifest);
  for (const failure of failures) console.log(`FAIL: ${failure}`);
  if (failures.length === 0) {
    console.log("OK");
    process.exitCode = 0;
    return;
  }
  process.exitCode = 1;
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
