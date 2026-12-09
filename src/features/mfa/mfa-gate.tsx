"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FormNotice } from "@/features/auth/form-kit";
import { signOut } from "@/server/actions";
import { EnrollFlow } from "./enroll-flow";
import { FACTORS_QUERY_KEY, VerifyTotpForm } from "./verify-form";

/** Body of `/mfa`: verify an existing authenticator, or set up the first one. */
export function MfaGate({
  mode,
  next,
  email,
}: {
  mode: "enroll" | "challenge";
  next: string;
  email: string | null;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const [enrolled, setEnrolled] = useState(false);
  const proceed = () => {
    router.replace(next);
    router.refresh();
  };

  return (
    <div className="grid gap-6">
      {email && (
        <p className="text-sm text-muted-foreground">
          Signed in as <span className="font-medium text-foreground">{email}</span>
        </p>
      )}
      {mode === "challenge" ? (
        <VerifyTotpForm idPrefix="mfa" submitLabel="Continue" onVerified={proceed} />
      ) : enrolled ? (
        <div className="grid gap-4">
          <FormNotice message="Two-step verification is on." />
          <p className="text-sm text-muted-foreground">
            Add a second authenticator (for example on another phone) in Settings → Security. If you
            lose your only authenticator, you cannot sign in until your identity is verified again.
          </p>
          <div>
            <Button type="button" onClick={proceed}>
              <ShieldCheck aria-hidden />
              Continue to CloudLedger
            </Button>
          </div>
        </div>
      ) : (
        <EnrollFlow
          idPrefix="mfa-enroll"
          onEnrolled={async () => {
            await qc.invalidateQueries({ queryKey: FACTORS_QUERY_KEY });
            setEnrolled(true);
          }}
        />
      )}
      <RecoveryHelp />
      <form action={signOut}>
        <Button type="submit" variant="link" className="h-auto p-0">
          Sign out
        </Button>
      </form>
    </div>
  );
}

/** Recovery without a bypass: another enrolled authenticator, or a verified support request. */
function RecoveryHelp() {
  return (
    <details className="rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">Can’t use your authenticator app?</summary>
      <div className="mt-2 grid gap-2 text-muted-foreground">
        <p>
          If you set up more than one authenticator, enter a code from another one. Restoring a
          backup of your authenticator app on a new phone also keeps your codes.
        </p>
        <p>
          Otherwise, ask an owner of your organization to contact CloudLedger support. Support
          removes the authenticator only after verifying your identity, and you set up a new one at
          your next sign-in. CloudLedger never turns off two-step verification by email alone.
        </p>
      </div>
    </details>
  );
}
