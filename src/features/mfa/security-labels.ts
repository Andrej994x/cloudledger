/** Display helpers for Settings → Security (sessions and security activity). */

/** "Chrome on Windows" from a User-Agent header; "Unknown device" when it says nothing useful. */
export function describeUserAgent(ua: string | null | undefined): string {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Chrome\/|CriOS\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : /node|undici|axios|curl|python|go-http/i.test(ua)
              ? "API client"
              : null;
  const os = /Windows/.test(ua)
    ? "Windows"
    : /iPhone|iPad|iOS/.test(ua)
      ? "iOS"
      : /Android/.test(ua)
        ? "Android"
        : /Mac OS X|Macintosh/.test(ua)
          ? "macOS"
          : /CrOS/.test(ua)
            ? "ChromeOS"
            : /Linux/.test(ua)
              ? "Linux"
              : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? "Unknown device";
}

/** Supabase Auth audit actions shown in Settings → Security. */
const ACTIVITY_LABELS: Record<string, string> = {
  login: "Signed in",
  logout: "Signed out",
  user_signedup: "Account created",
  user_modified: "Account details changed",
  user_updated_password: "Password changed",
  user_recovery_requested: "Password reset requested",
  user_reauthenticate_requested: "Verification code requested",
  factor_in_progress: "Authenticator setup started",
  verification_attempted: "Authenticator code entered",
  factor_unenrolled: "Authenticator removed",
  factor_deleted: "Authenticator removed",
  identity_linked: "Sign-in method added",
  identity_unlinked: "Sign-in method removed",
  user_deleted: "Account deleted",
  // CloudLedger's own security events (private.security_events).
  password_failed: "Failed sign-in attempt (wrong password)",
  password_throttled: "Password sign-in paused after repeated failed attempts",
  mfa_failed: "Incorrect authenticator code",
  mfa_throttled: "Authenticator code entry paused after repeated incorrect codes",
  session_revoked: "A session was signed out",
  rate_limited: "An action was paused because it was repeated too often",
};

export function activityLabel(action: string): string {
  return ACTIVITY_LABELS[action] ?? "Account activity";
}
