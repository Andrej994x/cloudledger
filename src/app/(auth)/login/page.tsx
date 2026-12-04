import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthCard } from "@/components/layout/auth-card";
import { LoginForm } from "@/features/auth/auth-forms";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to CloudLedger.",
  alternates: { canonical: "/login" },
};

export default function LoginPage() {
  return (
    <AuthCard title="Sign in" description="Welcome back to CloudLedger.">
      <Suspense>
        <LoginForm />
      </Suspense>
    </AuthCard>
  );
}
