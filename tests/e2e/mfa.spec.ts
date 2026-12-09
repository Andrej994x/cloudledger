import { expect, test } from "@playwright/test";
import { totpCode } from "../support/totp";
import { ageAuthenticatorVerification } from "./support/sessions";
import { enterAuthenticatorCode, signIn } from "./support/sign-in";
import {
  createConfirmedUser,
  createOrganizationMember,
  createUserWithOrganization,
} from "./support/users";

/**
 * Two-step verification (TOTP) in a real browser against local Supabase: first-time setup with
 * QR code and setup key, the second sign-in step, no way around it to the app, step-up before a
 * sensitive change, authenticators and sessions in Settings → Security.
 */

test("set up an authenticator, sign out, sign in again: the same authenticator's code works", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const user = await createUserWithOrganization("mfa-setup", "MFA Setup Org", { mfa: false });
  await page.goto("/login?next=%2Fapp%2Fconnections");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  await page.waitForURL(/\/mfa/);
  await expect(page.getByRole("heading", { name: "Set up two-step verification" })).toBeVisible();
  // Organization data stays out of reach until the second step is done.
  await page.goto("/app/connections");
  await page.waitForURL(/\/mfa/);

  await page.getByRole("button", { name: "Set up authenticator app" }).click();
  await expect(page.getByTestId("mfa-qr")).toBeVisible();
  await expect(page.getByTestId("mfa-qr")).toHaveAttribute("src", /^data:image\/svg\+xml/);
  const key = (await page.getByTestId("mfa-setup-key").textContent())!.replace(/\s+/g, "");
  expect(key).toMatch(/^[A-Z2-7]{16,}$/);

  // A wrong code is refused with guidance; the right one turns verification on.
  const wrong = String((Number(totpCode(key)) + 1) % 1_000_000).padStart(6, "0");
  await page.getByLabel("Authentication code").fill(wrong);
  await page.getByRole("button", { name: "Verify and turn on" }).click();
  await expect(page.getByText(/That code did not work/)).toBeVisible();
  await page.getByLabel("Authentication code").fill(totpCode(key));
  await page.getByRole("button", { name: "Verify and turn on" }).click();
  await expect(page.getByText("Two-step verification is on.")).toBeVisible();
  await page.getByRole("button", { name: "Continue to CloudLedger" }).click();
  await page.waitForURL(/\/app/);
  await expect(page.locator("main h1").first()).toBeVisible({ timeout: 20_000 });

  // Full lifecycle (Phase 4 manual-testing regression): sign out, sign in again, and the
  // second step asks for a code from the authenticator just registered, not a new setup.
  await page.getByRole("button", { name: /account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.waitForURL(/\/login/);
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/mfa/);
  await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Set up authenticator app" })).toHaveCount(0);
  await enterAuthenticatorCode(page, key);
  await page.waitForURL(/\/app/);
  await expect(page.locator("main h1").first()).toBeVisible({ timeout: 20_000 });
});

test("the second step keeps the destination, refuses wrong codes and cannot be skipped", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const user = await createUserWithOrganization("mfa-challenge");
  await page.goto("/login?next=%2Fapp%2Fsettings%3Ftab%3Dsecurity");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/mfa\?next=/);
  await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible();

  for (const path of ["/app", "/app/costs", "/app/settings?tab=security"]) {
    await page.goto(path);
    await page.waitForURL(/\/mfa/);
  }
  await page.goto("/mfa?next=%2Fapp%2Fsettings%3Ftab%3Dsecurity");
  await page.getByLabel("Authentication code").fill("000000");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByText(/That code did not work/)).toBeVisible();
  await enterAuthenticatorCode(page, user.totpSecret!);
  await page.waitForURL(/\/app\/settings\?tab=security/);
  await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible({
    timeout: 20_000,
  });
});

test("the public demo and onboarding need no authenticator", async ({ page }) => {
  await page.goto("/demo");
  await expect(page.locator("main h1").first()).toBeVisible({ timeout: 20_000 });
  const user = await createConfirmedUser("mfa-onboard");
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/onboarding/);
  await expect(page.getByRole("heading", { name: "Welcome to CloudLedger" })).toBeVisible();
});

test("a sensitive change after 10 minutes asks for a new code, then completes", async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const owner = await createUserWithOrganization("mfa-stepup", "Step-up Org");
  const member = await createOrganizationMember(
    owner.organizationId,
    "mfa-stepup-viewer",
    "viewer",
  );
  await signIn(page, owner);
  await ageAuthenticatorVerification(context, baseURL!, 1200);

  await page.goto("/app/settings?tab=members");
  await page.getByRole("button", { name: `Actions for E2E mfa-stepup-viewer` }).click();
  await page.getByRole("menuitem", { name: "Change role or access" }).click();
  await page.getByLabel("Role").click();
  await page.getByRole("option", { name: "Finance" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();

  const stepUp = page.getByRole("dialog", { name: "Confirm it’s you" });
  await expect(stepUp).toBeVisible();
  await stepUp.getByLabel("Authentication code").fill(totpCode(owner.totpSecret!));
  await stepUp.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByText("Member updated")).toBeVisible({ timeout: 20_000 });
  expect(member.email).toContain("mfa-stepup-viewer");
});

test("Settings → Security: add and remove an authenticator, sign out other sessions", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const user = await createUserWithOrganization("mfa-security");
  const first = await browser.newContext();
  const second = await browser.newContext();
  try {
    const page = await first.newPage();
    await signIn(page, user);
    const other = await second.newPage();
    await signIn(other, user);

    await page.goto("/app/settings?tab=security");
    const sessions = page.getByRole("list", { name: "Active sessions" });
    await expect(sessions.getByRole("listitem")).toHaveCount(2, { timeout: 20_000 });
    await expect(sessions.getByText("This session")).toHaveCount(1);

    // A backup authenticator: named, set up with its key, verified.
    await page.getByRole("button", { name: "Add authenticator app" }).click();
    await page.getByLabel("Name").fill("Backup phone");
    await page.getByRole("button", { name: "Set up authenticator app" }).click();
    const key = (await page.getByTestId("mfa-setup-key").textContent())!.replace(/\s+/g, "");
    await page.getByLabel("Authentication code").fill(totpCode(key));
    await page.getByRole("button", { name: "Verify and turn on" }).click();
    await expect(page.getByText("Authenticator added")).toBeVisible();
    const factors = page.getByRole("list", { name: "Authenticator apps" });
    await expect(factors.getByText("Backup phone")).toBeVisible();

    // Remove it again (the first authenticator stays).
    await factors
      .getByRole("listitem")
      .filter({ hasText: "Backup phone" })
      .getByRole("button", { name: "Remove" })
      .click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Remove authenticator" })
      .click();
    // This session was last verified with the backup, so Supabase Auth lowered it to aal1:
    // confirm with the remaining authenticator to continue. (The "Authenticator removed" toast
    // can be gone before the redirect under load, so the removal is asserted on the list below
    // and in Security activity.)
    await page.waitForURL(/\/mfa\?next=/, { timeout: 20_000 });
    await enterAuthenticatorCode(page, user.totpSecret!);
    await page.waitForURL(/\/app\/settings\?tab=security/);
    await expect(factors.getByRole("listitem")).toHaveCount(1, { timeout: 20_000 });
    await expect(factors.getByText("Backup phone")).toHaveCount(0);

    // The other browser loses access at once.
    await page.getByRole("button", { name: "Sign out other sessions" }).click();
    await expect(page.getByText("Other sessions signed out")).toBeVisible();
    await expect(sessions.getByRole("listitem")).toHaveCount(1);
    await other.goto("/app/settings?tab=profile");
    await other.waitForURL(/\/login\?error=session_ended/);

    // Security activity lists the sign-ins and the authenticator changes.
    await expect(
      page
        .getByRole("list", { name: "Security activity" })
        .getByText("Authenticator removed")
        .first(),
    ).toBeVisible();
  } finally {
    await first.close();
    await second.close();
  }
});
