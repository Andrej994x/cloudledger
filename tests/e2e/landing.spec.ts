import { expect, test, type Page } from "@playwright/test";

const PUBLIC_PAGES = ["/", "/security"];

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** How many CSS animations run inside the illustrations. */
const moving = (page: Page) =>
  page.evaluate(
    () =>
      document
        .getAnimations()
        .filter(
          (a) =>
            a.playState === "running" &&
            (a.effect as KeyframeEffect | null)?.target?.closest("[data-visual]"),
        ).length,
  );

test.describe("landing page", () => {
  test("shows the headline and primary calls to action", async ({ page }) => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { level: 1, name: /Your cloud\. Connected\. Understood\./ }),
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
    await expect(hero.getByText(/needs no registration/)).toBeVisible();
  });

  test("the live demo opens without an account", async ({ page }) => {
    await page.goto("/");
    await page
      .locator("section")
      .first()
      .getByRole("link", { name: /Explore Live Demo/ })
      .click();
    await expect(page).toHaveURL(/\/demo$/);
    const banner = page.getByRole("region", { name: "Demo mode" });
    await expect(banner.getByText("Demo Mode — Synthetic Data")).toBeVisible();
    await expect(banner.getByRole("link")).toHaveText([/Back to Home/, /Create Account/]);
  });

  test("the navigation stops below the sticky header and marks the section", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Primary" });
    for (const name of ["Platform", "How it works", "Integrations", "Security", "FAQ"]) {
      const link = nav.getByRole("link", { name, exact: true });
      await link.click();
      await expect(link).toHaveAttribute("aria-current", "location");
      const id = new URL(page.url()).hash.slice(1);
      const [headerBottom, titleTop] = await page.evaluate((section) => {
        const title = document.querySelector(`#${section} h2`)!;
        return [
          document.querySelector("header")!.getBoundingClientRect().bottom,
          title.getBoundingClientRect().top,
        ];
      }, id);
      expect(titleTop, name).toBeGreaterThanOrEqual(headerBottom!);
      expect(titleTop, name).toBeLessThan(headerBottom! + 200);
    }
  });

  test("the mobile menu works with the keyboard and closes after navigation", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const button = page.getByLabel("Open menu");
    await button.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("dialog");
    await expect(menu).toBeVisible();
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      expect(await menu.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(button).toBeFocused();

    await button.click();
    await menu.getByRole("link", { name: "Integrations" }).click();
    await expect(menu).toHaveCount(0);
    await expect(page.locator("#integrations-title")).toBeInViewport();
    await expect(page.locator("#integrations")).toBeFocused();
  });

  test("shows only the planned providers, and only Azure as available", async ({ page }) => {
    await page.goto("/");
    const cards = page.locator("#integrations article");
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0)).toContainText(/Microsoft Azure\s*Available/);
    await expect(cards.nth(1)).toContainText(/Coming soon\s*Amazon Web Services/);
    await expect(cards.nth(2)).toContainText(/Coming soon\s*Google Cloud/);
  });

  test("the FAQ opens with the keyboard and from the footer", async ({ page }) => {
    await page.goto("/");
    const questions = page.locator("#faq summary");
    await expect(questions).toHaveCount(11);
    await questions.first().focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText(/refuses any request to Azure that is not a read/)).toBeVisible();
    await page.getByRole("contentinfo").getByRole("link", { name: "Getting started" }).click();
    await expect(page.locator("#get-started")).toBeInViewport();
  });

  test("illustrations can be paused and respect reduced motion", async ({ page }) => {
    await page.goto("/");
    expect(await moving(page)).toBeGreaterThan(10);
    await page.getByRole("button", { name: "Pause animations" }).click();
    expect(await moving(page)).toBe(0);
    await page.getByRole("button", { name: "Play animations" }).click();
    expect(await moving(page)).toBeGreaterThan(10);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await moving(page)).toBe(0);
    await expect(page.getByRole("button", { name: "Pause animations" })).toBeHidden();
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
    expect(sitemap).toContain("/security</loc>");
    expect(sitemap).not.toContain("/app");

    const og = await request.get("/opengraph-image");
    expect(og.status()).toBe(200);
    expect(og.headers()["content-type"]).toContain("image/png");
  });
});

test.describe("public pages", () => {
  test("Security & Trust explains the access and claims no certificate", async ({ page }) => {
    await page.goto("/");
    await page.locator("#security").getByRole("link", { name: "Visit Security & Trust" }).click();
    await expect(page).toHaveURL(/\/security$/);
    await expect(page.getByRole("heading", { level: 1, name: "Security and trust" })).toBeVisible();
    await expect(page.locator("#permissions")).toContainText(/Reader\s*Required/);
    await expect(page.locator("#not-claimed")).toContainText("holds no security certification");
    // Search engines and link previews open the address itself.
    await page.goto("/security");
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
    await expect(page.locator('meta[property="og:image"]')).toHaveCount(1);
  });

  for (const path of PUBLIC_PAGES) {
    test(`${path} fits narrow and wide windows without errors`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      await page.goto(path);
      for (const width of [320, 390, 768, 1024, 1280, 2560]) {
        await page.setViewportSize({ width, height: 720 });
        expect(await overflow(page), `${width}px`).toBe(0);
      }
      expect(errors).toEqual([]);
    });

    test(`every link of ${path} leads to a real place on this site`, async ({ page, request }) => {
      await page.goto(path);
      const hrefs = await page
        .locator("a[href]")
        .evaluateAll((links) => [...new Set(links.map((a) => a.getAttribute("href")!))]);
      expect(hrefs.filter((h) => !/^[/#]/.test(h))).toEqual([]);
      const ids = new Map<string, string>();
      for (const href of hrefs) {
        const url = new URL(href, page.url());
        if (!ids.has(url.pathname)) {
          const response = await request.get(url.pathname);
          expect(response.status(), href).toBe(200);
          ids.set(url.pathname, await response.text());
        }
        if (url.hash) expect(ids.get(url.pathname), href).toContain(`id="${url.hash.slice(1)}"`);
      }
    });
  }
});
