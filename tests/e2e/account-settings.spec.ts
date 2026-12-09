import { expect, test, type Page } from "@playwright/test";
import { createOrganizationMember, createUserWithOrganization } from "./support/users";
import { signIn } from "./support/sign-in";

/**
 * Account settings in a real browser against local Supabase: profile picture upload and
 * removal (private Storage bucket, signed URLs), name, password change with the current
 * password, and account deletion with password reauthentication (or the authenticator, with
 * two-step verification), typed confirmation and last-owner protection.
 */

// A valid 1×1 PNG, decoded and re-encoded by the browser before upload.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
// Meets the password policy; the TEST_ONLY_ prefix marks it for secret scanning.
const TEST_ONLY_NEW_PASSWORD = "TEST_ONLY_Cedar8bark";

async function openAccount(page: Page) {
  await page.goto("/app/settings?tab=profile");
  await expect(page.getByRole("tab", { name: "Account" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: "Sign-in methods" })).toBeVisible({
    timeout: 20_000,
  });
}

test("profile picture, name and password", async ({ page }) => {
  test.setTimeout(120_000);
  const user = await createUserWithOrganization("account");
  await signIn(page, user);
  await openAccount(page);

  // Picture: upload, shown in the page and the account menu through a signed URL.
  await page.locator("#avatar-file").setInputFiles({
    name: "me.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect(page.getByText("Profile picture added")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Replace picture" })).toBeVisible();
  const menuImage = page.getByRole("button", { name: /account menu/ }).locator("img");
  await expect(menuImage).toHaveAttribute("src", /\/storage\/v1\/object\/sign\/avatars\//);
  // A file that is not an image is refused before upload.
  await page.locator("#avatar-file").setInputFiles({
    name: "evil.png",
    mimeType: "image/png",
    buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"),
  });
  await expect(page.getByText("Choose a PNG, JPEG or WebP image.")).toBeVisible();
  // Remove.
  await page.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove picture" }).click();
  await expect(page.getByText("Profile picture removed")).toBeVisible();
  await expect(menuImage).toHaveCount(0);

  // Name.
  await page.getByLabel("Full name").fill("Ana Account");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByText("Profile updated")).toBeVisible();

  // Password: the current one is verified by Supabase Auth.
  await page.getByLabel("Current password", { exact: true }).fill("TEST_ONLY_Wrong1pass");
  await page.getByLabel("New password", { exact: true }).fill(TEST_ONLY_NEW_PASSWORD);
  await page.getByLabel("Confirm password", { exact: true }).fill(TEST_ONLY_NEW_PASSWORD);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Your current password is incorrect")).toBeVisible();
  await page.getByLabel("Current password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText(/Your password was changed/)).toBeVisible();

  await page.getByRole("button", { name: /account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.waitForURL(/\/login/);
  await signIn(page, {
    email: user.email,
    password: TEST_ONLY_NEW_PASSWORD,
    totpSecret: user.totpSecret,
  });
});

test("account deletion with reauthentication and typed confirmation", async ({ page }) => {
  test.setTimeout(120_000);
  // Without two-step verification (only a demo workspace), deletion is confirmed with the
  // password.
  const user = await createUserWithOrganization("delete-me", "Delete Me Org", { demo: true });
  await signIn(page, user);
  await openAccount(page);
  await page.getByRole("button", { name: "Delete account…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Delete Me Org")).toBeVisible();

  await dialog.getByLabel("Your password").fill("TEST_ONLY_Wrong1pass");
  await dialog.getByLabel(/to confirm/).fill(user.email);
  await dialog.getByRole("button", { name: "Delete my account permanently" }).click();
  await expect(dialog.getByText("That password is not correct")).toBeVisible();

  await dialog.getByLabel("Your password").fill(user.password);
  await dialog.getByRole("button", { name: "Delete my account permanently" }).click();
  await page.waitForURL(/\/login\?notice=account_deleted/, { timeout: 30_000 });
  await expect(page.getByText("Your account was deleted.")).toBeVisible();

  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Email or password is incorrect.")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});

test("with two-step verification, deletion is confirmed with the authenticator", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const user = await createUserWithOrganization("delete-mfa", "Delete MFA Org");
  await signIn(page, user);
  await openAccount(page);
  await page.getByRole("button", { name: "Delete account…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Delete MFA Org")).toBeVisible();
  await expect(
    dialog.getByText("You confirm the deletion with a code from your authenticator app."),
  ).toBeVisible();
  // No password sign-in here: it would replace the verified session with an aal1 one.
  await expect(dialog.getByLabel("Your password")).toHaveCount(0);
  await dialog.getByLabel(/to confirm/).fill(user.email);
  await dialog.getByRole("button", { name: "Delete my account permanently" }).click();
  await page.waitForURL(/\/login\?notice=account_deleted/, { timeout: 30_000 });
});

test("the last owner of a shared organization cannot delete their account", async ({ page }) => {
  const owner = await createUserWithOrganization("last-owner", "Shared Owner Org");
  await createOrganizationMember(owner.organizationId, "last-owner-member", "viewer");
  await signIn(page, owner);
  await openAccount(page);
  await page.getByRole("button", { name: "Delete account…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("You are the only owner of:")).toBeVisible();
  await expect(dialog.getByText(/Shared Owner Org \(1 other member\)/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Delete my account/ })).toHaveCount(0);
});

test("a session ended elsewhere is cleared and asks for a new sign-in", async ({ browser }) => {
  test.setTimeout(120_000);
  const user = await createUserWithOrganization("session-ended");
  const first = await browser.newContext();
  const second = await browser.newContext();
  try {
    const stale = await first.newPage();
    await signIn(stale, user);
    const other = await second.newPage();
    await signIn(other, user);

    // Signing out ends every session of the account (Supabase's default global scope). The
    // first browser's access token keeps a valid signature, but the database now refuses it.
    await other.getByRole("button", { name: /account menu/ }).click();
    await other.getByRole("menuitem", { name: "Sign out" }).click();
    await other.waitForURL(/\/login/);

    await stale.goto("/app/settings?tab=profile");
    await stale.waitForURL(/\/login\?error=session_ended/);
    await expect(
      stale.getByText("Your session has ended. Sign in again to continue."),
    ).toBeVisible();
    // The stale cookies are gone: the app no longer treats this browser as signed in.
    await stale.goto("/app");
    await stale.waitForURL(/\/login/);
  } finally {
    await first.close();
    await second.close();
  }
});
