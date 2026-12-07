// drive-desktop.mjs <cdpPort> <action> [arg]: calls window.desktopBridge in a running app over CDP
// and prints the JSON result. Actions: state, check, download, install [version], cli-install,
// cli-state, ping, has-text <text> (waits 20 s), screenshot <png>.
// E2E_REPO (default /opt/wt/r4) is where playwright-core resolves from.
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

const [portArg, action, arg] = process.argv.slice(2);
if (!portArg || !action) {
  console.error(
    "usage: drive-desktop.mjs <cdpPort> <state|check|download|install|cli-install|cli-state|ping|has-text|screenshot> [arg]",
  );
  process.exit(2);
}

const repo = process.env.E2E_REPO ?? "/opt/wt/r4";
const require = NodeModule.createRequire(NodePath.join(repo, "scripts/package.json"));
let playwright;
try {
  playwright = require("playwright");
} catch {
  playwright = require("playwright-core");
}

const browser = await playwright.chromium.connectOverCDP(`http://127.0.0.1:${portArg}`, {
  timeout: 15_000,
});
try {
  const pages = browser.contexts().flatMap((context) => context.pages());
  const page = pages.find((candidate) => !candidate.url().startsWith("devtools://")) ?? pages[0];
  if (!page) throw new Error("no page exposed over DevTools");
  await page.waitForFunction(() => typeof window.desktopBridge === "object", null, {
    timeout: 15_000,
  });
  if (action === "screenshot") {
    await page.screenshot({ path: arg, timeout: 15_000 });
    console.log(JSON.stringify({ saved: arg }));
    process.exit(0);
  }
  if (action === "has-text") {
    const found = await page
      .waitForFunction((text) => document.body?.innerText.includes(text), arg, { timeout: 20_000 })
      .then(() => true)
      .catch(() => false);
    console.log(JSON.stringify({ found }));
    process.exit(0);
  }
  const result = await page.evaluate(
    async ({ action, arg }) => {
      const bridge = window.desktopBridge;
      switch (action) {
        case "ping":
          return { ok: true, url: location.href };
        case "state":
          return bridge.getUpdateState();
        case "check":
          return bridge.checkForUpdate();
        case "download":
          return bridge.downloadUpdate();
        case "install": {
          const state = await bridge.getUpdateState();
          return bridge.installUpdate(arg ?? state.downloadedVersion ?? state.availableVersion);
        }
        case "cli-install":
          return bridge.cliCommand.install();
        case "cli-state":
          return bridge.cliCommand.getState();
        default:
          throw new Error(`unknown action ${action}`);
      }
    },
    { action, arg },
  );
  console.log(JSON.stringify(result ?? null));
} finally {
  // Disconnects only; closing a CDP-attached browser does not quit the app.
  await browser.close().catch(() => {});
}
