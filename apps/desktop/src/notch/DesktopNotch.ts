// @effect-diagnostics nodeBuiltinImport:off -- the channel only has to be unguessable within this app run, and the panel never receives it over the wire

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as NodeCrypto from "node:crypto";

import * as Electron from "electron";

import type { NotchLayout, NotchPanelState } from "@t3tools/contracts";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { NOTCH_LOCK_CHANGED_CHANNEL } from "../ipc/channels.ts";
import {
  NOTCH_PANEL_DEFAULT_CONTENT_HEIGHT,
  notchMenuBarHeight,
  notchPanelGeometry,
} from "./notchPanelBounds.ts";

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
  let panel: Electron.BrowserWindow | null = null;

  const livePanel = (): Electron.BrowserWindow | null =>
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

  const createPanel = Effect.fn("desktop.notch.createPanel")(function* (contentHeight: number) {
    const { x, y, width, height } = notchPanelGeometry(
      Electron.screen.getPrimaryDisplay(),
      contentHeight,
    );
    const window = yield* electronWindow.create(
      {
        x,
        y,
        width,
        height,
        // Electron has no notch API, so the window is a transparent canvas over the menu bar.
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
    );
    window.setAlwaysOnTop(true, "screen-saver");
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    panel = window;
    window.once("closed", () => {
      if (panel === window) panel = null;
    });
    yield* Effect.promise(() =>
      window.loadURL(
        `${getDesktopUrl(environment.isDevelopment)}#/notch?channel=${encodeURIComponent(channel)}`,
      ),
    ).pipe(
      Effect.catchCause((cause) => Effect.logWarning("Could not load the notch renderer", cause)),
    );
    return window;
  });

  const openPanel = (contentHeight: number) =>
    createPanel(contentHeight).pipe(
      Effect.tapError((error) => Effect.logWarning("Could not create the notch panel", error)),
      Effect.orElseSucceed((): Electron.BrowserWindow | null => null),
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
      const current = livePanel();
      if (!state.visible) {
        current?.hide();
        return;
      }
      // The renderer reports the total height it draws, menu bar padding included, and the
      // geometry adds the menu bar itself, so subtract it before measuring the content.
      const display = Electron.screen.getPrimaryDisplay();
      const contentHeight = Math.max(0, state.height - notchMenuBarHeight(display));
      const window = current ?? (yield* openPanel(contentHeight));
      if (window === null) return;
      // 0 is the main window asking to show before the panel measured; keep its current bounds.
      if (state.height > 0) window.setBounds(notchPanelGeometry(display, contentHeight));
      if (!(yield* watchMainWindow())) return;
      // showInactive: the panel appears without taking focus from the app the user is typing in.
      window.showInactive();
    }),
    showPanel: Effect.fn("desktop.notch.showPanel")(function* (visible) {
      if (!supported) return null;
      const current = livePanel();
      if (!visible) {
        current?.hide();
        return null;
      }
      // The height belongs to the renderer's measurement, so opening only reveals the default.
      const window = current ?? (yield* openPanel(NOTCH_PANEL_DEFAULT_CONTENT_HEIGHT));
      if (window !== null && (yield* watchMainWindow())) {
        window.showInactive();
      }
      // Answered even when the panel failed to open: a later call reuses the same channel.
      return channel;
    }),
    layout: Effect.sync(() => {
      if (!supported) return null;
      const display = Electron.screen.getPrimaryDisplay();
      return {
        menuBarHeight: notchMenuBarHeight(display),
        width: notchPanelGeometry(display, 0).width,
      };
    }),
    locked: Ref.get(lockedRef),
  });
});

export const layer = Layer.effect(DesktopNotch, make);
