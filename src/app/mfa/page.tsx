import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthCard } from "@/components/layout/auth-card";
import { MfaGate } from "@/features/mfa/mfa-gate";
import { safeNext } from "@/lib/safe-next";
import { isSessionEnded, SESSION_ENDED_PATH } from "@/lib/supabase/session-ended";
import { getMfaStatus, needsMfa } from "@/server/mfa";
import { requireUser } from "@/server/workspace";

export const metadata: Metadata = {
  title: "Two-step verification",
  robots: { index: false, follow: false },
};

/**
 * Second sign-in step: verify a code from an authenticator app, or set one up the first
 * time. Shown after password and Google sign-in whenever the account needs MFA (it has an
 * authenticator, or belongs to an organization with real cloud data). The database refuses
 * organization data to aal1 tokens regardless of this page.
 */
export default async function MfaPage({ searchParams }: PageProps<"/mfa">) {
  const raw = (await searchParams).next;
  const next = safeNext(typeof raw === "string" ? raw : null);
  const { supabase, user } = await requireUser(`/mfa?next=${encodeURIComponent(next)}`);
  let status;
  try {
    status = await getMfaStatus(supabase);
  } catch (error) {
    if (isSessionEnded(error)) redirect(SESSION_ENDED_PATH);
    throw error;
  }
  if (!needsMfa(status)) redirect(next);
  const enroll = !status!.hasVerifiedFactor;
  return (
    <AuthCard
      title={enroll ? "Set up two-step verification" : "Two-step verification"}
      description={
        enroll
          ? "Your organization's cloud data is protected with an authenticator app. Set one up to continue."
          : next === "/reset-password"
            ? "Enter the code from your authenticator app, then choose a new password."
            : "Enter the code from your authenticator app to continue."
      }
    >
      <MfaGate mode={enroll ? "enroll" : "challenge"} next={next} email={user.email} />
    </AuthCard>
  );
}
