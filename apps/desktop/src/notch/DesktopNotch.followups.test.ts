import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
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
  "create" | "sendAll" | "main" | "clearMain"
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

it.effect("counts each hide separately when any main window closes", () => {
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
  const closedListeners: Array<() => void> = [];
  let currentMain: Option.Option<Electron.BrowserWindow> = Option.none();
  const main = {
    isDestroyed: vi.fn(() => Option.isNone(currentMain)),
    once: vi.fn((event: string, listener: () => void) => {
      if (event === "closed") closedListeners.push(listener);
    }),
  };
  currentMain = Option.some(main as unknown as Electron.BrowserWindow);
  const clearMain = vi.fn((_window: Option.Option<Electron.BrowserWindow>) =>
    Effect.sync(() => {
      currentMain = Option.none();
    }),
  );
  const closeMain = Effect.gen(function* () {
    for (const listener of closedListeners) listener();
    yield* clearMain(Option.some(main as unknown as Electron.BrowserWindow));
  });
  return Effect.gen(function* () {
    const notch = yield* DesktopNotch.DesktopNotch;
    const fiber = yield* notch.showPanel(true).pipe(Effect.forkChild({ startImmediately: true }));
    yield* Effect.promise(() => loadStarted);
    yield* closeMain;
    resolveLoad();
    yield* Fiber.join(fiber);
    expect(panel.hide).toHaveBeenCalledTimes(1);
    expect(panel.showInactive).not.toHaveBeenCalled();
  }).pipe(
    Effect.provide(
      layerTest({
        create: vi.fn(() => Effect.succeed(panel as unknown as Electron.BrowserWindow)),
        main: Effect.sync(() => currentMain),
        clearMain,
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

it.effect("stops retrying the lock when the layer scope closes", () => {
  native.getSystemIdleState.mockReturnValue("unknown");
  return Effect.gen(function* () {
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(layerTest(), scope);
    const notch = Context.get(context, DesktopNotch.DesktopNotch);
    expect(yield* notch.locked).toBeNull();
    expect(native.getSystemIdleState).toHaveBeenCalledTimes(1);
    yield* TestClock.adjust("1 second");
    yield* Effect.yieldNow;
    expect(native.getSystemIdleState).toHaveBeenCalledTimes(2);
    yield* Scope.close(scope, Exit.void);
    yield* Effect.yieldNow;
    yield* TestClock.adjust("2 seconds");
    yield* Effect.yieldNow;
    expect(native.getSystemIdleState).toHaveBeenCalledTimes(2);
  });
});
