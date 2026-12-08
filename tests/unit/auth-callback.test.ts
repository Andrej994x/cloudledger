import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regression tests for /auth/callback with Google sign-in (PKCE): code exchange, provider
 * cancellation and errors, email links that share Supabase's error codes, and `next`.
 * Supabase is scripted; the browser side is covered in components/google-button.test.tsx.
 */

const exchangeCodeForSession = vi.fn();
const verifyOtp = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { exchangeCodeForSession, verifyOtp } }),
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
});

describe("/auth/callback — Google sign-in", () => {
  it("exchanges the PKCE code once and continues to the requested page", async () => {
    expect(await call("next=%2Finvite%2Ftok123&flow=oauth&code=abc")).toBe("/invite/tok123");
    expect(exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith("abc");
  });

  it("sends new and returning users to /app by default (onboarding follows from there)", async () => {
    expect(await call("flow=oauth&code=abc")).toBe("/app");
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

describe("/auth/callback — email links are unchanged", () => {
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
