import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { NotchAccessibilityAttribution } from "./notchAccessibility.ts";

export const NotchDisplayPreference = Schema.Literals(["main", "automatic"]);
export type NotchDisplayPreference = typeof NotchDisplayPreference.Type;

export const DEFAULT_NOTCH_DISPLAY_PREFERENCE: NotchDisplayPreference = "main";

export const NotchDisplayClientId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export type NotchDisplayClientId = typeof NotchDisplayClientId.Type;

/** `<server boot id>:<counter>`, so a revision from an earlier boot never acknowledges a new one. */
export const NotchDisplayRevision = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export type NotchDisplayRevision = typeof NotchDisplayRevision.Type;

export const NotchDisplayDevice = Schema.Struct({
  clientId: NotchDisplayClientId,
  display: NotchDisplayPreference,
  observedAt: Schema.DateTimeUtc,
  attribution: NotchAccessibilityAttribution,
});
export type NotchDisplayDevice = typeof NotchDisplayDevice.Type;

export const NotchDisplayUpdate = Schema.Struct({
  clientId: NotchDisplayClientId,
  display: NotchDisplayPreference,
  revision: NotchDisplayRevision,
});
export type NotchDisplayUpdate = typeof NotchDisplayUpdate.Type;
