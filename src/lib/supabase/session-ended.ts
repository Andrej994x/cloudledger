/**
 * The Data API rejects an access token whose Auth session has ended (user deleted or signed
 * out) with this error code: see `public.check_request()` in
 * `supabase/migrations/20261211000200_session_checks.sql`.
 */
export const SESSION_ENDED_CODE = "session_ended";

/** Route that clears an ended session's cookies and returns the visitor to sign-in. */
export const SESSION_ENDED_PATH = "/auth/session-ended";

export function isSessionEnded(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === SESSION_ENDED_CODE
  );
}
