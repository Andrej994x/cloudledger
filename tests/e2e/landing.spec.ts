import { expect, test } from "@playwright/test";

test.describe("landing page", () => {
  test("shows the headline and primary calls to action", async ({ page }) => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { level: 1, name: /Your entire cloud estate\. One clear view\./ }),
    ).toBeVisible();
    const hero = page.locator("section").first();
    await expect(hero.getByRole("link", { name: /Explore Live Demo/ })).toHaveAttribute(
      "href",
      "/demo",
    );
    await expect(hero.getByRole("link", { name: "Get Started" })).toHaveAttribute(
      "href",
      "/signup",
    );
  });

  test("the live demo opens without an account", async ({ page }) => {
    await page.goto("/");
    await page
      .locator("section")
      .first()
      .getByRole("link", { name: /Explore Live Demo/ })
      .click();
    await expect(page).toHaveURL(/\/demo$/);
    await expect(page.getByText("Demo Mode — Synthetic Data")).toBeVisible();
  });

  test("does not overflow horizontally on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });

  test("publishes search metadata", async ({ page, request }) => {
    await page.goto("/");
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
    await expect(page.locator('meta[property="og:image"]')).toHaveCount(1);

    const robots = await (await request.get("/robots.txt")).text();
    expect(robots).toContain("Disallow: /app");
    expect(robots).toContain("Disallow: /api");

    const sitemap = await (await request.get("/sitemap.xml")).text();
    expect(sitemap).toContain("/demo</loc>");
    expect(sitemap).not.toContain("/app");

    const og = await request.get("/opengraph-image");
    expect(og.status()).toBe(200);
    expect(og.headers()["content-type"]).toContain("image/png");
  });
});
