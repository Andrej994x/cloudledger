import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_ERRORS, ACCOUNT_NOTICES, REAUTH_COOKIE } from "@/features/auth/oauth";

/**
 * /auth/callback for flows started in Account settings: secure email change (two links),
 * Google identity linking and Google reauthentication before account deletion. Outcomes go
 * back to the settings page as fixed codes; provider text is never passed through.
 */

const exchangeCodeForSession = vi.fn();
const getClaims = vi.fn();
const signOut = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { exchangeCodeForSession, getClaims, signOut, verifyOtp: vi.fn() },
    rpc: vi.fn(),
  }),
}));
vi.mock("@/lib/env/public", () => ({ appUrl: () => "http://localhost:3000" }));

const { GET } = await import("@/app/auth/callback/route");

const SETTINGS = encodeURIComponent("/app/settings?tab=profile");
const USER = "00000000-0000-4000-8000-0000000000a1";

async function call(query: string, cookie?: string) {
  const req = new NextRequest(`http://localhost:3000/auth/callback?${query}`, {
    headers: cookie ? { cookie } : {},
  });
  const res = await GET(req);
  expect(res.status).toBe(307);
  const to = new URL(res.headers.get("location")!);
  expect(to.origin).toBe("http://localhost:3000");
  return { to: `${to.pathname}${to.search}`, res };
}

beforeEach(() => {
  exchangeCodeForSession.mockReset().mockResolvedValue({ error: null });
  getClaims.mockReset().mockResolvedValue({ data: { claims: { sub: USER } }, error: null });
  signOut.mockReset().mockResolvedValue({ error: null });
});

describe("email change", () => {
  it("reports the completed change after the second link", async () => {
    const { to } = await call(`next=${SETTINGS}&flow=email_change&code=abc`);
    expect(to).toBe("/app/settings?tab=profile&notice=email_changed");
    expect(exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith("abc");
  });

  it("explains that the other address must still confirm after the first link", async () => {
    const { to } = await call(
      `next=${SETTINGS}&flow=email_change&message=Confirmation+link+accepted.+Please+proceed`,
    );
    expect(to).toBe("/app/settings?tab=profile&notice=email_change_partial");
    expect(to).not.toContain("proceed");
  });

  it("reports an expired or used link", async () => {
    const { to } = await call(
      `next=${SETTINGS}&flow=email_change&error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid`,
    );
    expect(to).toBe("/app/settings?tab=profile&account_error=email_link");
  });

  it("asks to use the original browser when the code cannot be exchanged", async () => {
    exchangeCodeForSession.mockResolvedValue({ error: { message: "verifier missing" } });
    const { to } = await call(`next=${SETTINGS}&flow=email_change&code=abc`);
    expect(to).toBe("/app/settings?tab=profile&account_error=email_browser");
  });
});

describe("Google linking", () => {
  it("links the identity and confirms it", async () => {
    const { to } = await call(`next=${SETTINGS}&flow=link&code=abc`);
    expect(to).toBe("/app/settings?tab=profile&notice=google_linked");
  });

  it("explains a Google account that belongs to another user", async () => {
    const { to } = await call(
      `next=${SETTINGS}&flow=link&error=server_error&error_code=identity_already_exists&error_description=Identity+is+already+linked+to+another+user`,
    );
    expect(to).toBe("/app/settings?tab=profile&account_error=identity_in_use");
  });

  it("distinguishes cancellation from failure", async () => {
    expect((await call(`next=${SETTINGS}&flow=link&error=access_denied`)).to).toBe(
      "/app/settings?tab=profile&account_error=link_cancelled",
    );
    exchangeCodeForSession.mockResolvedValue({ error: { message: "bad code" } });
    expect((await call(`next=${SETTINGS}&flow=link&code=abc`)).to).toBe(
      "/app/settings?tab=profile&account_error=link_failed",
    );
  });

  it("never leaves the site through next", async () => {
    const { to } = await call(`next=https%3A%2F%2Fevil.example&flow=link&code=abc`);
    expect(to).toBe("/app/settings?notice=google_linked");
  });
});

describe("Google reauthentication", () => {
  const next = encodeURIComponent("/app/settings?tab=profile&confirm=delete");

  it("returns to the delete dialog when the same account confirmed", async () => {
    const { to, res } = await call(`next=${next}&flow=reauth&code=abc`, `${REAUTH_COOKIE}=${USER}`);
    expect(to).toBe("/app/settings?tab=profile&confirm=delete&notice=reauthenticated");
    expect(signOut).not.toHaveBeenCalled();
    expect(res.headers.get("set-cookie")).toMatch(new RegExp(`${REAUTH_COOKIE}=;`));
  });

  it("signs out a different Google account instead of continuing", async () => {
    const { to } = await call(
      `next=${next}&flow=reauth&code=abc`,
      `${REAUTH_COOKIE}=00000000-0000-4000-8000-0000000000ff`,
    );
    expect(to).toBe("/login?error=reauth_mismatch");
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("does not trust a reauthentication it did not start", async () => {
    const { to } = await call(`next=${next}&flow=reauth&code=abc`);
    expect(to).toBe("/login?error=reauth_mismatch");
  });

  it("reports cancellation and failure", async () => {
    expect((await call(`next=${next}&flow=reauth&error=access_denied`)).to).toBe(
      "/app/settings?tab=profile&confirm=delete&account_error=reauth_cancelled",
    );
    expect((await call(`next=${next}&flow=reauth&error=server_error`)).to).toBe(
      "/app/settings?tab=profile&confirm=delete&account_error=reauth_failed",
    );
  });
});

describe("messages", () => {
  it("has a message for every code the callback produces", () => {
    for (const code of [
      "email_changed",
      "email_change_partial",
      "google_linked",
      "reauthenticated",
    ])
      expect(ACCOUNT_NOTICES[code]).toBeTruthy();
    for (const code of [
      "email_link",
      "email_browser",
      "identity_in_use",
      "link_cancelled",
      "link_failed",
      "reauth_cancelled",
      "reauth_failed",
    ])
      expect(ACCOUNT_ERRORS[code]).toBeTruthy();
  });
});
