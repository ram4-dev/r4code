import type {
  ClientSettingsPatch,
  NotchDecisionSettings,
  NotchSettingsField,
} from "@t3tools/contracts";

const NOTCH_SETTINGS_FIELDS: ReadonlyArray<NotchSettingsField> = [
  "enabled",
  "surface",
  "silent",
  "expiryMinutes",
];

export interface NotchSettingsUpdateResult {
  readonly settings: NotchDecisionSettings;
  readonly patch: ClientSettingsPatch;
}

export function applyNotchSettingsUpdate(
  current: NotchDecisionSettings,
  next: NotchDecisionSettings,
  changed: ReadonlyArray<NotchSettingsField> | undefined,
): NotchSettingsUpdateResult {
  const fields = changed ?? NOTCH_SETTINGS_FIELDS;
  const enabled = fields.includes("enabled") && next.enabled !== current.enabled;
  const surface = fields.includes("surface") && next.surface !== current.surface;
  const silent = fields.includes("silent") && next.silent !== current.silent;
  const expiryMinutes =
    fields.includes("expiryMinutes") && next.expiryMinutes !== current.expiryMinutes;
  const settings: NotchDecisionSettings = {
    enabled: enabled ? next.enabled : current.enabled,
    surface: surface ? next.surface : current.surface,
    silent: silent ? next.silent : current.silent,
    expiryMinutes: expiryMinutes ? next.expiryMinutes : current.expiryMinutes,
  };
  const patch: ClientSettingsPatch = {
    ...(enabled ? { notchDecisionsEnabled: next.enabled } : {}),
    ...(surface ? { notchDecisionSurface: next.surface } : {}),
    ...(silent ? { notchDecisionSilent: next.silent } : {}),
    ...(expiryMinutes ? { notchDecisionExpiryMinutes: next.expiryMinutes } : {}),
  };
  return { settings, patch };
}
