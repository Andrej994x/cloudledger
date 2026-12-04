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
  { path: "/demo/security", heading: "Security posture" },
  { path: "/demo/monitoring", heading: "Monitoring" },
  { path: "/demo/changes", heading: "Change history" },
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
  await dialog.getByLabel("Amount", { exact: true }).fill("1234");
  await dialog.getByRole("button", { name: /Create|Save/ }).click();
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
  await dialog.getByRole("button", { name: /Create|Save/ }).click();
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

for (const width of [768, 390]) {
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
