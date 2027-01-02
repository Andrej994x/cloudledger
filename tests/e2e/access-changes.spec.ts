import { chromium, expect, test, type Page, type Request } from "@playwright/test";
import { createEstate } from "./support/estates";
import { enterAuthenticatorCode, signIn } from "./support/sign-in";
import {
  changeAccess,
  clientIds,
  createOrganizationMember,
  createUserWithOrganization,
} from "./support/users";

/**
 * Access changed or taken away while a member has CloudLedger open (CX-J-01), in real pages with
 * synthetic data: what was loaded leaves the screen, its dialogs and the memory of every tab.
 * That the database refuses the next request is tested in `tests/integration/rls.test.ts`.
 */

const TAKEN = "Northstar Technologies";
const KEPT = "Meridian Commerce";
const CHANGED = "Your access has changed";

let estate: Awaited<ReturnType<typeof createEstate>>;
let clients: Record<string, string>;
test.beforeAll(async () => {
  test.setTimeout(120_000);
  estate = await createEstate("access-changes", "Synthetic Access Changes");
  clients = await clientIds(estate.organizationId);
});

const member = (label: string, role: Parameters<typeof createOrganizationMember>[2]) =>
  createOrganizationMember(estate.organizationId, `access-${label}`, role, [
    clients[TAKEN]!,
    clients[KEPT]!,
  ]);

/** All text of the document, hidden parts and closed corners included. */
const text = (page: Page) =>
  page.evaluate(() => {
    const body = document.body.cloneNode(true) as HTMLElement;
    for (const s of body.querySelectorAll("script, style")) s.remove();
    return body.textContent ?? "";
  });
/** What a person who comes back to the tab causes: the access is asked for at once. */
const lookAgain = (page: Page) =>
  page.evaluate(() => void window.dispatchEvent(new Event("visibilitychange")));

async function openApplication(page: Page, directory: RegExp) {
  await page.goto("/app/identity?tab=applications");
  const choose = page.getByRole("region", { name: "Choose a directory" });
  await choose.getByRole("button", { name: directory }).first().click({ timeout: 30_000 });
  await page.locator("main tbody td button").first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
}
async function openFinding(page: Page) {
  await page.goto("/app/security");
  const row = page.locator("main tbody tr").filter({ hasText: TAKEN }).first();
  await row.getByRole("button").first().click({ timeout: 30_000 });
  await expect(page.getByRole("dialog")).toBeVisible();
}

test("a client taken away leaves every open tab, its details and its report", async ({
  context,
}) => {
  test.setTimeout(240_000);
  const user = await member("client", "cloud_engineer");
  const first = await context.newPage();
  await signIn(first, user);

  const tabs: [string, (page: Page) => Promise<unknown>][] = [
    ["an identity object", (page) => openApplication(page, /^Northstar/)],
    ["a security finding", openFinding],
    ["costs", (page) => page.goto("/app/costs")],
    [
      "a report",
      (page) => page.goto("/app/reports/view?type=executive&from=2026-12-01&to=2026-12-31"),
    ],
    ["the client itself", (page) => page.goto(`/app/clients/${clients[TAKEN]}`)],
    ["connections", (page) => page.goto("/app/connections")],
    [
      "search results",
      async (page) => {
        await page.goto("/app/governance");
        await page.getByRole("button", { name: /^Search/ }).click();
        await page.getByRole("dialog").getByRole("combobox").fill("northstar");
      },
    ],
  ];
  const open = await Promise.all(
    tabs.map(async ([name, show]) => {
      const page = await context.newPage();
      await show(page);
      await expect.poll(() => text(page), { message: name, timeout: 30_000 }).toMatch(/Northstar/);
      return { name, page };
    }),
  );

  // Nobody touches a tab: each one notices by itself, within half a minute and one request.
  await changeAccess(estate.organizationId, user.id, { withoutClient: clients[TAKEN]! });
  const from = Date.now();
  await Promise.all(
    open.map(async ({ name, page }) => {
      await expect.poll(() => text(page), { message: name, timeout: 45_000 }).toContain(CHANGED);
      await expect(page.getByRole("dialog"), name).toHaveCount(0);
      await expect.poll(() => text(page), { message: name }).not.toMatch(/Northstar/i);
    }),
  );
  expect(Date.now() - from).toBeLessThan(60_000);

  // The other client is still there, and pages opened from here show only it.
  const costs = open.find((t) => t.name === "costs")!.page;
  await expect(costs.locator("main")).toContainText(KEPT);
  await costs.getByRole("link", { name: "Clients", exact: true }).first().click();
  await expect(costs.locator("main")).toContainText(KEPT);
  expect(await text(costs)).not.toMatch(/Northstar/i);
});

test("a role with fewer permissions closes what it may no longer see", async ({ context }) => {
  test.setTimeout(180_000);
  const user = await member("role", "cloud_engineer");
  const identity = await context.newPage();
  const security = await context.newPage();
  await signIn(identity, user);
  await openApplication(identity, /^Northstar/);
  await openFinding(security);
  const name = (await identity.getByRole("dialog").getByRole("heading").first().innerText()).trim();
  const finding = (
    await security.getByRole("dialog").getByRole("heading").first().innerText()
  ).trim();
  expect(name.length * finding.length).toBeGreaterThan(0);

  await changeAccess(estate.organizationId, user.id, { role: "finance" });
  // One tab is looked at; it tells the other one.
  await lookAgain(identity);
  for (const [page, seen] of [
    [identity, name],
    [security, finding],
  ] as const) {
    await expect.poll(() => text(page), { timeout: 20_000 }).toContain(CHANGED);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator("main h1").first()).toBeVisible();
    await expect.poll(() => text(page)).not.toContain(seen);
  }
  // Costs are still theirs.
  await identity.goto("/app/costs");
  await expect(identity.locator("main")).toContainText(TAKEN, { timeout: 30_000 });
});

test("a removed member leaves, is told why, and gets nothing back with Back", async ({ page }) => {
  test.setTimeout(180_000);
  const owner = await createUserWithOrganization("access-removed", "Synthetic Removal");
  const user = await createOrganizationMember(owner.organizationId, "access-removed-m", "admin");
  await signIn(page, user);
  await page.goto("/app/settings?tab=members");
  await expect(page.locator("main")).toContainText(owner.email, { timeout: 30_000 });
  await page.getByRole("link", { name: "Clients", exact: true }).first().click();
  await expect(page.locator("main h1").first()).toHaveText("Clients");

  await changeAccess(owner.organizationId, user.id, "removed");
  await lookAgain(page);
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 30_000 });
  await expect(
    page.getByText("You no longer have access to the organization that was open"),
  ).toBeVisible();
  await page.evaluate(() => window.history.back()).catch(() => undefined);
  await page.waitForTimeout(1_000);
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 30_000 });
  expect(await text(page)).not.toContain(owner.email);
  expect(await text(page)).not.toContain("Synthetic Removal");
});

test("signing out in one tab empties the others", async ({ context }) => {
  test.setTimeout(120_000);
  const user = await member("sign-out", "viewer");
  const one = await context.newPage();
  const two = await context.newPage();
  await signIn(one, user);
  await two.goto("/app/costs");
  await expect(two.locator("main")).toContainText(TAKEN, { timeout: 30_000 });
  await one.getByRole("button", { name: /account menu for/ }).click();
  await one.getByRole("menuitem", { name: "Sign out" }).click();
  await one.waitForURL(/\/login/);
  await two.waitForURL(/\/login/, { timeout: 20_000 });
  expect(await text(two)).not.toMatch(/Northstar/i);
  // And "Back" asks to sign in again.
  await one.goBack();
  await one.waitForURL(/\/login/);
  expect(await text(one)).not.toMatch(/Northstar/i);
});

test("the next person in the same tab never sees what the one before loaded", async ({ page }) => {
  test.setTimeout(120_000);
  const running = new Set<Request>();
  page.on("request", (r) => r.url().includes("/rest/v1/") && running.add(r));
  page.on("requestfinished", (r) => running.delete(r));
  page.on("requestfailed", (r) => running.delete(r));
  const user = await member("before", "viewer");
  const next = await createOrganizationMember(estate.organizationId, "access-next", "viewer", [
    clients[KEPT]!,
  ]);
  await signIn(page, user);
  await page.getByRole("link", { name: "Costs", exact: true }).first().click();
  await expect(page.locator("main")).toContainText(TAKEN, { timeout: 30_000 });
  // A request that is still running when the session ends loads a new document, which empties the
  // memory by itself. So they finish first, and signing out is shown to stay in this document.
  await expect.poll(() => running.size, { timeout: 30_000, intervals: [1_000] }).toBe(0);
  await page.evaluate(() => void ((window as never as { same: boolean }).same = true));
  await page.getByRole("button", { name: /account menu for/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.waitForURL(/\/login/);
  expect(await page.evaluate(() => (window as never as { same?: boolean }).same)).toBe(true);

  // Answers slow enough to show anything left in memory.
  await page.route("**/rest/v1/rpc/**", async (route) => {
    await new Promise((r) => setTimeout(r, 1_500));
    await route.continue().catch(() => undefined);
  });
  await page.getByLabel("Email").fill(next.email);
  await page.getByLabel("Password", { exact: true }).fill(next.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/mfa/);
  await enterAuthenticatorCode(page, next.totpSecret);
  await page.waitForURL(/\/app/);
  await page.getByRole("link", { name: "Costs", exact: true }).first().click();
  const seen: string[] = [];
  for (let i = 0; i < 20; i++) {
    seen.push(await text(page));
    await page.waitForTimeout(150);
  }
  await expect(page.locator("main")).toContainText(KEPT, { timeout: 30_000 });
  expect([...seen, await text(page)].join()).not.toMatch(/Northstar/i);
});

test("tabs restored with the browser show the access of today", async ({ baseURL }, info) => {
  test.setTimeout(120_000);
  const profile = info.outputPath("profile");
  const user = await member("restored", "viewer");
  const first = await chromium.launchPersistentContext(profile, { baseURL, channel: "chromium" });
  const page = await first.newPage();
  await signIn(page, user);
  await page.goto(`/app/clients/${clients[TAKEN]}`);
  await expect(page.locator("main")).toContainText(TAKEN, { timeout: 30_000 });
  await page.goto("/app/costs");
  await page.getByRole("combobox", { name: "Select client scope" }).first().click();
  await page.getByRole("option", { name: TAKEN }).click();
  await expect(page.getByRole("combobox", { name: "Select client scope" }).first()).toContainText(
    TAKEN,
  );
  await first.close();

  // The session, the chosen client and the browser's own files are still there; the access is not.
  await changeAccess(estate.organizationId, user.id, { withoutClient: clients[TAKEN]! });
  const again = await chromium.launchPersistentContext(profile, {
    baseURL,
    channel: "chromium",
    args: ["--restore-last-session"],
  });
  const isApp = (p: Page) => /\/app\/costs/.test(p.url());
  await expect.poll(() => again.pages().some(isApp), { timeout: 30_000 }).toBe(true);
  const restored = again.pages().find(isApp)!;
  await expect(restored.locator("main")).toContainText(KEPT, { timeout: 30_000 });
  expect(await text(restored)).not.toMatch(/Northstar/i);
  const stored = await restored.evaluate(() => JSON.stringify(window.localStorage));
  expect(stored).not.toContain(clients[TAKEN]!);
  await again.close();
});

test("without a connection the page is hidden after five minutes and returns as it was", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const user = await member("offline", "cloud_engineer");
  await signIn(page, user);
  await page.clock.install();
  await page.goto("/app/costs");
  await expect(page.locator("main")).toContainText(TAKEN, { timeout: 30_000 });
  await page.getByRole("button", { name: /^Search/ }).click();
  const search = page.locator("[role=dialog] [role=combobox]");
  await search.fill("half a word");

  await page.route("**/rest/v1/**", (route) => route.abort());
  await page.clock.runFor(4 * 60_000);
  await expect(page.locator("main h1").first()).toBeVisible();
  await expect(search).toBeVisible();
  await page.clock.runFor(70_000);
  const veil = page.getByRole("dialog", { name: "Your access could not be checked" });
  await expect(veil).toBeVisible();
  await expect(search).toBeHidden();
  await expect(page.locator("main h1").first()).toBeHidden();
  // Not on paper either.
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("main h1").first()).toBeHidden();
  await expect(search).toBeHidden();
  await page.emulateMedia({ media: null });
  // Escape does not uncover the page, and the keyboard does not reach it.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  await expect(veil).toBeVisible();
  expect(await page.evaluate(() => !!document.activeElement?.closest("main"))).toBe(false);

  await page.unroute("**/rest/v1/**");
  await veil.getByRole("button", { name: "Check again" }).click();
  await expect(veil).toBeHidden();
  await expect(page.locator("main")).toContainText(TAKEN);
});

/**
 * "Back" after another document, from the browser's back/forward cache, which holds the whole page
 * in memory. Chromium leaves pages out that the server marks `no-store`, as it does all of ours;
 * other browsers and versions decide for themselves. So this removes the mark, and opens the full
 * browser: Playwright turns the cache off, and its headless shell has none.
 */
test.describe("the browser's own copy of a page", () => {
  async function leaveAndReturn(
    baseURL: string,
    label: string,
    meanwhile: (userId: string, page: Page) => Promise<unknown>,
  ) {
    const browser = await chromium.launch({
      channel: "chromium",
      ignoreDefaultArgs: ["--disable-back-forward-cache"],
    });
    const user = await member(label, "viewer");
    const context = await browser.newContext({ baseURL });
    // A page answered by the test counts as one from the internet, which may not read localhost.
    await context.grantPermissions(["local-network-access"]);
    const page = await context.newPage();
    await signIn(page, user);
    const documents = (url: URL) =>
      url.origin === baseURL && !url.pathname.startsWith("/_next/static/");
    await context.route(documents, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch({ maxRedirects: 0 }).catch(() => null);
      if (!response) return route.abort();
      const { "cache-control": _, ...headers } = response.headers();
      await route.fulfill({ response, headers });
    });
    await page.goto("/app/costs");
    await expect(page.locator("main")).toContainText(TAKEN, { timeout: 30_000 });
    await page.getByRole("button", { name: /^Search/ }).click();
    await page.locator("[role=dialog] [role=combobox]").fill("half a word");
    await page.evaluate(() => {
      const seen: unknown[] = [];
      (window as never as { seen: unknown }).seen = seen;
      const look = (when: string) => {
        const parts = [...document.querySelectorAll("main, main h1, [role=dialog] input")];
        const hidden = parts.every((e) => getComputedStyle(e).visibility === "hidden");
        seen.push(`${when} ${parts.length > 2 && hidden ? "hidden" : "shown"}`);
      };
      window.addEventListener("pageshow", (e) => {
        look(`back from memory: ${e.persisted},`);
        requestAnimationFrame(() => look("first picture"));
      });
    });
    await page.goto("/terms", { waitUntil: "commit" });
    await expect(page.locator("h1").first()).toBeVisible();
    await meanwhile(user.id, page);
    // Playwright's own ways back wait for a load, which a page from memory does not have.
    await page.evaluate(() => void window.setTimeout(() => window.history.back(), 50));
    // An answer asked for in the moment of the change itself is lost.
    const path = () => page.evaluate(() => window.location.pathname).catch(() => "");
    await expect.poll(path).toBe("/app/costs");
    const seen = () =>
      page.evaluate(() => (window as never as { seen?: string[] }).seen ?? ["a new document"]);
    await expect.poll(async () => (await seen()).length).toBeGreaterThan(1);
    expect(await seen()).toEqual(["back from memory: true, hidden", "first picture hidden"]);
    return { browser, page };
  }

  test("stays hidden until the access is confirmed, and is then as it was", async ({ baseURL }) => {
    const { browser, page } = await leaveAndReturn(baseURL!, "history", async () => undefined);
    await expect(page.locator("[data-access-veil]")).toBeHidden();
    await expect(page.locator("[role=dialog] [role=combobox]")).toHaveValue("half a word");
    await browser.close();
  });

  test("shows nothing of a client that was taken away meanwhile", async ({ baseURL }) => {
    const { browser, page } = await leaveAndReturn(baseURL!, "history-less", (userId) =>
      changeAccess(estate.organizationId, userId, { withoutClient: clients[TAKEN]! }),
    );
    await expect.poll(() => text(page)).toContain(CHANGED);
    await expect(page.locator("main")).toContainText(KEPT, { timeout: 30_000 });
    expect(await text(page)).not.toMatch(/Northstar/i);
    await browser.close();
  });
});
