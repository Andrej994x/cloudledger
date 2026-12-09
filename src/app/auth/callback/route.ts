import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { oauthErrorCode, type AuthFlow } from "@/features/auth/oauth";
import { TERMS_VERSION } from "@/lib/legal";
import { safeNext } from "@/lib/safe-next";
import { createClient } from "@/lib/supabase/server";

const OTP_TYPES: readonly EmailOtpType[] = [
  "signup",
  "invite",
  "magiclink",
  "recovery",
  "email_change",
  "email",
];
const FLOWS: readonly AuthFlow[] = ["oauth", "signup", "recovery"];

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
 * Redirect URLs carry `flow` (oauth | signup | recovery) so each failure is explained where
 * the user can act on it. `error=access_denied` means "cancelled" only for OAuth: Supabase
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
    return NextResponse.redirect(new URL(next, origin));
  }

  if (flow !== "oauth" && tokenHash && type && OTP_TYPES.includes(type)) {
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (!error) return NextResponse.redirect(new URL(next, origin));
  }
  return failed("link");
}
