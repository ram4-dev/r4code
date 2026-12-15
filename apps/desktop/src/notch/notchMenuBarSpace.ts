import type { NotchAccessibilityState } from "@t3tools/contracts";

import type { NotchSurfaceRect } from "./notchSurfaceLayout.ts";

export interface MenuBarItemRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The free room on the tighter side of the cutout, as the total symmetric top-band growth. */
function freeSideSpaceFromItems(input: {
  readonly display: NotchSurfaceRect;
  readonly topBand: NotchSurfaceRect;
  readonly menuBarHeight: number;
  readonly items: ReadonlyArray<MenuBarItemRect>;
}): number | undefined {
  const { display, topBand, menuBarHeight } = input;
  const top = display.y;
  const bottom = display.y + Math.max(1, menuBarHeight);
  const leftBoundary = display.x;
  const rightBoundary = display.x + display.width;
  let leftEdge = leftBoundary;
  let rightEdge = rightBoundary;
  for (const item of input.items) {
    if (
      item.width <= 0 ||
      item.height <= 0 ||
      item.y + item.height <= top ||
      item.y >= bottom ||
      item.width >= display.width * 0.7
    ) {
      continue;
    }
    const itemRight = item.x + item.width;
    if (itemRight <= topBand.x) leftEdge = Math.max(leftEdge, itemRight);
    else if (item.x >= topBand.x + topBand.width) rightEdge = Math.min(rightEdge, item.x);
  }
  const leftGap = Math.max(0, topBand.x - leftEdge);
  const rightGap = Math.max(0, rightEdge - (topBand.x + topBand.width));
  const symmetric = 2 * Math.min(leftGap, rightGap);
  return symmetric > 0 ? Math.min(240, Math.floor(symmetric)) : undefined;
}

/**
 * Reads menu bar item bounds through Accessibility only when granted; any failure keeps the
 * conservative notch-width layout. Never prompts and never throws.
 */
export async function readMenuBarFreeSideSpace(input: {
  readonly platform: string;
  readonly accessibility: NotchAccessibilityState;
  readonly display: NotchSurfaceRect;
  readonly topBand: NotchSurfaceRect;
  readonly menuBarHeight: number;
}): Promise<number | undefined> {
  if (
    input.platform !== "darwin" ||
    input.accessibility !== "granted" ||
    input.menuBarHeight <= 0
  ) {
    return undefined;
  }
  try {
    const { ShellSurface } = await import("@crowecawcaw/xa11y");
    const surfaces = await ShellSurface.list();
    const items: MenuBarItemRect[] = [];
    for (const surface of surfaces) {
      if (surface.kind !== "menu_bar" && surface.kind !== "status_items") continue;
      const root = surface.asElement().bounds;
      if (root !== null) items.push(root);
      const children = await surface.children();
      for (const child of children) {
        const bounds = child.bounds;
        if (bounds !== null) items.push(bounds);
      }
    }
    return freeSideSpaceFromItems({
      display: input.display,
      topBand: input.topBand,
      menuBarHeight: input.menuBarHeight,
      items,
    });
  } catch {
    return undefined;
  }
}
