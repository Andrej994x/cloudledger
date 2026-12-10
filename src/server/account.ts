"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AVATAR_BUCKET } from "@/lib/account/avatar";
import { isRecentlyAuthenticated } from "@/lib/account/reauth";
import { createClient } from "@/lib/supabase/server";
import { getMfaStatus, hasRecentMfa, isStepUpError, STEP_UP_RESULT } from "@/server/mfa";
import { ACTIVE_ORG_COOKIE } from "@/server/workspace";

/**
 * Server Functions for Account settings. Each one re-verifies the caller with Supabase Auth
 * (Server Functions are reachable by direct POST). The database enforces the same rules
 * again: `delete_own_account` checks a recent confirming sign-in (password or emailed code,
 * or a recent authenticator code with MFA), the typed email and last-owner status.
 * Sign-in methods cannot be linked or unlinked (manual linking is off, OD-06).
 */

export type AccountActionResult = {
  error?: string;
  /** Lets the dialog show the right step: sign in again, transfer ownership, retype. */
  code?: "reauth" | "last_owner" | "confirm" | "failed";
  /** A recent authenticator code is needed (step-up); the dialog asks for one and retries. */
  stepUp?: true;
};

const FAILED = "Something went wrong. Nothing was deleted. Try again.";

/**
 * Permanently deletes the signed-in account. Requires a password or emailed-code sign-in
 * within the last 10 minutes (a Google sign-in does not count, OD-09), or with MFA a recent
 * authenticator code; the account email typed as
 * confirmation, and no organization where the user is the last owner while others remain.
 * Profile pictures are removed through the Storage API first (Storage forbids deleting its
 * rows with SQL); then `delete_own_account` deletes organizations the user is the only
 * member of, the remaining memberships and the user. The session cookies are cleared.
 */
export async function deleteAccount(confirmEmail: unknown): Promise<AccountActionResult> {
  if (typeof confirmEmail !== "string" || confirmEmail.length > 320)
    return { code: "confirm", error: "Type your email address to confirm." };

  const supabase = await createClient();
  const [{ data: userData }, { data: claimsData }] = await Promise.all([
    supabase.auth.getUser(),
    supabase.auth.getClaims(),
  ]);
  const user = userData.user;
  const claims = claimsData?.claims;
  if (!user || !claims || claims.sub !== user.id) redirect("/login");

  if (confirmEmail.trim().toLowerCase() !== (user.email ?? "").toLowerCase())
    return { code: "confirm", error: "This does not match your email address." };
  // With MFA, a recent authenticator code (step-up) is the confirmation; otherwise a recent
  // sign-in. Checked before anything is removed; the database checks again
  // (public.delete_own_account).
  const mfa = await getMfaStatus(supabase).catch(() => null);
  if (!mfa) return { code: "failed", error: FAILED };
  if (mfa.required) {
    if (!(await hasRecentMfa(supabase))) return { error: STEP_UP_RESULT.error, stepUp: true };
  } else if (!isRecentlyAuthenticated(claims.amr))
    return { code: "reauth", error: "Confirm it is you again to delete your account." };

  const { data: owned, error: checkError } = await supabase.rpc("account_deletion_check");
  if (checkError) return { code: "failed", error: FAILED };
  const blocking = (owned ?? []).filter((o) => o.blocking);
  if (blocking.length > 0)
    return {
      code: "last_owner",
      error: `You are the only owner of ${blocking.map((o) => o.name).join(", ")}. Make another member an owner first.`,
    };

  const avatars = supabase.storage.from(AVATAR_BUCKET);
  const { data: files, error: listError } = await avatars.list(user.id, { limit: 100 });
  if (listError) return { code: "failed", error: FAILED };
  if (files.length > 0) {
    const { error: removeError } = await avatars.remove(files.map((f) => `${user.id}/${f.name}`));
    if (removeError) return { code: "failed", error: FAILED };
  }

  const { error } = await supabase.rpc("delete_own_account", { p_confirm_email: confirmEmail });
  if (error) {
    if (isStepUpError(error)) return { error: STEP_UP_RESULT.error, stepUp: true };
    if (error.message.includes("reauthentication_required"))
      return { code: "reauth", error: "Confirm it is you again to delete your account." };
    if (error.message.includes("confirmation_mismatch"))
      return { code: "confirm", error: "This does not match your email address." };
    if (error.message.includes("last_owner"))
      return {
        code: "last_owner",
        error: "You are the only owner of an organization with other members.",
      };
    return { code: "failed", error: FAILED };
  }

  // The user and its sessions are gone; clear this browser's cookies.
  await supabase.auth.signOut({ scope: "local" });
  (await cookies()).delete(ACTIVE_ORG_COOKIE);
  redirect("/login?notice=account_deleted");
}
