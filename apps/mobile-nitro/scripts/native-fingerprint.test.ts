// @effect-diagnostics nodeBuiltinImport:off - builds a throwaway checkout on disk.
/// <reference types="node" />

import { assert, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { nativeFingerprint } from "./native-fingerprint.ts";

it("changes only for the platform whose native inputs changed", () => {
  const repo = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "nitro-fingerprint-"));
  const write = (file: string, contents: string) => {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(repo, file)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(repo, file), contents);
  };
  const both = () => [nativeFingerprint("ios", repo), nativeFingerprint("android", repo)];
  try {
    write("pnpm-lock.yaml", "nitro-ui-core@0.3.0\neffect@4.2.0\n");
    write(".gitignore", "build/\n");
    write("apps/mobile-nitro/app.json", "{}");
    write("apps/mobile-nitro/src/App.tsx", "one");
    write("apps/mobile-nitro/ios/AppDelegate.swift", "one");
    write("apps/mobile-nitro/android/app/Main.kt", "one");
    write("apps/mobile-nitro/Modules/Kit/ios/Kit.swift", "one");
    write("apps/mobile-nitro/Modules/Kit/src/Kit.nitro.ts", "one");
    write("packages/mobile-native/deps/react-native-enriched-markdown-1.2.0.tgz", "tarball");
    write("packages/mobile-native/assets/link-icons/github.png", "link");
    write("packages/mobile-native/assets/file-icons/pierre_c.png", "file");
    write(
      "packages/mobile-native/modules/t3-terminal/android/src/main/jniLibs/x86_64/libghostty-vt.so",
      "lib",
    );
    // A module that links a source kept in packages/mobile-native, as T3Terminal does.
    write("packages/mobile-native/modules/terminal/Terminal.swift", "one");
    NodeFS.symlinkSync(
      "../../../../packages/mobile-native/modules/terminal",
      NodePath.join(repo, "apps/mobile-nitro/Modules/Kit/core"),
    );
    NodeChildProcess.execFileSync("git", ["init", "--quiet"], { cwd: repo });
    const [ios, android] = both();

    write("apps/mobile-nitro/src/App.tsx", "two");
    write("pnpm-lock.yaml", "nitro-ui-core@0.3.0\neffect@4.3.0\n");
    write("apps/mobile-nitro/ios/build/Debug.o", "ignored");
    // Untracked and not ignored: an Xcode build creates it.
    write("apps/mobile-nitro/ios/App.xcodeproj/project.xcworkspace/Package.resolved", "{}");
    assert.deepStrictEqual(both(), [ios, android], "JavaScript, other packages, build output");

    write("packages/mobile-native/modules/terminal/Terminal.swift", "two");
    const [iosEdited, androidEdited] = both();
    assert.notStrictEqual(iosEdited, ios, "a linked shared source on iOS");
    assert.notStrictEqual(androidEdited, android, "a linked shared source on Android");

    write("apps/mobile-nitro/Modules/Kit/ios/Kit.swift", "two");
    const [iosModuleEdited, androidModuleEdited] = both();
    assert.notStrictEqual(iosModuleEdited, iosEdited, "a module's iOS source");
    assert.strictEqual(androidModuleEdited, androidEdited, "iOS module source on Android");

    write("packages/mobile-native/assets/link-icons/github.png", "updated");
    const [iosSharedIcons, androidSharedIcons] = both();
    assert.notStrictEqual(iosSharedIcons, iosModuleEdited, "a shared link icon");
    assert.notStrictEqual(androidSharedIcons, androidModuleEdited, "a shared link icon on Android");

    write("packages/mobile-native/deps/react-native-enriched-markdown-1.2.0.tgz", "updated");
    const [iosTarball, androidTarball] = both();
    assert.notStrictEqual(iosTarball, iosSharedIcons, "a shared tarball");
    assert.notStrictEqual(androidTarball, androidSharedIcons, "a shared tarball on Android");

    write(
      "packages/mobile-native/modules/t3-terminal/android/src/main/jniLibs/x86_64/libghostty-vt.so",
      "updated",
    );
    const [iosJni, androidJni] = both();
    assert.strictEqual(iosJni, iosTarball, "Android jniLibs do not reach iOS");
    assert.notStrictEqual(androidJni, androidTarball, "a shared Android jniLib");

    write("apps/mobile-nitro/src/ui/icons/send.svg", "<svg/>");
    assert.notStrictEqual(nativeFingerprint("android", repo), androidJni, "an imported SVG");

    write("apps/mobile-nitro/Modules/Kit/src/Kit.nitro.ts", "two");
    write("pnpm-lock.yaml", "nitro-ui-core@0.4.0\neffect@4.3.0\n");
    assert.notStrictEqual(nativeFingerprint("ios", repo), iosJni, "a spec and a Nitro UI bump");
  } finally {
    NodeFS.rmSync(repo, { recursive: true, force: true });
  }
});
