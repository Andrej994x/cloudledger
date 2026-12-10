import "server-only";
import { redirect } from "next/navigation";
import { safeNext } from "@/lib/safe-next";
import type { ServerSupabase } from "@/lib/supabase/server";

/** Acceptance screen for the current Terms of Service and Privacy Policy. */
export const ACCEPT_TERMS_PATH = "/accept-terms";

export function acceptTermsPath(next: string): string {
  return `${ACCEPT_TERMS_PATH}?next=${encodeURIComponent(safeNext(next))}`;
}

/**
 * Whether the signed-in user has accepted the current Terms version (`public.terms_status`,
 * which reads the server-side definition). Throws when the database cannot answer: callers
 * must not treat an error as acceptance.
 */
export async function hasAcceptedTerms(supabase: ServerSupabase): Promise<boolean> {
  const { data, error } = await supabase.rpc("terms_status").maybeSingle();
  if (error) throw error;
  return data?.accepted === true;
}

/**
 * Product access needs the current Terms accepted (OD-03). The database enforces the same
 * rule on organization data and on joining an organization (`private.terms_accepted`); this
 * sends the user to the acceptance screen instead of an empty product.
 */
export async function requireTermsAccepted(supabase: ServerSupabase, next: string) {
  if (!(await hasAcceptedTerms(supabase))) redirect(acceptTermsPath(next));
}
