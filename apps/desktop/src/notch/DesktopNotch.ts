// @effect-diagnostics nodeBuiltinImport:off -- the channel only has to be unguessable within this app run, and the panel never receives it over the wire

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

import * as NodeCrypto from "node:crypto";

import * as Electron from "electron";

import type { NotchDisplayPreference, NotchLayout, NotchPanelState } from "@t3tools/contracts";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import {
  NOTCH_ACCESSIBILITY_CHANGED_CHANNEL,
  NOTCH_LOCK_CHANGED_CHANNEL,
} from "../ipc/channels.ts";
import {
  readMacNotchHelper,
  selectMacNotchDisplay,
  type MacNotchDisplayLike,
} from "./macNotchHelper.ts";
import { onNotchAccessibilityChanged, readNotchAccessibilityState } from "./notchAccessibility.ts";
import { readMenuBarFreeSideSpace } from "./notchMenuBarSpace.ts";
import { NOTCH_PANEL_DEFAULT_CONTENT_HEIGHT } from "./notchPanelBounds.ts";
import {
  notchSurfaceGeometry,
  notchSurfaceHitTest,
  type NotchSurface,
} from "./notchSurfaceLayout.ts";

export class DesktopNotch extends Context.Service<
  DesktopNotch,
  {
    /** Whether this platform has a notch; off macOS only the panel and layout calls are no-ops. */
    readonly supported: boolean;
    readonly setPanel: (state: NotchPanelState) => Effect.Effect<void>;
    /** Returns the channel the panel of this app run listens on, or null when it stays hidden. */
    readonly showPanel: (visible: boolean) => Effect.Effect<string | null>;
    readonly layout: Effect.Effect<NotchLayout | null>;
    readonly locked: Effect.Effect<boolean | null>;
  }
>()("@t3tools/desktop/notch/DesktopNotch") {}

interface ScreenLike {
  readonly getPrimaryDisplay?: () => MacNotchDisplayLike;
  readonly getAllDisplays?: () => ReadonlyArray<MacNotchDisplayLike>;
  readonly on?: (event: string, listener: () => void) => void;
  readonly removeListener?: (event: string, listener: () => void) => void;
}

type PanelWindow = Electron.BrowserWindow;

const setPanelBounds = (window: Electron.BrowserWindow, bounds: NotchSurface["bounds"]) => {
  try {
    window.setBounds(bounds, true);
  } catch {}
};

const toNotchLayout = (surface: NotchSurface): NotchLayout => ({
  menuBarHeight: surface.menuBarHeight,
  width: surface.bounds.width,
  accessibility: surface.accessibility,
  topBand: {
    x: surface.topBand.x - surface.bounds.x,
    y: surface.topBand.y - surface.bounds.y,
    width: surface.topBand.width,
    height: surface.topBand.height,
  },
  bounds: {
    x: 0,
    y: 0,
    width: surface.bounds.width,
    height: surface.bounds.height,
  },
});

/** @public */
export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const supported = platform === "darwin";
  // Unknown until the system answers; nothing may report unlocked before that.
  const lockedRef = yield* Ref.make<boolean | null>(null);
  // The only channel name this app run's main window and panel share, so another renderer of the
  // same origin cannot subscribe to their views or post interactions of its own.
  const channel = NodeCrypto.randomUUID();
  let panel: PanelWindow | null = null;
  let lastSurface: NotchSurface | null = null;
  let lastPointer: { readonly x: number; readonly y: number } | undefined;
  let lastIgnoreMouse: boolean | null = null;
  let lastIgnoreWindow: PanelWindow | null = null;
  let lastSurfaceKey: string | null = null;
  let lastRendererHeight = 0;
  let displayPreference: NotchDisplayPreference = "main";
  const panelLock = yield* Semaphore.make(1);

  const livePanel = (): PanelWindow | null =>
    panel !== null && !panel.isDestroyed() ? panel : null;

  let watchedMain: Electron.BrowserWindow | null = null;

  // The panel is reused across main windows: each new main window must hide whichever panel is
  // live when it closes.
  const watchMainWindow = Effect.fn("desktop.notch.watchMainWindow")(function* () {
    const mainWindow = yield* electronWindow.main;
    if (Option.isNone(mainWindow)) {
      livePanel()?.hide();
      return false;
    }
    const main = mainWindow.value;
    if (main.isDestroyed()) {
      livePanel()?.hide();
      return false;
    }
    if (main === watchedMain) return true;
    watchedMain = main;
    main.once("closed", () => {
      if (watchedMain === main) watchedMain = null;
      livePanel()?.hide();
    });
    return true;
  });

  const resolveSurface = Effect.fn("desktop.notch.resolveSurface")(function* (
    rendererHeight: number,
    defaultContentWhenEmpty: boolean,
  ) {
    const screen = Electron.screen as unknown as ScreenLike | undefined;
    const primary =
      typeof screen?.getPrimaryDisplay === "function" ? screen.getPrimaryDisplay() : undefined;
    const displays =
      typeof screen?.getAllDisplays === "function"
        ? screen.getAllDisplays()
        : primary === undefined
          ? []
          : [primary];
    const helper = yield* Effect.promise(() => readMacNotchHelper(environment));
    const selection = selectMacNotchDisplay(displays, helper, primary, displayPreference);
    const accessibility = readNotchAccessibilityState(environment);
    const menuBarHeight = Math.max(0, selection.display.workArea.y - selection.display.bounds.y);
    const contentHeight =
      rendererHeight > 0
        ? Math.max(0, rendererHeight - menuBarHeight)
        : defaultContentWhenEmpty
          ? NOTCH_PANEL_DEFAULT_CONTENT_HEIGHT
          : 0;
    const freeSideSpace =
      selection.cutout !== null && accessibility === "granted" && menuBarHeight > 0
        ? yield* Effect.promise(() => {
            const provisional = notchSurfaceGeometry({
              display: selection.display,
              cutout: selection.cutout,
              accessibility,
              contentHeight,
            });
            return readMenuBarFreeSideSpace({
              platform,
              accessibility,
              display: selection.display.bounds,
              topBand: provisional.topBand,
              menuBarHeight,
            });
          })
        : undefined;
    return notchSurfaceGeometry({
      display: selection.display,
      cutout: selection.cutout,
      accessibility,
      contentHeight,
      ...(freeSideSpace === undefined ? {} : { freeSideSpace }),
    });
  });

  const applyMousePassthrough = (
    window: PanelWindow,
    surface: NotchSurface | null,
    pointer: { readonly x: number; readonly y: number } | undefined,
  ) => {
    if (surface === null) return;
    const inside =
      pointer !== undefined &&
      notchSurfaceHitTest(surface, {
        x: surface.bounds.x + pointer.x,
        y: surface.bounds.y + pointer.y,
      });
    const ignore = !inside;
    const target = window as unknown as {
      readonly setIgnoreMouseEvents?: (
        ignore: boolean,
        options?: { readonly forward?: boolean },
      ) => void;
    };
    if (typeof target.setIgnoreMouseEvents !== "function") return;
    if (lastIgnoreWindow === window && lastIgnoreMouse === ignore) return;
    try {
      target.setIgnoreMouseEvents(ignore, { forward: true });
      lastIgnoreMouse = ignore;
      lastIgnoreWindow = window;
    } catch {}
  };

  const createPanel = Effect.fn("desktop.notch.createPanel")(function* (surface: NotchSurface) {
    const { x, y, width, height } = surface.bounds;
    const window = (yield* electronWindow.create(
      {
        x,
        y,
        width,
        height,
        ...(supported ? { type: "panel" as const } : {}),
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        hasShadow: false,
        roundedCorners: false,
        acceptFirstMouse: true,
        show: false,
        alwaysOnTop: true,
        webPreferences: {
          preload: environment.preloadPath,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      },
      { auxiliary: true },
    )) as PanelWindow;
    window.setAlwaysOnTop(true, "status", 1);
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    panel = window;
    lastSurface = surface;
    lastPointer = undefined;
    lastIgnoreMouse = null;
    lastIgnoreWindow = null;
    window.once("closed", () => {
      if (panel === window) panel = null;
      if (lastIgnoreWindow === window) {
        lastIgnoreWindow = null;
        lastIgnoreMouse = null;
      }
      if (lastSurface !== null && panel === null) lastSurface = null;
      lastSurfaceKey = null;
      lastRendererHeight = 0;
    });
    applyMousePassthrough(window, surface, undefined);
    yield* Effect.promise(() =>
      window.loadURL(
        `${getDesktopUrl(environment.isDevelopment)}#/notch?channel=${encodeURIComponent(channel)}`,
      ),
    ).pipe(
      Effect.catchCause((cause) => Effect.logWarning("Could not load the notch renderer", cause)),
    );
    return window;
  });

  const openPanel = (surface: NotchSurface) =>
    createPanel(surface).pipe(
      Effect.tapError((error) => Effect.logWarning("Could not create the notch panel", error)),
      Effect.orElseSucceed((): PanelWindow | null => null),
    );

  // macOS reports the lock through the idle state; any answer that is not a clear "locked" or a
  // clear "not locked" stays unknown, and unknown is treated as locked.
  const readScreenLocked = (): boolean | null => {
    try {
      const state = Electron.powerMonitor.getSystemIdleState(60);
      if (state === "locked") return true;
      if (state === "active" || state === "idle") return false;
      return null;
    } catch {
      return null;
    }
  };

  // The lock is not a notch concern: the web and desktop clients read it on every platform.
  const runSync = Effect.runSyncWith(yield* Effect.context());
  const runFork = Effect.runForkWith(yield* Effect.context());
  // The main window is the one that decides and answers, so the lock has to reach every
  // renderer, not only the panel.
  let lockRetryFiber: Fiber.Fiber<void, never> | undefined;
  const clearLockRetry = () => {
    if (lockRetryFiber === undefined) return;
    const fiber = lockRetryFiber;
    lockRetryFiber = undefined;
    runFork(Fiber.interrupt(fiber));
  };
  const broadcast = (locked: boolean) => {
    clearLockRetry();
    runSync(Ref.set(lockedRef, locked));
    runSync(electronWindow.sendAll(NOTCH_LOCK_CHANGED_CHANNEL, locked));
  };
  const scheduleLockRetry = () => {
    if (lockRetryFiber !== undefined) return;
    lockRetryFiber = runFork(
      Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep("1 second");
          const locked = readScreenLocked();
          if (locked === null) continue;
          lockRetryFiber = undefined;
          broadcast(locked);
          return;
        }
      }),
    );
  };
  const broadcastLayout = Effect.fn("desktop.notch.broadcastLayout")(function* (
    rendererHeight: number,
  ) {
    const surface = yield* resolveSurface(rendererHeight, true);
    lastSurfaceKey = null;
    yield* electronWindow.sendAll(NOTCH_ACCESSIBILITY_CHANGED_CHANNEL, toNotchLayout(surface));
    return surface;
  });
  const handleExternalChange = () => {
    runFork(
      Semaphore.withPermit(
        panelLock,
        Effect.gen(function* () {
          const current = livePanel();
          const surface = yield* broadcastLayout(current === null ? 0 : lastRendererHeight);
          if (current !== null) {
            lastSurface = surface;
            yield* Effect.sync(() => setPanelBounds(current, surface.bounds));
            applyMousePassthrough(current, surface, lastPointer);
          }
        }),
      ).pipe(Effect.ignoreCause),
    );
  };

  const screenEvents = ["display-added", "display-removed", "display-metrics-changed"] as const;
  const screen = Electron.screen as unknown as ScreenLike | undefined;
  for (const event of screenEvents) {
    if (typeof screen?.on === "function") screen.on(event, handleExternalChange);
  }
  const app = Electron.app as unknown as {
    readonly on?: (event: string, listener: () => void) => void;
    readonly removeListener?: (event: string, listener: () => void) => void;
  };
  if (typeof app?.on === "function") app.on("browser-window-focus", handleExternalChange);
  const stopAccessibility = onNotchAccessibilityChanged(handleExternalChange);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      stopAccessibility();
      for (const event of screenEvents) {
        if (typeof screen?.removeListener === "function") {
          screen.removeListener(event, handleExternalChange);
        }
      }
      if (typeof app?.removeListener === "function") {
        app.removeListener("browser-window-focus", handleExternalChange);
      }
    }),
  );

  yield* Effect.addFinalizer(() =>
    Effect.suspend(() => {
      const fiber = lockRetryFiber;
      lockRetryFiber = undefined;
      return fiber === undefined ? Effect.void : Fiber.interrupt(fiber);
    }),
  );
  const onLocked = () => broadcast(true);
  const onUnlocked = () => broadcast(false);
  // powerMonitor exists only after `ready`; subscribing late keeps startup unblocked.
  const installLockListeners = () => {
    const locked = readScreenLocked();
    if (locked === null) scheduleLockRetry();
    else runSync(Ref.set(lockedRef, locked));
    Electron.powerMonitor.on("lock-screen", onLocked);
    Electron.powerMonitor.on("unlock-screen", onUnlocked);
  };
  if (Electron.app.isReady()) installLockListeners();
  else Electron.app.once("ready", installLockListeners);

  return DesktopNotch.of({
    supported,
    setPanel: Effect.fn("desktop.notch.setPanel")(function* (state) {
      if (!supported) return;
      yield* Semaphore.withPermit(
        panelLock,
        Effect.gen(function* () {
          const preferencesChanged =
            state.notchDisplay !== undefined && state.notchDisplay !== displayPreference;
          if (state.notchDisplay !== undefined) displayPreference = state.notchDisplay;
          const current = livePanel();
          if (!state.visible) {
            current?.hide();
            lastSurfaceKey = null;
            lastRendererHeight = 0;
            return;
          }
          lastRendererHeight = state.height;
          const surfaceKey = `${state.height}:${displayPreference}`;
          const cachedSurface = lastSurface;
          const reusedSurface = cachedSurface !== null && lastSurfaceKey === surfaceKey;
          const surface =
            reusedSurface && cachedSurface !== null
              ? cachedSurface
              : yield* resolveSurface(state.height, true);
          lastSurfaceKey = surfaceKey;
          lastSurface = surface;
          if (state.pointer !== undefined) lastPointer = state.pointer;
          const window = current ?? (yield* openPanel(surface));
          if (window === null) return;
          if (!reusedSurface || preferencesChanged) {
            yield* Effect.sync(() => setPanelBounds(window, surface.bounds));
          }
          applyMousePassthrough(window, surface, lastPointer);
          if (preferencesChanged) {
            yield* electronWindow.sendAll(
              NOTCH_ACCESSIBILITY_CHANGED_CHANNEL,
              toNotchLayout(surface),
            );
          }
          if (!(yield* watchMainWindow())) return;
          // showInactive: the panel appears without taking focus from the app the user is typing in.
          window.showInactive();
        }),
      );
    }),
    showPanel: Effect.fn("desktop.notch.showPanel")(function* (visible) {
      if (!supported) return null;
      return yield* Semaphore.withPermit(
        panelLock,
        Effect.gen(function* () {
          const current = livePanel();
          if (!visible) {
            current?.hide();
            lastSurfaceKey = null;
            lastRendererHeight = 0;
            return null;
          }
          const surface = yield* resolveSurface(current === null ? 0 : lastRendererHeight, true);
          lastSurface = surface;
          lastSurfaceKey = null;
          // The height belongs to the renderer's measurement, so opening only reveals the default.
          const window = current ?? (yield* openPanel(surface));
          if (window !== null && (yield* watchMainWindow())) {
            applyMousePassthrough(window, surface, lastPointer);
            window.showInactive();
          }
          // Answered even when the panel failed to open: a later call reuses the same channel.
          return channel;
        }),
      );
    }),
    layout: Effect.gen(function* () {
      if (!supported) return null;
      return yield* Semaphore.withPermit(
        panelLock,
        Effect.gen(function* () {
          const surface = yield* resolveSurface(0, true);
          lastSurfaceKey = null;
          return toNotchLayout(surface);
        }),
      );
    }),
    locked: Ref.get(lockedRef),
  });
});

export const layer = Layer.effect(DesktopNotch, make);
