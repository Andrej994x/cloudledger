import { expect, test } from "@playwright/test";
import { createUserWithOrganization } from "./support/users";

/**
 * R5 (A07-NV-2, A07-M1): the security check never waits forever. When Cloudflare's script is
 * blocked or stalls, the form explains it and offers a retry; the retry loads the check afresh
 * and the form works again. Uses Cloudflare's published test site key, as the rest of the suite.
 */
const TURNSTILE = "https://challenges.cloudflare.com/turnstile/**";

test.describe("security check recovery", () => {
  test("a blocked script shows the error and the retry restores sign-in", async ({ page }) => {
    const user = await createUserWithOrganization("captcha-retry");
    await page.route(TURNSTILE, (route) => route.abort());
    await page.goto("/login");
    const retry = page.getByRole("button", { name: "Try the security check again" });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeDisabled();

    await page.unroute(TURNSTILE);
    await retry.click();
    await expect(retry).toBeHidden();
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled({
      timeout: 30_000,
    });
    await page.getByLabel("Email").fill(user.email);
    await page.getByLabel("Password", { exact: true }).fill(user.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    // The password was accepted: the next step (two-step verification) opens.
    await page.waitForURL(/\/mfa/, { timeout: 30_000 });
  });

  test("a script that never answers times out after 15 s instead of hanging", async ({ page }) => {
    test.setTimeout(90_000);
    // Hold every request to Cloudflare without answering.
    await page.route(TURNSTILE, () => new Promise<void>(() => undefined));
    await page.goto("/login");
    await expect(page.getByText("Running a quick security check…")).toBeVisible();
    const retry = page.getByRole("button", { name: "Try the security check again" });
    await expect(retry).toBeVisible({ timeout: 25_000 });
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeDisabled();

    await page.unrouteAll({ behavior: "ignoreErrors" });
    await retry.click();
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled({
      timeout: 30_000,
    });
  });
});
