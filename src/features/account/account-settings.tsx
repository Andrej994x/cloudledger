"use client";

import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FormError } from "@/features/auth/form-kit";
import { ACCOUNT_ERRORS, ACCOUNT_NOTICES } from "@/features/auth/oauth";
import { useQueryParam } from "@/lib/data/use-query-param";
import { useWorkspaceKey } from "@/lib/data/hooks";
import { AppearanceCard } from "./appearance-card";
import { ConnectedAccounts } from "./connected-accounts";
import { DeleteAccountSection } from "./delete-account";
import { EmailSection } from "./email-section";
import { PasswordSection } from "./password-section";
import { ProfileSection } from "./profile-section";
import { useAccount } from "./use-account";

/**
 * Account & profile settings for the signed-in user (live mode). Everything here acts on
 * the user's own account through Supabase Auth, Storage RLS and SECURITY DEFINER functions
 * that only ever touch the caller.
 */
export function AccountSettings() {
  const account = useAccount();
  return (
    <div className="grid max-w-2xl gap-6">
      <CallbackOutcome />
      <ProfileSection />
      {account.isPending ? (
        <Card>
          <CardContent className="pt-5">
            <LoadingBlock rows={3} />
          </CardContent>
        </Card>
      ) : account.isError ? (
        <Card>
          <CardContent className="grid gap-3 pt-5">
            <FormError message="Your account details could not be loaded." />
            <div>
              <Button variant="outline" size="sm" onClick={() => void account.refetch()}>
                Try again
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          <EmailSection account={account.data} />
          <PasswordSection account={account.data} />
          <ConnectedAccounts account={account.data} />
        </>
      )}
      <AppearanceCard />
      {account.data && <DeleteAccountSection account={account.data} />}
    </div>
  );
}

/** Outcome of an email-change, Google-link or reauthentication round trip. */
function CallbackOutcome() {
  const [notice, setNotice] = useQueryParam("notice");
  const [error, setError] = useQueryParam("account_error");
  const qc = useQueryClient();
  const ns = useWorkspaceKey();
  const refreshed = useRef<string | null>(null);
  const message = notice ? ACCOUNT_NOTICES[notice] : undefined;
  const problem = error ? ACCOUNT_ERRORS[error] : undefined;

  // The callback changed the account (email, identities, session): reload what shows it.
  useEffect(() => {
    if (!notice || refreshed.current === notice) return;
    refreshed.current = notice;
    void qc.invalidateQueries({ queryKey: ["account"] });
    void qc.invalidateQueries({ queryKey: [...ns, "workspace"] });
  }, [notice, qc, ns]);

  if (!message && !problem) return null;
  return (
    <div
      role={problem ? "alert" : "status"}
      className={
        problem
          ? "flex items-start gap-2 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger"
          : "flex items-start gap-2 rounded-md bg-success-soft px-3 py-2 text-sm text-success"
      }
    >
      {!problem && <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0" />}
      <p className="flex-1">{problem ?? message}</p>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="-my-1 -mr-2 size-7"
        aria-label="Dismiss"
        onClick={() => (problem ? setError(null) : setNotice(null))}
      >
        <X aria-hidden />
      </Button>
    </div>
  );
}
