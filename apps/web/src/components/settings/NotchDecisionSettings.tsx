import type { NotchDecisionSurface } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { isElectron } from "../../env";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const SURFACE_OPTIONS: ReadonlyArray<NotchDecisionSurface> = ["notch", "notifications", "both"];
const EXPIRY_OPTIONS = [5, 15, 30, 60, 240] as const;

export function NotchDecisionSettings() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const settings = useClientSettings((current) => ({
    enabled: current.notchDecisionsEnabled,
    surface: current.notchDecisionSurface,
    silent: current.notchDecisionSilent,
    expiryMinutes: current.notchDecisionExpiryMinutes,
  }));
  // The notch is a macOS desktop surface; every other client shows the row turned off.
  const supported = isElectron && window.desktopBridge?.getClientPlatform() === "darwin";
  const surfaceLabels: Record<NotchDecisionSurface, string> = {
    notch: gt`Notch panel`,
    notifications: gt`System notifications`,
    both: gt`Both`,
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
        </>
      ) : null}
    </>
  );
}
