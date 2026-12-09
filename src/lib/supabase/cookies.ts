import { appUrl } from "@/lib/env/public";

/**
 * Attributes of the Supabase session cookies (`sb-*-auth-token`), shared by the browser, server
 * and proxy clients so a refresh never rewrites them with different attributes.
 *
 * - `SameSite=Lax`: not sent on cross-site subrequests or form posts (CSRF).
 * - `Secure` whenever the app is served over HTTPS, so the session never travels in clear text.
 * - Not `HttpOnly`: the browser client reads the session to call Supabase Auth (MFA, password
 *   and email changes) — @supabase/ssr's documented design. Script injection is contained by
 *   the nonce-based Content-Security-Policy instead (src/lib/security/csp.ts).
 */
export function sessionCookieOptions() {
  return {
    path: "/",
    sameSite: "lax" as const,
    secure: appUrl().startsWith("https://"),
  };
}
