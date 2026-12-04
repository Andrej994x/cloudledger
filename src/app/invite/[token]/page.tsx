import type { Metadata } from "next";
import Link from "next/link";
import { AuthCard } from "@/components/layout/auth-card";
import { Button } from "@/components/ui/button";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";
import { AcceptInvitation } from "./accept-invitation";

export const metadata: Metadata = {
  title: "Join an organization",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * Invitation landing page. The token is only ever checked by `accept_invitation` (which
 * compares its SHA-256 hash and the signed-in email); nothing about the invitation is
 * revealed before that.
 */
export default async function InvitePage({ params }: PageProps<"/invite/[token]">) {
  const { token } = await params;
  const user = await getAuthenticatedUser(await createClient());
  const next = encodeURIComponent(`/invite/${token}`);

  if (!user)
    return (
      <AuthCard
        title="You have been invited to CloudLedger"
        description="Sign in or create an account with the email address the invitation was sent to."
      >
        <div className="grid gap-2">
          <Button asChild>
            <Link href={`/login?next=${next}`}>Sign in to accept</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href={`/signup?next=${next}`}>Create an account</Link>
          </Button>
        </div>
      </AuthCard>
    );

  return (
    <AuthCard
      title="Join an organization"
      description={
        <>
          Signed in as <span className="font-medium text-foreground">{user.email}</span>. The
          invitation must have been sent to this address.
        </>
      }
    >
      <AcceptInvitation token={token} />
    </AuthCard>
  );
}
