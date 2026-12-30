import { resolve } from "node:path";
import { defineConfig, type PlaywrightTestConfig } from "@playwright/test";
import base from "../../playwright.config";
import { frontEnv } from "./front/tls";

// Browser part of the isolated multi-tenant acceptance (docs/ISOLATED_TESTING.md). Runs only in
// the isolated runner, after tests/isolated/multi-tenant.acceptance.test.ts has seeded the
// three organizations.
const root = resolve(__dirname, "../..");
type WebServer = Exclude<PlaywrightTestConfig["webServer"], readonly unknown[] | undefined>;
const webServer = base.webServer as WebServer | undefined;

export default defineConfig({
  ...base,
  globalSetup: "../e2e/support/global-setup.ts",
  testDir: "e2e",
  testIgnore: [],
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  // A click that cannot happen is an answer, not a reason to wait for the end of the test.
  use: { ...base.use, actionTimeout: 15_000 },
  webServer: webServer && { ...webServer, cwd: root, env: frontEnv() },
});
