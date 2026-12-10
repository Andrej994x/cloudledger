import { NextResponse, type NextRequest } from "next/server";
import { appUrl } from "@/lib/env/public";
import { buildCsp, createNonce } from "@/lib/security/csp";
import { updateSession } from "@/lib/supabase/proxy";

/**
 * Runs on every page request:
 *
 * 1. Content-Security-Policy with a fresh nonce (src/lib/security/csp.ts). Next.js reads the
 *    nonce from the request's CSP header and puts it on its own scripts; the root layout passes
 *    it to next-themes. Every page is therefore rendered per request.
 * 2. On authenticated areas and authentication pages only: session refresh and coarse route
 *    gating — a UX layer; every Server Function, Route Handler and database query re-checks
 *    authorization (RLS is the source of truth) — and headers that keep their responses out of
 *    caches and their URLs (one-time codes, invitation tokens) out of Referer headers.
 */
const AUTH_PAGES = ["/login", "/signup", "/forgot-password"];

function needsSession(pathname: string): boolean {
  return (
    pathname === "/app" ||
    pathname.startsWith("/app/") ||
    pathname === "/onboarding" ||
    pathname.startsWith("/onboarding/") ||
    pathname === "/mfa" ||
    AUTH_PAGES.includes(pathname) ||
    pathname === "/reset-password" ||
    pathname === "/accept-terms" ||
    pathname.startsWith("/auth/") ||
    pathname.startsWith("/invite/")
  );
}

/** Pages whose URL can carry a one-time code or token. */
function carriesToken(pathname: string): boolean {
  return (
    pathname.startsWith("/auth/") ||
    pathname.startsWith("/invite/") ||
    pathname === "/reset-password"
  );
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const nonce = createNonce();
  const csp = buildCsp({
    nonce,
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    development: process.env.NODE_ENV === "development",
    https: appUrl().startsWith("https://"),
  });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy", csp);

  const finish = <R extends NextResponse>(res: R, sensitive: boolean): R => {
    res.headers.set("Content-Security-Policy", csp);
    if (sensitive) {
      res.headers.set("Cache-Control", "private, no-store, max-age=0");
      if (carriesToken(pathname)) res.headers.set("Referrer-Policy", "no-referrer");
    }
    return res;
  };

  if (!needsSession(pathname))
    return finish(NextResponse.next({ request: { headers: requestHeaders } }), false);

  const { response, userId, withSession } = await updateSession(request, requestHeaders);

  if (
    pathname === "/app" ||
    pathname.startsWith("/app/") ||
    pathname.startsWith("/onboarding") ||
    pathname === "/mfa"
  ) {
    if (!userId) {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      url.search = "";
      url.searchParams.set("next", `${pathname}${search}`);
      return finish(withSession(NextResponse.redirect(url)), true);
    }
  }
  if (userId && AUTH_PAGES.includes(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/app";
    url.search = "";
    return finish(withSession(NextResponse.redirect(url)), true);
  }
  return finish(response, true);
}

export const config = {
  matcher: [
    // Every page. Static files, image optimization, metadata files and API routes (JSON, with
    // their own headers in next.config.ts) are left out.
    "/((?!_next/static|_next/image|api/|favicon.ico|icon.svg|robots.txt|sitemap.xml|opengraph-image).*)",
  ],
};
