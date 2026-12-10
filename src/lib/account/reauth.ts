/**
 * Recent-authentication rule for sensitive account actions (OD-09). `public.delete_own_account`
 * enforces the same rule in the database (`private.recent_sign_in`, migration
 * 20261214000100); the app uses this copy only to decide which step to show.
 *
 * Only sign-ins that prove the user count: `password` (the password was entered) and `otp` (a
 * code or link emailed to the account address; Supabase Auth records email codes, magic links
 * and recovery links as `otp`). A Google sign-in (`oauth`) does not count: Google may reuse an
 * existing Google session without asking for credentials, and Supabase Auth does not record
 * when Google last authenticated the user.
 */
export const REAUTH_WINDOW_SECONDS = 10 * 60;

/** `amr` methods that confirm the user for a sensitive action. */
export const CONFIRMING_METHODS: readonly string[] = ["password", "otp"];

type AmrEntry = { method?: unknown; timestamp?: unknown };

/**
 * Newest sign-in time (seconds since the epoch) in an `amr` claim among `methods`, or null.
 * Defaults to the confirming methods.
 */
export function lastAuthenticatedAt(
  amr: unknown,
  methods: readonly string[] = CONFIRMING_METHODS,
): number | null {
  if (!Array.isArray(amr)) return null;
  let newest: number | null = null;
  for (const entry of amr as AmrEntry[]) {
    const t = entry?.timestamp;
    if (typeof entry?.method !== "string" || !methods.includes(entry.method)) continue;
    if (typeof t === "number" && Number.isFinite(t) && (newest === null || t > newest)) newest = t;
  }
  return newest;
}

/** True when a sign-in time (seconds since the epoch) is within the window. */
export function isRecentSignInAt(
  at: number | null | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
  windowSeconds = REAUTH_WINDOW_SECONDS,
): boolean {
  return typeof at === "number" && at >= nowSeconds - windowSeconds && at <= nowSeconds + 60;
}

/** True when the session's newest confirming sign-in is within the window. */
export function isRecentlyAuthenticated(
  amr: unknown,
  nowSeconds = Math.floor(Date.now() / 1000),
  windowSeconds = REAUTH_WINDOW_SECONDS,
): boolean {
  return isRecentSignInAt(lastAuthenticatedAt(amr), nowSeconds, windowSeconds);
}
