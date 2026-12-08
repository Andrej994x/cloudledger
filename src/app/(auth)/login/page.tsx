import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthShell } from "@/components/layout/auth-shell";
import { NoScriptNotice } from "@/components/shared/credential-form";
import { LoginForm } from "@/features/auth/auth-forms";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to CloudLedger.",
  alternates: { canonical: "/login" },
};

export default function LoginPage() {
  return (
    <AuthShell title="Sign in" description="Welcome back to CloudLedger.">
      {/* Rendered client-side (search params); the fallback explains the no-JavaScript case. */}
      <Suspense fallback={<NoScriptNotice message="JavaScript is required to sign in." />}>
        <LoginForm />
      </Suspense>
    </AuthShell>
  );
}
