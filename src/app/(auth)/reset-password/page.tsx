import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/layout/auth-shell";
import { ResetPasswordForm } from "@/features/auth/auth-forms";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Choose a new password", robots: { index: false } };

/** Reached through the recovery link (`/auth/callback` establishes the session first). */
export default async function ResetPasswordPage() {
  const user = await getAuthenticatedUser(await createClient());
  if (!user) redirect("/login?error=link");
  return (
    <AuthShell
      showDemoLink={false}
      title="Choose a new password"
      description={`For ${user.email ?? "your account"}.`}
    >
      <ResetPasswordForm />
    </AuthShell>
  );
}
