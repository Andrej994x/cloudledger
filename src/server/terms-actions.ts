"use server";

import { redirect } from "next/navigation";
import { TERMS_VERSION } from "@/lib/legal";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";

export type AcceptTermsResult = { ok: true } | { ok: false; error: string };

/**
 * Records the signed-in user's acceptance of the current Terms on the acceptance screen.
 * The box must have been ticked (re-checked here: Server Functions are reachable by direct
 * POST). The database accepts only the current version (`public.accept_terms`). Nothing is
 * reported as accepted unless the database confirmed it.
 */
export async function acceptTerms(accepted: unknown): Promise<AcceptTermsResult> {
  if (accepted !== true)
    return { ok: false, error: "Tick the box to accept the Terms of Service and Privacy Policy." };
  const supabase = await createClient();
  const user = await getAuthenticatedUser(supabase);
  if (!user) redirect("/login");
  try {
    const { error } = await supabase.rpc("accept_terms", { p_version: TERMS_VERSION });
    if (error)
      return {
        ok: false,
        error:
          error.code === "22023"
            ? "The Terms changed while this page was open. Reload the page and review them again."
            : "Your acceptance could not be saved. Nothing was recorded. Try again.",
      };
  } catch {
    return {
      ok: false,
      error: "Your acceptance could not be saved. Nothing was recorded. Try again.",
    };
  }
  return { ok: true };
}
