import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A signed token whose Auth session has ended (account deleted, signed out elsewhere) is
 * rejected by the database with `session_ended`. The app recognises that code and the
 * `/auth/session-ended` route clears the stale cookies, but only for a session that really has
 * ended: a link to the route cannot sign anyone out.
 */

const signOut = vi.fn();
const limit = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { signOut },
    from: () => ({ select: () => ({ limit }) }),
  }),
}));
vi.mock("@/server/workspace", () => ({ ACTIVE_ORG_COOKIE: "cl_org" }));

const { isSessionEnded, SESSION_ENDED_CODE } = await import("@/lib/supabase/session-ended");
const { GET } = await import("@/app/auth/session-ended/route");

const request = () => new NextRequest("http://localhost:3000/auth/session-ended");

beforeEach(() => {
  signOut.mockReset().mockResolvedValue({ error: null });
  limit.mockReset();
});

describe("isSessionEnded", () => {
  it("matches only the session_ended code", () => {
    expect(isSessionEnded({ code: SESSION_ENDED_CODE, message: "x" })).toBe(true);
    expect(isSessionEnded(Object.assign(new Error("x"), { code: "session_ended" }))).toBe(true);
    for (const other of [null, undefined, "session_ended", { code: "42501" }, new Error("x")])
      expect(isSessionEnded(other)).toBe(false);
  });
});

describe("GET /auth/session-ended", () => {
  it("signs out an ended session and asks for a new sign-in", async () => {
    limit.mockResolvedValue({ data: null, error: { code: "session_ended" } });
    const res = await GET(request());
    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://localhost:3000/login?error=session_ended");
    expect(res.headers.get("set-cookie")).toMatch(/cl_org=;/);
  });

  it("leaves an active session alone", async () => {
    limit.mockResolvedValue({ data: [{ id: "p" }], error: null });
    const res = await GET(request());
    expect(signOut).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toBe("http://localhost:3000/app");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("does not sign out on other errors", async () => {
    limit.mockResolvedValue({ data: null, error: { code: "PGRST301", message: "JWT expired" } });
    await GET(request());
    expect(signOut).not.toHaveBeenCalled();
  });
});
