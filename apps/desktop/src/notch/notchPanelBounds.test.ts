import { describe, expect, it } from "vite-plus/test";

import {
  NOTCH_PANEL_MAX_CONTENT_HEIGHT,
  NOTCH_PANEL_WIDTH,
  notchMenuBarHeight,
  notchPanelGeometry,
  type NotchPanelDisplay,
} from "./notchPanelBounds.ts";

const display = (
  bounds: NotchPanelDisplay["bounds"],
  workArea: NotchPanelDisplay["workArea"],
): NotchPanelDisplay => ({ bounds, workArea });

const macBookWithNotch = display(
  { x: 0, y: 0, width: 1512, height: 982 },
  { x: 0, y: 38, width: 1512, height: 944 },
);
const externalMonitor = display(
  { x: 1512, y: 0, width: 2560, height: 1440 },
  { x: 1512, y: 25, width: 2560, height: 1415 },
);

describe("notchPanelGeometry", () => {
  it("centers the panel under a notched display's menu bar", () => {
    expect(notchPanelGeometry(macBookWithNotch, 120)).toEqual({
      x: 516,
      y: 0,
      width: NOTCH_PANEL_WIDTH,
      height: 158,
      menuBarHeight: 38,
    });
  });

  it("uses an external monitor's menu bar height", () => {
    expect(notchMenuBarHeight(externalMonitor)).toBe(25);
    expect(notchPanelGeometry(externalMonitor, 120).height).toBe(145);
  });

  it("draws no menu bar space on a display without one", () => {
    const bare = display(
      { x: 0, y: 0, width: 1920, height: 1080 },
      { x: 0, y: 0, width: 1920, height: 1080 },
    );

    expect(notchPanelGeometry(bare, 200)).toEqual({
      x: 720,
      y: 0,
      width: NOTCH_PANEL_WIDTH,
      height: 200,
      menuBarHeight: 0,
    });
  });

  it("clamps a work area that starts above the display", () => {
    const inverted = display(
      { x: 0, y: 100, width: 1512, height: 882 },
      { x: 0, y: 80, width: 1512, height: 902 },
    );

    expect(notchMenuBarHeight(inverted)).toBe(0);
    expect(notchPanelGeometry(inverted, 60)).toMatchObject({
      y: 100,
      height: 60,
      menuBarHeight: 0,
    });
  });

  it("keeps only the menu bar when there is no content", () => {
    expect(notchPanelGeometry(macBookWithNotch, 0).height).toBe(38);
  });

  it("caps tall content", () => {
    expect(notchPanelGeometry(macBookWithNotch, 5_000).height).toBe(
      38 + NOTCH_PANEL_MAX_CONTENT_HEIGHT,
    );
  });

  it("fills a display narrower than the panel", () => {
    const narrow = display(
      { x: 1512, y: 0, width: 400, height: 300 },
      { x: 1512, y: 24, width: 400, height: 276 },
    );

    expect(notchPanelGeometry(narrow, 90)).toEqual({
      x: 1512,
      y: 0,
      width: 400,
      height: 114,
      menuBarHeight: 24,
    });
  });

  it("rounds the centering offset for an odd difference", () => {
    const odd = display(
      { x: 0, y: 0, width: 1001, height: 800 },
      { x: 0, y: 38, width: 1001, height: 762 },
    );

    expect(notchPanelGeometry(odd, 0).x).toBe(261);
  });
});
