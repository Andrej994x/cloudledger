import { OFFLINE, TOO_MANY } from "@/features/auth/form-kit";

/** Issuer shown in authenticator apps (Microsoft Authenticator, Google Authenticator, ...). */
export const TOTP_ISSUER = "CloudLedger";

/** Code typed by the user: six digits, spaces ignored. */
export function normalizeTotpCode(value: string): string {
  return value.replace(/\D/g, "").slice(0, 6);
}

export function isCompleteTotpCode(value: string): boolean {
  return /^\d{6}$/.test(value);
}

/**
 * Setup key in groups of four for typing into an authenticator app. Only ever rendered to
 * the user who is enrolling; never logged or sent anywhere.
 */
export function formatSetupKey(secret: string): string {
  return (
    secret
      .replace(/[^A-Z2-7]/gi, "")
      .toUpperCase()
      .match(/.{1,4}/g)
      ?.join(" ") ?? ""
  );
}

export const MFA_THROTTLED =
  "Too many incorrect codes. Code entry is paused for up to 15 minutes; then enter the newest code from your authenticator app.";

/** Supabase Auth error → message; provider text is never shown. */
export function mfaErrorMessage(error: { code?: string; status?: number } | null): string {
  if (!error) return OFFLINE;
  switch (error.code) {
    case "mfa_verification_failed":
    case "mfa_verification_rejected":
      return "That code did not work. Enter the newest code from your authenticator app; if it keeps failing, check that your phone's clock is set automatically.";
    case "mfa_challenge_expired":
      return "The code request expired. Enter the newest code again.";
    case "mfa_ip_address_mismatch":
      return "Your network changed during verification. Enter the newest code again.";
    case "mfa_factor_not_found":
      return "This authenticator is no longer on your account. Reload the page.";
    case "mfa_factor_name_conflict":
      return "You already have an authenticator with this name. Choose another name.";
    case "too_many_enrolled_mfa_factors":
      return "You have reached the maximum number of authenticators. Remove one first.";
    case "insufficient_aal":
      return "Verify with your authenticator app first, then try again.";
    case "mfa_totp_enroll_not_enabled":
    case "mfa_totp_verify_not_enabled":
      return "Authenticator apps are not enabled on this server. Contact your administrator.";
    case "over_request_rate_limit":
      return TOO_MANY;
  }
  // 429 without over_request_rate_limit: the MFA Verification Attempt hook paused code entry for
  // this account after repeated wrong codes (supabase/migrations/20261213000100_auth_hardening.sql).
  if (error.status === 429) return MFA_THROTTLED;
  if (error.status && error.status >= 500)
    return "Verification is temporarily unavailable. Try again shortly.";
  return "The authenticator could not be verified. Try again.";
}
