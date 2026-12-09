import type { Metadata } from "next";
import { AuthShell } from "@/components/layout/auth-shell";
import { ForgotPasswordForm } from "@/features/auth/auth-forms";

export const metadata: Metadata = { title: "Reset your password", robots: { index: false } };

export default async function ForgotPasswordPage({ searchParams }: PageProps<"/forgot-password">) {
  const { error } = await searchParams;
  return (
    <AuthShell
      title="Reset your password"
      description="Enter the email address for your account and we'll send you a link to choose a new password."
    >
      <ForgotPasswordForm error={typeof error === "string" ? error : null} />
    </AuthShell>
  );
}
