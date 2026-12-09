import "server-only";
import { hasRecentSecondFactor, STEP_UP_CODE } from "@/lib/mfa/step-up";
import type { ServerSupabase } from "@/lib/supabase/server";

export interface MfaStatus {
  /** Assurance level of the current access token. */
  aal: "aal1" | "aal2";
  /** Organization data needs aal2: the user has an authenticator or a real organization. */
  required: boolean;
  hasVerifiedFactor: boolean;
  realMemberships: number;
}

/**
 * MFA state of the caller from `public.mfa_status()`, the same rules the database applies
 * to every query (`private.mfa_satisfied`). Throws on errors (including an ended session),
 * so callers fall through to their existing error handling.
 */
export async function getMfaStatus(supabase: ServerSupabase): Promise<MfaStatus | null> {
  const { data, error } = await supabase.rpc("mfa_status").maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    aal: data.aal === "aal2" ? "aal2" : "aal1",
    required: data.mfa_required,
    hasVerifiedFactor: data.has_verified_factor,
    realMemberships: data.real_memberships,
  };
}

/** The caller must verify (or enroll) an authenticator before seeing organization data. */
export function needsMfa(status: MfaStatus | null): boolean {
  return !!status && status.required && status.aal !== "aal2";
}

/** `/mfa` with a same-site return path. */
export function mfaPath(next = "/app"): string {
  return next === "/app" ? "/mfa" : `/mfa?next=${encodeURIComponent(next)}`;
}

/**
 * For server code that acts for a user with the secret key (Azure consent callbacks,
 * connection checks): the user's own token must be aal2, as it would have to be for the
 * same data through RLS. `getClaims()` verifies the token's signature.
 */
export async function hasAal2(supabase: ServerSupabase): Promise<boolean> {
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims) return false;
  return (data.claims as { aal?: unknown }).aal === "aal2";
}

/** Result of a server action refused for want of a recent authenticator code. */
export const STEP_UP_RESULT = {
  ok: false,
  error: "Confirm with your authenticator app to continue.",
  stepUp: true,
} as const;

/**
 * Cheap pre-check before slow or external work (Azure validation): the token's last
 * authenticator verification is within the step-up window. The database repeats the check in
 * the transaction that makes the change (`private.require_recent_mfa`).
 */
export async function hasRecentMfa(supabase: ServerSupabase): Promise<boolean> {
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims) return false;
  return hasRecentSecondFactor(data.claims as { aal?: unknown; amr?: unknown });
}

export function isStepUpError(error: { message?: string } | null | undefined): boolean {
  return error?.message === STEP_UP_CODE;
}
