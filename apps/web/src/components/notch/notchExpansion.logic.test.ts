import { describe, expect, it } from "vite-plus/test";

import { notchExpansionAfterDecisions, notchExpansionAfterSettings } from "./notchExpansion.logic";

describe("notch expansion", () => {
  it("collapses the panel the moment silence is turned on", () => {
    expect(notchExpansionAfterSettings({ silent: false, expanded: true }, true)).toEqual({
      silent: true,
      expanded: false,
    });
  });

  it("keeps the panel as it is when silence is already on or turned off", () => {
    expect(notchExpansionAfterSettings({ silent: true, expanded: true }, true)).toEqual({
      silent: true,
      expanded: true,
    });
    expect(notchExpansionAfterSettings({ silent: true, expanded: false }, false)).toEqual({
      silent: false,
      expanded: false,
    });
  });

  it("never opens a silent batch and always collapses an empty inbox", () => {
    expect(notchExpansionAfterDecisions({ silent: true, count: 2 })).toBe(false);
    expect(notchExpansionAfterDecisions({ silent: false, count: 2 })).toBe(true);
    expect(notchExpansionAfterDecisions({ silent: false, count: 0 })).toBe(false);
    expect(notchExpansionAfterDecisions({ silent: true, count: 0 })).toBe(false);
  });
});
