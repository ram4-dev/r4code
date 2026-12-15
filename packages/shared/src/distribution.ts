export interface DistributionIdentity {
  readonly name: string;
  readonly slug: string;
  readonly cliCommand: string;
  readonly homeDirName: string;
  readonly env: {
    readonly home: string;
    readonly serviceUnit: string;
    readonly serviceLauncherContext: string;
  };
  readonly envStripPrefix: string;
  readonly reverseDns: string;
  readonly desktopEntryId: string;
  readonly userDataDir: { readonly production: string; readonly development: string };
  readonly scheme: { readonly production: string; readonly development: string };
  readonly legacyDesktopProfiles: ReadonlyArray<string>;
  readonly releaseRepository: string;
  readonly publisher: string;
  readonly npmPackage: string | null;
  readonly telemetry: { readonly host: string; readonly key: string } | null;
  readonly macInstallsUpdates: boolean;
  readonly attribution: string;
}

export const Distribution: DistributionIdentity = {
  name: "R4Code",
  slug: "r4code",
  cliCommand: "r4code",
  homeDirName: ".r4code",
  env: {
    home: "R4CODE_HOME",
    serviceUnit: "R4CODE_BOOT_SERVICE_UNIT",
    serviceLauncherContext: "R4CODE_SERVICE_LAUNCHER_CONTEXT",
  },
  envStripPrefix: "R4CODE_",
  reverseDns: "io.github.ram4dev.r4code",
  desktopEntryId: "io.github.ram4dev.R4Code",
  userDataDir: { production: "r4code", development: "r4code-dev" },
  scheme: { production: "r4code", development: "r4code-dev" },
  legacyDesktopProfiles: [],
  releaseRepository: "ram4-dev/r4code",
  publisher: "ram4-dev",
  npmPackage: null,
  telemetry: null,
  // Builds are ad hoc signed; Squirrel.Mac refuses to install them.
  macInstallsUpdates: false,
  attribution:
    "Unofficial fork of T3 Code by T3 Tools Inc. Not affiliated with or endorsed by T3 Tools. GPL-3.0 License.",
};

export const distributionReleasesUrl = `https://github.com/${Distribution.releaseRepository}/releases`;

export const distributionReleasePageUrl = (version: string) =>
  `${distributionReleasesUrl}/tag/v${encodeURIComponent(version)}`;
