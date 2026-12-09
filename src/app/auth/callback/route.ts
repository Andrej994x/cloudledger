import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import {
  ACCOUNT_FLOWS,
  oauthErrorCode,
  REAUTH_COOKIE,
  type AccountFlow,
  type AuthFlow,
} from "@/features/auth/oauth";
import { TERMS_VERSION } from "@/lib/legal";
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
 * Redirect URLs carry `flow` (oauth | signup | recovery | email_change | link | reauth) so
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
    return accountFlow(
      request,
      flow as AccountFlow,
      safeNext(url.searchParams.get("next"), "/app/settings"),
      code,
    );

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
    if (flow === "oauth" && url.searchParams.get("terms") === TERMS_VERSION) {
      // The Google button is shown with "By continuing, you agree to the Terms…"; record
      // that acceptance server-side. Failing to record it must not block sign-in.
      try {
        await supabase.rpc("accept_terms", { p_version: TERMS_VERSION, p_method: "google" });
      } catch {
        // Recorded on the next Google sign-in instead.
      }
    }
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
 * as `notice` / `account_error` codes; provider text is never shown.
 *
 * - `email_change`: with `double_confirm_changes`, the first of the two links only returns a
 *   `message` (no code); the second returns a code once the change is complete.
 * - `link`: Google identity linking (`linkIdentity`); the exchange adds the identity.
 * - `reauth`: a fresh Google sign-in before deleting the account. It must be the same
 *   account that started it (cookie set by the browser); otherwise the new session is ended.
 */
async function accountFlow(
  request: NextRequest,
  flow: AccountFlow,
  next: string,
  code: string | null,
) {
  const url = request.nextUrl;
  const origin = url.origin;
  const error = url.searchParams.get("error");
  const errorCode = url.searchParams.get("error_code");
  const fail = (reason: string) => backTo(origin, next, "account_error", reason);

  if (!code) {
    if (flow === "email_change")
      return !error && !errorCode && url.searchParams.get("message")
        ? backTo(origin, next, "notice", "email_change_partial")
        : fail("email_link");
    const cancelled = oauthErrorCode(error, errorCode) === "oauth_cancelled";
    if (flow === "link")
      return fail(
        errorCode === "identity_already_exists"
          ? "identity_in_use"
          : cancelled
            ? "link_cancelled"
            : "link_failed",
      );
    return fail(cancelled ? "reauth_cancelled" : "reauth_failed");
  }

  const supabase = await createClient();
  const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
  if (exchangeError)
    return fail(
      flow === "email_change" ? "email_browser" : flow === "link" ? "link_failed" : "reauth_failed",
    );
  if (flow === "email_change") return backTo(origin, next, "notice", "email_changed");
  if (flow === "link") return backTo(origin, next, "notice", "google_linked");
  return finishReauth(request, supabase, next);
}

async function finishReauth(request: NextRequest, supabase: ServerSupabase, next: string) {
  const origin = request.nextUrl.origin;
  const expected = request.cookies.get(REAUTH_COOKIE)?.value;
  const { data } = await supabase.auth.getClaims();
  const actual = data?.claims?.sub;
  let response: NextResponse;
  if (!expected || !actual || expected !== actual) {
    await supabase.auth.signOut({ scope: "local" });
    response = NextResponse.redirect(new URL("/login?error=reauth_mismatch", origin));
  } else {
    response = backTo(origin, next, "notice", "reauthenticated");
  }
  response.cookies.delete(REAUTH_COOKIE);
  return response;
}
