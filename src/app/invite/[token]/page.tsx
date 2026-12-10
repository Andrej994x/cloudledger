import { MailOpen } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell } from "@/components/layout/auth-shell";
import { Button } from "@/components/ui/button";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";
import { requireTermsAccepted } from "@/server/terms";
import { AcceptInvitation } from "./accept-invitation";

export const metadata: Metadata = {
  title: "Accept your invitation",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * Invitation landing page. The token is only ever checked by `accept_invitation` (which
 * compares its SHA-256 hash and the signed-in email); nothing about the invitation — not
 * even whether it exists — is revealed before the invitee signs in and accepts it.
 */
export default async function InvitePage({ params }: PageProps<"/invite/[token]">) {
  const { token } = await params;
  const supabase = await createClient();
  const user = await getAuthenticatedUser(supabase);
  const next = encodeURIComponent(`/invite/${token}`);

  if (!user)
    return (
      <AuthShell
        showDemoLink={false}
        title="You've been invited to CloudLedger"
        description="Sign in or create an account with the email address the invitation was sent to. You can use a password or continue with Google."
      >
        <div className="grid gap-6">
          <div className="flex items-start gap-3.5 rounded-xl border bg-surface/80 p-4 text-sm leading-relaxed text-muted-foreground">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <MailOpen aria-hidden className="size-5" />
            </span>
            <p>
              After you sign in, accept the invitation to join the workspace with the role an
              administrator gave you. New accounts verify their email first and then come straight
              back here.
            </p>
          </div>
          <div className="grid gap-3">
            <Button asChild className="h-11 text-[15px] font-semibold">
              <Link href={`/login?next=${next}`}>Sign in to accept</Link>
            </Button>
            <Button asChild variant="outline" className="h-11 text-[15px] font-medium">
              <Link href={`/signup?next=${next}`}>Create an account</Link>
            </Button>
          </div>
        </div>
      </AuthShell>
    );

  // Joining a workspace needs the current Terms accepted first (OD-03; enforced again by the
  // database when the membership is created).
  await requireTermsAccepted(supabase, `/invite/${token}`);

  return (
    <AuthShell
      showDemoLink={false}
      title="Accept your invitation"
      description={
        <>
          Signed in as{" "}
          <span className="inline-block max-w-full font-medium [overflow-wrap:anywhere] text-foreground">
            {user.email}
          </span>
          . The invitation must have been sent to this address.
        </>
      }
    >
      <AcceptInvitation token={token} />
    </AuthShell>
  );
}
