"use client";

import { hasRecentSecondFactor, requestStepUp } from "@/lib/mfa/step-up";
import { createClient } from "@/lib/supabase/client";

/**
 * Asks for an authenticator code unless one was verified within the step-up window. Used
 * before changes that Supabase Auth itself authorizes (removing an authenticator needs aal2
 * there, not a recent code), so CloudLedger adds the fresher check in front of them.
 */
export async function ensureRecentMfa(): Promise<boolean> {
  const { data } = await createClient().auth.getClaims();
  if (hasRecentSecondFactor(data?.claims as { aal?: unknown; amr?: unknown } | undefined))
    return true;
  return requestStepUp();
}
