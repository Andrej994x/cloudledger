import { expect, type Page } from "@playwright/test";
import { resolvePath, type Screen } from "./screens";

/** Fonts loaded, placeholders gone and two frames painted, so sizes no longer change. */
export async function settle(page: Page, ms = 120) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page
    .waitForFunction(() => !document.querySelector("main .animate-pulse, [aria-busy=true]"), null, {
      timeout: 10_000,
    })
    .catch(() => undefined);
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );
  await page.waitForTimeout(ms);
}

/** Opens a screen as a user would reach it, including its tab or detail page. */
export async function openScreen(page: Page, screen: Screen) {
  await page.goto(resolvePath(screen.path));
  await expect(page.locator("h1").first(), screen.id).toBeVisible({ timeout: 30_000 });
  if (screen.follow) {
    const link = page.locator(screen.follow).first();
    await link.waitFor({ timeout: 20_000 });
    await page.goto((await link.getAttribute("href"))!);
    await expect(page.locator("main h1").first(), screen.id).toBeVisible({ timeout: 30_000 });
  }
  if (screen.tab)
    await page
      .getByRole("tab", { name: screen.tab, exact: typeof screen.tab === "string" })
      .click();
  if (screen.prepare) await screen.prepare(page);
  await settle(page, 400);
}
