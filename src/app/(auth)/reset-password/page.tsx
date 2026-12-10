import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/layout/auth-shell";
import { ResetPasswordForm } from "@/features/auth/auth-forms";
import { lastAuthenticatedAt } from "@/lib/account/reauth";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";

/**
 * `amr` methods of a session started from an emailed link or code: `recovery` (the PKCE
 * recovery link this app sends), `otp` (a code, or a link verified by token hash) and
 * `magiclink`. Supabase Auth lets such a session set a new password without the current one.
 */
const EMAILED_LINK_METHODS = ["recovery", "otp", "magiclink"] as const;

export const metadata: Metadata = { title: "Choose a new password", robots: { index: false } };

/**
 * Reached through the recovery link (`/auth/callback` establishes the session first). Without
 * a session the link was invalid, expired or already used, so the visitor is sent to request
 * a new one. Only a session started from an emailed link or code (EMAILED_LINK_METHODS) may
 * use this form: Supabase Auth refuses an ordinary password or Google session a new password
 * without the current one (`current_password_required`), so such a session is sent to Account
 * settings instead (A03-001). An account with an authenticator verifies a code first: the recovery session is
 * aal1, and Supabase Auth only changes the password of such an account from an aal2 session.
 */
export default async function ResetPasswordPage() {
  const supabase = await createClient();
  const user = await getAuthenticatedUser(supabase);
  if (!user) redirect("/forgot-password?error=link");
  const { data: claims } = await supabase.auth.getClaims();
  if (lastAuthenticatedAt(claims?.claims?.amr, EMAILED_LINK_METHODS) === null)
    redirect("/app/settings?tab=profile");
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2")
    redirect("/mfa?next=%2Freset-password");
  return (
    <AuthShell
      showDemoLink={false}
      title="Choose a new password"
      description={
        <>
          For{" "}
          <span className="inline-block max-w-full font-medium [overflow-wrap:anywhere] text-foreground">
            {user.email}
          </span>
          . You will stay signed in after the change.
        </>
      }
    >
      <ResetPasswordForm email={user.email ?? ""} />
    </AuthShell>
  );
}
