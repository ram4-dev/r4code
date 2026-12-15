import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProjectMemberId } from "./projectMembers.ts";

export const NotchAccessibilityState = Schema.Literals([
  "granted",
  "not-granted",
  "not-requested",
  "unknown",
]);
export type NotchAccessibilityState = typeof NotchAccessibilityState.Type;

export const NotchAccessibilityClientId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export type NotchAccessibilityClientId = typeof NotchAccessibilityClientId.Type;

export const NotchAccessibilityReport = Schema.Struct({
  state: NotchAccessibilityState,
});
export type NotchAccessibilityReport = typeof NotchAccessibilityReport.Type;

export const NotchAccessibilityAttribution = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("owner") }),
  Schema.Struct({ kind: Schema.Literal("member"), memberId: ProjectMemberId }),
]);
export type NotchAccessibilityAttribution = typeof NotchAccessibilityAttribution.Type;

export const NotchAccessibilityDevice = Schema.Struct({
  clientId: NotchAccessibilityClientId,
  state: NotchAccessibilityState,
  observedAt: Schema.DateTimeUtc,
  attribution: NotchAccessibilityAttribution,
});
export type NotchAccessibilityDevice = typeof NotchAccessibilityDevice.Type;
