// @effect-diagnostics nodeBuiltinImport:off
import { defineConfig, devices } from "@playwright/test";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");
const port = Number(
  process.env.E2E_PORT ??
    27_000 + (NodeCrypto.createHash("sha256").update(repoRoot).digest().readUInt32BE(0) % 3000),
);
const origin = `http://127.0.0.1:${port}`;

const processEnv: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) {
  if (value !== undefined) {
    processEnv[key] = value;
  }
}

export default defineConfig({
  testDir: "./e2e",
  outputDir: NodePath.join(repoRoot, "test-results"),
  timeout: 300_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: "list",
  globalTeardown: "./e2e/global-teardown.ts",
  use: {
    baseURL: origin,
    trace: "retain-on-failure",
    video: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "setup",
      testMatch: "**/*.setup.ts",
      use: { ...devices["Desktop Chrome"], baseURL: origin },
    },
    {
      name: "chromium",
      testMatch: "**/voice-realtime.real.ts",
      dependencies: ["setup"],
      use: {
        ...devices["Desktop Chrome"],
        baseURL: origin,
        storageState: NodePath.join(repoRoot, ".e2e", "owner-storage.json"),
      },
    },
  ],
  webServer: {
    command: "node e2e/server.ts",
    cwd: import.meta.dirname,
    env: { ...processEnv, E2E_PORT: String(port), E2E_REALTIME_REAL: "1" },
    url: `${origin}/`,
    reuseExistingServer: false,
    timeout: 60_000,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
  },
});
