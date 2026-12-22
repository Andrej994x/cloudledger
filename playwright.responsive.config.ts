import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3100);
const baseURL = `http://localhost:${PORT}`;

/**
 * The complete responsive suite (C7.1): every screen at every viewport in Chromium, Firefox
 * and WebKit. Run with `node scripts/test-stack.mjs run pnpm test:responsive` after a build
 * for that stack. CI runs the same specs at representative viewports through
 * `playwright.config.ts`. This is browser emulation, not testing on physical devices.
 */
process.env.RESPONSIVE_FULL ??= "1";

export default defineConfig({
  globalSetup: "./tests/e2e/support/global-setup.ts",
  testDir: "tests/e2e/responsive",
  fullyParallel: true,
  workers: Number(process.env.RESPONSIVE_WORKERS ?? 5),
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [["line"]],
  use: { baseURL, screenshot: "only-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: {
    command: `node node_modules/next/dist/bin/next start --port ${PORT}`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
