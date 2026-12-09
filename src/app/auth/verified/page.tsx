import { ArrowRight, CheckCircle2 } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/layout/auth-shell";
import { Button } from "@/components/ui/button";
import { safeNext } from "@/lib/safe-next";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Email verified", robots: { index: false } };

/**
 * Landing page after a verification link: `/auth/callback` has confirmed the address and
 * signed the user in. The original destination (onboarding or an invitation) is preserved.
 */
export default async function EmailVerifiedPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next: raw } = await searchParams;
  const next = safeNext(typeof raw === "string" ? raw : null, "/onboarding");
  const user = await getAuthenticatedUser(await createClient());
  if (!user)
    redirect(
      `/login?notice=verified${next !== "/onboarding" ? `&next=${encodeURIComponent(next)}` : ""}`,
    );
  const invitation = next.startsWith("/invite/");
  return (
    <AuthShell showDemoLink={false} title="Email verified">
      <div className="grid gap-6">
        <div role="status" className="flex items-start gap-3.5 rounded-xl border bg-surface/80 p-4">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-success-soft text-success">
            <CheckCircle2 aria-hidden className="size-5" />
          </span>
          <p className="text-[15px] leading-relaxed text-muted-foreground">
            <span className="inline-block max-w-full font-medium [overflow-wrap:anywhere] text-foreground">
              {user.email}
            </span>{" "}
            is verified and you are signed in.{" "}
            {invitation
              ? "Continue to review your invitation."
              : "Next, set up your first workspace."}
          </p>
        </div>
        <Button asChild className="h-11 text-[15px] font-semibold">
          <Link href={next}>
            {invitation ? "Continue to invitation" : "Continue"}
            <ArrowRight aria-hidden />
          </Link>
        </Button>
      </div>
    </AuthShell>
  );
}
