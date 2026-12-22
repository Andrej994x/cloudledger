import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

/**
 * Product screenshots for the website and README, taken from the public demo (synthetic
 * data only — no account, no cloud credentials). Run with `pnpm screenshots`.
 * Output: public/screenshots/<name>-<theme>.jpg
 */

const OUT = "public/screenshots";
/** With `E2E_BASE_URL` at a development server, its own button is not part of the product. */
const HIDE_DEV_BUTTON = "nextjs-portal { display: none }";
const PAGES = [
  { name: "landing", path: "/", ready: "Understood." },
  { name: "dashboard", path: "/demo", ready: "Daily spend" },
  { name: "inventory", path: "/demo/inventory", ready: "Inventory" },
  { name: "map", path: "/demo/map", ready: "Infrastructure map" },
  { name: "costs", path: "/demo/costs", ready: "Costs" },
  { name: "security", path: "/demo/security", ready: "Microsoft security" },
  { name: "recommendations", path: "/demo/recommendations", ready: "Recommendations" },
] as const;

async function prepare(page: Page, theme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.addInitScript(() => {
    window.localStorage.setItem("cloudledger.demo.tour.v1", "done");
  });
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`${theme} theme`, () => {
    test.beforeAll(() => mkdirSync(OUT, { recursive: true }));

    for (const p of PAGES) {
      test(p.name, async ({ page }) => {
        await prepare(page, theme);
        await page.goto(p.path);
        await expect(page.getByRole("main").getByText(p.ready).first()).toBeVisible({
          timeout: 30_000,
        });
        // Let charts and the map finish their first layout.
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(1500);
        await page.screenshot({
          path: `${OUT}/${p.name}-${theme}.jpg`,
          type: "jpeg",
          quality: 82,
          style: HIDE_DEV_BUTTON,
        });
      });
    }

    // The home page shows this one on phones, where the desktop image would be unreadable.
    test("dashboard on a phone", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 520 });
      await prepare(page, theme);
      await page.goto("/demo");
      await expect(page.getByRole("main").getByText("Daily spend").first()).toBeVisible({
        timeout: 30_000,
      });
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(1500);
      await page.screenshot({
        path: `${OUT}/dashboard-mobile-${theme}.jpg`,
        type: "jpeg",
        quality: 82,
        style: HIDE_DEV_BUTTON,
      });
    });
  });
}
