import type { NotchAccessibilityState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { NotchPanelDisplay } from "./notchPanelBounds.ts";
import { notchSurfaceGeometry, notchSurfaceHitTest } from "./notchSurfaceLayout.ts";

const macBookWithNotch: NotchPanelDisplay = {
  bounds: { x: 0, y: 0, width: 1512, height: 982 },
  workArea: { x: 0, y: 38, width: 1512, height: 944 },
};

const cutout = { x: 666, y: 0, width: 180, height: 36 };

const geometry = (
  accessibility: NotchAccessibilityState,
  freeSideSpace?: number,
  display: NotchPanelDisplay = macBookWithNotch,
  hardwareCutout: typeof cutout | null = cutout,
) =>
  notchSurfaceGeometry({
    display,
    cutout: hardwareCutout,
    accessibility,
    contentHeight: 160,
    ...(freeSideSpace === undefined ? {} : { freeSideSpace }),
  });

describe("notch surface menu bar clearance", () => {
  it.each<NotchAccessibilityState>(["not-granted", "not-requested", "unknown"])(
    "keeps the top band inside the hardware cutout when Accessibility is %s",
    (accessibility) => {
      const surface = geometry(accessibility, 240);

      expect(surface.menuBarHeight).toBe(38);
      expect(surface.topBand.width).toBeLessThanOrEqual(cutout.width);
      expect(surface.topBand.x).toBeGreaterThanOrEqual(cutout.x);
      expect(surface.topBand.x + surface.topBand.width).toBeLessThanOrEqual(
        cutout.x + cutout.width,
      );
      expect(surface.bounds.x).toBeGreaterThanOrEqual(macBookWithNotch.bounds.x);
      expect(surface.bounds.x + surface.bounds.width).toBeLessThanOrEqual(
        macBookWithNotch.bounds.x + macBookWithNotch.bounds.width,
      );
    },
  );

  it("uses measured free menu bar space only when Accessibility is granted", () => {
    const grantedWithSpace = geometry("granted", 120);
    const grantedWithoutSpace = geometry("granted");
    const untrustedWithSpace = geometry("not-granted", 120);

    expect(grantedWithSpace.topBand.width).toBeGreaterThan(cutout.width);
    expect(grantedWithSpace.topBand.x).toBeLessThanOrEqual(cutout.x);
    expect(grantedWithoutSpace.topBand.width).toBeLessThanOrEqual(cutout.width);
    expect(untrustedWithSpace.topBand.width).toBeLessThanOrEqual(cutout.width);
  });

  it("keeps undrawn menu bar areas click-through while the drawn surface captures input", () => {
    const surface = geometry("not-granted");
    const outsideTopBand = { x: surface.topBand.x - 20, y: 10 };
    const insideTopBand = {
      x: surface.topBand.x + Math.floor(surface.topBand.width / 2),
      y: surface.topBand.y + 10,
    };
    const insideContent = {
      x: surface.bounds.x + Math.floor(surface.bounds.width / 2),
      y: surface.menuBarHeight + 40,
    };

    expect(notchSurfaceHitTest(surface, outsideTopBand)).toBe(false);
    expect(notchSurfaceHitTest(surface, insideTopBand)).toBe(true);
    expect(notchSurfaceHitTest(surface, insideContent)).toBe(true);
  });

  it("falls back to the conservative simulated notch without hardware helper geometry", () => {
    const granted = geometry("granted", 400, macBookWithNotch, null);
    const unknown = geometry("unknown", 400, macBookWithNotch, null);

    expect(granted.topBand.width).toBeGreaterThan(0);
    expect(granted.topBand.width).toBeLessThanOrEqual(granted.bounds.width);
    expect(granted.topBand).toEqual(unknown.topBand);
    expect(granted.menuBarHeight).toBe(38);
  });
});
