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

  test("the header belongs to the hero and does not repeat its demo button", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    const surface = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(await surface("header")).toBe(await surface("main > section"));
    const demo = page.getByRole("banner").getByRole("link", { name: "Explore Live Demo" });
    await expect(demo).toBeHidden();
    await page.locator("#platform").scrollIntoViewIfNeeded();
    await expect(demo).toBeVisible();
    // The last call has its own purpose; the contact form is right above it.
    const last = page.getByRole("region", { name: "See your cloud differently." });
    await expect(last.getByRole("link")).toHaveText([/Create Account/]);
    const order = await page
      .locator("main > section h2")
      .evaluateAll((titles) => titles.slice(-3).map((t) => t.textContent));
    expect(order).toEqual([
      "Questions, answered plainly",
      "Contact us",
      "See your cloud differently.",
    ]);
  });

  test("the notes of the three steps line up on a large screen", async ({ page }) => {
    for (const width of [1024, 1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      const rows = await page
        .locator("#how-it-works li")
        .evaluateAll((steps) =>
          steps.map((li) =>
            [...li.querySelectorAll("h3, p")].map((el) => Math.round(el.getBoundingClientRect().y)),
          ),
        );
      expect(rows).toHaveLength(3);
      expect(rows[1], `${width}px`).toEqual(rows[0]);
      expect(rows[2], `${width}px`).toEqual(rows[0]);
    }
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
    await expect(cards.nth(0)).toContainText(/Microsoft Azure\s*Available now/);
    await expect(cards.nth(1)).toContainText(/Amazon Web Services\s*Planned\s*Not available yet/);
    await expect(cards.nth(2)).toContainText(/Google Cloud\s*Planned\s*Not available yet/);
    await expect(cards.locator("img")).toHaveCount(3);
    for (const logo of await cards.locator("img").all()) {
      await logo.scrollIntoViewIfNeeded();
      await expect
        .poll(() => logo.evaluate((i) => (i as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0);
    }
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
    // Not visible on the page; it appears for the keyboard, like the skip link.
    const pause = page.getByRole("button", { name: "Pause animations" });
    const width = () => pause.evaluate((b) => b.getBoundingClientRect().width);
    expect(await width()).toBeLessThanOrEqual(1);
    await page.getByRole("link", { name: "Get Started" }).focus();
    await page.keyboard.press("Tab");
    await expect(pause).toBeFocused();
    expect(await width()).toBeGreaterThan(100);
    await page.keyboard.press("Enter");
    expect(await moving(page)).toBe(0);
    await page.getByRole("button", { name: "Play animations" }).press("Enter");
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

test.describe("contact form", () => {
  const write = async (page: Page, email: string, message: string) => {
    await page.getByLabel("Your email address").fill(email);
    await page.getByLabel("Message", { exact: true }).fill(message);
  };
  const send = (page: Page) => page.getByRole("button", { name: "Send message" });

  test("explains what is missing and loads the security check only when used", async ({ page }) => {
    const cloudflare: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("challenges.cloudflare.com")) cloudflare.push(r.url());
    });
    await page.goto("/");
    await page.locator("#contact").scrollIntoViewIfNeeded();
    await expect(page.getByLabel("Your email address")).toBeEnabled();
    await expect(page.getByLabel("Message", { exact: true })).toHaveAccessibleDescription(
      "Please don’t include passwords or secrets.",
    );
    expect(cloudflare).toEqual([]);

    await write(page, "pat@example", "Hi");
    await send(page).click({ timeout: 20_000 });
    await expect(page.getByText("Enter a valid email address")).toBeVisible();
    await expect(page.getByText("Write at least 10 characters")).toBeVisible();
    await expect(page.getByLabel("Your email address")).toBeFocused();
    expect(cloudflare.length).toBeGreaterThan(0);
  });

  test("keeps the message when sending fails and allows another try", async ({ page }) => {
    const answers = [429, 502, 200];
    let release = () => {};
    await page.route("**/api/contact", async (route) => {
      await new Promise<void>((done) => (release = done));
      await route.fulfill({ status: answers.shift(), json: {} });
    });
    await page.goto("/");
    await write(page, "pat@example.com", "Can we connect three tenants?");
    for (const text of [/Too many messages/, /was not sent/]) {
      await send(page).click({ timeout: 20_000 });
      await expect(page.getByRole("button", { name: "Sending…" })).toBeDisabled();
      release();
      await expect(page.locator("#contact").getByRole("alert")).toHaveText(text);
      await expect(page.getByLabel("Message", { exact: true })).toHaveValue(/three tenants/);
    }
    await send(page).click({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Sending…" })).toBeVisible();
    release();
    await expect(page.getByText("Your message was sent")).toBeVisible();
    await page.getByRole("button", { name: "Write another message" }).click();
    await expect(page.getByLabel("Message", { exact: true })).toHaveValue("");
  });

  test("delivers to the local test inbox, with the visitor as the reply address", async ({
    page,
    request,
  }) => {
    // Mailpit on this machine (EMAIL_TRANSPORT=mailpit): no real email leaves it.
    const mailpit = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";
    expect(["127.0.0.1", "localhost"]).toContain(new URL(mailpit).hostname);
    const visitor = `visitor-${Date.now()}@example.com`;
    await page.goto("/");
    await write(page, visitor, "First line <b>not bold</b>\nSecond line");
    await send(page).click({ timeout: 20_000 });
    await expect(page.getByText("Your message was sent")).toBeVisible({ timeout: 20_000 });

    const found = (await (
      await request.get(`${mailpit}/api/v1/search?query=${encodeURIComponent(visitor)}`)
    ).json()) as { messages: { ID: string }[] };
    expect(found.messages).toHaveLength(1);
    const mail = (await (
      await request.get(`${mailpit}/api/v1/message/${found.messages[0]!.ID}`)
    ).json()) as { ReplyTo: { Address: string }[]; Text: string; HTML: string };
    expect(mail.ReplyTo.map((r) => r.Address)).toEqual([visitor]);
    expect(mail.Text.replace(/\r/g, "")).toContain("First line <b>not bold</b>\nSecond line");
    expect(mail.HTML).toBe("");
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
