import type { NotchLayout, NotchPanelState } from "@t3tools/contracts";

export interface FakeDesktopBridgeOptions {
  readonly clientId: string;
  readonly layout: NotchLayout;
  readonly channelToken?: string;
  readonly locked?: boolean;
  readonly settings?: Record<string, unknown>;
}

export interface FakeDesktopBridgeControl {
  readonly calls: Array<string>;
  readonly panelStates: Array<NotchPanelState>;
  readonly showPanelCalls: Array<boolean>;
  readonly state: {
    layout: NotchLayout;
    locked: boolean;
    settings: Record<string, unknown>;
  };
  grantAccessibility: () => void;
  setLocked: (locked: boolean) => void;
}

/**
 * Installs a minimal desktop preload bridge in the page so the real web app mounts its
 * desktop-only notch coordinator, settings and activity reporter during Playwright runs.
 */
export function installFakeDesktopBridge(options: FakeDesktopBridgeOptions): void {
  const calls: Array<string> = [];
  const panelStates: Array<NotchPanelState> = [];
  const showPanelCalls: Array<boolean> = [];
  const accessibilityListeners = new Set<(layout: NotchLayout | null) => void>();
  const lockListeners = new Set<(locked: boolean) => void>();
  const settings = {
    notchDecisionsEnabled: true,
    notchDecisionSurface: "notch",
    notchDecisionSilent: false,
    notchDecisionExpiryMinutes: 60,
    notchDisplay: "main",
    ...options.settings,
  };
  const state = {
    layout: options.layout,
    locked: options.locked ?? false,
    settings,
  };
  const channelToken = options.channelToken ?? "e2e-notch-channel";
  const updateState = {
    enabled: false,
    status: "disabled",
    channel: "latest",
    currentVersion: "0.0.0-e2e",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: null,
    downloadedVersion: null,
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
  const snapShotState = {
    mode: "unavailable",
    shortcut: "Alt+Shift+S",
    shortcutRegistered: false,
    shortcutMessage: null,
    message: null,
  };
  const cliState = {
    supported: false,
    installedPath: null,
    onPath: false,
    launcherPath: null,
  };
  const sendAccessibility = (next: NotchLayout) => {
    state.layout = next;
    for (const listener of accessibilityListeners) listener(next);
  };
  const subscription = () => () => {};
  const bridge: Record<string, unknown> = {
    getAppBranding: () => null,
    getRelayTelemetryEnabled: () => false,
    getPathForFile: () => "",
    getClientPlatform: () => "darwin",
    getSystemLocale: () => "en-US",
    getPreferredSystemLanguages: () => ["en-US"],
    getLocalEnvironmentEnabled: () => true,
    setLocalEnvironmentEnabled: async () => {},
    getLocalEnvironmentBootstraps: () => [],
    getLocalEnvironmentBearerToken: async () => "",
    getHostEnvironmentId: async () => null,
    getConnectionCatalog: async () => null,
    setConnectionCatalog: async () => true,
    getClientSettings: async () => state.settings,
    setClientSettings: async (next: Record<string, unknown>) => {
      state.settings = { ...state.settings, ...next };
    },
    getUpdateState: async () => updateState,
    checkForUpdate: async () => ({ checked: false, state: updateState }),
    downloadUpdate: async () => ({ accepted: false, completed: false, state: updateState }),
    installUpdate: async () => ({ accepted: false, completed: false, state: updateState }),
    setUpdateChannel: async () => updateState,
    getSnapShotState: async () => snapShotState,
    getWindowFullscreenState: () => false,
    getWindowZoomFactor: () => 1,
    revealWindow: async () => {},
    pasteAsText: async () => {},
    openExternal: async () => true,
    pickFolder: async () => null,
    pickProjectFavicon: async () => null,
    pickThemeFiles: async () => null,
    setTheme: async () => {},
    showContextMenu: async () => null,
    probeRemoteEditors: async () => [],
    discoverSshHosts: async () => [],
    setNotificationBadge: async () => {},
    onNotificationBadgeClear: subscription,
    onTrackpadScrollBegin: subscription,
    onTrackpadScrollEnd: subscription,
    onMenuAction: subscription,
    onQuitShortcut: subscription,
    onSnapShotEvent: subscription,
    onUpdateState: subscription,
    onWindowFullscreenStateChange: subscription,
    onSshPasswordPrompt: subscription,
    onSshPasswordPromptSettled: subscription,
    showNotchPanel: async (visible: boolean) => {
      showPanelCalls.push(visible);
      return visible ? channelToken : null;
    },
    setNotchPanel: async (next: NotchPanelState) => {
      panelStates.push(next);
    },
    getNotchLayout: async () => state.layout,
    getNotchLocked: async () => state.locked,
    onNotchLockChange: (listener: (locked: boolean) => void) => {
      lockListeners.add(listener);
      return () => {
        lockListeners.delete(listener);
      };
    },
    onNotchAccessibilityChange: (listener: (layout: NotchLayout | null) => void) => {
      accessibilityListeners.add(listener);
      return () => {
        accessibilityListeners.delete(listener);
      };
    },
    requestNotchAccessibility: async () => {
      calls.push("request-accessibility");
    },
    openSystemSettings: async (pane: string) => {
      calls.push(`open-system-settings:${pane}`);
      return true;
    },
    checkSystemPermission: async () => false,
    cliCommand: {
      getState: async () => cliState,
      install: async () => cliState,
      uninstall: async () => cliState,
      addToPath: async () => cliState,
    },
    webLinks: {
      setReady: async () => {},
      onOpen: subscription,
    },
    appActivation: {
      setReady: async () => {},
      complete: async () => {},
      onRequest: subscription,
    },
    appleSpeech: undefined,
    preview: new Proxy(
      {},
      {
        get: (_target, property) => {
          if (property === "then") return undefined;
          if (typeof property === "string" && property.startsWith("on")) return subscription;
          return async () => null;
        },
      },
    ),
  };
  const proxy = new Proxy(bridge, {
    get: (target, property) => {
      if (property === "then") return undefined;
      if (typeof property !== "string") return undefined;
      if (Object.prototype.hasOwnProperty.call(target, property)) return target[property];
      if (property.startsWith("on")) return subscription;
      return undefined;
    },
  });
  Object.defineProperty(window, "desktopBridge", {
    value: proxy,
    configurable: true,
    enumerable: true,
  });
  try {
    window.localStorage.setItem("t3.backgroundActivity.clientId", options.clientId);
  } catch {}
  (window as unknown as { __t3E2eBridge: FakeDesktopBridgeControl }).__t3E2eBridge = {
    calls,
    panelStates,
    showPanelCalls,
    state,
    grantAccessibility: () => sendAccessibility({ ...state.layout, accessibility: "granted" }),
    setLocked: (locked) => {
      state.locked = locked;
      for (const listener of lockListeners) listener(locked);
    },
  };
}
