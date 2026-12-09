import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

/**
 * Session refresh + coarse route gating. This is a UX layer only: every Server Function,
 * Route Handler and database query re-checks authorization (RLS is the source of truth).
 */
const AUTH_PAGES = ["/login", "/signup", "/forgot-password"];

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const { response, userId, withSession } = await updateSession(request);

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
      return withSession(NextResponse.redirect(url));
    }
  }
  if (userId && AUTH_PAGES.includes(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/app";
    url.search = "";
    return withSession(NextResponse.redirect(url));
  }
  return response;
}

export const config = {
  matcher: [
    // Authenticated areas and auth pages; the public site, /demo and static assets never
    // need a session.
    "/app/:path*",
    "/onboarding/:path*",
    "/mfa",
    "/login",
    "/signup",
    "/forgot-password",
    "/reset-password",
    "/auth/:path*",
    "/invite/:path*",
  ],
};
