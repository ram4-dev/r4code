// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const REPO_ROOT = NodePath.resolve(import.meta.dirname, "../..");
export const E2E_DIR = NodePath.join(REPO_ROOT, ".e2e");
export const STATE_PATH = NodePath.join(E2E_DIR, "state.json");
export const OWNER_STORAGE_PATH = NodePath.join(E2E_DIR, "owner-storage.json");
export const SERVER_BIN = NodePath.join(REPO_ROOT, "apps/server/dist/bin.mjs");
export const WEB_INDEX = NodePath.join(REPO_ROOT, "apps/web/dist/index.html");
export const REPLAY_AGENT = NodePath.join(REPO_ROOT, "apps/server/scripts/dev-replay-agent.ts");

export type E2eMemberRole = "editor" | "viewer";

export interface E2eMember {
  readonly name: string;
  readonly memberId: string;
  readonly role: E2eMemberRole;
}

export interface E2eProject {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
}

export interface E2eState {
  readonly origin: string;
  readonly home: string;
  readonly project: E2eProject;
  readonly members: ReadonlyArray<E2eMember>;
}

export function readE2eState(): E2eState {
  return JSON.parse(NodeFS.readFileSync(STATE_PATH, "utf8")) as E2eState;
}
