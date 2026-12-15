// @effect-diagnostics nodeBuiltinImport:off -- the persisted request flag is a tiny local file
import type { NotchAccessibilityState } from "@t3tools/contracts";
import * as Electron from "electron";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type * as DesktopEnvironment from "../app/DesktopEnvironment.ts";

type Environment = Pick<DesktopEnvironment.DesktopEnvironment["Service"], "stateDir">;

const REQUESTED_FILE = "notch-accessibility.json";
const listeners = new Set<() => void>();

function resolveNotchAccessibilityState(input: {
  readonly trusted: boolean | null;
  readonly requested: boolean | null;
}): NotchAccessibilityState {
  if (input.trusted === true) return "granted";
  if (input.trusted === false) {
    if (input.requested === null) return "unknown";
    return input.requested ? "not-granted" : "not-requested";
  }
  return "unknown";
}

function requestedPath(environment: Environment): string | null {
  const stateDir = (environment as { readonly stateDir?: unknown }).stateDir;
  return typeof stateDir === "string" && stateDir.length > 0
    ? NodePath.join(stateDir, REQUESTED_FILE)
    : null;
}

function readAccessibilityRequested(environment: Environment): boolean | null {
  const file = requestedPath(environment);
  if (file === null) return null;
  try {
    if (!NodeFS.existsSync(file)) return false;
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const requested = (parsed as { readonly requested?: unknown }).requested;
    return typeof requested === "boolean" ? requested : null;
  } catch {
    return null;
  }
}

function writeAccessibilityRequested(environment: Environment): void {
  const file = requestedPath(environment);
  if (file === null) return;
  try {
    NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
    NodeFS.writeFileSync(file, `${JSON.stringify({ requested: true })}\n`, "utf8");
  } catch {}
}

function systemPreferences():
  | { readonly isTrustedAccessibilityClient?: (prompt: boolean) => boolean }
  | undefined {
  try {
    return (
      Electron as {
        readonly systemPreferences?: {
          readonly isTrustedAccessibilityClient?: (prompt: boolean) => boolean;
        };
      }
    ).systemPreferences;
  } catch {
    return undefined;
  }
}

export function isAccessibilityTrusted(): boolean | null {
  const preferences = systemPreferences();
  if (typeof preferences?.isTrustedAccessibilityClient !== "function") return null;
  try {
    return preferences.isTrustedAccessibilityClient(false);
  } catch {
    return null;
  }
}

export function readNotchAccessibilityState(environment: Environment): NotchAccessibilityState {
  return resolveNotchAccessibilityState({
    trusted: isAccessibilityTrusted(),
    requested: readAccessibilityRequested(environment),
  });
}

/** Human-only prompt path: asks macOS, records the request, and answers trust after it. */
export function requestMacNotchAccessibility(environment: Environment): boolean | null {
  const preferences = systemPreferences();
  if (typeof preferences?.isTrustedAccessibilityClient !== "function") return null;
  try {
    preferences.isTrustedAccessibilityClient(true);
  } catch {
    return null;
  }
  writeAccessibilityRequested(environment);
  return isAccessibilityTrusted();
}

export function onNotchAccessibilityChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyNotchAccessibilityChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {}
  }
}
