import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthShell } from "@/components/layout/auth-shell";
import { NoScriptNotice } from "@/components/shared/credential-form";
import { SignupForm } from "@/features/auth/auth-forms";

export const metadata: Metadata = {
  title: "Create your account",
  description:
    "Create a free CloudLedger account to bring every client's Azure estate into one read-only view.",
  alternates: { canonical: "/signup" },
};

export default function SignupPage() {
  return (
    <AuthShell
      title="Create your account"
      description="Start with a demo workspace or connect your first Azure tenant."
    >
      {/* Rendered client-side (search params); the fallback explains the no-JavaScript case. */}
      <Suspense
        fallback={<NoScriptNotice message="JavaScript is required to create an account." />}
      >
        <SignupForm />
      </Suspense>
    </AuthShell>
  );
}
