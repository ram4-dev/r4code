import { describe, expect, it } from "vite-plus/test";

import { notchChannelName, notchChannelToken } from "./notchChannel";

describe("notch channel", () => {
  it("names a channel only for the token it was given", () => {
    expect(notchChannelName("abc")).toBe("t3code-notch-abc");
    expect(notchChannelName("abc")).not.toBe(notchChannelName("abd"));
  });

  it("reads the panel's token from its window URL", () => {
    expect(notchChannelToken("#/notch?channel=abc")).toBe("abc");
    expect(notchChannelToken("#/notch?other=1&channel=abc")).toBe("abc");
    expect(notchChannelToken("#/notch")).toBeNull();
    expect(notchChannelToken("#/notch?channel=")).toBeNull();
    expect(notchChannelToken("")).toBeNull();
  });
});
