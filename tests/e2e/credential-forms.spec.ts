import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { emailedAuthLink } from "./support/mailpit";
import { createConfirmedUser } from "./support/users";

/**
 * F-401 regression: credential forms never put secret fields into a URL — not after
 * hydration, not before it (scripts held back), and not with JavaScript disabled. Only inert
 * test values are used and none is ever logged.
 *
 * Render modes differ: /login and /signup render their form client-side (they read search
 * params), so without scripts no form exists at all; /forgot-password and /reset-password are
 * server-rendered, so their form is in the HTML and must be inert until hydrated.
 */

const SECRET_FIELDS = /[?&](password|confirm|clientSecret)=/i;

/** Records every request URL of the context so a test can assert that none carries a secret. */
function recordUrls(context: BrowserContext) {
  const urls: string[] = [];
  context.on("request", (r) => urls.push(r.url()));
  return urls;
}

/** The server-rendered form posts and every control is disabled. */
async function expectInert(page: Page, fields: string[]) {
  const form = page.locator("form").filter({ has: page.locator(`#${fields[0]}`) });
  await expect(form).toHaveAttribute("method", "post");
  for (const id of fields) await expect(page.locator(`#${id}`)).toBeDisabled();
  await expect(form.locator('button[type="submit"]')).toBeDisabled();
}

/** A recovery session: the reset link requested and opened in the same browser (PKCE). */
async function recoveryState(browser: Browser) {
  const user = await createConfirmedUser("f401-recovery");
  const js = await browser.newContext({ javaScriptEnabled: true });
  const page = await js.newPage();
  await page.goto("/forgot-password");
  await page.getByLabel("Email address").fill(user.email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await page.goto(await emailedAuthLink(user.email, "Reset your CloudLedger password"));
  await page.waitForURL(/\/reset-password$/);
  const state = await js.storageState();
  await js.close();
  return state;
}

/** An ordinary password session. */
async function signedInState(browser: Browser) {
  const user = await createConfirmedUser("f401-reset");
  const js = await browser.newContext({ javaScriptEnabled: true });
  const page = await js.newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/(onboarding|app)/);
  const state = await js.storageState();
  await js.close();
  return state;
}

/**
 * Holds every JavaScript chunk until `release` is called, so the server-rendered page is
 * shown but not hydrated (stylesheets still load; holding them would block parsing itself).
 */
async function holdScripts(page: Page) {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  await page.route(
    (url) => url.pathname.startsWith("/_next/static/") && url.pathname.endsWith(".js"),
    async (route) => {
      await released;
      await route.continue();
    },
  );
  return release;
}

test.describe("F-401: credential forms without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  // Pages are rendered per request (nonce CSP), so the form is in the server HTML: every
  // password field must be disabled and the form must post, never put fields in a URL.
  for (const [path, message] of [
    ["/login", "JavaScript is required to sign in."],
    ["/signup", "JavaScript is required to create an account."],
  ] as const) {
    test(`${path} is inert, posts and explains why`, async ({ page, context }) => {
      const urls = recordUrls(context);
      const res = await page.goto(path);
      // Chromium's script-disabled emulation does not render <noscript>; check the HTML.
      expect(await res!.text()).toContain(message);
      await expectInert(page, ["email", "password"]);
      const passwords = page.locator('input[type="password"]');
      for (const field of await passwords.all()) await expect(field).toBeDisabled();
      expect(urls.filter((u) => SECRET_FIELDS.test(u))).toEqual([]);
    });
  }

  test("/forgot-password is inert, posts and explains why", async ({ page, context }) => {
    const urls = recordUrls(context);
    const res = await page.goto("/forgot-password");
    await expectInert(page, ["email"]);
    expect(await res!.text()).toContain("JavaScript is required to request a reset link.");
    expect(urls.filter((u) => /[?&]email=/.test(u))).toEqual([]);
  });

  test("/reset-password is inert for a recovery session", async ({ browser }) => {
    test.setTimeout(90_000);
    const state = await recoveryState(browser);
    const noJs = await browser.newContext({ javaScriptEnabled: false, storageState: state });
    const urls = recordUrls(noJs);
    const page = await noJs.newPage();
    const res = await page.goto("/reset-password");
    await expectInert(page, ["password", "confirm"]);
    expect(await res!.text()).toContain("JavaScript is required to set a new password.");
    expect(urls.filter((u) => SECRET_FIELDS.test(u))).toEqual([]);
    await noJs.close();
  });
});

test.describe("/reset-password for an ordinary session (A03-001)", () => {
  test("sends a password session to Account settings instead of an unusable form", async ({
    browser,
  }) => {
    const state = await signedInState(browser);
    const context = await browser.newContext({ storageState: state });
    const page = await context.newPage();
    await page.goto("/reset-password");
    await page.waitForURL(/\/(app\/settings\?tab=profile|onboarding)/);
    await expect(page.locator("#password")).toHaveCount(0);
    await context.close();
  });
});

test.describe("F-401: credential forms before hydration", () => {
  test("/reset-password stays inert until its handler is ready", async ({ browser }) => {
    test.setTimeout(90_000);
    const state = await recoveryState(browser);
    const context = await browser.newContext({ storageState: state });
    const urls = recordUrls(context);
    const page = await context.newPage();
    const release = await holdScripts(page);
    // "commit": DOMContentLoaded itself waits for the held deferred scripts.
    await page.goto("/reset-password", { waitUntil: "commit" });
    await expectInert(page, ["password", "confirm"]);

    release();
    await expect(page.locator("#password")).toBeEnabled();
    // A mismatch keeps the submission client-side (validation error), without any request.
    await page.locator("#password").fill("Inert_value_1A");
    await page.locator("#confirm").fill("Inert_value_2B");
    await page.locator("#confirm").press("Enter");
    await expect(page.getByText("Passwords do not match")).toBeVisible();
    await expect(page).toHaveURL(/\/reset-password$/);
    expect(urls.filter((u) => SECRET_FIELDS.test(u))).toEqual([]);
    await context.close();
  });

  test("/login has no usable password field before its handler is ready", async ({
    page,
    context,
  }) => {
    const urls = recordUrls(context);
    const release = await holdScripts(page);
    await page.goto("/login", { waitUntil: "commit" });
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    const password = page.locator('input[type="password"]');
    if ((await password.count()) > 0) await expect(password).toBeDisabled();

    release();
    await expect(page.locator("#password")).toBeEnabled();
    // Submitting waits for the CAPTCHA token (the button is disabled until then).
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
    await page.locator("#email").fill("nobody@cloudledger.test");
    await page.locator("#password").fill("Inert_value_1A");
    await page.locator("#password").press("Enter");
    await expect(page.getByText("Email or password is incorrect.")).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
    expect(urls.filter((u) => SECRET_FIELDS.test(u))).toEqual([]);
  });

  test("a successful sign-in never puts the password in a URL", async ({ page, context }) => {
    const urls = recordUrls(context);
    const user = await createConfirmedUser("f401-ok");
    await page.goto("/login");
    await page.getByLabel("Email").fill(user.email);
    await page.getByLabel("Password", { exact: true }).fill(user.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(/\/(onboarding|app)/);
    expect(urls.filter((u) => SECRET_FIELDS.test(u))).toEqual([]);
  });
});
