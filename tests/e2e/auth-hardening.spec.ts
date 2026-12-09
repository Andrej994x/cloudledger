import { expect, test, type Page } from "@playwright/test";
import { totpCode } from "../support/totp";
import { signIn } from "./support/sign-in";
import { createUserWithOrganization } from "./support/users";

/**
 * Phase 6 in the browser, against the production build: the nonce Content-Security-Policy and
 * the other security headers, the Turnstile check on the authentication forms (Cloudflare's
 * always-pass test keys), signing out one specific session, and the messages for paused code
 * entry.
 */

function cspViolations(page: Page): string[] {
  const violations: string[] = [];
  page.on("console", (msg) => {
    // CSP violations, and any header the browser does not understand.
    if (/Content Security Policy|Content-Security-Policy|Permissions-Policy/i.test(msg.text()))
      violations.push(msg.text());
  });
  return violations;
}

test.describe("security headers", () => {
  test("every page has a per-request nonce CSP that Next.js applies to its own scripts", async ({
    page,
  }) => {
    const violations = cspViolations(page);
    const nonces = new Set<string>();
    for (const path of ["/", "/login", "/signup", "/forgot-password", "/demo", "/terms"]) {
      const res = await page.goto(path);
      const csp = res!.headers()["content-security-policy"]!;
      expect(csp, path).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
      expect(csp, path).toContain("frame-ancestors 'none'");
      expect(csp, path).not.toMatch(/script-src[^;]*'unsafe-inline'/);
      expect(csp, path).not.toMatch(/'unsafe-eval'/);
      const nonce = /'nonce-([^']+)'/.exec(csp)![1]!;
      nonces.add(nonce);
      // Every script the page was served with carries this request's nonce.
      const html = await res!.text();
      const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
      expect(scripts.length, path).toBeGreaterThan(0);
      for (const tag of scripts) expect(tag, path).toContain(`nonce="${nonce}"`);
      // Hydration and the Turnstile widget run after load; give violations time to surface.
      await page.waitForLoadState("load");
      await page.waitForTimeout(1_000);
    }
    expect(nonces.size).toBe(6);
    expect(violations).toEqual([]);
  });

  test("an injected inline script or event handler does not run", async ({ page }) => {
    const violations = cspViolations(page);
    // Simulates an HTML injection flaw: markup without the nonce added to the served page.
    await page.route("**/login", async (route) => {
      const response = await route.fetch();
      const html = (await response.text()).replace(
        "</body>",
        `<script>window.__injected = true</script><img src="x" onerror="window.__handler = true"></body>`,
      );
      await route.fulfill({ response, body: html });
    });
    await page.goto("/login");
    await page.waitForLoadState("networkidle");
    expect(
      await page.evaluate(() => (window as unknown as { __injected?: boolean }).__injected),
    ).toBeUndefined();
    expect(
      await page.evaluate(() => (window as unknown as { __handler?: boolean }).__handler),
    ).toBeUndefined();
    expect(violations.length).toBeGreaterThan(0);
    // The real page still works: the sign-in form hydrated under the same policy.
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  });

  test("sensitive pages are not cached, tokens stay out of Referer, HTTPS is pinned", async ({
    request,
  }) => {
    for (const path of ["/login", "/signup", "/forgot-password", "/mfa", "/app"]) {
      const res = await request.get(path, { maxRedirects: 0 });
      expect(res.headers()["cache-control"], path).toMatch(/no-store/);
    }
    const invite = await request.get("/invite/TEST_ONLY_not_a_token", { maxRedirects: 0 });
    expect(invite.headers()["referrer-policy"]).toBe("no-referrer");
    const home = await request.get("/");
    expect(home.headers()["strict-transport-security"]).toBe("max-age=63072000; includeSubDomains");
    expect(home.headers()["x-frame-options"]).toBe("DENY");
    expect(home.headers()["x-content-type-options"]).toBe("nosniff");
    const api = await request.get("/api/health");
    expect(api.headers()["content-security-policy"]).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
  });
});

test.describe("CAPTCHA on the authentication forms", () => {
  test("sign-in waits for the Turnstile check, then signs in", async ({ page }) => {
    const violations = cspViolations(page);
    const user = await createUserWithOrganization("captcha-ui");
    // Cloudflare's script loads under the CSP (inserted by the page's nonce-carrying code).
    const script = page.waitForResponse(
      // api.js redirects (302) to a versioned copy, which is the script that runs.
      (r) =>
        r.url().startsWith("https://challenges.cloudflare.com/turnstile/v0/") &&
        r.url().endsWith("/api.js") &&
        r.status() === 200,
    );
    await page.goto("/login");
    await script;
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled({
      timeout: 20_000,
    });
    await signIn(page, user);
    expect(violations).toEqual([]);
  });

  test("a request without a token is refused by the server even if the browser skips the check", async ({
    page,
    request,
  }) => {
    await page.goto("/login");
    const res = await request.post(
      `${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/token?grant_type=password`,
      {
        headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY! },
        data: { email: "nobody@cloudledger.test", password: "TEST_ONLY_Passw0rd!x" },
      },
    );
    expect(res.status()).toBe(400);
    expect((await res.json()).error_code).toBe("captcha_failed");
  });
});

test("Settings → Security: sign out one other session", async ({ browser }) => {
  test.setTimeout(150_000);
  const user = await createUserWithOrganization("revoke-one");
  const first = await browser.newContext();
  // Distinct browsers, so the sessions list can tell them apart.
  const second = await browser.newContext({
    userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
  });
  const third = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  });
  try {
    const page = await first.newPage();
    await signIn(page, user);
    const revoked = await second.newPage();
    await signIn(revoked, user);
    const kept = await third.newPage();
    await signIn(kept, user);

    await page.goto("/app/settings?tab=security");
    const sessions = page.getByRole("list", { name: "Active sessions" });
    await expect(sessions.getByRole("listitem")).toHaveCount(3, { timeout: 20_000 });
    // The current session has no per-session button (that is an ordinary sign-out).
    await expect(
      sessions.getByRole("listitem").filter({ hasText: "This session" }).getByRole("button"),
    ).toHaveCount(0);
    await sessions.getByRole("button", { name: /^Sign out Firefox on Linux/ }).click();
    await expect(page.getByText("Session signed out")).toBeVisible();
    await expect(sessions.getByRole("listitem")).toHaveCount(2);
    await expect(sessions.getByText("Firefox on Linux")).toHaveCount(0);

    // The signed-out browser loses access at once; the other one keeps it.
    await revoked.goto("/app/settings?tab=profile");
    await revoked.waitForURL(/\/login\?error=session_ended/);
    await kept.goto("/app/settings?tab=profile");
    await kept.waitForLoadState("networkidle");
    expect(kept.url()).toMatch(/\/app\/settings\?tab=profile/);

    await page.reload();
    await expect(
      page.getByRole("list", { name: "Security activity" }).getByText("A session was signed out"),
    ).toBeVisible({ timeout: 20_000 });
  } finally {
    await first.close();
    await second.close();
    await third.close();
  }
});

test("paused code entry is explained and does not sign the user out", async ({ page }) => {
  const user = await createUserWithOrganization("mfa-pause");
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/mfa/);
  const code = page.getByLabel("Authentication code");
  for (let i = 0; i < 5; i++) {
    await code.fill("000000");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByText(/That code did not work/)).toBeVisible();
  }
  await code.fill(totpCode(user.totpSecret!));
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByText(/Code entry is paused for up to 15 minutes/)).toBeVisible();
  // Still signed in (aal1): reloading keeps the code step instead of the sign-in page.
  await page.reload();
  await expect(page).toHaveURL(/\/mfa/);
});
