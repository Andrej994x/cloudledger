import { expect, type Page } from "@playwright/test";
import { totpCode } from "../../support/totp";

export interface SignInUser {
  email: string;
  password: string;
  /** Authenticator secret of users with two-step verification (see enrollAuthenticator). */
  totpSecret?: string | null;
}

/** Types the current authenticator code on /mfa (or in the step-up dialog) and submits it. */
export async function enterAuthenticatorCode(page: Page, secret: string, button = "Continue") {
  await page.getByLabel("Authentication code").fill(totpCode(secret));
  await page.getByRole("button", { name: button, exact: true }).click();
}

/**
 * Signs in through the real form; users with an authenticator then pass the /mfa step with a
 * code generated from their secret, as their authenticator app would show it.
 */
export async function signIn(page: Page, user: SignInUser) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  if (user.totpSecret) {
    await page.waitForURL(/\/mfa/);
    await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible();
    await enterAuthenticatorCode(page, user.totpSecret);
  }
  await page.waitForURL(/\/app/, { timeout: 30_000 });
}
