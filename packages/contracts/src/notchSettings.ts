import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { NotchAccessibilityAttribution } from "./notchAccessibility.ts";

export const NotchDecisionSurface = Schema.Literals(["notch", "notifications", "both"]);
export type NotchDecisionSurface = typeof NotchDecisionSurface.Type;
export const DEFAULT_NOTCH_DECISION_SURFACE: NotchDecisionSurface = "notch";

const MIN_NOTCH_DECISION_EXPIRY_MINUTES = 1;
const MAX_NOTCH_DECISION_EXPIRY_MINUTES = 24 * 60;

export const NotchDecisionExpiryMinutes = Schema.Int.check(
  Schema.isBetween({
    minimum: MIN_NOTCH_DECISION_EXPIRY_MINUTES,
    maximum: MAX_NOTCH_DECISION_EXPIRY_MINUTES,
  }),
);
export type NotchDecisionExpiryMinutes = typeof NotchDecisionExpiryMinutes.Type;
export const DEFAULT_NOTCH_DECISION_EXPIRY_MINUTES: NotchDecisionExpiryMinutes = 30;

export const NotchDecisionSettings = Schema.Struct({
  enabled: Schema.Boolean,
  surface: NotchDecisionSurface,
  silent: Schema.Boolean,
  expiryMinutes: NotchDecisionExpiryMinutes,
});
export type NotchDecisionSettings = typeof NotchDecisionSettings.Type;

export const DEFAULT_NOTCH_DECISION_SETTINGS: NotchDecisionSettings = {
  enabled: false,
  surface: DEFAULT_NOTCH_DECISION_SURFACE,
  silent: false,
  expiryMinutes: DEFAULT_NOTCH_DECISION_EXPIRY_MINUTES,
};

export const NotchSettingsClientId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export type NotchSettingsClientId = typeof NotchSettingsClientId.Type;

/** `<server boot id>:<counter>`, so a revision from an earlier boot never acknowledges a new one. */
export const NotchSettingsRevision = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export type NotchSettingsRevision = typeof NotchSettingsRevision.Type;

export const NotchSettingsField = Schema.Literals([
  "enabled",
  "surface",
  "silent",
  "expiryMinutes",
]);
export type NotchSettingsField = typeof NotchSettingsField.Type;

export const NotchSettingsDevice = Schema.Struct({
  clientId: NotchSettingsClientId,
  settings: NotchDecisionSettings,
  observedAt: Schema.DateTimeUtc,
  attribution: NotchAccessibilityAttribution,
});
export type NotchSettingsDevice = typeof NotchSettingsDevice.Type;

export const NotchSettingsUpdate = Schema.Struct({
  clientId: NotchSettingsClientId,
  settings: NotchDecisionSettings,
  revision: NotchSettingsRevision,
  /** Fields this revision changes; omitted by older servers, in which case all differing fields apply. */
  changed: Schema.optionalKey(Schema.Array(NotchSettingsField)),
});
export type NotchSettingsUpdate = typeof NotchSettingsUpdate.Type;
