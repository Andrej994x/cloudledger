/**
 * Clock drift checks for TOTP (two-step verification).
 *
 * Supabase Auth accepts a TOTP code for the current 30-second step and one step either side.
 * Authenticator apps take their time from the phone network, so a server clock that is more
 * than ~30 seconds off makes valid codes fail. Local Supabase runs in Docker, whose clock
 * follows the host: an unsynchronized development machine breaks MFA enrollment and sign-in
 * while automated tests (which compute codes from that same clock) still pass.
 */

/** Drift above this is reported: well inside the ±30 s Supabase Auth tolerates. */
export const CLOCK_DRIFT_LIMIT_SECONDS = 10;

/** Seconds from an HTTP `Date` header, or null when it is missing or malformed. */
export function parseHttpDate(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/**
 * Offset of a clock against a reference reading, in seconds (positive: the clock is ahead).
 * `sentAt` and `receivedAt` bracket the request on the local clock; the remote `Date` header
 * was produced somewhere in between, so the midpoint is the best local estimate.
 */
export function offsetSeconds(sentAtMs: number, receivedAtMs: number, remoteSeconds: number) {
  const localMid = (sentAtMs + receivedAtMs) / 2 / 1000;
  return Math.round(localMid - remoteSeconds);
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

export type ClockAssessment =
  | { status: "ok"; driftSeconds: number; message: string }
  | { status: "drift"; driftSeconds: number; message: string }
  | { status: "unknown"; message: string };

/**
 * Compares a clock (offsets of the clock under test against several reference servers) with
 * the limit. `label` names the clock in the message ("This computer", "Local Supabase").
 */
export function assessClock(
  label: string,
  offsets: number[],
  limit = CLOCK_DRIFT_LIMIT_SECONDS,
): ClockAssessment {
  const drift = median(offsets);
  if (drift === null)
    return { status: "unknown", message: `${label}: no time reference could be reached.` };
  if (Math.abs(drift) <= limit)
    return {
      status: "ok",
      driftSeconds: drift,
      message: `${label} is within ${Math.abs(drift)} s of internet time.`,
    };
  const direction = drift > 0 ? "ahead of" : "behind";
  return {
    status: "drift",
    driftSeconds: drift,
    message:
      `${label} is ${Math.abs(drift)} s ${direction} internet time. Authenticator codes ` +
      `are accepted only within ±30 s, so two-step verification fails. Synchronize the clock ` +
      `automatically (Windows: Settings → Time & language → Date & time → Sync now; do not ` +
      `type the time by hand, it is only minute-accurate), then check again.`,
  };
}
