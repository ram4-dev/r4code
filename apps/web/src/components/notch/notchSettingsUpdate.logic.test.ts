import { describe, expect, it } from "vite-plus/test";

import { applyNotchSettingsUpdate } from "./notchSettingsUpdate.logic";

const current = {
  enabled: true,
  surface: "notch" as const,
  silent: true,
  expiryMinutes: 30,
};

describe("applyNotchSettingsUpdate", () => {
  it("applies only the fields the server marked as changed, preserving a concurrent local edit", () => {
    const result = applyNotchSettingsUpdate(
      current,
      { enabled: true, surface: "both", silent: false, expiryMinutes: 30 },
      ["surface"],
    );
    expect(result.settings).toEqual({ ...current, surface: "both" });
    expect(result.patch).toEqual({ notchDecisionSurface: "both" });
  });

  it("keeps every local field when the changed fields already match", () => {
    const result = applyNotchSettingsUpdate(
      current,
      { enabled: true, surface: "notch", silent: false, expiryMinutes: 15 },
      ["surface"],
    );
    expect(result.settings).toEqual(current);
    expect(result.patch).toEqual({});
  });

  it("applies all differing fields when an older server omits changed", () => {
    const result = applyNotchSettingsUpdate(
      current,
      { enabled: false, surface: "both", silent: false, expiryMinutes: 15 },
      undefined,
    );
    expect(result.settings).toEqual({
      enabled: false,
      surface: "both",
      silent: false,
      expiryMinutes: 15,
    });
    expect(result.patch).toEqual({
      notchDecisionsEnabled: false,
      notchDecisionSurface: "both",
      notchDecisionSilent: false,
      notchDecisionExpiryMinutes: 15,
    });
  });

  it("applies several changed fields across the client settings patch", () => {
    const result = applyNotchSettingsUpdate(
      current,
      { enabled: true, surface: "notifications", silent: true, expiryMinutes: 120 },
      ["surface", "expiryMinutes"],
    );
    expect(result.settings).toEqual({
      ...current,
      surface: "notifications",
      expiryMinutes: 120,
    });
    expect(result.patch).toEqual({
      notchDecisionSurface: "notifications",
      notchDecisionExpiryMinutes: 120,
    });
  });
});
