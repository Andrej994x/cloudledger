import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { createEstate, largeShape } from "./support/estates";
import { signIn } from "./support/sign-in";

/**
 * Lists with hundreds and thousands of records against the real database (synthetic data):
 * every record is on one page only, another page starts at its first record, a filter or another
 * client starts the list again, and a file holds the whole list and not the page.
 */

const main = (page: Page) => page.locator("main");
const footer = (page: Page) => main(page).getByTestId("pagination");
const rows = (page: Page) => main(page).locator("tbody tr");
const heading = (page: Page) => main(page).locator("h1").first();

async function open(page: Page, path: string, total: RegExp) {
  await page.goto(path);
  await expect(heading(page)).toBeVisible({ timeout: 30_000 });
  await expect(footer(page).first().getByRole("status")).toHaveText(total, { timeout: 30_000 });
}

/** The page is on the screen from its first record, below the top bar, not from its end. */
async function expectStart(page: Page) {
  const first = rows(page).first();
  await expect(first).toBeInViewport({ ratio: 1 });
  const bar = (await page.locator("[data-sticky-header]").first().boundingBox())!;
  // A row that is drawn again in the moment of measuring has no position; then it is measured again.
  await expect
    .poll(async () => (await first.boundingBox())?.y ?? -1)
    .toBeGreaterThanOrEqual(bar.y + bar.height);
}

async function chooseRows(page: Page, count: string) {
  await footer(page).getByRole("combobox", { name: "Rows per page" }).click();
  await page.getByRole("option", { name: count, exact: true }).click();
}

async function csvLines(page: Page) {
  const pending = page.waitForEvent("download", { timeout: 60_000 });
  await main(page)
    .getByRole("button", { name: /^Export/ })
    .first()
    .click();
  const text = readFileSync((await (await pending).path())!, "utf8");
  // Records of these files have no line breaks inside a field.
  return text.trim().split(/\r?\n/).slice(1);
}

let owner: Awaited<ReturnType<typeof createEstate>>;
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  test.setTimeout(120_000);
  owner = await createEstate("long-lists", "Synthetic Long Lists", largeShape);
});
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("cloudledger.demo.tour.v1", "done"));
  await signIn(page, owner);
});

test("636 enterprise applications: pages, search and filter", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/app/identity");
  await expect(heading(page)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("tab", { name: "Applications" }).click();
  await expect(page.getByRole("heading", { name: "Choose a directory" })).toBeVisible();
  await main(page)
    .getByRole("button", { name: /^Northstar Entra ID/ })
    .click();
  await page.getByText("Enterprise applications", { exact: true }).click();
  const status = footer(page).getByRole("status");
  await expect(status).toHaveText(/^1–25 of \d+$/);
  const total = Number((await status.textContent())!.split(" of ")[1]);
  expect(total).toBeGreaterThan(600);

  await footer(page).getByRole("button", { name: "Next page" }).click();
  await expect(status).toHaveText(`26–50 of ${total}`);
  await expectStart(page);
  await footer(page).getByRole("button", { name: "Last page" }).click();
  await expect(status).toHaveText(new RegExp(`–${total} of ${total}$`));
  await expect(footer(page).getByRole("button", { name: "Next page" })).toBeDisabled();
  await expectStart(page);

  // A search answers for the whole list, from its first page.
  await main(page).getByRole("searchbox").fill("Sample Enterprise App 00");
  await expect(status).toHaveText(/^1–25 of \d{2}$/);
  await main(page).getByRole("searchbox").fill("no application has this name");
  await expect(main(page).getByText(/match this search and filter/)).toBeVisible();
  await expect(footer(page)).toHaveCount(0);
});

test("over 1,000 audit events: every event once, and all of them in the file", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page, "/app/audit", /^1–25 of 1,\d{3}$/);
  const status = footer(page).getByRole("status");
  const total = Number((await status.textContent())!.split(" of ")[1]!.replace(",", ""));
  expect(total).toBeGreaterThanOrEqual(1_130);
  await chooseRows(page, "50");
  await expect(status).toHaveText(/^1–50 of/);
  await expect(rows(page)).toHaveCount(50);
  await footer(page).getByRole("button", { name: "Next page" }).click();
  await expect(status).toHaveText(/^51–100 of/);
  await expectStart(page);
  expect(await csvLines(page)).toHaveLength(total);
});

test("over 1,000 resources: sorting and pages come from the database", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, "/app/inventory", /^1–25 of 1,\d{3}$/);
  const status = footer(page).getByRole("status");
  await footer(page).getByRole("button", { name: "Next page" }).click();
  await expect(status).toHaveText(/^26–50 of/);
  await main(page).getByRole("columnheader").first().getByRole("button").first().click();
  await expect(status).toHaveText(/^1–25 of/);
  await main(page).getByRole("searchbox").fill("-1200");
  await expect(footer(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(1);
});

test("notifications and changes: long lists in pages of ten and twenty-five", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, "/app/notifications", /^1–10 of 2\d{2}$/);
  await footer(page).getByRole("button", { name: "Next page" }).click();
  await expect(footer(page).getByRole("status")).toHaveText(/^11–20 of/);
  await open(page, "/app/changes", /^1–(10|25) of 1,\d{3}$/);
  await footer(page).getByRole("button", { name: "Last page" }).click();
  await expect(footer(page).getByRole("status")).toHaveText(/–(1,\d{3}) of \1$/);
  await expectStart(page);
});
