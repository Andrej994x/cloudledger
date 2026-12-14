import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import "./support/env";

/**
 * V1 exports carry Microsoft's context (CBD-28, CX-V1-02, CX-V1-03), checked on the real CSV
 * files and rendered reports of the public demo:
 * - each Advisor savings estimate is exported with its currency, "Period not specified by
 *   Microsoft" and Microsoft's limitations, and the report shows the Advisor id beside it;
 * - Resource Health is exported with Microsoft's labels, and a resource Azure returned no status
 *   for is "No Resource Health data returned", never Microsoft's "Unknown" or an internal key.
 */

test.beforeEach(async ({ page }) => {
  // The guided tour is not part of these checks.
  await page.addInitScript(() => window.localStorage.setItem("cloudledger.demo.tour.v1", "done"));
});

const PERIOD = "from=2026-11-01&to=2026-11-30";
const LIMITATIONS = /must not be added together/;
const HEALTH_VALUES = new Set([
  "Available",
  "Degraded",
  "Unavailable",
  "Unknown",
  "No Resource Health data returned",
]);

/** RFC 4180 CSV (quoted fields, doubled quotes, CRLF or LF), without a BOM. */
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) rows.push([...row, field]);
  const [header, ...body] = rows.filter((r) => r.some((f) => f !== ""));
  return body.map((r) => Object.fromEntries(header!.map((h, i) => [h, r[i] ?? ""])));
}

async function download(page: Page, button: RegExp) {
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: button }).first().click();
  const file = await pending;
  return parseCsv(readFileSync((await file.path())!, "utf8"));
}

async function openReport(page: Page, type: string, heading: string) {
  await page.goto(`/demo/reports/view?type=${type}&${PERIOD}`);
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible({
    timeout: 20_000,
  });
}

function expectSavingsContext(rows: Record<string, string>[]) {
  const withSavings = rows.filter(
    (r) => r["savingsAmount (Azure Advisor)"] || r["annualSavingsAmount (Azure Advisor)"],
  );
  expect(withSavings.length).toBeGreaterThan(0);
  for (const r of withSavings) {
    expect(r["Savings currency"]).toMatch(/^[A-Z]{3}$/);
    expect(r["Savings period"]).toBe("Period not specified by Microsoft");
    expect(r["Savings limitations"]).toMatch(LIMITATIONS);
    expect(r["Azure Advisor id"]).toMatch(/\/providers\/microsoft\.advisor\/recommendations\//i);
  }
  // No total of any kind (CBD-28a).
  for (const h of Object.keys(rows[0]!)) expect(h).not.toMatch(/total/i);
}

test("the recommendation CSV carries each estimate's currency, period and limitations (CX-V1-03)", async ({
  page,
}) => {
  await page.goto("/demo/recommendations");
  await expect(page.getByRole("heading", { level: 1, name: "Recommendations" })).toBeVisible({
    timeout: 20_000,
  });
  expectSavingsContext(await download(page, /Export CSV/));
});

test("the optimization report shows each estimate's Advisor id and limitations, and exports them (CX-V1-03)", async ({
  page,
}) => {
  await openReport(page, "optimization", "Optimization");
  await expect(page.getByText(/Azure Advisor id: \/subscriptions\//).first()).toBeVisible();
  await expect(page.getByText(LIMITATIONS).first()).toBeVisible();
  expectSavingsContext(await download(page, /Download CSV/));
});

test("the executive summary shows the Advisor id and limitations beside its estimates (CX-V1-03)", async ({
  page,
}) => {
  await openReport(page, "executive", "Executive summary");
  await expect(page.getByText(/Azure Advisor id: \/subscriptions\//).first()).toBeVisible();
  await expect(page.getByText(LIMITATIONS).first()).toBeVisible();
});

for (const [type, heading] of [
  ["client_infrastructure", "Client infrastructure"],
  ["operational_health", "Operational health"],
] as const)
  test(`the ${heading} CSV exports Microsoft's health labels, and no data as no data (CX-V1-02)`, async ({
    page,
  }) => {
    await openReport(page, type, heading);
    const rows = await download(page, /Download CSV/);
    const values = rows.map((r) => r["Health (Azure Resource Health)"]!);
    expect(values.length).toBeGreaterThan(0);
    for (const v of values) expect(HEALTH_VALUES.has(v)).toBe(true);
    // The demo has resource types Azure returns no Resource Health status for, and others it does.
    expect(values).toContain("No Resource Health data returned");
    expect(values.some((v) => v !== "No Resource Health data returned")).toBe(true);
  });
