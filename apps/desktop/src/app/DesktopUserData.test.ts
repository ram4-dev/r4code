import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Distribution } from "@t3tools/shared/distribution";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { clearStaleGpuCaches, resolveUserDataPath } from "./DesktopUserData.ts";

const T3_PROFILES = ["t3code", "t3code-v2", "t3code-dev", "T3 Code (Alpha)", "T3 Code (Dev)"];

it.effect.each([
  { isDevelopment: false, platform: "win32" },
  { isDevelopment: true, platform: "win32" },
  { isDevelopment: false, platform: "darwin" },
  { isDevelopment: true, platform: "linux" },
] as const)(
  "does not inspect or copy T3 profiles (development: $isDevelopment, $platform)",
  ({ isDevelopment, platform }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "r4code-profile-" });
      const state = '{"os_crypt":{"encrypted_key":"t3-encrypted-key"}}';
      for (const name of T3_PROFILES) {
        yield* fs.makeDirectory(path.join(directory, name), { recursive: true });
        yield* fs.writeFileString(path.join(directory, name, "Local State"), state);
      }

      const userDataPath = yield* resolveUserDataPath({
        appDataDirectory: directory,
        isDevelopment,
        platform,
      });

      const expected = path.join(
        directory,
        isDevelopment ? Distribution.userDataDir.development : Distribution.userDataDir.production,
      );
      assert.equal(userDataPath, expected);
      assert.isFalse(yield* fs.exists(path.join(expected, "Local State")));
      for (const name of T3_PROFILES) {
        assert.equal(yield* fs.readFileString(path.join(directory, name, "Local State")), state);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const gpuCacheDirectories = [
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUPersistentCache",
];

it.effect.each([{ profile: "written by Electron 44.10.0", marker: "44.10.0" }])(
  "clears GPU caches $profile once when Electron 44.10.1 starts",
  ({ marker }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-gpu-cache-" });
      for (const name of gpuCacheDirectories) {
        yield* fs.makeDirectory(path.join(userDataPath, name), { recursive: true });
        yield* fs.writeFileString(path.join(userDataPath, name, "data_0"), "44.10.0 shaders");
      }
      yield* fs.makeDirectory(path.join(userDataPath, "Local Storage"), { recursive: true });
      yield* fs.writeFileString(path.join(userDataPath, "Local Storage", "LOCK"), "profile");
      yield* fs.writeFileString(path.join(userDataPath, "Local State"), "profile");
      if (marker !== undefined) {
        yield* fs.writeFileString(path.join(userDataPath, "gpu-cache-electron-version"), marker);
      }

      yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });

      const survivingCaches: Array<string> = [];
      for (const name of gpuCacheDirectories) {
        if (yield* fs.exists(path.join(userDataPath, name))) survivingCaches.push(name);
      }
      assert.deepStrictEqual(survivingCaches, []);
      assert.equal(
        yield* fs.readFileString(path.join(userDataPath, "Local Storage", "LOCK")),
        "profile",
      );
      assert.equal(yield* fs.readFileString(path.join(userDataPath, "Local State")), "profile");

      yield* fs.makeDirectory(path.join(userDataPath, "GPUCache"));
      yield* fs.writeFileString(path.join(userDataPath, "GPUCache", "data_0"), "44.10.1 shaders");
      yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });
      assert.equal(
        yield* fs.readFileString(path.join(userDataPath, "GPUCache", "data_0")),
        "44.10.1 shaders",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
