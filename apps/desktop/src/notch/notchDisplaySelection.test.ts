import { describe, expect, it } from "vite-plus/test";

import {
  selectMacNotchDisplay,
  type MacNotchDisplayLike,
  type MacNotchHelperOutput,
  type MacNotchHelperScreen,
} from "./macNotchHelper.ts";
import type { NotchPanelDisplay } from "./notchPanelBounds.ts";
import { notchSurfaceGeometry } from "./notchSurfaceLayout.ts";

const externalMainDisplay: MacNotchDisplayLike = {
  id: 2,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 30, width: 1920, height: 1050 },
};

const builtInNotchedDisplay: MacNotchDisplayLike = {
  id: 1,
  bounds: { x: 1920, y: 98, width: 1512, height: 982 },
  workArea: { x: 1920, y: 136, width: 1512, height: 944 },
};

const builtInMainDisplay: MacNotchDisplayLike = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1512, height: 982 },
  workArea: { x: 0, y: 38, width: 1512, height: 944 },
};

const externalMainScreen: MacNotchHelperScreen = {
  displayId: 2,
  frame: { x: 0, y: 0, width: 1920, height: 1080 },
  visibleFrame: { x: 0, y: 0, width: 1920, height: 1050 },
  isMain: true,
  backingScaleFactor: 1,
  safeAreaTop: 0,
  menuBarHeight: 30,
  hasNotch: false,
  cutout: null,
};

const builtInNotchedScreen: MacNotchHelperScreen = {
  displayId: 1,
  frame: { x: 1920, y: 0, width: 1512, height: 982 },
  visibleFrame: { x: 1920, y: 0, width: 1512, height: 944 },
  isMain: false,
  backingScaleFactor: 2,
  safeAreaTop: 38,
  menuBarHeight: 38,
  hasNotch: true,
  cutout: { x: 2586, y: 944, width: 180, height: 38 },
};

const builtInMainScreen: MacNotchHelperScreen = {
  displayId: 1,
  frame: { x: 0, y: 0, width: 1512, height: 982 },
  visibleFrame: { x: 0, y: 0, width: 1512, height: 944 },
  isMain: true,
  backingScaleFactor: 2,
  safeAreaTop: 38,
  menuBarHeight: 38,
  hasNotch: true,
  cutout: { x: 666, y: 944, width: 180, height: 38 },
};

const helper = (...screens: ReadonlyArray<MacNotchHelperScreen>): MacNotchHelperOutput => ({
  version: 1,
  screens,
});

describe("notch display selection", () => {
  it("uses the main display with a simulated notch when the main display has no hardware cutout", () => {
    const selection = selectMacNotchDisplay(
      [builtInNotchedDisplay, externalMainDisplay],
      helper(externalMainScreen, builtInNotchedScreen),
      externalMainDisplay,
      "main",
    );

    expect(selection.display.bounds).toEqual(externalMainDisplay.bounds);
    expect(selection.display.workArea).toEqual(externalMainDisplay.workArea);
    expect(selection.cutout).toBeNull();
  });

  it("prefers a hardware-notch display under the automatic setting", () => {
    const selection = selectMacNotchDisplay(
      [builtInNotchedDisplay, externalMainDisplay],
      helper(externalMainScreen, builtInNotchedScreen),
      externalMainDisplay,
      "automatic",
    );

    expect(selection.display.bounds).toEqual(builtInNotchedDisplay.bounds);
    expect(selection.cutout).toEqual({ x: 2586, y: 98, width: 180, height: 38 });
  });

  it("uses the main display's hardware cutout when the main display has one", () => {
    const selection = selectMacNotchDisplay(
      [builtInMainDisplay],
      helper(builtInMainScreen),
      builtInMainDisplay,
      "main",
    );

    expect(selection.display.bounds).toEqual(builtInMainDisplay.bounds);
    expect(selection.cutout).toEqual({ x: 666, y: 0, width: 180, height: 38 });
  });

  it("falls back to the main external display's simulated notch when the lid closes", () => {
    const selection = selectMacNotchDisplay(
      [externalMainDisplay],
      helper(externalMainScreen),
      externalMainDisplay,
      "automatic",
    );

    expect(selection.display.bounds).toEqual(externalMainDisplay.bounds);
    expect(selection.cutout).toBeNull();
  });

  it("uses the primary display's simulated notch when the helper is missing", () => {
    const selection = selectMacNotchDisplay(
      [builtInNotchedDisplay, externalMainDisplay],
      null,
      externalMainDisplay,
      "automatic",
    );

    expect(selection.display.bounds).toEqual(externalMainDisplay.bounds);
    expect(selection.cutout).toBeNull();
  });

  it("centers the simulated notch on an external display away from the primary origin", () => {
    const external: NotchPanelDisplay = {
      bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
      workArea: { x: 1920, y: 30, width: 1920, height: 1050 },
    };
    const surface = notchSurfaceGeometry({
      display: external,
      cutout: null,
      accessibility: "not-granted",
      contentHeight: 160,
    });

    expect(surface.menuBarHeight).toBe(30);
    expect(surface.topBand).toEqual({ x: 2790, y: 0, width: 180, height: 30 });
    expect(surface.bounds.x).toBe(2640);
    expect(surface.bounds.x + surface.bounds.width).toBeLessThanOrEqual(
      external.bounds.x + external.bounds.width,
    );
    expect(surface.bounds.y + surface.bounds.height).toBeLessThanOrEqual(
      external.bounds.y + external.bounds.height,
    );
  });
});
