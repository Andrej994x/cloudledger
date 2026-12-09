import type { Metadata } from "next";
import { AuthShell } from "@/components/layout/auth-shell";
import { ResendVerificationForm } from "@/features/auth/auth-forms";

export const metadata: Metadata = { title: "Verify your email", robots: { index: false } };

/** Request a new verification email, e.g. after opening an expired or already-used link. */
export default async function VerifyEmailPage({ searchParams }: PageProps<"/verify-email">) {
  const { error, next } = await searchParams;
  return (
    <AuthShell
      showDemoLink={false}
      title="Verify your email"
      description="Enter the email address you registered with and we'll send you a new verification link."
    >
      <ResendVerificationForm
        error={typeof error === "string" ? error : null}
        next={typeof next === "string" ? next : null}
      />
    </AuthShell>
  );
}
