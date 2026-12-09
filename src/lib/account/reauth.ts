/**
 * Recent-authentication rule for sensitive account actions. `public.delete_own_account`
 * enforces the same window in the database from the access token's `amr` claim; the app
 * uses this copy only to decide which step to show.
 */
export const REAUTH_WINDOW_SECONDS = 10 * 60;

type AmrEntry = { method?: unknown; timestamp?: unknown };

/** Newest sign-in time (seconds since the epoch) in an `amr` claim, or null. */
export function lastAuthenticatedAt(amr: unknown): number | null {
  if (!Array.isArray(amr)) return null;
  let newest: number | null = null;
  for (const entry of amr as AmrEntry[]) {
    const t = entry?.timestamp;
    if (typeof t === "number" && Number.isFinite(t) && (newest === null || t > newest)) newest = t;
  }
  return newest;
}

/** True when the session's newest sign-in is within the window. */
export function isRecentlyAuthenticated(
  amr: unknown,
  nowSeconds = Math.floor(Date.now() / 1000),
  windowSeconds = REAUTH_WINDOW_SECONDS,
): boolean {
  const at = lastAuthenticatedAt(amr);
  return at !== null && at >= nowSeconds - windowSeconds && at <= nowSeconds + 60;
}
