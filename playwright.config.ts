import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3100);
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  // Refuses a non-disposable stack, or a build made for another stack (CX-VREM-E2E).
  globalSetup: "./tests/e2e/support/global-setup.ts",
  testDir: "tests/e2e",
  testIgnore: ["**/screenshots.spec.ts", "**/visual-review.spec.ts"],
  fullyParallel: false,
  workers: process.env.CI ? 2 : 3,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `node node_modules/next/dist/bin/next start --port ${PORT}`,
        url: `${baseURL}/api/health`,
        // A server already running may come from another build: never reused.
        reuseExistingServer: false,
        timeout: 120_000,
      },
});
