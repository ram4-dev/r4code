#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - A one-shot CI check; synchronous Node APIs keep it small.
// Fails when a committed GT catalog drifts from the source: `gt generate --check` would write a
// different en.json, or a locale catalog's keys differ from en.json. Needs no GT credentials or network.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

const APPS = [
  { dir: "apps/web", config: undefined },
  { dir: "apps/mobile", config: "../../packages/client-runtime/gt.config.json" },
  { dir: "apps/desktop", config: undefined },
];
const root = NodePath.resolve(import.meta.dirname, "..");
let failed = false;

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
