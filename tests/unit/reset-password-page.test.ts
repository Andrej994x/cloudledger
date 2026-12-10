import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /reset-password (Phase 5 manual-testing regression): the recovery link's session is aal1. An
 * account with an authenticator verifies a code on /mfa first and comes back here; Supabase
 * Auth would refuse the new password from the aal1 session (`insufficient_aal`).
 */

const getAuthenticatedUser = vi.fn();
const getAuthenticatorAssuranceLevel = vi.fn();
const getClaims = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getClaims, mfa: { getAuthenticatorAssuranceLevel } } }),
  getAuthenticatedUser,
}));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/components/layout/auth-shell", () => ({ AuthShell: () => null }));
vi.mock("@/features/auth/auth-forms", () => ({ ResetPasswordForm: () => null }));

const { default: ResetPasswordPage } = await import("@/app/(auth)/reset-password/page");

const aal = (currentLevel: string, nextLevel: string) =>
  getAuthenticatorAssuranceLevel.mockResolvedValue({
    data: { currentLevel, nextLevel },
    error: null,
  });

beforeEach(() => {
  redirect.mockClear();
  getAuthenticatedUser.mockReset().mockResolvedValue({ id: "u1", email: "ana@example.com" });
  getAuthenticatorAssuranceLevel.mockReset();
  aal("aal1", "aal1");
  // A recovery link's session: Supabase Auth records it as `otp`.
  amr("otp");
});

function amr(...methods: string[]) {
  getClaims.mockResolvedValue({
    data: { claims: { amr: methods.map((method) => ({ method, timestamp: 1_800_000_000 })) } },
    error: null,
  });
}

describe("/reset-password", () => {
  it("sends an ordinary password or Google session to Account settings (A03-001)", async () => {
    for (const method of ["password", "oauth"]) {
      amr(method);
      await expect(ResetPasswordPage()).rejects.toThrow("NEXT_REDIRECT /app/settings?tab=profile");
    }
    amr();
    await expect(ResetPasswordPage()).rejects.toThrow("NEXT_REDIRECT /app/settings?tab=profile");
  });

  it("admits the PKCE recovery link, a code or token-hash link, and a magic link", async () => {
    for (const method of ["recovery", "otp", "magiclink"]) {
      amr(method);
      await expect(ResetPasswordPage()).resolves.toBeTruthy();
    }
    expect(redirect).not.toHaveBeenCalled();
  });

  it("admits a session from an emailed link, also after a later authenticator code", async () => {
    amr("totp", "otp");
    aal("aal2", "aal2");
    await expect(ResetPasswordPage()).resolves.toBeTruthy();
  });

  it("without a session, asks for a new link", async () => {
    getAuthenticatedUser.mockResolvedValue(null);
    await expect(ResetPasswordPage()).rejects.toThrow("NEXT_REDIRECT /forgot-password?error=link");
  });

  it("an account with an authenticator verifies a code first, then returns here", async () => {
    aal("aal1", "aal2");
    await expect(ResetPasswordPage()).rejects.toThrow("NEXT_REDIRECT /mfa?next=%2Freset-password");
  });

  it("shows the form after the code was verified, or when the account has no authenticator", async () => {
    aal("aal2", "aal2");
    await expect(ResetPasswordPage()).resolves.toBeTruthy();
    aal("aal1", "aal1");
    await expect(ResetPasswordPage()).resolves.toBeTruthy();
    expect(redirect).not.toHaveBeenCalled();
  });
});
