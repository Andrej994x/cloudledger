"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { describedBy, FormField } from "@/components/shared/form-field";
import { LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { GoogleIcon, PasswordInput } from "@/features/auth/auth-inputs";
import { CAPTCHA_FAILED, useCaptcha } from "@/features/auth/captcha";
import { FormError, OFFLINE, TOO_MANY, useSingleFlight } from "@/features/auth/form-kit";
import { isRecentlyAuthenticated, REAUTH_WINDOW_SECONDS } from "@/lib/account/reauth";
import { useQueryParam } from "@/lib/data/use-query-param";
import { withStepUp } from "@/lib/mfa/step-up";
import { createClient } from "@/lib/supabase/client";
import { deleteAccountSchema, type DeleteAccountValues } from "@/lib/validation/account";
import { deleteAccount } from "@/server/account";
import { SETTINGS_PATH } from "./email-section";
import { startGoogleReauth } from "./google-reauth";
import type { AccountInfo } from "./use-account";

/** Danger zone: permanent deletion of the signed-in account. */
export function DeleteAccountSection({ account }: { account: AccountInfo }) {
  const [confirm, setConfirm] = useQueryParam("confirm");
  const open = confirm === "delete";
  return (
    <Card className="border-danger/40">
      <CardHeader>
        <div>
          <CardTitle className="text-danger">Delete account</CardTitle>
          <CardDescription>
            Permanently deletes your account, profile and memberships. This cannot be undone.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <Button type="button" variant="destructive" onClick={() => setConfirm("delete")}>
          Delete account…
        </Button>
        <Dialog open={open} onOpenChange={(o) => setConfirm(o ? "delete" : null)}>
          <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
            {open && <DeleteAccountDialog account={account} />}
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}

interface OwnedOrganization {
  organization_id: string;
  name: string;
  other_members: number;
  blocking: boolean;
}

function DeleteAccountDialog({ account }: { account: AccountInfo }) {
  const check = useQuery({
    queryKey: ["account-deletion-check"],
    staleTime: 0,
    gcTime: 0,
    queryFn: async (): Promise<OwnedOrganization[]> => {
      const { data, error } = await createClient().rpc("account_deletion_check");
      if (error) throw error;
      return data ?? [];
    },
  });

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <AlertTriangle aria-hidden className="size-5 text-danger" />
          Delete your account?
        </DialogTitle>
        <DialogDescription>
          This permanently deletes your CloudLedger account, your profile and picture, and your
          membership in every organization. It cannot be undone.
        </DialogDescription>
      </DialogHeader>
      {check.isPending ? (
        <LoadingBlock rows={2} />
      ) : check.isError ? (
        <FormError message="Your organizations could not be checked. Close this dialog and try again." />
      ) : check.data.some((o) => o.blocking) ? (
        <LastOwnerBlock organizations={check.data.filter((o) => o.blocking)} />
      ) : (
        <DeleteForm account={account} soleOrganizations={check.data} />
      )}
    </>
  );
}

function LastOwnerBlock({ organizations }: { organizations: OwnedOrganization[] }) {
  return (
    <div className="grid gap-4">
      <div
        role="alert"
        className="grid gap-2 rounded-md bg-warning-soft px-3 py-2 text-sm text-warning"
      >
        <p className="font-medium">You are the only owner of:</p>
        <ul className="list-disc pl-5">
          {organizations.map((o) => (
            <li key={o.organization_id} className="[overflow-wrap:anywhere]">
              {o.name} ({o.other_members} other {o.other_members === 1 ? "member" : "members"})
            </li>
          ))}
        </ul>
        <p>
          Make another member an owner, or remove the other members, before deleting your account.
          Organizations cannot be left without an owner.
        </p>
      </div>
      <DialogFooter>
        <Button asChild variant="outline">
          <Link href="/app/settings?tab=members">Go to Members &amp; access</Link>
        </Button>
      </DialogFooter>
    </div>
  );
}

function DeleteForm({
  account,
  soleOrganizations,
}: {
  account: AccountInfo;
  soleOrganizations: OwnedOrganization[];
}) {
  const [error, setError] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);
  const [once, pending] = useSingleFlight();
  // The password is confirmed by signing in again, which Supabase Auth protects with CAPTCHA.
  const captcha = useCaptcha("reauthenticate");
  // With two-step verification the authenticator code (step-up) confirms the deletion; a
  // password sign-in here would replace the verified session with an unverified one.
  const useAuthenticator = account.mfaRequired;
  const usePassword = account.hasPassword && !useAuthenticator;
  const hasGoogle = !useAuthenticator && account.identities.some((i) => i.provider === "google");
  const fresh =
    !needsReauth && isRecentlyAuthenticated([{ timestamp: account.lastSignInAt ?? undefined }]);
  const form = useForm<DeleteAccountValues>({
    resolver: zodResolver(deleteAccountSchema(account.email)),
    mode: "onTouched",
    defaultValues: { confirmEmail: "", password: "" },
  });
  const err = form.formState.errors;

  const onSubmit = once(async (v: DeleteAccountValues) => {
    setError(null);
    try {
      if (usePassword) {
        if (!v.password) {
          form.setError("password", { message: "Enter your password" });
          return;
        }
        const { error: e } = await createClient().auth.signInWithPassword({
          email: account.email,
          password: v.password,
          options: captcha.options,
        });
        captcha.reset();
        if (e) {
          if (e.code === "captcha_failed") setError(CAPTCHA_FAILED);
          else if (e.status === 429) setError(TOO_MANY);
          else form.setError("password", { message: "That password is not correct" });
          return;
        }
      }
      // Redirects to the sign-in page when the account is gone.
      const res = await withStepUp(() => deleteAccount(v.confirmEmail));
      if (res?.code === "reauth") setNeedsReauth(true);
      if (res?.error) setError(res.error);
    } catch {
      setError(OFFLINE);
    }
  });

  const confirmWithGoogle = async () => {
    setError(null);
    setError(await startGoogleReauth(account.id, `${SETTINGS_PATH}&confirm=delete`));
  };

  const sole = soleOrganizations.filter((o) => !o.blocking);
  const minutes = REAUTH_WINDOW_SECONDS / 60;

  return (
    <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="grid gap-4">
      {sole.length > 0 && (
        <div className="grid gap-1 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          <p className="font-medium">
            You are the only member of these organizations. They are deleted with all their clients,
            connections and data:
          </p>
          <ul className="list-disc pl-5">
            {sole.map((o) => (
              <li key={o.organization_id} className="[overflow-wrap:anywhere]">
                {o.name}
              </li>
            ))}
          </ul>
        </div>
      )}
      <FormError message={error} />

      {useAuthenticator ? (
        <p className="text-sm text-muted-foreground">
          You confirm the deletion with a code from your authenticator app.
        </p>
      ) : usePassword ? (
        <FormField label="Your password" htmlFor="delete-password" error={err.password?.message}>
          <PasswordInput
            id="delete-password"
            autoComplete="current-password"
            {...describedBy("delete-password", err.password?.message)}
            {...form.register("password")}
          />
        </FormField>
      ) : hasGoogle ? (
        fresh ? (
          <p role="status" className="flex items-center gap-2 text-sm text-success">
            <CheckCircle2 aria-hidden className="size-4" /> Identity confirmed with Google.
          </p>
        ) : (
          <div className="grid gap-2">
            <p className="text-sm text-muted-foreground">
              Confirm it is you with Google first (required within {minutes} minutes of deleting).
            </p>
            <div>
              <Button type="button" variant="outline" onClick={() => void confirmWithGoogle()}>
                <GoogleIcon /> Confirm with Google
              </Button>
            </div>
          </div>
        )
      ) : null}

      {usePassword && captcha.element}
      <FormField
        label={`Type ${account.email} to confirm`}
        htmlFor="delete-confirm"
        error={err.confirmEmail?.message}
      >
        <Input
          id="delete-confirm"
          type="email"
          autoComplete="off"
          spellCheck={false}
          {...describedBy("delete-confirm", err.confirmEmail?.message)}
          {...form.register("confirmEmail")}
        />
      </FormField>
      <DialogFooter>
        <Button
          type="submit"
          variant="destructive"
          disabled={
            pending ||
            (usePassword && !captcha.ready) ||
            (!usePassword && !useAuthenticator && !fresh)
          }
          aria-busy={pending || undefined}
        >
          {pending && <Loader2 aria-hidden className="animate-spin" />}
          {pending ? "Deleting…" : "Delete my account permanently"}
        </Button>
      </DialogFooter>
    </form>
  );
}
