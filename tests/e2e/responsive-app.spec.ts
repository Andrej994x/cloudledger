import { expect, test } from "@playwright/test";
import { createUserWithOrganization } from "./support/users";

/**
 * F-23 regression: the signed-in workspace must fit a 390 px phone. Before the fix the
 * organization switcher could not shrink (buttons are `shrink-0`), so the header pushed every
 * /app page to 474 px. A long organization name is used on purpose: it must truncate.
 */

const ROUTES = [
  "/app",
  "/app/actions",
  "/app/clients",
  "/app/inventory",
  "/app/map",
  "/app/projects",
  "/app/costs",
  "/app/budgets",
  "/app/security",
  "/app/monitoring",
  "/app/changes",
  "/app/recommendations",
  "/app/governance",
  "/app/connections",
  "/app/connections/new",
  "/app/reports",
  "/app/notifications",
  "/app/audit",
  "/app/settings",
];

for (const width of [390, 768]) {
  test(`no signed-in page overflows horizontally at ${width}px (F-23)`, async ({ page }) => {
    test.setTimeout(240_000);
    const user = await createUserWithOrganization(
      "f23",
      "Northwind Managed Cloud Services Holdings International",
    );
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/login");
    await page.getByLabel("Email").fill(user.email);
    await page.getByLabel("Password", { exact: true }).fill(user.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(/\/app/);

    const overflowing: string[] = [];
    for (const route of ROUTES) {
      await page.goto(route);
      await expect(page.locator("main h1").first(), route).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(300);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      if (overflow > 0) overflowing.push(`${route} (+${overflow}px)`);
    }
    expect(overflowing).toEqual([]);

    // Every header control stays on screen and the organization name truncates.
    const org = page.getByRole("button", { name: /^Organization: Northwind/ });
    await expect(org).toBeVisible();
    for (const name of [/^Organization:/, /Notifications/, /theme/i, /Account|account/]) {
      const box = await page.locator("header").getByRole("button", { name }).first().boundingBox();
      expect(box, String(name)).not.toBeNull();
      expect(box!.x + box!.width, String(name)).toBeLessThanOrEqual(width);
    }
  });
}
