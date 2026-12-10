import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/layout/auth-shell";
import { AcceptTermsForm } from "@/features/auth/accept-terms-form";
import { safeNext } from "@/lib/safe-next";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";
import { hasAcceptedTerms } from "@/server/terms";

export const metadata: Metadata = { title: "Review the Terms", robots: { index: false } };

/**
 * Acceptance of the current Terms of Service and Privacy Policy (OD-03). Every signed-in user
 * without a recorded acceptance of the current version comes here before any product page:
 * new Google accounts, email accounts whose sign-up did not record the current version, and
 * existing accounts when the Terms change. Nothing is accepted on the user's behalf.
 */
export default async function AcceptTermsPage({ searchParams }: PageProps<"/accept-terms">) {
  const next = safeNext((await searchParams).next as string | undefined);
  const supabase = await createClient();
  const user = await getAuthenticatedUser(supabase);
  if (!user) redirect(`/login?next=${encodeURIComponent(`/accept-terms?next=${next}`)}`);
  if (await hasAcceptedTerms(supabase)) redirect(next);
  return (
    <AuthShell
      showDemoLink={false}
      title="Review the Terms"
      description={
        <>
          Before you use CloudLedger as{" "}
          <span className="inline-block max-w-full font-medium [overflow-wrap:anywhere] text-foreground">
            {user.email}
          </span>
          , please read and accept the Terms of Service and the Privacy Policy.
        </>
      }
    >
      <AcceptTermsForm next={next} />
    </AuthShell>
  );
}
