import { describe, expect, it } from "vite-plus/test";

import {
  Distribution,
  distributionReleasePageUrl,
  distributionReleasesUrl,
} from "./distribution.ts";

const t3Identity = [
  ["name", Distribution.name, "T3 Code"],
  ["slug", Distribution.slug, "t3code"],
  ["cliCommand", Distribution.cliCommand, "t3"],
  ["homeDirName", Distribution.homeDirName, ".t3"],
  ["env.home", Distribution.env.home, "T3CODE_HOME"],
  ["env.serviceUnit", Distribution.env.serviceUnit, "T3_BOOT_SERVICE_UNIT"],
  [
    "env.serviceLauncherContext",
    Distribution.env.serviceLauncherContext,
    "T3_SERVICE_LAUNCHER_CONTEXT",
  ],
  ["envStripPrefix", Distribution.envStripPrefix, "T3CODE_"],
  ["reverseDns", Distribution.reverseDns, "com.t3tools.t3code"],
  ["desktopEntryId", Distribution.desktopEntryId, "com.t3tools.T3Code"],
  ["userDataDir.production", Distribution.userDataDir.production, "t3code-v2"],
  ["userDataDir.development", Distribution.userDataDir.development, "t3code-dev"],
  ["scheme.production", Distribution.scheme.production, "t3code"],
  ["scheme.development", Distribution.scheme.development, "t3code-dev"],
  ["releaseRepository", Distribution.releaseRepository, "pingdotgg/t3code"],
  ["publisher", Distribution.publisher, "T3 Tools"],
  ["npmPackage", Distribution.npmPackage, "t3"],
] as const;

describe("Distribution", () => {
  it.each(t3Identity)("no identity field equals the T3 value: %s", (_field, value, t3Value) => {
    expect(value).not.toBe(t3Value);
  });

  it("starts empty: no legacy desktop profiles", () => {
    expect(Distribution.legacyDesktopProfiles).toEqual([]);
  });

  it("builds the release page URL", () => {
    expect(distributionReleasesUrl).toBe("https://github.com/ram4-dev/r4code/releases");
    expect(distributionReleasePageUrl("0.0.2")).toBe(
      "https://github.com/ram4-dev/r4code/releases/tag/v0.0.2",
    );
  });
});
