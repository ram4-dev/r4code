#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - A one-shot CI check; synchronous Node APIs keep it small.
// Fails when a committed GT catalog drifts from the source: `gt generate --check` would write a
// different en.json, or a locale catalog's keys differ from en.json. Also checks that the shared
// GT config's locales match client-runtime's SUPPORTED_LOCALES. Needs no GT credentials or network.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const APPS = [
  { dir: "apps/web", config: undefined },
  { dir: "packages/mobile-native", config: undefined },
  { dir: "apps/desktop", config: undefined },
];
const root = NodePath.resolve(import.meta.dirname, "..");
let failed = false;

const gtConfig = JSON.parse(
  NodeFS.readFileSync(NodePath.join(root, "packages/mobile-native/gt.config.json"), "utf8"),
) as { readonly defaultLocale?: unknown; readonly locales?: unknown };
const gtConfigLocales =
  typeof gtConfig.defaultLocale === "string" && Array.isArray(gtConfig.locales)
    ? [gtConfig.defaultLocale, ...gtConfig.locales]
    : null;
const { SUPPORTED_LOCALES } = (await import(
  NodeURL.pathToFileURL(NodePath.join(root, "packages/client-runtime/src/locales.ts")).href
)) as { readonly SUPPORTED_LOCALES: ReadonlyArray<string> };
if (
  gtConfigLocales === null ||
  gtConfigLocales.some((locale) => typeof locale !== "string") ||
  gtConfigLocales.join("\0") !== SUPPORTED_LOCALES.join("\0")
) {
  failed = true;
  console.error(
    `packages/mobile-native/gt.config.json locales (${gtConfigLocales?.join(", ") ?? "invalid"}) do not match packages/client-runtime SUPPORTED_LOCALES (${SUPPORTED_LOCALES.join(", ")}).`,
  );
}

for (const app of APPS) {
  // The gt CLI runs through Node because the `.bin/gt` shim is a shell script Windows cannot spawn.
  const gt = NodeChildProcess.spawnSync(
    process.execPath,
    [
      "node_modules/gt/bin/main.js",
      "generate",
      "--check",
      ...(app.config === undefined ? [] : ["--config", app.config]),
    ],
    { cwd: NodePath.join(root, app.dir), encoding: "utf8" },
  );
  if (gt.status !== 0) {
    failed = true;
    console.error(`${app.dir}: catalogs are out of date\n${gt.stdout}${gt.stderr}`);
  }
}

if (failed) {
  console.error(
    "\nRun `vp run i18n:generate` in the app, then translate any new keys in every locale catalog.",
  );
  process.exitCode = 1;
} else {
  console.log(`i18n catalogs match the source in ${APPS.map((app) => app.dir).join(", ")}.`);
}
