import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Distribution } from "@t3tools/shared/distribution";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopConfig from "./DesktopConfig.ts";

const defaultInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "0.0.22",
  appPath: "/Applications/T3 Code.app/Contents/Resources/app.asar",
  isPackaged: false,
  resourcesPath: "/Applications/T3 Code.app/Contents/Resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

const layerEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) =>
  DesktopEnvironment.layer({
    ...defaultInput,
    ...overrides,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, NodePath.layerPosix, DesktopConfig.layerTest(env)),
    ),
  );

const makeEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) => DesktopEnvironment.DesktopEnvironment.pipe(Effect.provide(layerEnvironment(overrides, env)));

describe("DesktopEnvironment", () => {
  it.effect("uses the packaged Windows server sidecar as the backend root", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment({
        platform: "win32",
        isPackaged: true,
        appPath: "/install/resources/app.asar",
        resourcesPath: "/install/resources",
      });

      assert.equal(environment.appRoot, "/install/resources/app.asar");
      assert.equal(environment.serverRoot, "/install/resources/server.asar");
      assert.equal(
        environment.backendEntryPath,
        "/install/resources/server.asar/apps/server/dist/bin.mjs",
      );
      assert.equal(
        environment.clientAssetsDir,
        "/install/resources/server.asar/apps/server/dist/client",
      );
    }),
  );

  it.effect("keeps implicit development state separate from production state", () =>
    Effect.gen(function* () {
      const development = yield* makeEnvironment(
        {},
        { VITE_DEV_SERVER_URL: "http://localhost:5173" },
      );
      const production = yield* makeEnvironment();

      assert.equal(development.stateDir, `/Users/alice/${Distribution.homeDirName}/dev`);
      assert.equal(production.stateDir, `/Users/alice/${Distribution.homeDirName}/userdata`);
    }),
  );

  it.effect("ignores T3CODE_HOME and honors its own home variable", () =>
    Effect.gen(function* () {
      const inheritedFromT3 = yield* makeEnvironment({}, { T3CODE_HOME: "/Users/alice/.t3" });
      const own = yield* makeEnvironment(
        {},
        { T3CODE_HOME: "/Users/alice/.t3", [Distribution.env.home]: "/isolated" },
      );

      assert.equal(inheritedFromT3.baseDir, `/Users/alice/${Distribution.homeDirName}`);
      assert.equal(own.baseDir, "/isolated");
      assert.equal(own.stateDir, "/isolated/userdata");
    }),
  );

  it.effect("names the app and its Windows AUMID after this distribution", () =>
    Effect.gen(function* () {
      const development = yield* makeEnvironment(
        {},
        { VITE_DEV_SERVER_URL: "http://localhost:5173" },
      );
      const production = yield* makeEnvironment();

      assert.equal(production.displayName, `${Distribution.name} (Beta)`);
      assert.equal(development.displayName, `${Distribution.name} (Dev)`);
      assert.equal(production.appUserModelId, Distribution.reverseDns);
      assert.equal(development.appUserModelId, `${Distribution.reverseDns}.dev`);
      assert.equal(production.linuxDesktopEntryName, `${Distribution.desktopEntryId}.desktop`);
    }),
  );
});
