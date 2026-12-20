import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";
import base from "../../playwright.config";

// Browser part of the isolated multi-tenant acceptance (docs/ISOLATED_TESTING.md). Runs only in
// the isolated runner, after tests/isolated/multi-tenant.acceptance.test.ts has seeded the
// three organizations.
const root = resolve(__dirname, "../..");

export default defineConfig({
  ...base,
  globalSetup: "../e2e/support/global-setup.ts",
  testDir: "e2e",
  testIgnore: [],
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  webServer:
    base.webServer && ({ ...(base.webServer as object), cwd: root } as typeof base.webServer),
});
