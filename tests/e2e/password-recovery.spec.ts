import { expect, test, type Page } from "@playwright/test";
import { emailedAuthLink } from "./support/mailpit";
import { endAllSessions, updatePasswordWithBrowserSession } from "./support/sessions";
import { enterAuthenticatorCode, signIn } from "./support/sign-in";
import { createUserWithOrganization } from "./support/users";

/**
 * Password recovery for an account with two-step verification, in a real browser against the
 * local stack and Mailpit (Phase 5 manual-testing regression: the reset form reported "Your
 * reset session has expired" and "Request a new link" ended on the dashboard). The recovery
 * link signs in at aal1 only; the authenticator code comes before the new password, never
 * instead of it.
 */

const NEW_PASSWORD = "E2E_only_Passw0rd_reset";

async function requestReset(page: Page, email: string) {
  await page.goto("/forgot-password");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  return emailedAuthLink(email, "Reset your CloudLedger password");
}

test("reset link → authenticator code → new password, with no way around the code", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const user = await createUserWithOrganization("recovery-mfa", "Recovery MFA Org");

  // The link is opened in the browser that requested it (PKCE).
  await page.goto(await requestReset(page, user.email));
  await page.waitForURL(/\/mfa\?next=%2Freset-password$/);
  await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible();
  await expect(page.getByText("then choose a new password")).toBeVisible();

  // Neither the reset form nor organization data is reachable before the code.
  for (const path of ["/reset-password", "/app", "/app/settings?tab=security"]) {
    await page.goto(path);
    await page.waitForURL(/\/mfa/);
    await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible();
  }

  // A direct call to Supabase Auth with the browser's own session is refused as well.
  expect(await updatePasswordWithBrowserSession(page.context(), baseURL!, NEW_PASSWORD)).toBe(
    "insufficient_aal",
  );
  await page.goto("/mfa?next=%2Freset-password");

  await enterAuthenticatorCode(page, user.totpSecret!);
  await page.waitForURL(/\/reset-password$/);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Confirm password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Update password" }).click();
  await expect(page.getByRole("heading", { name: "Password updated" })).toBeVisible();
  await expect(page.getByText("reset session has expired")).toHaveCount(0);
  await page.getByRole("link", { name: "Continue to CloudLedger" }).click();
  await page.waitForURL(/\/app/);
  await expect(page.locator("main h1").first()).toBeVisible({ timeout: 20_000 });

  // The new password works, and the authenticator is still asked for.
  await page.context().clearCookies();
  await signIn(page, { email: user.email, password: NEW_PASSWORD, totpSecret: user.totpSecret });
  await expect(page.locator("main h1").first()).toBeVisible({ timeout: 20_000 });
});

test("an ended reset session offers a new link that restarts recovery, not the dashboard", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const user = await createUserWithOrganization("recovery-ended", "Recovery Ended Org");
  await page.goto(await requestReset(page, user.email));
  await page.waitForURL(/\/mfa\?next=%2Freset-password$/);
  await enterAuthenticatorCode(page, user.totpSecret!);
  await page.waitForURL(/\/reset-password$/);

  // The session ends server-side while the form is open (expiry, "Sign out everywhere").
  await endAllSessions(user.id);
  await page.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Confirm password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Update password" }).click();
  await expect(page.getByText("Your reset session has expired.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Request a new link" }).click();
  await page.waitForURL(/\/forgot-password\?error=session$/);
  await expect(page.getByRole("button", { name: "Send reset link" })).toBeVisible();
  await expect(
    page.getByText("Your reset session has expired. Request a new link below."),
  ).toBeVisible();
});
