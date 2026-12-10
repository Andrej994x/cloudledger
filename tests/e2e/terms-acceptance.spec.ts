import { expect, test } from "@playwright/test";
import { createConfirmedUser } from "./support/users";

/**
 * R2 (OD-03): a signed-in user without an acceptance of the current Terms (a new Google
 * account, or an existing account after the Terms changed) is asked on /accept-terms before
 * any product page, and nothing is accepted on their behalf.
 */

test("a user without the current Terms is asked before any product page", async ({ page }) => {
  test.setTimeout(90_000);
  const user = await createConfirmedUser("terms-pending", { terms: false });
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/accept-terms\?next=/);
  await expect(page.getByRole("heading", { name: "Review the Terms" })).toBeVisible();

  // No way around it: product pages come back here.
  for (const path of ["/app", "/onboarding", "/app/settings?tab=security"]) {
    await page.goto(path);
    await page.waitForURL(/\/accept-terms\?next=/);
  }

  // The box starts unchecked; continuing without it records nothing.
  const box = page.getByRole("checkbox", { name: /I agree to the Terms of Service/ });
  await expect(box).not.toBeChecked();
  await page.getByRole("button", { name: "Accept and continue" }).click();
  await expect(page.getByText("Tick the box to accept")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Review the Terms" })).toBeVisible();

  await page.getByRole("checkbox", { name: /I agree to the Terms of Service/ }).check();
  await page.getByRole("button", { name: "Accept and continue" }).click();
  await page.waitForURL(/\/onboarding/);
  await expect(page.getByRole("heading", { name: "Welcome to CloudLedger" })).toBeVisible();

  // Recorded server-side: the screen is not shown again.
  await page.goto("/accept-terms?next=%2Fonboarding");
  await page.waitForURL(/\/onboarding/);
});
