import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O-02: when the proxy refreshes the session and then answers with its own redirect, the
 * redirect carries the rotated session cookies and the cache headers Supabase requires.
 * Supabase is replaced by a fake whose getClaims() rotates the cookies like a real refresh.
 */

let claims: { sub: string } | null = null;
let rotate = true;

vi.mock("@/lib/env/public", () => ({
  appUrl: () => "http://localhost:3000",
  isSupabaseConfigured: () => true,
  supabasePublicEnv: () => ({ supabaseUrl: "http://127.0.0.1:54321", supabasePublishableKey: "k" }),
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    opts: {
      cookies: {
        setAll: (
          c: { name: string; value: string; options: Record<string, unknown> }[],
          h: Record<string, string>,
        ) => void;
      };
    },
  ) => ({
    auth: {
      getClaims: async () => {
        if (rotate)
          opts.cookies.setAll(
            [{ name: "sb-test-auth-token", value: "TEST_ONLY_rotated", options: { path: "/" } }],
            { "Cache-Control": "private, no-cache, no-store, must-revalidate, max-age=0" },
          );
        return { data: claims ? { claims } : null };
      },
    },
  }),
}));

const req = (path: string) =>
  new NextRequest(new URL(path, "http://localhost:3000"), {
    headers: { cookie: "sb-test-auth-token=TEST_ONLY_old" },
  });

beforeEach(() => {
  claims = null;
  rotate = true;
});

describe("proxy session cookies (O-02)", () => {
  it("a signed-in visitor of /login is redirected with the refreshed session", async () => {
    const { proxy } = await import("@/proxy");
    claims = { sub: "00000000-0000-4000-8000-000000000001" };
    const res = await proxy(req("/login"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost:3000/app");
    expect(res.cookies.get("sb-test-auth-token")?.value).toBe("TEST_ONLY_rotated");
    expect(res.headers.get("cache-control")).toMatch(/no-store/);
  });

  it("an unauthenticated visitor of /app is redirected with the cleared/rotated cookies", async () => {
    const { proxy } = await import("@/proxy");
    const res = await proxy(req("/app/inventory"));
    expect(res.headers.get("location")).toBe("http://localhost:3000/login?next=%2Fapp%2Finventory");
    expect(res.cookies.get("sb-test-auth-token")?.value).toBe("TEST_ONLY_rotated");
  });

  it("pass-through responses keep the refreshed cookies, and nothing is invented without a refresh", async () => {
    const { proxy } = await import("@/proxy");
    claims = { sub: "00000000-0000-4000-8000-000000000001" };
    const res = await proxy(req("/app"));
    expect(res.cookies.get("sb-test-auth-token")?.value).toBe("TEST_ONLY_rotated");

    rotate = false;
    const plain = await proxy(req("/login"));
    expect(plain.status).toBe(307);
    expect(plain.cookies.getAll()).toEqual([]);
  });
});
