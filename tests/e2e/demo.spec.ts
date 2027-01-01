import { expect, test } from "@playwright/test";
import "./support/env";

/** Every page of the public demo, with text that proves the page rendered its data. */
const PAGES = [
  { path: "/demo", heading: "Dashboard" },
  { path: "/demo/actions", heading: "Action Center" },
  { path: "/demo/clients", heading: "Clients" },
  { path: "/demo/inventory", heading: "Inventory" },
  { path: "/demo/map", heading: "Infrastructure Map" },
  { path: "/demo/projects", heading: "Projects & Environments" },
  { path: "/demo/costs", heading: "Costs" },
  { path: "/demo/budgets", heading: "Budgets" },
  { path: "/demo/security", heading: "Microsoft security" },
  { path: "/demo/monitoring", heading: "Monitoring" },
  { path: "/demo/changes", heading: "Changes" },
  { path: "/demo/recommendations", heading: "Recommendations" },
  { path: "/demo/governance", heading: "Governance" },
  { path: "/demo/connections", heading: "Cloud connections" },
  { path: "/demo/reports", heading: "Reports" },
  { path: "/demo/notifications", heading: "Notifications" },
  { path: "/demo/audit", heading: "Audit log" },
  { path: "/demo/settings", heading: "Settings" },
];

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("cloudledger.demo.tour.v1", "done"));
});

test("the demo never calls Supabase or authenticated APIs", async ({ page }) => {
  test.setTimeout(180_000);
  const offending: string[] = [];
  const supabaseHost = process.env.NEXT_PUBLIC_SUPABASE_URL
    ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).host
    : "127.0.0.1:54321";
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.host === supabaseHost || url.host.endsWith(".supabase.co")) offending.push(req.url());
    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/app")) {
      offending.push(req.url());
    }
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  for (const p of PAGES) {
    await page.goto(p.path);
    await expect(
      page.getByRole("heading", { level: 1, name: p.heading, exact: true }),
      p.path,
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Something went wrong"), p.path).toHaveCount(0);
  }
  expect(offending).toEqual([]);
  expect(errors).toEqual([]);
});

/**
 * Seen three times in a development tab and not reproduced: a page that loads again and again. What a
 * built application does by itself is fixed here; a tab of `next dev` is described in
 * docs/LOCAL_DEVELOPMENT.md.
 */
test("a page that is left open does not load again by itself", async ({ page }) => {
  test.setTimeout(120_000);
  // Loads of the page itself and its data. The CAPTCHA at sign-in has a frame of its own.
  let loads = 0;
  page.on("request", (r) => {
    if (r.frame() !== page.mainFrame()) return;
    if (r.isNavigationRequest() || r.headers()["rsc"]) loads++;
  });
  for (const path of ["/login", "/demo", "/demo/actions", "/demo/connections", "/demo/identity"]) {
    await page.goto(path, { waitUntil: "load" });
    await page.evaluate(() => Object.assign(window, { stillThisPage: true }));
    // Links in view are prefetched first. "networkidle" never comes with the CAPTCHA.
    await page.waitForTimeout(4_000);
    loads = 0;
    await page.waitForTimeout(8_000);
    expect(await page.evaluate(() => "stillThisPage" in window), path).toBe(true);
    expect(loads, path).toBe(0);
  }
});

test("the client switcher scopes the workspace", async ({ page }) => {
  await page.goto("/demo/inventory");
  await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
  await page.getByRole("combobox", { name: "Select client scope" }).first().click();
  const option = page.getByRole("option").nth(1);
  const clientName = (await option.innerText()).trim().split("\n")[0]!;
  await option.click();
  await expect(page.getByText(clientName, { exact: true }).first()).toBeVisible();
  await expect(page.getByText("All clients", { exact: true })).toHaveCount(0);
});

test("demo changes stay in the browser and can be reset", async ({ page }) => {
  await page.goto("/demo/budgets");
  await expect(page.getByRole("heading", { level: 1, name: "Budgets" })).toBeVisible();
  await page.getByRole("button", { name: /New budget/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Browser-only Budget");
  await dialog.getByLabel("Scope", { exact: true }).click();
  await page.getByRole("option", { name: "Whole organization" }).click();
  await dialog.getByLabel("Amount", { exact: true }).fill("1234");
  await dialog.getByRole("button", { name: "Create budget", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Browser-only Budget").first()).toBeVisible();

  // Survives a reload: the change lives in this browser's storage.
  await page.reload();
  await expect(page.getByText("Browser-only Budget").first()).toBeVisible();

  await page.getByRole("button", { name: "Reset Demo" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Reset demo" }).click();
  await expect(page.getByText("Browser-only Budget")).toHaveCount(0);
});

test("account-level actions are refused in the public demo", async ({ page }) => {
  await page.goto("/demo/clients");
  await expect(page.getByRole("heading", { level: 1, name: "Clients" })).toBeVisible();
  await page.getByRole("button", { name: /New client/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Should not exist");
  await dialog.getByRole("button", { name: "Create client", exact: true }).click();
  await expect(page.getByText("Not available in the public demo").first()).toBeVisible();
});

test("CSV export is generated locally", async ({ page }) => {
  await page.goto("/demo/inventory");
  await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: /Export|CSV/ })
    .first()
    .click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.csv$/);
});

// The widths of the specification's visual review (R41, G-08).
for (const width of [1440, 1280, 768, 390]) {
  test(`no page overflows horizontally at ${width}px`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height: 900 });
    const overflowing: string[] = [];
    for (const p of PAGES) {
      await page.goto(p.path);
      await expect(
        page.getByRole("heading", { level: 1, name: p.heading, exact: true }),
      ).toBeVisible({ timeout: 20_000 });
      // Let charts and tables finish their first layout.
      await page.waitForTimeout(500);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      if (overflow > 0) overflowing.push(`${p.path} (+${overflow}px)`);
    }
    expect(overflowing).toEqual([]);
  });
}

test("the scope narrows to a subscription, project or environment and persists (G-01)", async ({
  page,
}) => {
  await page.goto("/demo/inventory");
  await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
  await page.getByRole("combobox", { name: "Select client scope" }).first().click();
  await page.getByRole("option").nth(1).click();
  await page.getByTestId("scope-refiner").first().click();
  await page.getByRole("combobox", { name: "Environment" }).first().click();
  await page.getByRole("option", { name: "Production", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("scope-label")).toContainText("Environment: Production");
  // Every listed resource is in the production environment. The column is found by its
  // header: selecting a client hides the Client column, so positions shift.
  const headers = (await page.locator("thead th").allInnerTexts()).map((h) => h.trim());
  const envColumn = headers.indexOf("Environment") + 1;
  expect(envColumn).toBeGreaterThan(0);
  const envCells = page.locator(`tbody tr td:nth-child(${envColumn})`);
  await expect(envCells.first()).toHaveText("Production");
  for (const text of await envCells.allInnerTexts()) expect(text.trim()).toBe("Production");

  // The scope follows the user across pages and reloads.
  await page.goto("/demo/security");
  await expect(page.getByTestId("scope-label")).toContainText("Environment: Production");
  await expect(page.getByTestId("scope-notice")).toBeVisible();
  await expect(page.getByText("Not available in this scope")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("scope-label")).toContainText("Environment: Production");

  // Reports start from the same scope and label it.
  await page.goto("/demo/reports");
  await page.getByRole("button", { name: "Open report" }).click();
  await expect(page).toHaveURL(/environment=/);
  await expect(page.getByTestId("report-scope")).toContainText("Environment: Production");
});

test("a subscription scope never narrows the data of a directory", async ({ page }) => {
  await page.goto("/demo/connections");
  // Northstar has Azure and two directories.
  await page
    .getByRole("region", { name: "Northstar Technologies", exact: true })
    .getByRole("button", { name: /^Resources of/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/demo\/inventory/);
  await page.getByTestId("scope-refiner").first().click();
  await page.getByRole("combobox", { name: "Subscription", exact: true }).click();
  await page.getByRole("option").nth(1).click();
  await expect(page.getByTestId("scope-tenant")).toContainText(/^Tenant .*is not narrowed/);
  await page.keyboard.press("Escape");
  await page.goto("/demo/actions");
  await expect(page.getByTestId("scope-notice")).toContainText(
    "Items of Microsoft Entra directories stay",
  );
});

test("a report link with a scope outside its client is refused (F-404)", async ({ page }) => {
  await page.goto(
    "/demo/reports/view?type=security_posture&from=2026-11-01&to=2026-11-30" +
      "&client=8d75670f-5faa-4539-915d-07435af3d15b&subscription=00000000-0000-4000-8000-000000000099",
  );
  await expect(page.getByText("This report link is not valid")).toBeVisible({ timeout: 20_000 });
});

test("the map collapses groups and opens full screen (F-18)", async ({ page }) => {
  await page.goto("/demo/map");
  await expect(page.getByRole("heading", { level: 1, name: "Infrastructure Map" })).toBeVisible();
  await page.getByRole("button", { name: "Collapse all" }).click();
  const group = page
    .getByRole("button", { name: /\d+ resources\s*Collapsed · select to expand$/ })
    .first();
  await expect(group).toBeVisible();
  await group.click();
  await page.getByRole("button", { name: "Full screen" }).click();
  await expect(page.getByRole("dialog", { name: "Infrastructure map, full screen" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Infrastructure map, full screen" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("combobox", { name: "Resource group" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Project" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Environment" })).toBeVisible();
});

test("inventory columns can be chosen and views saved, applied and deleted (F-17)", async ({
  page,
}) => {
  await page.goto("/demo/inventory");
  await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /Region/ })).toBeVisible();

  // Hide the Region column.
  await page.getByRole("button", { name: /^Columns/ }).click();
  await page.getByRole("menuitemcheckbox", { name: "Region" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("columnheader", { name: /Region/ })).toHaveCount(0);

  // Filter and save the view.
  await page.getByRole("searchbox", { name: "Search resources" }).fill("prod");
  await page.getByTestId("saved-views").click();
  await page.getByRole("menuitem", { name: "Save current view as…" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill("Production web");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("saved-views")).toContainText("Production web");

  // Reset filters and columns (hidden columns persist across reloads), then apply the view.
  await page.reload();
  await page.getByRole("searchbox", { name: "Search resources" }).fill("");
  await page.getByRole("button", { name: /^Columns/ }).click();
  await page.getByRole("menuitem", { name: "Show all columns" }).click();
  await expect(page.getByRole("columnheader", { name: /Region/ })).toBeVisible();
  await page.getByTestId("saved-views").click();
  await page.getByRole("menuitem", { name: "Production web" }).click();
  await expect(page.getByRole("searchbox", { name: "Search resources" })).toHaveValue("prod");
  await expect(page.getByRole("columnheader", { name: /Region/ })).toHaveCount(0);

  // Delete it.
  await page.getByTestId("saved-views").click();
  await page.getByRole("menuitem", { name: /^Delete/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await page.getByTestId("saved-views").click();
  await expect(page.getByRole("menuitem", { name: "No saved views yet" })).toBeVisible();
});

// O-2: Microsoft's condition and the team's own status are two facts, both visible.
test("an alert resolved in Azure stays open for the team (O-2)", async ({ page }) => {
  await page.goto("/demo/actions");
  const item = page.locator("li, article, [data-slot=card]").filter({
    has: page.getByText("Resolved in Azure"),
  });
  await expect(item.first()).toContainText("Open for team review");
  await page.goto("/demo/monitoring?tab=alerts");
  const row = page
    .getByRole("row")
    .filter({ hasText: "Resolved in Azure" })
    .filter({ hasText: "Open for team review" });
  await expect(row).toHaveCount(1);
  await row.getByRole("button").first().click();
  await expect(page.getByTestId("alert-two-states")).toContainText("changes nothing in Azure");
});

test("a change row is short and its details hold the full record (C7.3)", async ({ page }) => {
  await page.goto("/demo/changes?tab=azure");
  const row = page.getByRole("row").filter({ hasText: "tags.costCenter" }).first();
  await expect(row).toContainText("CC-200");
  await expect(row).not.toContainText("demo-corr-");
  await row.getByRole("button", { name: /View details/ }).click();
  const details = page.getByRole("dialog");
  await expect(details).toContainText("Recorded by Azure Resource Graph");
  await expect(details).toContainText("CC-200");
  // The IDs wait under the technical details.
  await expect(details.getByText(/demo-corr-/)).toBeHidden();
  await details.getByText("Technical details").click();
  await expect(details.getByText(/demo-corr-/).first()).toBeVisible();
});
