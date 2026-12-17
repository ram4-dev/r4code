import { NotchLayoutSchema, NotchPanelState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as DesktopNotch from "../../notch/DesktopNotch.ts";
import {
  isAccessibilityTrusted,
  notifyNotchAccessibilityChanged,
  requestMacNotchAccessibility,
} from "../../notch/notchAccessibility.ts";
import * as MacPermissions from "../../permissions/MacPermissions.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";

export const setNotchPanel = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_NOTCH_PANEL_CHANNEL,
  payload: NotchPanelState,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.notch.setPanel")(function* (state) {
    const notch = yield* DesktopNotch.DesktopNotch;
    yield* notch.setPanel(state);
  }),
});

export const showNotchPanel = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SHOW_NOTCH_PANEL_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.notch.showPanel")(function* (visible) {
    const notch = yield* DesktopNotch.DesktopNotch;
    return yield* notch.showPanel(visible);
  }),
});

export const getNotchLayout = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_NOTCH_LAYOUT_CHANNEL,
  payload: Schema.Undefined,
  result: Schema.NullOr(NotchLayoutSchema),
  handler: Effect.fn("desktop.ipc.notch.getLayout")(function* () {
    const notch = yield* DesktopNotch.DesktopNotch;
    return yield* notch.layout;
  }),
});

export const getNotchLocked = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_NOTCH_LOCKED_CHANNEL,
  payload: Schema.Undefined,
  result: Schema.NullOr(Schema.Boolean),
  handler: Effect.fn("desktop.ipc.notch.getLocked")(function* () {
    const notch = yield* DesktopNotch.DesktopNotch;
    return yield* notch.locked;
  }),
});

export const requestNotchAccessibility = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.REQUEST_NOTCH_ACCESSIBILITY_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.notch.requestAccessibility")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    if (environment.platform !== "darwin") return;
    const trusted = requestMacNotchAccessibility(environment);
    notifyNotchAccessibilityChanged();
    if (trusted === true) return;
    const shell = yield* ElectronShell.ElectronShell;
    const permissions = yield* MacPermissions.MacPermissions;
    const opened = yield* shell.openSystemSettings("accessibility");
    if (!opened) return;
    const owner =
      (
        Electron as {
          readonly BrowserWindow?: {
            readonly getFocusedWindow?: () => Electron.BrowserWindow | null;
          };
        }
      ).BrowserWindow?.getFocusedWindow?.() ?? null;
    yield* permissions.showHelper("accessibility", owner, () => isAccessibilityTrusted() === true);
  }),
});
