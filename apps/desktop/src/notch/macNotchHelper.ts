// @effect-diagnostics nodeBuiltinImport:off -- launches the bundled NSScreen helper by absolute path
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { NotchDisplayPreference } from "@t3tools/contracts";
import type * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import type { NotchPanelDisplay } from "./notchPanelBounds.ts";
import type { NotchSurfaceRect } from "./notchSurfaceLayout.ts";

export interface MacNotchHelperScreen {
  readonly displayId: number;
  readonly frame: NotchSurfaceRect;
  readonly visibleFrame: NotchSurfaceRect;
  readonly isMain: boolean;
  readonly backingScaleFactor: number;
  readonly safeAreaTop: number;
  readonly menuBarHeight: number;
  readonly hasNotch: boolean;
  readonly cutout: NotchSurfaceRect | null;
}

export interface MacNotchHelperOutput {
  readonly version: number;
  readonly screens: ReadonlyArray<MacNotchHelperScreen>;
}

export interface MacNotchDisplayLike {
  readonly id?: number;
  readonly bounds: NotchSurfaceRect;
  readonly workArea?: NotchSurfaceRect;
}

export interface MacNotchSelection {
  readonly display: NotchPanelDisplay;
  readonly cutout: NotchSurfaceRect | null;
}

type Environment = Partial<DesktopEnvironment.DesktopEnvironment["Service"]>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const finiteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function parseRect(value: unknown): NotchSurfaceRect | null {
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  if (!finiteNumber(x) || !finiteNumber(y) || !finiteNumber(width) || !finiteNumber(height)) {
    return null;
  }
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

/** Strictly validates the helper's JSON; any malformed value means the caller falls back. */
function parseMacNotchHelperOutput(raw: string): MacNotchHelperOutput | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !finiteNumber(parsed.version) || !Array.isArray(parsed.screens)) {
    return null;
  }
  const screens: MacNotchHelperScreen[] = [];
  for (const candidate of parsed.screens) {
    if (!isRecord(candidate)) return null;
    const frame = parseRect(candidate.frame);
    const visibleFrame = parseRect(candidate.visibleFrame);
    if (
      frame === null ||
      visibleFrame === null ||
      !finiteNumber(candidate.displayId) ||
      !finiteNumber(candidate.backingScaleFactor) ||
      !finiteNumber(candidate.safeAreaTop) ||
      !finiteNumber(candidate.menuBarHeight) ||
      typeof candidate.isMain !== "boolean" ||
      typeof candidate.hasNotch !== "boolean"
    ) {
      return null;
    }
    const cutout =
      candidate.cutout === null || candidate.cutout === undefined
        ? null
        : parseRect(candidate.cutout);
    if (candidate.cutout !== null && candidate.cutout !== undefined && cutout === null) {
      return null;
    }
    if (candidate.hasNotch !== (cutout !== null)) return null;
    screens.push({
      displayId: candidate.displayId,
      frame,
      visibleFrame,
      isMain: candidate.isMain,
      backingScaleFactor: candidate.backingScaleFactor,
      safeAreaTop: Math.max(0, candidate.safeAreaTop),
      menuBarHeight: Math.max(0, candidate.menuBarHeight),
      hasNotch: candidate.hasNotch,
      cutout,
    });
  }
  return { version: parsed.version, screens };
}

/** Converts the helper's bottom-left AppKit coordinates into Electron's top-left coordinates. */
function convertMacNotchScreens(output: MacNotchHelperOutput): ReadonlyArray<MacNotchHelperScreen> {
  const main = output.screens.find((screen) => screen.isMain) ?? output.screens[0];
  const primaryMaxY = main === undefined ? 0 : main.frame.y + main.frame.height;
  const flip = (rect: NotchSurfaceRect): NotchSurfaceRect => ({
    x: rect.x,
    y: primaryMaxY - (rect.y + rect.height),
    width: rect.width,
    height: rect.height,
  });
  return output.screens.map((screen) => ({
    ...screen,
    frame: flip(screen.frame),
    visibleFrame: flip(screen.visibleFrame),
    cutout: screen.cutout === null ? null : flip(screen.cutout),
  }));
}

function displayFromHelper(screen: MacNotchHelperScreen): NotchPanelDisplay {
  const menuBarHeight = Math.max(0, screen.menuBarHeight);
  return {
    bounds: screen.frame,
    workArea: {
      x: screen.frame.x,
      y: screen.frame.y + Math.min(menuBarHeight, screen.frame.height),
      width: screen.frame.width,
      height: Math.max(0, screen.frame.height - menuBarHeight),
    },
  };
}

/** Picks one display for the notch: the main display by default, or a hardware-notch display first. */
export function selectMacNotchDisplay(
  displays: ReadonlyArray<MacNotchDisplayLike>,
  helper: MacNotchHelperOutput | null,
  primary?: MacNotchDisplayLike,
  preference: NotchDisplayPreference = "main",
): MacNotchSelection {
  const fallbackDisplay = primary ?? displays[0];
  const fallback: NotchPanelDisplay =
    fallbackDisplay === undefined
      ? {
          bounds: { x: 0, y: 0, width: 1, height: 1 },
          workArea: { x: 0, y: 0, width: 1, height: 1 },
        }
      : {
          bounds: fallbackDisplay.bounds,
          workArea: fallbackDisplay.workArea ?? fallbackDisplay.bounds,
        };
  const converted = helper === null ? [] : convertMacNotchScreens(helper);
  if (converted.length === 0) {
    return { display: fallback, cutout: null };
  }

  const primaryId = primary?.id;
  const notched = converted.filter((screen) => screen.hasNotch && screen.cutout !== null);
  const preferredNotched =
    notched.find((screen) => primaryId !== undefined && screen.displayId === primaryId) ??
    notched.find((screen) => screen.isMain) ??
    notched[0];

  if (preference === "automatic" && preferredNotched !== undefined) {
    const localCutout = preferredNotched.cutout!;
    const matched = displays.find((display) => display.id === preferredNotched.displayId);
    if (matched !== undefined) {
      return {
        display: {
          bounds: matched.bounds,
          workArea: matched.workArea ?? matched.bounds,
        },
        cutout: {
          x: matched.bounds.x + (localCutout.x - preferredNotched.frame.x),
          y: matched.bounds.y + (localCutout.y - preferredNotched.frame.y),
          width: localCutout.width,
          height: localCutout.height,
        },
      };
    }
    return {
      display: displayFromHelper(preferredNotched),
      cutout: preferredNotched.cutout,
    };
  }

  const mainScreen =
    (primaryId === undefined
      ? undefined
      : converted.find((screen) => screen.displayId === primaryId)) ??
    converted.find((screen) => screen.isMain);
  if (fallbackDisplay !== undefined) {
    const cutoutScreen =
      mainScreen !== undefined && mainScreen.hasNotch && mainScreen.cutout !== null
        ? mainScreen
        : undefined;
    if (cutoutScreen === undefined || cutoutScreen.cutout === null) {
      return { display: fallback, cutout: null };
    }
    return {
      display: fallback,
      cutout: {
        x: fallback.bounds.x + (cutoutScreen.cutout.x - cutoutScreen.frame.x),
        y: fallback.bounds.y + (cutoutScreen.cutout.y - cutoutScreen.frame.y),
        width: cutoutScreen.cutout.width,
        height: cutoutScreen.cutout.height,
      },
    };
  }
  if (mainScreen !== undefined) {
    return {
      display: displayFromHelper(mainScreen),
      cutout: mainScreen.hasNotch ? mainScreen.cutout : null,
    };
  }
  return { display: fallback, cutout: null };
}

function helperPath(environment: Environment): string | null {
  const platform = (environment as { readonly platform?: unknown }).platform;
  if (platform !== undefined && platform !== "darwin") return null;
  const path = (environment as { readonly path?: { join: (...parts: string[]) => string } }).path;
  const join = path?.join ?? NodePath.join;
  if (environment.isPackaged === true) {
    return typeof environment.resourcesPath === "string"
      ? join(environment.resourcesPath, "mac-notch", "t3-mac-notch")
      : null;
  }
  if (typeof environment.rootDir !== "string") return null;
  const arch = typeof environment.processArch === "string" ? environment.processArch : "arm64";
  return join(environment.rootDir, "native", "mac-notch", "build", arch, "t3-mac-notch");
}

function runHelper(executable: string): Promise<string> {
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      executable,
      ["layout"],
      { timeout: 1_500, maxBuffer: 256 * 1024, encoding: "utf8", windowsHide: true },
      (error, stdout) => {
        if (error !== null) reject(error);
        else resolve(String(stdout));
      },
    );
  });
}

/** Runs the bundled helper, or returns null when it is missing, fails, times out or is invalid. */
export async function readMacNotchHelper(
  environment: Environment,
): Promise<MacNotchHelperOutput | null> {
  const executable = helperPath(environment);
  if (executable === null || !NodePath.isAbsolute(executable)) return null;
  try {
    if (!NodeFS.existsSync(executable)) return null;
    const output = await runHelper(executable);
    return parseMacNotchHelperOutput(output);
  } catch {
    return null;
  }
}
