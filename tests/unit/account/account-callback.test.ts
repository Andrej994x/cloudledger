import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_ERRORS, ACCOUNT_FLOWS, ACCOUNT_NOTICES } from "@/features/auth/oauth";

/**
 * /auth/callback for flows started in Account settings: secure email change (two links).
 * Google identity linking and Google "reauthentication" were removed in R1 (OD-06, OD-09).
 * Outcomes go back to the settings page as fixed codes; provider text is never passed through.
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

  it("signs the other sessions out after the change, keeping this one (OD-13)", async () => {
    await call(`next=${SETTINGS}&flow=email_change&code=abc`);
    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "others" });
  });

  it("still reports the change when signing the others out fails (the database refuses them)", async () => {
    signOut.mockRejectedValue(new Error("network"));
    const { to } = await call(`next=${SETTINGS}&flow=email_change&code=abc`);
    expect(to).toBe("/app/settings?tab=profile&notice=email_changed");
  });

  it("signs nothing out when the change is not complete", async () => {
    await call(
      `next=${SETTINGS}&flow=email_change&message=Confirmation+link+accepted.+Please+proceed`,
    );
    exchangeCodeForSession.mockResolvedValue({ error: { message: "verifier missing" } });
    await call(`next=${SETTINGS}&flow=email_change&code=abc`);
    expect(signOut).not.toHaveBeenCalled();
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

describe("retired Google linking and reauthentication flows (OD-06, OD-09)", () => {
  it("are no longer account flows", () => {
    expect(ACCOUNT_FLOWS).toEqual(["email_change"]);
  });

  it("never report a linked account or a confirmed identity", async () => {
    exchangeCodeForSession.mockResolvedValue({ error: { message: "bad code" } });
    for (const flow of ["link", "reauth"]) {
      const { to } = await call(`next=${SETTINGS}&flow=${flow}&code=abc`);
      expect(to).not.toMatch(/google_linked|reauthenticated/);
      expect(to.startsWith("/app/settings")).toBe(false);
    }
  });
});

describe("messages", () => {
  it("has a message for every code the callback produces", () => {
    for (const code of ["email_changed", "email_change_partial"])
      expect(ACCOUNT_NOTICES[code]).toBeTruthy();
    for (const code of ["email_link", "email_browser"]) expect(ACCOUNT_ERRORS[code]).toBeTruthy();
    for (const code of ["google_linked", "reauthenticated"])
      expect(ACCOUNT_NOTICES[code]).toBeUndefined();
  });
});
