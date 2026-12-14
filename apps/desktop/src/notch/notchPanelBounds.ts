export const NOTCH_PANEL_WIDTH = 480;
export const NOTCH_PANEL_MAX_CONTENT_HEIGHT = 420;
/** The height a panel gets when nothing has measured it yet; the renderer reports the real one. */
export const NOTCH_PANEL_DEFAULT_CONTENT_HEIGHT = 160;

export interface NotchPanelDisplay {
  readonly bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly workArea: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}

export interface NotchPanelGeometry {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly menuBarHeight: number;
}

/** The screen's menu bar height: the panel draws itself below it. */
export function notchMenuBarHeight(display: NotchPanelDisplay): number {
  return Math.max(0, display.workArea.y - display.bounds.y);
}

/**
 * Where the window goes: centered at the top, covering the menu bar and the notch, with the
 * content height capped. Electron has no notch API, so the menu bar is the reference.
 */
export function notchPanelGeometry(
  display: NotchPanelDisplay,
  contentHeight: number,
): NotchPanelGeometry {
  const menuBarHeight = notchMenuBarHeight(display);
  const width = Math.max(1, Math.min(NOTCH_PANEL_WIDTH, display.bounds.width));
  const content = Math.min(NOTCH_PANEL_MAX_CONTENT_HEIGHT, Math.max(0, Math.round(contentHeight)));

  return {
    x: display.bounds.x + Math.round((display.bounds.width - width) / 2),
    y: display.bounds.y,
    width,
    height: menuBarHeight + content,
    menuBarHeight,
  };
}
