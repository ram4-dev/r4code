import type { NotchAccessibilityState } from "@t3tools/contracts";

import {
  NOTCH_PANEL_MAX_CONTENT_HEIGHT,
  NOTCH_PANEL_WIDTH,
  type NotchPanelDisplay,
} from "./notchPanelBounds.ts";

export interface NotchSurfaceRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface NotchSurfaceInput {
  readonly display: NotchPanelDisplay;
  readonly cutout: NotchSurfaceRect | null;
  readonly accessibility: NotchAccessibilityState;
  readonly contentHeight: number;
  readonly freeSideSpace?: number;
}

export interface NotchSurface {
  readonly menuBarHeight: number;
  readonly topBand: NotchSurfaceRect;
  readonly bounds: NotchSurfaceRect;
  readonly cutout: NotchSurfaceRect | null;
  readonly accessibility: NotchAccessibilityState;
}

const SIMULATED_NOTCH_WIDTH = 180;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), Math.max(min, max));

/** The panel's menu bar band, its content box and the drawn top shape for the chosen display. */
export function notchSurfaceGeometry(input: NotchSurfaceInput): NotchSurface {
  const { display, accessibility, cutout } = input;
  const menuBarHeight = Math.max(0, Math.round(display.workArea.y - display.bounds.y));
  const displayWidth = Math.max(1, display.bounds.width);
  const contentHeight = clamp(
    Math.round(input.contentHeight),
    0,
    Math.min(NOTCH_PANEL_MAX_CONTENT_HEIGHT, Math.max(0, display.bounds.height - menuBarHeight)),
  );
  const displayCenter = display.bounds.x + displayWidth / 2;

  let bandCenter: number;
  let topBandWidth: number;
  let topBandX: number;
  let surfaceCutout: NotchSurfaceRect | null = null;

  if (cutout !== null) {
    const cutoutWidth = clamp(Math.round(cutout.width), 1, displayWidth);
    const cutoutX = clamp(
      Math.round(cutout.x),
      display.bounds.x,
      display.bounds.x + displayWidth - cutoutWidth,
    );
    const cutoutCenter = cutoutX + cutoutWidth / 2;
    bandCenter = cutoutCenter;
    surfaceCutout = { ...cutout, x: cutoutX, width: cutoutWidth };
    if (
      accessibility === "granted" &&
      input.freeSideSpace !== undefined &&
      input.freeSideSpace > 0
    ) {
      const grow = Math.min(Math.round(input.freeSideSpace), displayWidth - cutoutWidth);
      topBandWidth = cutoutWidth + grow;
      topBandX = Math.round(
        clamp(
          cutoutCenter - topBandWidth / 2,
          display.bounds.x,
          display.bounds.x + displayWidth - topBandWidth,
        ),
      );
    } else {
      topBandWidth = cutoutWidth;
      topBandX = cutoutX;
    }
  } else {
    bandCenter = displayCenter;
    topBandWidth = Math.min(SIMULATED_NOTCH_WIDTH, displayWidth);
    topBandX = Math.round(display.bounds.x + (displayWidth - topBandWidth) / 2);
  }

  const bandHeight = Math.max(1, menuBarHeight);
  const surfaceWidth = clamp(
    Math.max(Math.min(NOTCH_PANEL_WIDTH, displayWidth), topBandWidth),
    1,
    displayWidth,
  );
  const surfaceX = Math.round(
    clamp(
      bandCenter - surfaceWidth / 2,
      display.bounds.x,
      display.bounds.x + displayWidth - surfaceWidth,
    ),
  );
  const surfaceHeight = Math.max(bandHeight, menuBarHeight + contentHeight);

  return {
    menuBarHeight,
    topBand: {
      x: topBandX,
      y: display.bounds.y,
      width: topBandWidth,
      height: bandHeight,
    },
    bounds: {
      x: surfaceX,
      y: display.bounds.y,
      width: surfaceWidth,
      height: surfaceHeight,
    },
    cutout: surfaceCutout,
    accessibility,
  };
}

/** Whether a screen-local point lands on a drawn part of the surface instead of the clear area. */
export function notchSurfaceHitTest(
  surface: Pick<NotchSurface, "menuBarHeight" | "topBand" | "bounds">,
  point: { readonly x: number; readonly y: number },
): boolean {
  const { topBand, bounds } = surface;
  if (
    point.x >= topBand.x &&
    point.x < topBand.x + topBand.width &&
    point.y >= topBand.y &&
    point.y < topBand.y + topBand.height
  ) {
    return true;
  }
  const contentTop = bounds.y + surface.menuBarHeight;
  return (
    point.x >= bounds.x &&
    point.x < bounds.x + bounds.width &&
    point.y >= contentTop &&
    point.y < bounds.y + bounds.height
  );
}
