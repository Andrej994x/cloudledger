import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { settle } from "./open-screen";
import { probe, type Probe } from "./probe";
import { FULL } from "./viewports";
import { storageFor } from "./workspaces";

/**
 * The states in which a page has no data to show (C7.1): loading, failed and refused reads.
 * Empty organizations (`sparse`), restricted members (`viewer`), partial, stale and
 * unavailable provider data (`demo`, `dense`) are part of the matrix.
 */

const OUT = process.env.RESPONSIVE_OUT ?? path.join("test-results", "responsive");
const RECORD_ONLY = process.env.RESPONSIVE_RECORD === "1";
const SHOTS = new Set((process.env.RESPONSIVE_SHOTS ?? "").split(",").filter(Boolean));

const PAGES = [
  "",
  "/actions",
  "/clients",
  "/inventory",
  "/map",
  "/projects",
  "/costs",
  "/budgets",
  "/security",
  "/monitoring",
  "/changes",
  "/recommendations",
  "/governance",
  "/connections",
  "/reports",
  "/notifications",
  "/audit",
  "/settings?tab=members",
];

const SIZES = [
  { id: "320x568", width: 320, height: 568 },
  { id: "667x375", width: 667, height: 375 },
  { id: "820x1180", width: 820, height: 1180 },
  { id: "1280x720", width: 1280, height: 720 },
].filter((s) => FULL || s.id === "320x568" || s.id === "1280x720");

/** What a database or provider might put into an error. */
const RAW = "AADSTS7000215 raw-provider-detail relation private.secret";

const refuse = (status: number, code: string) => (route: Route) =>
  route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify({ code, message: RAW, details: RAW, hint: null }),
  });

const STATES: Record<string, (route: Route) => Promise<void> | void> = {
  failed: refuse(500, "XX000"),
  refused: refuse(403, "42501"),
  // Never answered: the page stays in its loading state.
  loading: () => new Promise<void>(() => undefined),
};

/**
 * Known defect outside the layout work of C7.1 (UI/UX backlog, C71-B1): a failed read shows the
 * message of the database. This test starts to fail, and must then be turned around, as soon as
 * the pages explain the failure in their own words.
 */
test("a failed read is explained without the message of the database", async ({
  browser,
  baseURL,
}) => {
  test.fail();
  const context = await browser.newContext({
    baseURL,
    storageState: await storageFor(browser, baseURL!, "dense"),
  });
  try {
    const page = await context.newPage();
    await page.route("**/rest/v1/**", STATES.failed!);
    await page.goto("/app/clients");
    await expect(page.getByText("Could not load this data")).toBeVisible({ timeout: 30_000 });
    expect(await page.locator("body").innerText()).not.toContain("raw-provider-detail");
  } finally {
    await context.close();
  }
});

/** Known defect C71-B6: a table keeps "—" for a name that arrives after its rows. */
test("a connection name that loads late still reaches the sync history", async ({
  browser,
  baseURL,
}) => {
  test.fail();
  const context = await browser.newContext({
    baseURL,
    storageState: await storageFor(browser, baseURL!, "dense"),
  });
  try {
    const page = await context.newPage();
    await page.route("**/rest/v1/cloud_connections**", async (route) => {
      await new Promise((r) => setTimeout(r, 3_000));
      await route.continue();
    });
    await page.goto("/app/connections");
    const card = page.getByRole("button", { name: "Meridian Commerce tenant" });
    await expect(card).toBeVisible({ timeout: 30_000 });
    const rows = page.locator("tbody tr");
    await expect(rows).toHaveCount(15);
    await expect(rows.filter({ hasText: "Meridian Commerce tenant" })).not.toHaveCount(0);
  } finally {
    await context.close();
  }
});

async function measure(page: Page, state: string, engine: string, at: string) {
  const rows: (Probe & { viewport: string })[] = [];
  const id = `${state}-${at.replace(/^\//, "").replace(/\W+/g, "-") || "dashboard"}`;
  for (const size of SIZES) {
    await page.setViewportSize({ width: size.width, height: size.height });
    // Loading placeholders stay on purpose, so `settle` must not wait for them.
    if (state === "loading") await page.waitForTimeout(150);
    else await settle(page);
    let result = await probe(page, false);
    // A slow browser may not have redrawn the page yet; a real problem is still there later.
    if (state === "loading" && result.problems.length) {
      await page.waitForTimeout(1_000);
      result = await probe(page, false);
    }
    rows.push({ viewport: size.id, ...result });
    if (SHOTS.has(size.id)) {
      const dir = path.join(OUT, "states", engine, size.id);
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: path.join(dir, `${id}.jpg`), type: "jpeg", quality: 60 });
    }
  }
  const dir = path.join(OUT, "state-results", engine);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, `${id}.json`),
    JSON.stringify({ screen: id, route: `/app${at}`, access: "dense", touch: false, rows }),
  );
  return rows.flatMap((r) => r.problems.map((p) => `${r.viewport} ${p.kind}: ${p.detail}`));
}

// The default configuration runs the tests of one file in order; these do not depend on each other.
test.describe.configure({ mode: "parallel" });

for (const [state, answer] of Object.entries(STATES).filter(([x]) => FULL || x === "failed"))
  for (const at of PAGES)
    test(`${at || "/dashboard"} fits while its data is ${state}`, async ({
      browser,
      baseURL,
    }, info) => {
      test.setTimeout(120_000);
      const context = await browser.newContext({
        baseURL,
        storageState: await storageFor(browser, baseURL!, "dense"),
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        await page.route("**/rest/v1/**", answer);
        await page.goto(`/app${at}`);
        await expect(page.locator("main h1").first()).toBeVisible({ timeout: 30_000 });
        // The queries retry before they report a failure.
        if (state !== "loading") await page.waitForTimeout(FULL ? 5_000 : 2_000);
        const found = await measure(page, state, info.project.name, at);
        if (!RECORD_ONLY) expect(found).toEqual([]);
      } finally {
        await context.close();
      }
    });

test("a page that cannot be loaded shows a usable error page on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => localStorage.setItem("cloudledger.demo.tour.v1", "done"));
  await page.goto("/demo");
  await expect(page.locator("main h1").first()).toBeVisible();
  await page.goto("/demo/inventory/no-such-resource");
  await expect(page.getByText(/not found|does not exist|no longer/i).first()).toBeVisible();
  const { problems } = await probe(page, false);
  expect(problems).toEqual([]);
});
