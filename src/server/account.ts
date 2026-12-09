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
 * again: `delete_own_account` checks recent sign-in, the typed email and last-owner status,
 * and Supabase Auth refuses to unlink a user's only identity.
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
 * Disconnects Google from the signed-in account. Refused unless a password is set on a
 * confirmed email address, so the account keeps a way to sign in (and to recover access).
 */
export async function unlinkGoogle(): Promise<AccountActionResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/app/settings%3Ftab%3Dprofile");
  // Supabase Auth itself does not check the assurance level on unlink; with two-step
  // verification, CloudLedger requires a verified (aal2) session for it.
  const mfa = await getMfaStatus(supabase).catch(() => null);
  if (!mfa) return { error: "Your sign-in methods could not be checked. Try again." };
  if (mfa.required && mfa.aal !== "aal2")
    return { error: "Verify with your authenticator app first, then try again." };

  const { data: methods, error } = await supabase.rpc("account_auth_methods").maybeSingle();
  if (error || !methods) return { error: "Your sign-in methods could not be checked. Try again." };
  if (!methods.has_password || !methods.email_confirmed)
    return {
      error:
        "Set a password first, so you can still sign in with your email after disconnecting Google.",
    };
  const identities = user.identities ?? [];
  const google = identities.find((i) => i.provider === "google");
  if (!google) return { error: "Google is not connected to this account." };
  // Supabase Auth refuses to remove the only identity, and after an unlink it keeps the
  // account email only while another identity has that email (otherwise it promotes another
  // identity's email). Require the email identity for the account's own address, so the
  // password sign-in that remains is the one the user knows.
  const accountEmail = user.email?.toLowerCase();
  const emailIdentity = identities.find((i) => i.provider === "email");
  if (!emailIdentity)
    return {
      error:
        "Google is the only identity linked to this account, so it cannot be disconnected. You can keep using your password as well.",
    };
  const identityEmail = emailIdentity.identity_data?.email;
  if (
    !accountEmail ||
    typeof identityEmail !== "string" ||
    identityEmail.toLowerCase() !== accountEmail
  )
    return {
      error:
        "Your email sign-in does not match your account email, so Google cannot be disconnected safely. Contact support.",
    };

  const { error: unlinkError } = await supabase.auth.unlinkIdentity(google);
  if (unlinkError) {
    if (unlinkError.code === "single_identity_not_deletable")
      return { error: "Google is the only identity linked to this account." };
    if (unlinkError.code === "manual_linking_disabled")
      return { error: "Disconnecting accounts is not enabled on this server." };
    return { error: "Google could not be disconnected. Try again." };
  }
  return {};
}

/**
 * Permanently deletes the signed-in account. Requires a sign-in within the last 10 minutes
 * (the dialog asks for the password, or a Google confirmation), the account email typed as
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
