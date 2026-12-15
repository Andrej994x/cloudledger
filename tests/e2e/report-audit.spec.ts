import { expect, test, type Page } from "@playwright/test";
import { auditEvents, createUserWithOrganization } from "./support/users";
import { signIn } from "./support/sign-in";

/**
 * F-403 and OD-30-5 (CBD-31): only explicit requests are recorded (report history row +
 * `report.generated` audit event): "Open report" on the Reports page, "Download CSV" and
 * "Print or save as PDF", each recorded before it is carried out. Viewing a report link —
 * directly, again after a refresh, or from the history — is a read-only preview and records
 * nothing. When recording a request fails (rejected or network failure) the request is not
 * carried out and the user can retry.
 */

const VIEW = "/app/reports/view?type=monthly_cost&from=2026-11-01&to=2026-11-30";

/** Makes window.print observable instead of opening the dialog. */
async function stubPrint(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => {
      (window as unknown as { printed: number }).printed++;
    };
  });
}
const printed = (page: Page) =>
  page.evaluate(() => (window as unknown as { printed: number }).printed);

const formats = async (orgId: string) =>
  (await auditEvents(orgId, "report.generated")).map(
    (e) => (e.metadata as { format: string }).format,
  );

/** Fails report inserts (POST /rest/v1/reports) while `active` is true. */
async function failReportInserts(page: Page, mode: "reject" | "network") {
  const state = { active: true };
  await page.route("**/rest/v1/reports*", async (route) => {
    if (!state.active || route.request().method() !== "POST") return route.continue();
    if (mode === "network") return route.abort("failed");
    return route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ code: "42501", message: "permission denied" }),
    });
  });
  return state;
}

test.describe("F-403 / OD-30-5: report requests are recorded; previews are not", () => {
  test("one record per explicit request; viewing, refreshing and history links record nothing", async ({
    page,
  }) => {
    const user = await createUserWithOrganization("report-ok");
    await stubPrint(page);
    await signIn(page, user);

    // A direct link and a refresh are previews: nothing is recorded.
    await page.goto(VIEW);
    await expect(page.getByRole("heading", { name: "Cost report", level: 1 })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Cost report", level: 1 })).toBeVisible();
    await page.waitForTimeout(500);
    expect(await formats(user.organizationId)).toEqual([]);

    // "Open report" is an explicit request: exactly one record, also after a double click.
    await page.goto("/app/reports");
    await page.getByRole("button", { name: /Cost report/ }).click();
    await page.getByRole("button", { name: "Open report" }).dblclick();
    await expect(page.getByRole("heading", { name: "Cost report", level: 1 })).toBeVisible();
    await expect.poll(() => formats(user.organizationId)).toEqual(["html"]);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Cost report", level: 1 })).toBeVisible();

    // Following the history entry opens the preview without a new record.
    await page.goto("/app/reports");
    await expect(page.getByText("Report opened", { exact: true })).toBeVisible();
    await page.getByRole("cell", { name: "Report opened" }).click();
    await expect(page.getByRole("heading", { name: "Cost report", level: 1 })).toBeVisible();
    await page.waitForTimeout(500);
    expect(await formats(user.organizationId)).toEqual(["html"]);

    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download CSV" }).click();
    await download;
    await page.getByRole("button", { name: "Print or save as PDF" }).click();
    await expect.poll(() => printed(page)).toBe(1);
    await expect
      .poll(async () => (await formats(user.organizationId)).sort())
      .toEqual(["csv", "html", "pdf"]);

    // The audit log describes requests, not completed downloads or prints.
    await page.goto("/app/audit");
    await expect(page.getByText(/CSV download requested/)).toBeVisible();
    await expect(page.getByText(/Print or PDF requested/)).toBeVisible();
    await expect(page.getByText(/Report opened/)).toBeVisible();
  });

  test("a rejected record keeps the report closed until a retry succeeds", async ({ page }) => {
    const user = await createUserWithOrganization("report-denied");
    await signIn(page, user);
    const failing = await failReportInserts(page, "reject");

    await page.goto("/app/reports");
    await page.getByRole("button", { name: /Cost report/ }).click();
    await page.getByRole("button", { name: "Open report" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Recording this one failed" }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/app\/reports$/);
    expect(await formats(user.organizationId)).toEqual([]);

    failing.active = false;
    await page.getByRole("button", { name: "Open report" }).click();
    await expect(page.getByRole("heading", { name: "Cost report", level: 1 })).toBeVisible();
    await expect.poll(() => formats(user.organizationId)).toEqual(["html"]);
  });

  test("a network failure blocks CSV download and printing", async ({ page }) => {
    const user = await createUserWithOrganization("report-network");
    await stubPrint(page);
    await signIn(page, user);
    await page.goto(VIEW);
    await expect(page.getByRole("heading", { name: "Cost report", level: 1 })).toBeVisible();

    await failReportInserts(page, "network");
    let downloaded = false;
    page.on("download", () => (downloaded = true));
    await page.getByRole("button", { name: "Download CSV" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Recording this one failed" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Print or save as PDF" }).click();
    await expect(page.getByRole("button", { name: "Print or save as PDF" })).toBeEnabled();
    await page.waitForTimeout(500);
    expect(downloaded).toBe(false);
    expect(await printed(page)).toBe(0);
    expect(await formats(user.organizationId)).toEqual([]);
  });
});
