import { devices, expect, test, type Page } from "@playwright/test";
import { settle } from "./open-screen";
import { storageFor } from "./workspaces";

/**
 * Using CloudLedger with a thumb, a mouse and a keyboard at different sizes (C7.1). The matrix
 * proves that every screen fits; these tests prove that it works there.
 */

const DONE = "cloudledger.demo.tour.v1";
const phone = { width: 390, height: 844 };
const sideways = { width: 667, height: 375 };

/** Firefox has no mobile emulation, so touch behaviour is tested in Chromium and WebKit. */
const touchOnly = () =>
  test.skip(({ browserName }) => browserName === "firefox", "Firefox has no touch emulation");

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** The focused element is on the screen and nothing covers it. */
const focusIsVisible = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return "nothing has focus";
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return "";
    const x = Math.min(Math.max(r.left + Math.min(r.width / 2, 20), 1), innerWidth - 1);
    const y = Math.min(Math.max(r.top + r.height / 2, 1), innerHeight - 1);
    const name = (e: Element) => `${e.tagName} ${(e.textContent ?? "").trim().slice(0, 30)}`;
    if (r.bottom <= 0 || r.top >= innerHeight) return `${name(el)} is outside the screen`;
    const top = document.elementFromPoint(x, y);
    if (!top || el.contains(top) || top.contains(el)) return "";
    return `${name(el)} is covered by ${name(top)}`;
  });

// The default configuration runs the tests of one file in order; these do not depend on each other.
test.describe.configure({ mode: "parallel" });

test.beforeEach(async ({ context }) => {
  await context.addInitScript((key) => localStorage.setItem(key, "done"), DONE);
});

test.describe("on a touch phone", () => {
  touchOnly();
  test.use({ viewport: phone, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

  for (const [name, size] of [
    ["upright", phone],
    ["sideways", sideways],
    ["smallest", { width: 320, height: 568 }],
  ] as const) {
    test(`every module opens from the navigation, ${name}`, async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize(size);
      await page.goto("/demo");
      const open = page.getByRole("button", { name: "Open navigation" });
      await open.tap();
      const links = page.getByRole("dialog").getByRole("navigation").getByRole("link");
      await expect(links).toHaveCount(19);
      const names = await links.allInnerTexts();
      await page.keyboard.press("Escape");
      for (const label of names) {
        await open.tap();
        const link = page.getByRole("dialog").getByRole("link", { name: label, exact: true });
        await link.scrollIntoViewIfNeeded();
        expect((await link.boundingBox())!.height, label).toBeGreaterThanOrEqual(36);
        await link.tap();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(page.locator("main h1").first(), label).toBeVisible();
        expect(await overflow(page), label).toBeLessThanOrEqual(0);
      }
    });
  }

  test("the header keeps its first row and the scope row scrolls away", async ({ page }) => {
    await page.goto("/demo/inventory");
    const menu = page.getByRole("button", { name: "Open navigation" });
    const client = page.getByRole("combobox", { name: "Select client scope" });
    await expect(client).toBeInViewport();
    // Before the list is there, the page is too short to scroll.
    await expect(page.locator("main tbody tr").nth(9)).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 900));
    await expect(menu).toBeInViewport();
    await expect(client).not.toBeInViewport();
    await page.evaluate(() => window.scrollTo(0, 0));
    await client.tap();
    await page.getByRole("option", { name: "Meridian Commerce" }).tap();
    await expect(page.getByTestId("scope-label")).toContainText("Meridian Commerce");
  });

  test("a wide table scrolls inside its box, sorts, pages and opens a row", async ({ page }) => {
    await page.goto("/demo/inventory");
    const box = page.locator("main [data-slot=table-container]").first();
    await expect(page.locator("main tbody tr").nth(5)).toBeVisible();
    // Name and health first, then every other column.
    const headers = await box.locator("th").allInnerTexts();
    expect(headers.slice(0, 2).map((h) => h.trim())).toEqual(["Name", "Health"]);
    expect(headers).toHaveLength(9);
    const last = box.getByRole("columnheader", { name: "Last seen" });
    await expect(last).not.toBeInViewport();
    await box.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
    await expect(last).toBeInViewport();
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    await box.evaluate((el) => el.scrollTo({ left: 0 }));
    await box.getByRole("button", { name: "Name" }).tap();
    await expect(box.getByRole("columnheader", { name: "Name" })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    await page.getByRole("button", { name: "Next page" }).tap();
    await expect(page.getByText("26–50 of 125")).toBeVisible();
    await box.locator("tbody tr").first().getByRole("link").first().tap();
    await expect(page).toHaveURL(/\/demo\/inventory\/.+/);
  });

  test("columns chosen by the user stay chosen; none is removed for them", async ({ page }) => {
    await page.goto("/demo/inventory");
    await page.getByRole("button", { name: "Columns" }).tap();
    await page.getByRole("menuitemcheckbox", { name: "Region" }).tap();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("columnheader", { name: "Region" })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: "Resource group" })).toHaveCount(1);
  });

  test("filters open, select and clear", async ({ page }) => {
    await page.goto("/demo/inventory");
    const filters = page.getByRole("group", { name: "Filters" });
    // Many filters take one button on a phone.
    await filters.getByRole("button", { name: "All filters" }).tap();
    await filters.getByRole("button", { name: "Category" }).tap();
    await page.getByRole("option").first().tap();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /Category\s*1/ })).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Clear filters" }).tap();
    await expect(page.getByRole("button", { name: /Category\s*1/ })).toHaveCount(0);
  });

  test("the map shows readable nodes, details, legend, zoom and full screen", async ({ page }) => {
    await page.goto("/demo/map");
    const map = page.getByTestId("map-container");
    const node = map.locator(".react-flow__node-resource").first();
    await expect(node).toBeVisible();
    await settle(page, 400);
    expect((await node.boundingBox())!.width, "readable size").toBeGreaterThan(80);
    const name = (await node.locator("button").innerText()).split("\n")[0]!.trim();
    await node.tap();
    const details = map.getByRole("link", { name: "Details" });
    await expect(details).toBeInViewport();
    await expect(map.getByText(name).last()).toBeVisible();

    const legend = map.getByRole("button", { name: "Legend" });
    await expect(map.getByText("Fired alert")).toBeHidden();
    await legend.tap();
    await expect(map.getByText("Fired alert")).toBeVisible();
    await legend.tap();

    const width = async () => (await node.boundingBox())!.width;
    const before = await width();
    await map.getByRole("button", { name: /zoom in/i }).tap();
    await expect.poll(width).toBeGreaterThan(before);
    await map.getByRole("button", { name: "Full screen" }).tap();
    const full = page.getByRole("dialog", { name: "Infrastructure map, full screen" });
    expect(await full.boundingBox()).toMatchObject({ x: 0, y: 0, ...phone });
    await full.getByRole("button", { name: "Exit full screen" }).tap();
    await expect(full).toHaveCount(0);
  });

  test("the map refits when the phone is turned", async ({ page }) => {
    await page.goto("/demo/map");
    const node = page.locator(".react-flow__node-resource").first();
    await expect(node).toBeVisible();
    await page.setViewportSize({ width: 844, height: 390 });
    await settle(page, 500);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.locator("[data-testid=map-container]").scrollIntoViewIfNeeded();
    await expect(node).toBeInViewport();
    expect((await node.boundingBox())!.width, "readable size").toBeGreaterThan(80);
    await expect(page.getByText("Fired alert")).toBeHidden();
  });

  test("a chart shows its value on a tap, inside the screen", async ({ page }) => {
    await page.goto("/demo/costs");
    const chart = page.locator("main .recharts-surface").first();
    await chart.scrollIntoViewIfNeeded();
    const area = (await chart.boundingBox())!;
    const tip = page.locator(".recharts-tooltip-wrapper").filter({ visible: true }).first();
    // A phone has no mouse. Chromium on Linux has one at 0,0 and goes back to it after a tap,
    // which leaves the chart and hides the value. So it rests on the chart, on another day, and
    // each tap has to change the value.
    await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
    await expect(tip).toContainText("€");
    for (const at of [0.25, 0.95]) {
      const before = await tip.innerText();
      await page.touchscreen.tap(area.x + area.width * at, area.y + area.height / 2);
      await expect(tip).not.toHaveText(before, { useInnerText: true });
      await expect(tip).toContainText("€");
      const box = (await tip.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(phone.width);
    }
  });

  test("a form is completed while the keyboard covers half of the screen", async ({ page }) => {
    await page.goto("/demo/budgets");
    await page.getByRole("button", { name: "New budget" }).first().tap();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    // What `interactive-widget=resizes-content` leaves of the page.
    await page.setViewportSize({ width: 390, height: 400 });
    const submit = dialog.getByRole("button", { name: "Create budget" });
    // Without a name: the message is shown where the user can read it.
    await submit.scrollIntoViewIfNeeded();
    await submit.tap();
    const field = dialog.getByLabel("Name", { exact: true });
    await expect(field).toBeFocused();
    await expect(field).toBeInViewport();
    // iOS zooms into fields with text below 16 px and does not zoom back.
    expect(await field.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBe(16);
    await field.fill("Responsive test budget with a long name that wraps on a phone");
    await dialog.getByLabel("Scope", { exact: true }).tap();
    await page.getByRole("option", { name: /organization/i }).tap();
    await dialog.getByLabel("Amount", { exact: true }).fill("1250");
    await submit.scrollIntoViewIfNeeded();
    await expect(submit).toBeInViewport();
    await submit.tap();
    await expect(dialog).toHaveCount(0);
    await page.setViewportSize(phone);
    await expect(page.getByText(/Responsive test budget/).first()).toBeVisible();
    const toast = page.locator("[data-sonner-toast]").first();
    if (await toast.isVisible()) {
      const box = (await toast.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(phone.width);
    }
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  test("sign-in shows its error on the smallest phone", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto("/login");
    await page.getByLabel("Email").fill("nobody@cloudledger.test");
    await page.getByLabel("Password", { exact: true }).fill("not-the-password-1");
    await page.getByRole("button", { name: "Sign in", exact: true }).tap();
    const alert = page.getByRole("alert").filter({ hasText: /\w/ }).first();
    await expect(alert).toBeVisible({ timeout: 20_000 });
    await expect(alert).toBeInViewport();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  test("tabs that do not fit scroll, and the open tab is shown", async ({ page }) => {
    await page.goto("/demo/monitoring?tab=maintenance");
    const tab = page.getByRole("tab", { name: /Maintenance/ });
    await expect(tab).toHaveAttribute("data-state", "active");
    await expect(tab).toBeInViewport({ ratio: 0.9 });
  });

  test("the landing menu reaches every section", async ({ page }) => {
    await page.setViewportSize(sideways);
    await page.goto("/");
    await page.getByLabel("Open menu").tap();
    const menu = page.getByRole("navigation", { name: "Mobile" });
    const last = menu.getByRole("link", { name: "Explore Live Demo" });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await last.tap();
    await expect(page).toHaveURL(/\/demo/);
  });
});

/**
 * A chart is drawn again a moment after its window became narrower (up to 266 ms in WebKit on a busy
 * computer). Until then it has its old width, which must not make the page scroll sideways or lie
 * on what is beside it: the dashboard at 568×320 was 329 px too wide this way, once in many runs.
 */
test("a chart that has not followed a narrower window yet does not widen the page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 568, height: 320 });
  await page.goto("/demo");
  await page.locator("main .recharts-wrapper").first().waitFor();
  await settle(page);
  const wide = await page.evaluate(() => {
    const charts = [...document.querySelectorAll<HTMLElement>("main .recharts-wrapper")];
    // Measured at once, before the chart can answer.
    for (const c of charts) c.style.width = "1100px";
    return document.documentElement.scrollWidth - document.documentElement.clientWidth;
  });
  expect(wide).toBeLessThanOrEqual(0);
});

test.describe("demo tour", () => {
  for (const size of [phone, sideways, { width: 320, height: 568 }, { width: 1280, height: 720 }])
    test(`every step stays on a ${size.width}×${size.height} screen`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.goto("/demo");
      await page.getByRole("button", { name: "Tour", exact: true }).click();
      const card = page.getByRole("dialog");
      for (let step = 1; step <= 8; step++) {
        await expect(card).toContainText(`Step ${step} of 8`);
        await settle(page);
        const box = (await card.boundingBox())!;
        expect(box.x, `step ${step}`).toBeGreaterThanOrEqual(0);
        expect(box.y, `step ${step}`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `step ${step}`).toBeLessThanOrEqual(size.width);
        expect(box.y + box.height, `step ${step}`).toBeLessThanOrEqual(size.height);
        await card.getByRole("button", { name: step < 8 ? "Next" : "Finish" }).click();
      }
      await expect(card).toHaveCount(0);
    });
});

test.describe("with a keyboard", () => {
  test.skip(
    ({ browserName }) => browserName === "webkit",
    "Safari reaches links with Option+Tab by default",
  );

  test("phone-width navigation opens, keeps focus inside and gives it back", async ({ page }) => {
    await page.setViewportSize(phone);
    await page.goto("/demo");
    const open = page.getByRole("button", { name: "Open navigation" });
    await open.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press("Tab");
      expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();
  });

  test("closing a dialog gives the focus back to what opened it", async ({ page }) => {
    await page.setViewportSize(phone);
    await page.goto("/demo/budgets");
    const add = page.getByRole("button", { name: "New budget" }).first();
    await add.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(add).toBeFocused();
    // Opened from a menu: back to the button of that menu.
    const actions = page.getByRole("button", { name: /^Actions for/ }).first();
    await actions.press("Enter");
    await page.getByRole("menuitem", { name: "Edit" }).press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(actions).toBeFocused();
  });

  for (const [name, path, size] of [
    ["dashboard", "/demo", phone],
    ["inventory", "/demo/inventory", phone],
    ["inventory at 200 % zoom", "/demo/inventory", { width: 640, height: 360 }],
    ["security", "/demo/security", { width: 1024, height: 576 }],
    ["costs", "/demo/costs", { width: 1280, height: 720 }],
  ] as const)
    test(`focus is never lost behind the header: ${name}`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(size);
      await page.goto(path);
      await expect(page.locator("main h1").first()).toBeVisible();
      await settle(page, 300);
      const lost: string[] = [];
      for (const key of ["Tab", "Shift+Tab"])
        for (let i = 0; i < 45; i++) {
          await page.keyboard.press(key);
          const problem = await focusIsVisible(page);
          if (problem && problem !== "nothing has focus") lost.push(`${key} ${i}: ${problem}`);
        }
      expect(lost).toEqual([]);
    });

  test("a sideways-scrolling table takes focus and scrolls with the arrow keys", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 640, height: 720 });
    await page.goto("/demo/inventory");
    const box = page.getByRole("group", { name: "Table, scrolls sideways" }).first();
    await box.focus();
    await expect(box).toBeFocused();
    for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
    await expect.poll(() => box.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    // Wide enough: nothing to scroll, so it is no longer a stop on the way.
    await page.setViewportSize({ width: 2560, height: 1440 });
    await expect(page.getByRole("group", { name: "Table, scrolls sideways" })).toHaveCount(0);
  });
});

test("pages follow a window that is resized continuously", async ({ page }) => {
  test.setTimeout(240_000);
  const wide: string[] = [];
  for (const path of ["", "/inventory", "/map", "/costs", "/security", "/projects", "/reports"]) {
    await page.setViewportSize({ width: 1700, height: 800 });
    await page.goto(`/demo${path}`);
    await expect(page.locator("main h1").first()).toBeVisible();
    await settle(page, 200);
    for (let width = 1700; width >= 300; width -= 35) {
      await page.setViewportSize({ width, height: 800 });
      if (width < 320 || (await overflow(page)) <= 0) continue;
      // Charts measure themselves again a moment after the window changed.
      await settle(page, 250);
      const over = await overflow(page);
      if (over > 0) wide.push(`${path || "/"} at ${width}: +${over}`);
    }
  }
  expect(wide).toEqual([]);
});

test("a dialog stays usable while the window shrinks", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/demo/budgets");
  await page.getByRole("button", { name: "New budget" }).click();
  const dialog = page.getByRole("dialog");
  for (const [width, height] of [
    [1280, 900],
    [768, 500],
    [390, 400],
    [320, 320],
  ] as const) {
    await page.setViewportSize({ width, height });
    await settle(page);
    const box = (await dialog.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(height);
    const submit = dialog.getByRole("button", { name: "Create budget" });
    await submit.scrollIntoViewIfNeeded();
    await expect(submit).toBeInViewport();
  }
});

test("scope controls of a signed-in user fit from 768 px up", async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL,
    storageState: await storageFor(browser, baseURL!, "dense"),
  });
  try {
    const page = await context.newPage();
    await page.goto("/app");
    await expect(page.locator("main h1").first()).toBeVisible();
    // The longest client name, with a refined scope: the most crowded header there is.
    await page.setViewportSize({ width: 768, height: 900 });
    await page.getByRole("combobox", { name: "Select client scope" }).click();
    await page.getByRole("option", { name: /^Contoso/ }).click();
    for (const width of [768, 820, 1023, 1024, 1100, 1279, 1280, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await settle(page);
      const boxes = await page
        .locator("header button")
        .filter({ visible: true })
        .evaluateAll((els) =>
          els
            .map((el) => el.getBoundingClientRect())
            .map(({ left, right }) => ({ left, right }))
            .sort((a, b) => a.left - b.left),
        );
      for (let i = 1; i < boxes.length; i++)
        expect(boxes[i]!.left, `${width}px, control ${i}`).toBeGreaterThanOrEqual(
          boxes[i - 1]!.right - 1,
        );
      expect(boxes.at(-1)!.right, `${width}px`).toBeLessThanOrEqual(width);
    }
  } finally {
    await context.close();
  }
});

/** Real device profiles: their user agent, pixel ratio and size together. */
for (const name of ["iPhone SE (3rd gen)", "iPhone 15 Pro Max", "Pixel 7", "iPad Mini"] as const)
  test(`demo dashboard on an emulated ${name}`, async ({ browser, browserName, baseURL }) => {
    test.skip(browserName === "firefox", "Firefox has no mobile emulation");
    const device = devices[name];
    expect(device, name).toBeDefined();
    const context = await browser.newContext({
      ...device,
      defaultBrowserType: undefined,
      baseURL,
    } as never);
    try {
      await context.addInitScript((key) => localStorage.setItem(key, "done"), DONE);
      const page = await context.newPage();
      await page.goto("/demo");
      await expect(page.locator("main h1").first()).toBeVisible();
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    } finally {
      await context.close();
    }
  });
