import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { ACCOUNT_FLOWS, oauthErrorCode, type AuthFlow } from "@/features/auth/oauth";
import { safeNext } from "@/lib/safe-next";
import { createClient, type ServerSupabase } from "@/lib/supabase/server";

const OTP_TYPES: readonly EmailOtpType[] = [
  "signup",
  "invite",
  "magiclink",
  "recovery",
  "email_change",
  "email",
];
const FLOWS: readonly AuthFlow[] = ["oauth", "signup", "recovery", ...ACCOUNT_FLOWS];

function redirectTo(origin: string, path: string, params: Record<string, string>, next: string) {
  const target = new URL(path, origin);
  for (const [k, v] of Object.entries(params)) target.searchParams.set(k, v);
  if (next !== "/app") target.searchParams.set("next", next);
  return NextResponse.redirect(target);
}

/**
 * Completes email verification, password recovery and OAuth sign-in (Google). Supports the
 * PKCE `code` exchange (default; the code verifier is in a cookie set by the browser that
 * started the flow) and `token_hash` links (custom email templates). `next` is restricted to
 * same-site paths and kept when a flow fails, so invitations and onboarding survive a retry.
 *
 * Redirect URLs carry `flow` (oauth | signup | recovery | email_change) so
 * each failure is explained where the user can act on it. `error=access_denied` means "cancelled" only for OAuth: Supabase
 * Auth uses the same code for expired or already-used email links.
 */
export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const origin = url.origin;
  const next = safeNext(url.searchParams.get("next"));
  const rawFlow = url.searchParams.get("flow") as AuthFlow | null;
  const flow = rawFlow && FLOWS.includes(rawFlow) ? rawFlow : null;
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;

  if (flow && (ACCOUNT_FLOWS as readonly string[]).includes(flow))
    return accountFlow(request, safeNext(url.searchParams.get("next"), "/app/settings"), code);

  const failed = (kind: "link" | "exchange") => {
    if (flow === "oauth") return redirectTo(origin, "/login", { error: "oauth" }, next);
    if (flow === "signup")
      // A code is only issued after Supabase Auth has verified the email, so a failed
      // exchange (link opened in another browser) still means the address is verified.
      return kind === "exchange"
        ? redirectTo(origin, "/login", { notice: "verified" }, next)
        : redirectTo(origin, "/verify-email", { error: "link" }, next);
    if (flow === "recovery")
      return redirectTo(
        origin,
        "/forgot-password",
        { error: kind === "exchange" ? "browser" : "link" },
        "/app",
      );
    return redirectTo(origin, "/login", { error: "link" }, next);
  };

  const providerError = url.searchParams.get("error") ?? url.searchParams.get("error_code");
  if (providerError && !code) {
    if (flow === "oauth") {
      const reason =
        oauthErrorCode(url.searchParams.get("error"), url.searchParams.get("error_code")) ??
        "oauth";
      return redirectTo(origin, "/login", { error: reason }, next);
    }
    return failed("link");
  }

  const supabase = await createClient();
  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) return failed("exchange");
    // Terms are never recorded here (OD-03): a URL parameter is not an acceptance. A user
    // without a current acceptance is sent to /accept-terms by the app before any product page.
    if (flow === "signup") return redirectTo(origin, "/auth/verified", {}, next);
    return continueTo(supabase, origin, next);
  }

  if (flow !== "oauth" && tokenHash && type && OTP_TYPES.includes(type)) {
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (!error) return continueTo(supabase, origin, next);
  }
  return failed("link");
}

/**
 * Google sign-in and emailed links (password recovery included) are the first step only: an
 * account with an authenticator verifies a code next, then continues to `next`. Supabase Auth
 * refuses to change the password of such an account from the aal1 recovery session
 * (`insufficient_aal`), so recovery goes `/mfa` → `/reset-password`, never around it.
 */
async function continueTo(supabase: ServerSupabase, origin: string, next: string) {
  if (await mfaPending(supabase))
    return NextResponse.redirect(new URL(`/mfa?next=${encodeURIComponent(next)}`, origin));
  return NextResponse.redirect(new URL(next, origin));
}

/**
 * The new session belongs to an account with an authenticator and still needs its code.
 * (Accounts that must set one up first are sent to `/mfa` by the app layout.)
 */
async function mfaPending(supabase: ServerSupabase): Promise<boolean> {
  const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  return data?.nextLevel === "aal2" && data.currentLevel !== "aal2";
}

/** `next` with one extra query parameter, as a redirect on this origin. */
function backTo(origin: string, next: string, key: string, value: string) {
  const target = new URL(next, origin);
  target.searchParams.set(key, value);
  return NextResponse.redirect(target);
}

/**
 * Callbacks started from Account settings. Outcomes go back to `next` (the settings page)
 * as `notice` / `account_error` codes; provider text is never shown. The only one is
 * `email_change`: with `double_confirm_changes`, the first of the two links only returns a
 * `message` (no code); the second returns a code once the change is complete.
 */
async function accountFlow(request: NextRequest, next: string, code: string | null) {
  const url = request.nextUrl;
  const origin = url.origin;
  const error = url.searchParams.get("error");
  const errorCode = url.searchParams.get("error_code");
  const fail = (reason: string) => backTo(origin, next, "account_error", reason);

  if (!code)
    return !error && !errorCode && url.searchParams.get("message")
      ? backTo(origin, next, "notice", "email_change_partial")
      : fail("email_link");

  const supabase = await createClient();
  const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
  if (exchangeError) return fail("email_browser");
  // OD-13: the database already refuses data to every session created before the change
  // (private.session_cutoffs); also revoke their refresh tokens through Supabase Auth. This new
  // session stays signed in. A failure here leaves the database refusal in place.
  try {
    await supabase.auth.signOut({ scope: "others" });
  } catch {
    // Data access by the other sessions is refused regardless.
  }
  return backTo(origin, next, "notice", "email_changed");
}
