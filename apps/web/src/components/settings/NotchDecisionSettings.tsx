import type {
  NotchAccessibilityState,
  NotchDecisionSurface,
  NotchDisplayPreference,
  NotchLayout,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { isElectron } from "../../env";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const SURFACE_OPTIONS: ReadonlyArray<NotchDecisionSurface> = ["notch", "notifications", "both"];
const DISPLAY_OPTIONS: ReadonlyArray<NotchDisplayPreference> = ["main", "automatic"];
const EXPIRY_OPTIONS = [5, 15, 30, 60, 240] as const;

export function NotchDecisionSettings() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const settings = useClientSettings((current) => ({
    enabled: current.notchDecisionsEnabled,
    surface: current.notchDecisionSurface,
    silent: current.notchDecisionSilent,
    expiryMinutes: current.notchDecisionExpiryMinutes,
    display: current.notchDisplay,
  }));
  // The notch is a macOS desktop surface; every other client shows the row turned off.
  const supported =
    isElectron &&
    typeof window.desktopBridge?.getClientPlatform === "function" &&
    window.desktopBridge.getClientPlatform() === "darwin";
  const [accessibility, setAccessibility] = useState<NotchAccessibilityState>("unknown");
  const [requestingAccess, setRequestingAccess] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the desktop host's Accessibility permission, which the renderer cannot read itself
  useEffect(() => {
    if (!supported) return;
    const bridge = window.desktopBridge;
    if (!bridge) return;
    let live = true;
    const apply = (layout: NotchLayout | null) => {
      if (live) setAccessibility(layout?.accessibility ?? "unknown");
    };
    const refresh = () => {
      void bridge
        .getNotchLayout()
        .then(apply)
        .catch(() => undefined);
    };
    refresh();
    const stop = bridge.onNotchAccessibilityChange?.((layout) => {
      if (layout === null) refresh();
      else apply(layout);
    });
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      stop?.();
      window.removeEventListener("focus", refresh);
    };
  }, [supported]);

  const requestAccessibility = async () => {
    const bridge = window.desktopBridge;
    if (!bridge || requestingAccess) return;
    setRequestingAccess(true);
    await bridge.requestNotchAccessibility?.().catch(() => undefined);
    const layout = await bridge.getNotchLayout().catch(() => null);
    setAccessibility(layout?.accessibility ?? "unknown");
    setRequestingAccess(false);
  };

  const accessibilityLabels: Record<NotchAccessibilityState, string> = {
    granted: gt`Granted`,
    "not-granted": gt`Not granted`,
    "not-requested": gt`Not requested`,
    unknown: gt`Unavailable`,
  };
  const accessibilityDescriptions: Record<NotchAccessibilityState, string> = {
    granted: gt`The notch can read menu bar items to stay clear of them.`,
    "not-granted": gt`The notch works without it. Allow Accessibility to keep menu bar items clear.`,
    "not-requested": gt`The notch works without it. Request access to keep menu bar items clear.`,
    unknown: gt`The permission could not be read; the notch uses its conservative layout.`,
  };
  const surfaceLabels: Record<NotchDecisionSurface, string> = {
    notch: gt`Notch panel`,
    notifications: gt`System notifications`,
    both: gt`Both`,
  };
  const displayLabels: Record<NotchDisplayPreference, string> = {
    main: gt`Main display`,
    automatic: gt`Automatic`,
  };
  const expiryLabels: Record<number, string> = {
    5: gt`5 minutes`,
    15: gt`15 minutes`,
    30: gt`30 minutes`,
    60: gt`1 hour`,
    240: gt`4 hours`,
  };
  const expiryLabel =
    expiryLabels[settings.expiryMinutes] ?? gt`${{ minutes: settings.expiryMinutes }} minutes`;

  return (
    <>
      <SettingsRow
        {...setting("notch-decisions")}
        description={
          supported
            ? gt`Show the questions waiting for you under the notch and answer them without opening the thread.`
            : gt`Notch decisions need the desktop app on a Mac.`
        }
        control={
          <Switch
            checked={settings.enabled}
            disabled={!supported}
            aria-label={gt`Notch decisions`}
            onCheckedChange={(checked) =>
              void updateClientSettings({ notchDecisionsEnabled: checked })
            }
          />
        }
      />
      {supported && settings.enabled ? (
        <>
          <SettingsRow
            {...setting("notch-decision-surface")}
            control={
              <Select
                value={settings.surface}
                onValueChange={(value) => {
                  if (value !== "notch" && value !== "notifications" && value !== "both") return;
                  void updateClientSettings({ notchDecisionSurface: value });
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full sm:w-56"
                  aria-label={gt`Where decisions appear`}
                >
                  <SelectValue>{surfaceLabels[settings.surface]}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {SURFACE_OPTIONS.map((value) => (
                    <SelectItem key={value} hideIndicator value={value}>
                      {surfaceLabels[value]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            {...setting("notch-display")}
            description={gt`Main follows the macOS main display, with a simulated notch on displays without a cutout. Automatic prefers a display with a hardware notch.`}
            control={
              <Select
                value={settings.display}
                onValueChange={(value) => {
                  if (value !== "main" && value !== "automatic") return;
                  void updateClientSettings({ notchDisplay: value });
                }}
              >
                <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt`Notch display`}>
                  <SelectValue>{displayLabels[settings.display]}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {DISPLAY_OPTIONS.map((value) => (
                    <SelectItem key={value} hideIndicator value={value}>
                      {displayLabels[value]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            {...setting("notch-decision-silence")}
            description={gt`Keep the panel collapsed until you open it, and never play a sound.`}
            control={
              <Switch
                checked={settings.silent}
                aria-label={gt`Keep decisions quiet`}
                onCheckedChange={(checked) =>
                  void updateClientSettings({ notchDecisionSilent: checked })
                }
              />
            }
          />
          <SettingsRow
            {...setting("notch-decision-expiry")}
            control={
              <Select
                value={settings.expiryMinutes}
                onValueChange={(value) => {
                  if (typeof value !== "number") return;
                  void updateClientSettings({ notchDecisionExpiryMinutes: value });
                }}
              >
                <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt`Hide after`}>
                  <SelectValue>{expiryLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {EXPIRY_OPTIONS.map((minutes) => (
                    <SelectItem key={minutes} hideIndicator value={minutes}>
                      {expiryLabels[minutes]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            {...setting("notch-accessibility")}
            description={accessibilityDescriptions[accessibility]}
            control={
              <div className="flex flex-col items-end gap-2 sm:flex-row sm:items-center">
                <span className="text-sm text-muted-foreground">
                  {accessibilityLabels[accessibility]}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={accessibility === "granted" || requestingAccess}
                  onClick={() => void requestAccessibility()}
                >
                  {gt`Request access`}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    void window.desktopBridge
                      ?.openSystemSettings("accessibility")
                      .catch(() => false);
                  }}
                >
                  {gt`Open System Settings`}
                </Button>
              </div>
            }
          />
        </>
      ) : null}
    </>
  );
}
