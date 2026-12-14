import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { beforeEach, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";

const native = vi.hoisted(() => ({
  isReady: vi.fn(() => true),
  getSystemIdleState: vi.fn((): "active" | "idle" | "locked" => "active"),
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
  const panel = {
    setAlwaysOnTop: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    once: vi.fn(),
    loadURL: vi.fn(() => Promise.resolve()),
    showInactive: vi.fn(),
    setBounds: vi.fn(),
    hide: vi.fn(),
    isDestroyed: vi.fn(() => false),
  };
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
    yield* notch.showPanel(false);
    // A new main window after the Dock reopens the app.
    currentMain = mainB as unknown as Electron.BrowserWindow;
    yield* notch.showPanel(true);
    expect(listenersB).toHaveLength(1);
    listenersB[0]!();
    expect(panel.hide).toHaveBeenCalled();
  }).pipe(
    Effect.provide(
      layerTest({
        create: vi.fn(() => Effect.succeed(panel as unknown as Electron.BrowserWindow)),
        main: Effect.sync(() => (currentMain === null ? Option.none() : Option.some(currentMain))),
      }),
    ),
  );
});
