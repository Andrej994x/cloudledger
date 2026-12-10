import { appUrl } from "@/lib/env/public";

/** What a callback is completing; decides where failures are explained. */
export type AuthFlow = "oauth" | "signup" | "recovery" | AccountFlow;

/**
 * Callbacks started from Account settings (signed-in user); outcomes return there. Google
 * linking and Google "reauthentication" were removed in R1 (OD-06, OD-09).
 */
export type AccountFlow = "email_change";
export const ACCOUNT_FLOWS: readonly AccountFlow[] = ["email_change"];

/** Where Supabase Auth sends the browser back to after email links and OAuth sign-in. */
export function callbackUrl(next: string, flow?: AuthFlow, extra?: { terms?: string }): string {
  const params = new URLSearchParams({ next });
  if (flow) params.set("flow", flow);
  if (extra?.terms) params.set("terms", extra.terms);
  return `${appUrl()}/auth/callback?${params.toString()}`;
}

/** Messages for the `?error=` codes the callback route and OAuth redirects produce. */
export const CALLBACK_ERRORS: Record<string, string> = {
  link: "That link is invalid, has expired or was already used. Request a new one.",
  auth: "Sign-in could not be completed. Try again.",
  oauth_cancelled: "Sign-in was cancelled. Choose an account to continue, or use your email.",
  oauth: "Sign-in with your provider could not be completed. Try again or use your email.",
  session_ended: "Your session has ended. Sign in again to continue.",
};

/** Messages for `?notice=` codes: outcomes that are not errors. */
export const CALLBACK_NOTICES: Record<string, string> = {
  signed_out_everywhere: "You were signed out on every device.",
  verified: "Your email address is verified. Sign in to continue.",
  password_updated: "Your password was changed. Sign in with your new password.",
  account_deleted: "Your account was deleted. Thank you for using CloudLedger.",
};

/** Messages for the `?notice=` codes the callback sets on Account settings. */
export const ACCOUNT_NOTICES: Record<string, string> = {
  email_changed: "Your email address was changed. Use it the next time you sign in.",
  email_change_partial:
    "Confirmation accepted. Open the link sent to your other email address to finish the change.",
};

/** Messages for the `?account_error=` codes the callback sets on Account settings. */
export const ACCOUNT_ERRORS: Record<string, string> = {
  email_link:
    "That email change link is invalid, has expired or was already used. Request the change again.",
  email_browser:
    "Open the confirmation link in the browser where you requested the change, then check your email address here.",
};

/**
 * Maps an OAuth error returned by Supabase Auth (`error` / `error_code`, from the query
 * string or the URL fragment) to one of the codes above. Provider text such as
 * `error_description` is never shown: it is not ours to render and may leak details.
 */
export function oauthErrorCode(error: string | null, errorCode: string | null): string | null {
  if (!error && !errorCode) return null;
  return error === "access_denied" || errorCode === "access_denied" ? "oauth_cancelled" : "oauth";
}

/** Seconds to wait from a Supabase "you can only request this after N seconds" error. */
export function retryAfterSeconds(message: string | undefined, fallback = 60): number {
  const m = /after (\d+) seconds?/i.exec(message ?? "");
  return m ? Math.max(1, Number(m[1])) : fallback;
}

/** Seconds before another email may be requested; matches `[auth.email] max_frequency`. */
export const RESEND_COOLDOWN_SECONDS = 60;
