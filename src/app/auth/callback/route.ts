import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { oauthErrorCode } from "@/features/auth/oauth";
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

/** Back to the sign-in page with an error code, keeping a non-default destination. */
function toLogin(origin: string, error: string, next: string) {
  const target = new URL("/login", origin);
  target.searchParams.set("error", error);
  if (next !== "/app") target.searchParams.set("next", next);
  return NextResponse.redirect(target);
}

/**
 * Completes email confirmation, password recovery and OAuth sign-in (Google). Supports the
 * PKCE `code` exchange (default; the code verifier is in a cookie set by the browser client
 * that started the flow) and `token_hash` links (custom email templates). The `next`
 * destination is restricted to same-site paths.
 *
 * OAuth sign-ins carry `flow=oauth` in their redirect URL. That is what lets an
 * `error=access_denied` be read as "the user cancelled at the provider": Supabase Auth uses
 * the same error for expired email links, which must keep their own message.
 */
export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const next = safeNext(url.searchParams.get("next"));
  const oauth = url.searchParams.get("flow") === "oauth";
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;

  const providerError = url.searchParams.get("error") ?? url.searchParams.get("error_code");
  if (providerError && !code) {
    const reason = oauth
      ? (oauthErrorCode(url.searchParams.get("error"), url.searchParams.get("error_code")) ??
        "oauth")
      : "link";
    return toLogin(url.origin, reason, next);
  }

  const supabase = await createClient();
  let ok = false;
  if (code) {
    ok = !(await supabase.auth.exchangeCodeForSession(code)).error;
  } else if (!oauth && tokenHash && type && OTP_TYPES.includes(type)) {
    ok = !(await supabase.auth.verifyOtp({ type, token_hash: tokenHash })).error;
  }

  if (ok) return NextResponse.redirect(new URL(next, url.origin));
  return toLogin(url.origin, oauth ? "oauth" : "link", next);
}
