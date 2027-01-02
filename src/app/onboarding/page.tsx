import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthCard } from "@/components/layout/auth-card";
import { AccessLostNotice } from "@/features/live/access-lost-notice";
import { OnboardingChoices } from "@/features/onboarding/onboarding-choices";
import { isSessionEnded, SESSION_ENDED_PATH } from "@/lib/supabase/session-ended";
import { getMfaStatus, mfaPath, needsMfa } from "@/server/mfa";
import { requireTermsAccepted } from "@/server/terms";
import { requireUser } from "@/server/workspace";

export const metadata: Metadata = { title: "Get started", robots: { index: false } };

export default async function OnboardingPage() {
  const { supabase, user } = await requireUser("/onboarding");
  // New accounts onboard without MFA; an account that already needs it verifies first, so
  // its existing organizations are visible here.
  let mfa;
  try {
    mfa = await getMfaStatus(supabase);
  } catch (e) {
    if (isSessionEnded(e)) redirect(SESSION_ENDED_PATH);
    throw e;
  }
  if (needsMfa(mfa)) redirect(mfaPath("/onboarding"));
  // No organization can be created before the current Terms are accepted (OD-03).
  await requireTermsAccepted(supabase, "/onboarding");
  const { data: memberships, error } = await supabase
    .from("organization_members")
    .select("organization_id, organizations!inner(is_demo)")
    .eq("user_id", user.id);
  if (isSessionEnded(error)) redirect(SESSION_ENDED_PATH);
  const hasDemo = (memberships ?? []).some(
    (m) => (m.organizations as { is_demo: boolean } | null)?.is_demo,
  );
  const hasAny = (memberships ?? []).length > 0;
  return (
    <AuthCard
      wide
      title={hasAny ? "Add a workspace" : "Welcome to CloudLedger"}
      description={
        <>
          Invited by a colleague? Open the link in your invitation email instead.
          {hasAny && (
            <>
              {" "}
              <Link
                href="/app"
                className="text-primary underline underline-offset-2 hover:decoration-2"
              >
                Back to the app
              </Link>
            </>
          )}
        </>
      }
    >
      <OnboardingChoices hasDemo={hasDemo} />
      <AccessLostNotice />
    </AuthCard>
  );
}
