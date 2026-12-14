import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { assert, it } from "@effect/vitest";
import { expect, vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopNotch from "../notch/DesktopNotch.ts";
import * as CHANNELS from "./channels.ts";
import * as DesktopIpc from "./DesktopIpc.ts";
import * as NotchIpc from "./methods/notch.ts";

it.effect("answers only the main window's top frame", () =>
  Effect.gen(function* () {
    const mainFrame = {};
    const invoke = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    const sync = new Map<string, DesktopIpc.DesktopIpcSyncListener>();
    const ipc = yield* DesktopIpc.DesktopIpc.pipe(
      Effect.provide(
        DesktopIpc.layer({
          removeHandler: (channel) => void invoke.delete(channel),
          handle: (channel, listener) => void invoke.set(channel, listener),
          removeAllListeners: (channel) => void sync.delete(channel),
          on: (channel, listener) => void sync.set(channel, listener),
        }).pipe(
          Layer.provide(
            Layer.mock(ElectronWindow.ElectronWindow, {
              main: Effect.succeedSome({
                webContents: { id: 1, mainFrame },
              } as unknown as Electron.BrowserWindow),
            }),
          ),
        ),
      ),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: "token",
        payload: Schema.Void,
        result: Schema.String,
        handler: () => Effect.succeed("secret"),
      }),
    );
    yield* ipc.handleSync({ channel: "token-sync", handler: () => Effect.succeed("secret") });

    const senders = {
      app: { sender: { id: 1 }, senderFrame: mainFrame },
      appSubframe: { sender: { id: 1 }, senderFrame: {} },
      previewGuest: { sender: { id: 2 }, senderFrame: {} },
    };
    const results: Record<string, unknown> = {};
    for (const [name, sender] of Object.entries(senders)) {
      const event = { ...sender, returnValue: "unset" as unknown };
      sync.get("token-sync")!(event);
      results[name] = [
        yield* Effect.promise(() =>
          Promise.resolve(invoke.get("token")!(sender, undefined)).catch(() => "rejected"),
        ),
        event.returnValue,
      ];
    }
    assert.deepEqual(results, {
      app: ["secret", "secret"],
      appSubframe: ["rejected", undefined],
      previewGuest: ["rejected", undefined],
    });
  }),
);

it.effect("rejects the notch panel's lock query, which is why the panel must not ask", () =>
  Effect.gen(function* () {
    const mainFrame = {};
    const invoke = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    const notch = {
      locked: Effect.succeed(true),
    } as unknown as DesktopNotch.DesktopNotch["Service"];
    const ipc = yield* DesktopIpc.DesktopIpc.pipe(
      Effect.provide(
        DesktopIpc.layer({
          removeHandler: (channel) => void invoke.delete(channel),
          handle: (channel, listener) => void invoke.set(channel, listener),
          removeAllListeners: () => {},
          on: () => {},
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(ElectronWindow.ElectronWindow, {
                main: Effect.succeedSome({
                  webContents: { id: 1, mainFrame },
                } as unknown as Electron.BrowserWindow),
              }),
              Layer.succeed(DesktopNotch.DesktopNotch, notch),
            ),
          ),
        ),
      ),
    );
    yield* ipc
      .handle(NotchIpc.getNotchLocked)
      .pipe(Effect.provideService(DesktopNotch.DesktopNotch, notch));
    const main = yield* Effect.promise(() =>
      Promise.resolve(
        invoke.get(CHANNELS.GET_NOTCH_LOCKED_CHANNEL)!(
          { sender: { id: 1 }, senderFrame: mainFrame },
          undefined,
        ),
      ),
    );
    const panel = yield* Effect.promise(() =>
      Promise.resolve(
        invoke.get(CHANNELS.GET_NOTCH_LOCKED_CHANNEL)!(
          { sender: { id: 2 }, senderFrame: {} },
          undefined,
        ),
      ).catch(() => "rejected"),
    );
    expect(main).toBe(true);
    expect(panel).toBe("rejected");
  }),
);
