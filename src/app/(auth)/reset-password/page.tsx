import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/layout/auth-shell";
import { ResetPasswordForm } from "@/features/auth/auth-forms";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Choose a new password", robots: { index: false } };

/**
 * Reached through the recovery link (`/auth/callback` establishes the session first). Without
 * a session the link was invalid, expired or already used, so the visitor is sent to request
 * a new one. An account with an authenticator verifies a code first: the recovery session is
 * aal1, and Supabase Auth only changes the password of such an account from an aal2 session.
 */
export default async function ResetPasswordPage() {
  const supabase = await createClient();
  const user = await getAuthenticatedUser(supabase);
  if (!user) redirect("/forgot-password?error=link");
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
