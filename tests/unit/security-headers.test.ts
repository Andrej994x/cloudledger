import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildCsp, createNonce, TURNSTILE_ORIGIN } from "@/lib/security/csp";
import nextConfig from "../../next.config";

/**
 * Phase 6 security headers: the per-request nonce Content-Security-Policy from the proxy, the
 * cache and referrer rules for authenticated and token-bearing pages, and the static headers
 * from next.config.ts. Supabase is replaced by a fake that records whether it was called.
 */

let supabaseCalls = 0;
let appOrigin = "http://localhost:3000";

vi.mock("@/lib/env/public", () => ({
  appUrl: () => appOrigin,
  isSupabaseConfigured: () => true,
  supabasePublicEnv: () => ({ supabaseUrl: "http://127.0.0.1:54321", supabasePublishableKey: "k" }),
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => {
    supabaseCalls += 1;
    return { auth: { getClaims: async () => ({ data: null }) } };
  },
}));

const req = (path: string) => new NextRequest(new URL(path, "http://localhost:3000"));

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split(";").map((part) => {
      const [name, ...values] = part.trim().split(/\s+/);
      return [name!, values];
    }),
  );
}

beforeEach(() => {
  supabaseCalls = 0;
  appOrigin = "http://localhost:3000";
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NODE_ENV", "production");
});

describe("buildCsp", () => {
  it("allows scripts only by nonce (strict-dynamic), never inline or eval in production", () => {
    const csp = directives(
      buildCsp({ nonce: "abcdefghijklmnop1234", supabaseUrl: "https://x.supabase.co/" }),
    );
    expect(csp.get("script-src")).toEqual([
      "'self'",
      "'nonce-abcdefghijklmnop1234'",
      "'strict-dynamic'",
      TURNSTILE_ORIGIN,
    ]);
    expect(csp.get("script-src")).not.toContain("'unsafe-inline'");
    expect(csp.get("script-src")).not.toContain("'unsafe-eval'");
    expect(csp.get("object-src")).toEqual(["'none'"]);
    expect(csp.get("base-uri")).toEqual(["'none'"]);
    expect(csp.get("frame-ancestors")).toEqual(["'none'"]);
    expect(csp.get("form-action")).toEqual(["'self'"]);
    expect(csp.get("frame-src")).toEqual([TURNSTILE_ORIGIN]);
    // Data can only go to the app and its Supabase project.
    expect(csp.get("connect-src")).toEqual(["'self'", "https://x.supabase.co"]);
    expect(csp.has("upgrade-insecure-requests")).toBe(false);
  });

  it("adds eval and WebSockets only for next dev, and upgrades requests on HTTPS", () => {
    const dev = directives(buildCsp({ nonce: "abcdefghijklmnop1234", development: true }));
    expect(dev.get("script-src")).toContain("'unsafe-eval'");
    expect(dev.get("connect-src")).toEqual(["'self'", "ws:", "wss:"]);
    const prod = directives(buildCsp({ nonce: "abcdefghijklmnop1234", https: true }));
    expect(prod.has("upgrade-insecure-requests")).toBe(true);
  });

  it("rejects a nonce that could inject directives", () => {
    expect(() => buildCsp({ nonce: "x'; script-src *" })).toThrow();
    expect(() => buildCsp({ nonce: "short" })).toThrow();
  });

  it("creates unpredictable 128-bit nonces", () => {
    const a = createNonce();
    const b = createNonce();
    expect(a).not.toBe(b);
    expect(Buffer.from(a, "base64")).toHaveLength(16);
  });
});

describe("proxy security headers", () => {
  it("gives every page a fresh nonce CSP and forwards the same nonce to the render", async () => {
    const { proxy } = await import("@/proxy");
    const first = await proxy(req("/"));
    const second = await proxy(req("/"));
    const csp = first.headers.get("content-security-policy")!;
    const nonce = /'nonce-([^']+)'/.exec(csp)![1]!;
    // Next.js reads the nonce from the forwarded request's CSP header.
    expect(first.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(first.headers.get("x-middleware-request-content-security-policy")).toBe(csp);
    expect(second.headers.get("content-security-policy")).not.toBe(csp);
  });

  it("does not touch Supabase or caching on public pages", async () => {
    const { proxy } = await import("@/proxy");
    for (const path of ["/", "/demo", "/terms", "/demo/costs"]) {
      const res = await proxy(req(path));
      expect(res.headers.get("content-security-policy")).toMatch(/'strict-dynamic'/);
      expect(res.headers.get("cache-control")).toBeNull();
    }
    expect(supabaseCalls).toBe(0);
  });

  it("marks authenticated and authentication pages no-store", async () => {
    const { proxy } = await import("@/proxy");
    for (const path of ["/login", "/signup", "/forgot-password", "/mfa", "/app", "/onboarding"]) {
      const res = await proxy(req(path));
      expect(res.headers.get("cache-control"), path).toMatch(/no-store/);
      expect(res.headers.get("content-security-policy"), path).toMatch(/'nonce-/);
    }
    expect(supabaseCalls).toBeGreaterThan(0);
  });

  it("keeps token-bearing URLs out of Referer headers", async () => {
    const { proxy } = await import("@/proxy");
    for (const path of ["/auth/callback?code=x", "/invite/TEST_ONLY_token", "/reset-password"])
      expect((await proxy(req(path))).headers.get("referrer-policy"), path).toBe("no-referrer");
    expect((await proxy(req("/login"))).headers.get("referrer-policy")).toBeNull();
  });

  it("upgrades insecure requests when the app is served over HTTPS", async () => {
    appOrigin = "https://app.example.com";
    const { proxy } = await import("@/proxy");
    expect((await proxy(req("/"))).headers.get("content-security-policy")).toMatch(
      /upgrade-insecure-requests/,
    );
  });
});

describe("next.config.ts headers", () => {
  it("the development server serves the address the sign-in links use, and no other one", () => {
    // Without it `next dev` at 127.0.0.1 refuses the page its updates and no form becomes usable.
    expect(nextConfig.allowedDevOrigins).toEqual(["127.0.0.1"]);
  });

  it("sends HSTS, framing, sniffing and permissions headers everywhere, and locks API responses", async () => {
    const rules = await nextConfig.headers!();
    const all = new Map(
      rules.find((r) => r.source === "/:path*")!.headers.map((h) => [h.key, h.value]),
    );
    expect(all.get("Strict-Transport-Security")).toBe("max-age=63072000; includeSubDomains");
    expect(all.get("X-Frame-Options")).toBe("DENY");
    expect(all.get("X-Content-Type-Options")).toBe("nosniff");
    expect(all.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(all.get("Permissions-Policy")).toMatch(/camera=\(\).*microphone=\(\).*geolocation=\(\)/);
    const api = new Map(
      rules.find((r) => r.source === "/api/:path*")!.headers.map((h) => [h.key, h.value]),
    );
    expect(api.get("Content-Security-Policy")).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(api.get("Cache-Control")).toBe("no-store");
  });
});
