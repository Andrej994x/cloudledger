import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3100);
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;

/**
 * Captures every public page at the widths of the visual review (R41, G-08) for a person to
 * review page by page. Run with `pnpm visual-review`; output goes to `visual-review/`.
 */
export default defineConfig({
  testDir: "tests/e2e",
  testMatch: ["**/visual-review.spec.ts"],
  workers: 2,
  timeout: 180_000,
  use: {
    baseURL,
    ...devices["Desktop Chrome"],
  },
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `node node_modules/next/dist/bin/next start --port ${PORT}`,
        url: `${baseURL}/api/health`,
        reuseExistingServer: true,
        timeout: 120_000,
      },
});
