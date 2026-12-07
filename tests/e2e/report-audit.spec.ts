import { expect, test, type Page } from "@playwright/test";
import { auditEvents, createUserWithOrganization } from "./support/users";

/**
 * F-403 regression: a report is shown, downloaded or printed only after its generation was
 * recorded (report history row + `report.generated` audit event). When recording fails —
 * rejected or network failure — nothing is shown or exported and the user can retry.
 */

const VIEW = "/app/reports/view?type=monthly_cost&from=2026-11-01&to=2026-11-30";

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/app/);
}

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

test.describe("F-403: reports are recorded before they are shown or exported", () => {
  test("success: exactly one event per view, CSV download and print", async ({ page }) => {
    const user = await createUserWithOrganization("report-ok");
    await stubPrint(page);
    await signIn(page, user.email, user.password);

    await page.goto("/app/reports");
    await page.getByRole("button", { name: /Cost report/ }).click();
    await page.getByRole("button", { name: "Open report" }).click();
    await expect(page.getByRole("heading", { name: "Cost report", level: 1 })).toBeVisible();
    await expect.poll(() => formats(user.organizationId)).toEqual(["html"]);

    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download CSV" }).click();
    await download;
    await page.getByRole("button", { name: "Print or save as PDF" }).click();
    await expect.poll(() => printed(page)).toBe(1);
    await expect
      .poll(async () => (await formats(user.organizationId)).sort())
      .toEqual(["csv", "html", "pdf"]);
  });

  test("a rejected record blocks a direct report link until a retry succeeds", async ({ page }) => {
    const user = await createUserWithOrganization("report-denied");
    await signIn(page, user.email, user.password);
    const failing = await failReportInserts(page, "reject");

    await page.goto(VIEW);
    await expect(page.getByText("The report could not be opened")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Cost report", level: 1 })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Download CSV" })).toHaveCount(0);
    expect(await formats(user.organizationId)).toEqual([]);

    failing.active = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("heading", { name: "Cost report", level: 1 })).toBeVisible();
    await expect.poll(() => formats(user.organizationId)).toEqual(["html"]);
  });

  test("a network failure blocks CSV download and printing", async ({ page }) => {
    const user = await createUserWithOrganization("report-network");
    await stubPrint(page);
    await signIn(page, user.email, user.password);
    await page.goto(VIEW);
    await expect(page.getByRole("heading", { name: "Cost report", level: 1 })).toBeVisible();
    await expect.poll(() => formats(user.organizationId)).toEqual(["html"]);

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
    expect(await formats(user.organizationId)).toEqual(["html"]);
  });
});
