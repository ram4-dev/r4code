import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { beforeEach, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";

const native = vi.hoisted(() => ({
  isReady: vi.fn(() => true),
  getSystemIdleState: vi.fn((): "unknown" | "active" | "idle" | "locked" => "active"),
  listeners: new Map<string, () => void>(),
}));
vi.mock("electron", () => ({
  app: {
    isReady: native.isReady,
    once: vi.fn(),
  },
  powerMonitor: {
    on: (event: string, listener: () => void) => native.listeners.set(event, listener),
    getSystemIdleState: native.getSystemIdleState,
  },
  // A MacBook display: the notch panel is measured from the menu bar below the top edge.
  screen: {
    getPrimaryDisplay: () => ({
      bounds: { x: 0, y: 0, width: 1512, height: 982 },
      workArea: { x: 0, y: 38, width: 1512, height: 982 - 38 },
    }),
  },
  BrowserWindow: {},
}));

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { NOTCH_LOCK_CHANGED_CHANNEL } from "../ipc/channels.ts";
import * as DesktopNotch from "./DesktopNotch.ts";

import type * as Electron from "electron";

type ElectronWindowOverrides = Pick<
  Partial<ElectronWindow.ElectronWindow["Service"]>,
  "create" | "sendAll" | "main"
>;

const makePanel = (loadURL: () => Promise<void> = () => Promise.resolve()) => ({
  setAlwaysOnTop: vi.fn(),
  setVisibleOnAllWorkspaces: vi.fn(),
  once: vi.fn(),
  loadURL: vi.fn(loadURL),
  showInactive: vi.fn(),
  setBounds: vi.fn(),
  hide: vi.fn(),
  isDestroyed: vi.fn(() => false),
});

const layerTest = (overrides: ElectronWindowOverrides = {}, platform: NodeJS.Platform = "darwin") =>
  DesktopNotch.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HostProcess.Platform, platform),
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          isDevelopment: false,
          preloadPath: "",
        } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
        Layer.succeed(ElectronWindow.ElectronWindow, {
          create: vi.fn(() => Effect.die("the lock broadcast never creates a window")),
          sendAll: vi.fn(() => Effect.void),
          main: Effect.succeedNone,
          ...overrides,
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
      ),
    ),
  );

beforeEach(() => {
  vi.clearAllMocks();
  native.listeners.clear();
  native.isReady.mockReturnValue(true);
  native.getSystemIdleState.mockReturnValue("active");
});

it.effect("tells every window the screen locked, not only the panel", () => {
  const sendAll = vi.fn(() => Effect.void);
  return Effect.gen(function* () {
    const notch = yield* DesktopNotch.DesktopNotch;
    expect(notch.supported).toBe(true);
    expect(yield* notch.locked).toBe(false);

    native.listeners.get("lock-screen")!();
    expect(sendAll).toHaveBeenCalledWith(NOTCH_LOCK_CHANGED_CHANNEL, true);
    expect(yield* notch.locked).toBe(true);

    native.listeners.get("unlock-screen")!();
    expect(sendAll).toHaveBeenLastCalledWith(NOTCH_LOCK_CHANGED_CHANNEL, false);
    expect(yield* notch.locked).toBe(false);
  }).pipe(Effect.provide(layerTest({ sendAll })));
});

it.effect("starts locked when the system reports a locked screen", () => {
  native.getSystemIdleState.mockReturnValue("locked");
  return Effect.gen(function* () {
    const notch = yield* DesktopNotch.DesktopNotch;
    expect(yield* notch.locked).toBe(true);
  }).pipe(Effect.provide(layerTest()));
});

it.effect("never reports unlocked when the system cannot answer", () => {
  native.getSystemIdleState.mockImplementation(() => {
    throw new Error("no lock state");
  });
  const sendAll = vi.fn(() => Effect.void);
  return Effect.gen(function* () {
    const notch = yield* DesktopNotch.DesktopNotch;
    expect(yield* notch.locked).not.toBe(false);
    native.listeners.get("unlock-screen")!();
    expect(yield* notch.locked).toBe(false);
  }).pipe(Effect.provide(layerTest({ sendAll })));
});

it.effect("tracks the screen lock on platforms without a notch too", () =>
  Effect.gen(function* () {
    const notch = yield* DesktopNotch.DesktopNotch;
    expect(notch.supported).toBe(false);
    expect(yield* notch.locked).toBe(false);
  }).pipe(Effect.provide(layerTest({}, "linux"))),
);

it.effect("loads the panel with a private channel and returns it to the main window", () => {
  const loadURL = vi.fn(() => Promise.resolve());
  const window = {
    setAlwaysOnTop: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    once: vi.fn(),
    loadURL,
    showInactive: vi.fn(),
    setBounds: vi.fn(),
    hide: vi.fn(),
    isDestroyed: vi.fn(() => false),
  };
  return Effect.gen(function* () {
    const notch = yield* DesktopNotch.DesktopNotch;
    const token = yield* notch.showPanel(true);
    expect(token).toMatch(/^[0-9a-f-]{36}$/);
    expect(loadURL).toHaveBeenCalledWith(expect.stringContaining(`#/notch?channel=${token}`));
    expect(yield* notch.showPanel(false)).toBeNull();
    expect(yield* notch.showPanel(true)).toBe(token);
  }).pipe(
    Effect.provide(
      layerTest({
        create: vi.fn(() => Effect.succeed(window as unknown as Electron.BrowserWindow)),
      }),
    ),
  );
});

it.effect("hides the reused panel when any main window closes", () => {
  const listenersA: Array<() => void> = [];
  const listenersB: Array<() => void> = [];
  const panel = makePanel();
  const mainA = {
    isDestroyed: vi.fn(() => false),
    once: vi.fn((_event: string, listener: () => void) => listenersA.push(listener)),
  };
  const mainB = {
    isDestroyed: vi.fn(() => false),
    once: vi.fn((_event: string, listener: () => void) => listenersB.push(listener)),
  };
  let currentMain: Electron.BrowserWindow | null = null;
  return Effect.gen(function* () {
    const notch = yield* DesktopNotch.DesktopNotch;
    currentMain = mainA as unknown as Electron.BrowserWindow;
    yield* notch.showPanel(true);
    expect(listenersA).toHaveLength(1);
    listenersA[0]!();
    expect(panel.hide).toHaveBeenCalledTimes(1);
    // A new main window after the Dock reopens the app.
    currentMain = mainB as unknown as Electron.BrowserWindow;
    yield* notch.showPanel(true);
    expect(listenersB).toHaveLength(1);
    listenersB[0]!();
    expect(panel.hide).toHaveBeenCalledTimes(2);
  }).pipe(
    Effect.provide(
      layerTest({
        create: vi.fn(() => Effect.succeed(panel as unknown as Electron.BrowserWindow)),
        main: Effect.sync(() => (currentMain === null ? Option.none() : Option.some(currentMain))),
      }),
    ),
  );
});

it.effect("hides the replacement panel when the same main window closes", () => {
  const listeners: Array<() => void> = [];
  const p1 = makePanel();
  const p2 = makePanel();
  let created = 0;
  const panels = [p1, p2];
  const main = {
    isDestroyed: vi.fn(() => false),
    once: vi.fn((_event: string, listener: () => void) => listeners.push(listener)),
  };
  return Effect.gen(function* () {
    const notch = yield* DesktopNotch.DesktopNotch;
    yield* notch.showPanel(true);
    expect(listeners).toHaveLength(1);
    p1.isDestroyed.mockReturnValue(true);
    yield* notch.showPanel(true);
    expect(created).toBe(2);
    listeners[0]!();
    expect(p2.hide).toHaveBeenCalledTimes(1);
    expect(p1.hide).not.toHaveBeenCalled();
  }).pipe(
    Effect.provide(
      layerTest({
        create: vi.fn(() =>
          Effect.succeed(panels[created++]! as unknown as Electron.BrowserWindow),
        ),
        main: Effect.sync(() => Option.some(main as unknown as Electron.BrowserWindow)),
      }),
    ),
  );
});

it.effect("hides the panel when the main window is destroyed while loadURL is pending", () => {
  let resolveLoad: () => void = () => {};
  const pendingLoad = new Promise<void>((resolve) => {
    resolveLoad = resolve;
  });
  let resolveLoadStarted: () => void = () => {};
  const loadStarted = new Promise<void>((resolve) => {
    resolveLoadStarted = resolve;
  });
  const panel = makePanel(() => {
    resolveLoadStarted();
    return pendingLoad;
  });
  let mainDestroyed = false;
  const main = {
    isDestroyed: vi.fn(() => mainDestroyed),
    once: vi.fn(),
  };
  return Effect.gen(function* () {
    const notch = yield* DesktopNotch.DesktopNotch;
    const fiber = yield* notch.showPanel(true).pipe(Effect.forkChild({ startImmediately: true }));
    yield* Effect.promise(() => loadStarted);
    mainDestroyed = true;
    resolveLoad();
    yield* Fiber.join(fiber);
    expect(panel.hide).toHaveBeenCalledTimes(1);
    expect(panel.showInactive).not.toHaveBeenCalled();
  }).pipe(
    Effect.provide(
      layerTest({
        create: vi.fn(() => Effect.succeed(panel as unknown as Electron.BrowserWindow)),
        main: Effect.sync(() => Option.some(main as unknown as Electron.BrowserWindow)),
      }),
    ),
  );
});

it.effect("retries an unknown lock state until the system answers", () => {
  native.getSystemIdleState.mockReturnValueOnce("unknown").mockReturnValue("active");
  const sendAll = vi.fn(() => Effect.void);
  return Effect.gen(function* () {
    const notch = yield* DesktopNotch.DesktopNotch;
    expect(yield* notch.locked).toBeNull();
    expect(sendAll).not.toHaveBeenCalled();
    yield* TestClock.adjust("1 second");
    yield* Effect.yieldNow;
    expect(yield* notch.locked).toBe(false);
    expect(sendAll).toHaveBeenCalledWith(NOTCH_LOCK_CHANGED_CHANNEL, false);
  }).pipe(Effect.provide(layerTest({ sendAll })));
});
