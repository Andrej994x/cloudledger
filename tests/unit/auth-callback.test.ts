import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regression tests for /auth/callback: Google sign-in (PKCE) with Terms acceptance, email
 * verification and password recovery links (valid, expired, used, other browser), provider
 * cancellation and errors, and `next`. Supabase is scripted; the browser side is covered in
 * components/google-button.test.tsx and components/auth-forms.test.tsx.
 */

const exchangeCodeForSession = vi.fn();
const verifyOtp = vi.fn();
const rpc = vi.fn();
const getAuthenticatorAssuranceLevel = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { exchangeCodeForSession, verifyOtp, mfa: { getAuthenticatorAssuranceLevel } },
    rpc,
  }),
}));
vi.mock("@/lib/env/public", () => ({ appUrl: () => "http://localhost:3000" }));

const { GET } = await import("@/app/auth/callback/route");

async function call(query: string) {
  const res = await GET(new NextRequest(`http://localhost:3000/auth/callback?${query}`));
  expect(res.status).toBe(307);
  const to = new URL(res.headers.get("location")!);
  expect(to.origin).toBe("http://localhost:3000");
  return `${to.pathname}${to.search}`;
}

beforeEach(() => {
  exchangeCodeForSession.mockReset().mockResolvedValue({ error: null });
  verifyOtp.mockReset().mockResolvedValue({ error: null });
  rpc.mockReset().mockResolvedValue({ data: null, error: null });
  getAuthenticatorAssuranceLevel
    .mockReset()
    .mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null });
});

describe("/auth/callback — Google sign-in", () => {
  it("exchanges the PKCE code once and continues to the requested page", async () => {
    expect(await call("next=%2Finvite%2Ftok123&flow=oauth&code=abc")).toBe("/invite/tok123");
    expect(exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith("abc");
  });

  it("sends new and returning users to /app by default (onboarding follows from there)", async () => {
    expect(await call("flow=oauth&code=abc")).toBe("/app");
  });

  it("asks an account with an authenticator for its code next, keeping the destination", async () => {
    getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
      error: null,
    });
    expect(await call("next=%2Fapp%2Fcosts&flow=oauth&code=abc")).toBe("/mfa?next=%2Fapp%2Fcosts");
    expect(await call("flow=oauth&code=abc")).toBe("/mfa?next=%2Fapp");
  });

  it("never redirects off-site through next", async () => {
    expect(await call("next=https%3A%2F%2Fevil.example&flow=oauth&code=abc")).toBe("/app");
    expect(await call("next=%2F%2Fevil.example&flow=oauth&code=abc")).toBe("/app");
  });

  it("reports a cancelled consent as a cancellation and keeps the destination", async () => {
    expect(
      await call("next=%2Finvite%2Ftok123&flow=oauth&error=access_denied&error_description=x"),
    ).toBe("/login?error=oauth_cancelled&next=%2Finvite%2Ftok123");
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it("reports other provider errors generically, without echoing provider text", async () => {
    const to = await call(
      "flow=oauth&error=server_error&error_code=unexpected_failure&error_description=%3Cscript%3E",
    );
    expect(to).toBe("/login?error=oauth");
    expect(to).not.toContain("script");
  });

  it("reports a failed exchange (expired code, other browser) as an OAuth failure", async () => {
    exchangeCodeForSession.mockResolvedValue({ error: { code: "flow_state_not_found" } });
    expect(await call("flow=oauth&code=stale")).toBe("/login?error=oauth");
  });

  it("treats an OAuth return with neither code nor error as a failure", async () => {
    expect(await call("flow=oauth")).toBe("/login?error=oauth");
    expect(verifyOtp).not.toHaveBeenCalled();
  });
});

describe("/auth/callback — Terms acceptance with Google", () => {
  it("records acceptance of the version shown next to the Google button", async () => {
    expect(await call("flow=oauth&terms=2026-12-09&code=abc")).toBe("/app");
    expect(rpc).toHaveBeenCalledExactlyOnceWith("accept_terms", {
      p_version: "2026-12-09",
      p_method: "google",
    });
  });

  it("records nothing for an unknown version, a failed exchange or a non-OAuth flow", async () => {
    await call("flow=oauth&terms=1999-01-01&code=abc");
    await call("flow=signup&terms=2026-12-09&code=abc");
    exchangeCodeForSession.mockResolvedValue({ error: { code: "flow_state_not_found" } });
    await call("flow=oauth&terms=2026-12-09&code=abc");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not block sign-in when recording fails", async () => {
    rpc.mockRejectedValue(new Error("network"));
    expect(await call("flow=oauth&terms=2026-12-09&code=abc")).toBe("/app");
  });
});

describe("/auth/callback — email verification", () => {
  it("confirms the account and shows the verified page, keeping the destination", async () => {
    expect(await call("next=%2Fonboarding&flow=signup&code=abc")).toBe(
      "/auth/verified?next=%2Fonboarding",
    );
    expect(await call("next=%2Finvite%2Ftok123&flow=signup&code=abc")).toBe(
      "/auth/verified?next=%2Finvite%2Ftok123",
    );
  });

  it("sends an expired or already-used link to request a new one", async () => {
    expect(
      await call("next=%2Fonboarding&flow=signup&error=access_denied&error_code=otp_expired"),
    ).toBe("/verify-email?error=link&next=%2Fonboarding");
  });

  it("treats a link opened in another browser as verified and asks to sign in", async () => {
    exchangeCodeForSession.mockResolvedValue({ error: { code: "flow_state_not_found" } });
    expect(await call("next=%2Finvite%2Ftok123&flow=signup&code=abc")).toBe(
      "/login?notice=verified&next=%2Finvite%2Ftok123",
    );
  });
});

describe("/auth/callback — password recovery", () => {
  it("continues to the reset page with a recovery session", async () => {
    expect(await call("next=%2Freset-password&flow=recovery&code=abc")).toBe("/reset-password");
  });

  it("sends an expired or used reset link to request a new one", async () => {
    expect(
      await call("next=%2Freset-password&flow=recovery&error=access_denied&error_code=otp_expired"),
    ).toBe("/forgot-password?error=link");
  });

  it("asks an account with an authenticator for its code before the reset page", async () => {
    // Phase 5 manual-testing regression: the recovery session is aal1, and Supabase Auth
    // refuses to change the password of an account with an authenticator from it.
    getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
      error: null,
    });
    expect(await call("next=%2Freset-password&flow=recovery&code=abc")).toBe(
      "/mfa?next=%2Freset-password",
    );
    expect(await call("next=%2Freset-password&token_hash=h&type=recovery")).toBe(
      "/mfa?next=%2Freset-password",
    );
  });

  it("an account that already verified its code goes straight to the reset page", async () => {
    getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal2", nextLevel: "aal2" },
      error: null,
    });
    expect(await call("next=%2Freset-password&flow=recovery&code=abc")).toBe("/reset-password");
  });

  it("explains a reset link opened in another browser", async () => {
    exchangeCodeForSession.mockResolvedValue({ error: { code: "flow_state_not_found" } });
    expect(await call("next=%2Freset-password&flow=recovery&code=abc")).toBe(
      "/forgot-password?error=browser",
    );
  });
});

describe("/auth/callback — email links without a flow (older emails)", () => {
  it("an expired email link (access_denied / otp_expired) keeps the link message", async () => {
    expect(await call("next=%2Freset-password&error=access_denied&error_code=otp_expired")).toBe(
      "/login?error=link&next=%2Freset-password",
    );
  });

  it("confirms token_hash links", async () => {
    expect(await call("next=%2Fonboarding&token_hash=h&type=signup")).toBe("/onboarding");
    expect(verifyOtp).toHaveBeenCalledWith({ type: "signup", token_hash: "h" });
  });

  it("rejects an unknown OTP type", async () => {
    expect(await call("token_hash=h&type=bogus")).toBe("/login?error=link");
    expect(verifyOtp).not.toHaveBeenCalled();
  });
});
