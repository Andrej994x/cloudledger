import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/layout/auth-shell";
import { ResetPasswordForm } from "@/features/auth/auth-forms";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Choose a new password", robots: { index: false } };

/**
 * Reached through the recovery link (`/auth/callback` establishes the session first). Without
 * a session the link was invalid, expired or already used, so the visitor is sent to request
 * a new one.
 */
export default async function ResetPasswordPage() {
  const user = await getAuthenticatedUser(await createClient());
  if (!user) redirect("/forgot-password?error=link");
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
