import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthCard } from "@/components/layout/auth-card";
import { SignupForm } from "@/features/auth/auth-forms";

export const metadata: Metadata = {
  title: "Create your account",
  description:
    "Create a free CloudLedger account to bring every client's Azure estate into one read-only view.",
  alternates: { canonical: "/signup" },
};

export default function SignupPage() {
  return (
    <AuthCard
      title="Create your account"
      description="Start with a demo workspace or connect your first Azure tenant."
    >
      <Suspense>
        <SignupForm />
      </Suspense>
    </AuthCard>
  );
}
