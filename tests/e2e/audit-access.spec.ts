import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import {
  createOrganizationClient,
  createOrganizationMember,
  createUserWithOrganization,
} from "./support/users";
import { signIn } from "./support/sign-in";

/**
 * C-03: an administrator limited to one client sees and exports only that client's entries of the
 * audit log, and is told so. The database decides it (tests/integration/audit-access.test.ts);
 * this is the page and the file a person gets.
 */
async function csv(page: Page) {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: /CSV/ }).click();
  return readFileSync(await (await download).path(), "utf8");
}

test("the audit log of an administrator limited to one client", async ({ browser }) => {
  test.setTimeout(120_000);
  const owner = await createUserWithOrganization("audit-owner");
  const mine = await createOrganizationClient(owner.organizationId, "Audit Client Mine");
  await createOrganizationClient(owner.organizationId, "Audit Client Hidden");
  const limited = await createOrganizationMember(owner.organizationId, "audit-limited", "admin", [
    mine,
  ]);

  for (const [user, all] of [
    [owner, true],
    [limited, false],
  ] as const) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await signIn(page, user);
    await page.goto("/app/audit");
    const table = page.locator("main table");
    await expect(table.getByText("Audit Client Mine").first()).toBeVisible({ timeout: 20_000 });
    const hidden = table.getByText("Audit Client Hidden");
    const file = await csv(page);
    expect(file).toContain("Audit Client Mine");
    if (all) {
      await expect(hidden.first()).toBeVisible();
      await expect(page.getByTestId("audit-limited")).toHaveCount(0);
      expect(file).toContain("Audit Client Hidden");
    } else {
      await expect(hidden).toHaveCount(0);
      await expect(page.getByTestId("audit-limited")).toContainText("limited to some clients");
      expect(file).not.toContain("Audit Client Hidden");
      // The database's own refusal, not the page's filter.
      expect(file).not.toMatch(/Organization/);
    }
    await context.close();
  }
});
