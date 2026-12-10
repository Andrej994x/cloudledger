import { beforeEach, describe, expect, it, vi } from "vitest";
import { TERMS_VERSION } from "@/lib/legal";

/**
 * R2 (OD-03): the current Terms are accepted on /accept-terms, recorded only after the database
 * confirmed it, and required before product pages. A database error is never read as acceptance.
 */

const rpc = vi.fn();
const maybeSingle = vi.fn();
const getAuthenticatedUser = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ rpc }),
  getAuthenticatedUser,
}));
vi.mock("@/components/layout/auth-shell", () => ({ AuthShell: () => null }));
vi.mock("@/features/auth/accept-terms-form", () => ({ AcceptTermsForm: () => null }));

const { acceptTerms } = await import("@/server/terms-actions");
const { hasAcceptedTerms, requireTermsAccepted, acceptTermsPath } = await import("@/server/terms");
const { default: AcceptTermsPage } = await import("@/app/(auth)/accept-terms/page");

const status = (accepted: boolean | null, error: unknown = null) => {
  maybeSingle.mockResolvedValue({
    data: accepted === null ? null : { accepted, current_version: TERMS_VERSION },
    error,
  });
  rpc.mockImplementation((name: string) =>
    name === "terms_status" ? { maybeSingle } : Promise.resolve({ error: null }),
  );
};
const supabase = () => ({ rpc }) as never;

beforeEach(() => {
  rpc.mockReset();
  redirect.mockClear();
  getAuthenticatedUser.mockReset().mockResolvedValue({ id: "u1", email: "ana@example.com" });
});

describe("terms status", () => {
  it("is accepted only when the database says so", async () => {
    status(true);
    expect(await hasAcceptedTerms(supabase())).toBe(true);
    status(false);
    expect(await hasAcceptedTerms(supabase())).toBe(false);
    status(null);
    expect(await hasAcceptedTerms(supabase())).toBe(false);
  });

  it("throws on a database error instead of treating it as acceptance", async () => {
    status(null, { code: "XX000" });
    await expect(hasAcceptedTerms(supabase())).rejects.toBeTruthy();
  });

  it("sends a user without the current acceptance to the acceptance screen", async () => {
    status(false);
    await expect(requireTermsAccepted(supabase(), "/invite/abc")).rejects.toThrow(
      "NEXT_REDIRECT /accept-terms?next=%2Finvite%2Fabc",
    );
    status(true);
    await expect(requireTermsAccepted(supabase(), "/app")).resolves.toBeUndefined();
  });

  it("never carries an off-site destination", () => {
    expect(acceptTermsPath("//evil.example")).toBe("/accept-terms?next=%2Fapp");
  });
});

describe("acceptTerms (Server Function)", () => {
  it("refuses without the box ticked, before touching the database", async () => {
    for (const v of [false, "true", undefined, 1]) {
      expect(await acceptTerms(v)).toEqual({ ok: false, error: expect.stringMatching(/Tick/) });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("records the current version for the signed-in user", async () => {
    rpc.mockResolvedValue({ error: null });
    expect(await acceptTerms(true)).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("accept_terms", { p_version: TERMS_VERSION });
  });

  it("reports failures without claiming acceptance", async () => {
    rpc.mockResolvedValue({ error: { code: "22023" } });
    expect(await acceptTerms(true)).toEqual({ ok: false, error: expect.stringMatching(/changed/) });
    rpc.mockResolvedValue({ error: { code: "XX000" } });
    expect(await acceptTerms(true)).toEqual({
      ok: false,
      error: expect.stringMatching(/Nothing was recorded/),
    });
    rpc.mockRejectedValue(new Error("network"));
    expect(await acceptTerms(true)).toEqual({
      ok: false,
      error: expect.stringMatching(/Nothing was recorded/),
    });
  });

  it("requires a signed-in user", async () => {
    getAuthenticatedUser.mockResolvedValue(null);
    await expect(acceptTerms(true)).rejects.toThrow("NEXT_REDIRECT /login");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("/accept-terms", () => {
  const page = (next?: string) =>
    AcceptTermsPage({ searchParams: Promise.resolve(next ? { next } : {}) } as never);

  it("asks a signed-in user who has not accepted the current version", async () => {
    status(false);
    await expect(page("/onboarding")).resolves.toBeTruthy();
    expect(redirect).not.toHaveBeenCalled();
  });

  it("continues straight on when the current version is already accepted", async () => {
    status(true);
    await expect(page("/invite/abc")).rejects.toThrow("NEXT_REDIRECT /invite/abc");
    await expect(page("https://evil.example")).rejects.toThrow("NEXT_REDIRECT /app");
  });

  it("sends a visitor without a session to sign in first", async () => {
    getAuthenticatedUser.mockResolvedValue(null);
    await expect(page("/app")).rejects.toThrow(/NEXT_REDIRECT \/login\?next=/);
  });
});
