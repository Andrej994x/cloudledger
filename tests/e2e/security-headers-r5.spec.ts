import { expect, test, type APIResponse } from "@playwright/test";
import { signIn } from "./support/sign-in";
import { createUserWithOrganization } from "./support/users";

/**
 * R5 (A07-NV-5, A07-M7/M8/M11): the production security headers hold on every kind of response,
 * not only public pages (auth-hardening.spec covers those): signed-in pages, error pages,
 * redirects and API routes. Cross-site requests are refused by the invitation API and by Server
 * Actions.
 */

const PAGE_CSP = /script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/;

function expectPageHeaders(res: APIResponse, label: string) {
  const h = res.headers();
  expect(h["content-security-policy"], label).toMatch(PAGE_CSP);
  expect(h["content-security-policy"], label).toContain("frame-ancestors 'none'");
  expect(h["content-security-policy"], label).not.toMatch(/'unsafe-eval'/);
  expect(h["x-frame-options"], label).toBe("DENY");
  expect(h["x-content-type-options"], label).toBe("nosniff");
  expect(h["strict-transport-security"], label).toBe("max-age=63072000; includeSubDomains");
}

test.describe("security headers on every kind of response", () => {
  test("signed-in pages", async ({ page }) => {
    const owner = await createUserWithOrganization("headers-owner");
    await signIn(page, owner);
    for (const path of ["/app", "/app/settings?tab=security", "/app/connections/new"]) {
      const res = await page.request.get(path, { maxRedirects: 0 });
      expect(res.status(), path).toBe(200);
      expectPageHeaders(res, path);
      expect(res.headers()["cache-control"], path).toMatch(/no-store/);
    }
  });

  test("error pages and redirects", async ({ request }) => {
    const missing = await request.get("/this-page-does-not-exist");
    expect(missing.status()).toBe(404);
    expectPageHeaders(missing, "404");

    const redirect = await request.get("/app", { maxRedirects: 0 });
    expect([302, 303, 307, 308]).toContain(redirect.status());
    expect(redirect.headers()["location"]).toMatch(/\/login/);
    expect(redirect.headers()["x-frame-options"]).toBe("DENY");
    expect(redirect.headers()["x-content-type-options"]).toBe("nosniff");
    expect(redirect.headers()["content-security-policy"]).toBeDefined();
  });

  test("API routes answer with a deny-all policy", async ({ request }) => {
    for (const [method, path] of [
      ["GET", "/api/health"],
      ["POST", "/api/invitations"],
      ["GET", "/api/azure/consent/signin"],
    ] as const) {
      const res = await request.fetch(path, { method, maxRedirects: 0 });
      expect(res.headers()["x-content-type-options"], path).toBe("nosniff");
      expect(res.headers()["content-security-policy"], path).toContain("frame-ancestors 'none'");
    }
  });
});

test.describe("cross-site requests (CSRF)", () => {
  test("the invitation API refuses form posts and foreign origins, even when signed in", async ({
    page,
  }) => {
    const owner = await createUserWithOrganization("csrf-owner");
    await signIn(page, owner);
    const body = {
      organizationId: owner.organizationId,
      email: "csrf-target@example.test",
      role: "viewer",
      clientAccess: "all",
      clientIds: [],
    };
    const form = await page.request.post("/api/invitations", {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      data: "email=csrf-target%40example.test",
    });
    expect(form.status()).toBe(415);
    const foreign = await page.request.post("/api/invitations", {
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      data: body,
    });
    expect(foreign.status()).toBe(403);
  });

  test("a Server Action call from a foreign origin is refused", async ({ page }) => {
    const owner = await createUserWithOrganization("csrf-action");
    await signIn(page, owner);
    // Any action id: Next.js checks the origin before it resolves the action.
    const res = await page.request.post("/app/settings", {
      headers: {
        "next-action": "0000000000000000000000000000000000000000",
        "content-type": "text/plain;charset=UTF-8",
        origin: "https://evil.example",
      },
      data: "[]",
    });
    expect(res.status()).toBeGreaterThanOrEqual(400);
  });
});
