"use client";

import { KeyRound, Loader2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { GoogleIcon } from "@/features/auth/auth-inputs";
import { FormError, OFFLINE } from "@/features/auth/form-kit";
import { callbackUrl } from "@/features/auth/oauth";
import { googleLoginEnabled } from "@/lib/env/public";
import { createClient } from "@/lib/supabase/client";
import { unlinkGoogle } from "@/server/account";
import { SETTINGS_PATH } from "./email-section";
import { useRefreshAccount, type AccountInfo } from "./use-account";

/**
 * Sign-in methods on the account. Google is linked with Supabase Auth manual linking (an
 * OAuth round trip that must come back to this browser) and unlinked through a Server
 * Function that first checks a password is set. The email identity is never offered for
 * removal: it is the account's recovery path.
 */
export function ConnectedAccounts({ account }: { account: AccountInfo }) {
  const google = account.identities.find((i) => i.provider === "google");
  const passwordUsable = account.hasPassword && account.emailConfirmed;
  const unlinkBlocker = !passwordUsable
    ? "Set a password first, so you can still sign in after disconnecting Google."
    : account.identities.length < 2
      ? "Google is the only identity linked to this account, so it cannot be disconnected."
      : null;

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Sign-in methods</CardTitle>
          <CardDescription>
            Ways you can sign in to this account. At least one always stays available.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <ul className="divide-y rounded-lg border">
          <MethodRow
            icon={<KeyRound aria-hidden className="size-4 text-muted-foreground" />}
            title="Email and password"
            detail={account.email}
            status={
              passwordUsable ? (
                <Badge variant="success">Active</Badge>
              ) : (
                <Badge variant="muted">No password</Badge>
              )
            }
          />
          <MethodRow
            icon={<GoogleIcon />}
            title="Google"
            detail={google ? (google.email ?? "Connected") : "Not connected"}
            status={google ? <Badge variant="success">Connected</Badge> : null}
            action={google ? <UnlinkGoogleButton blocker={unlinkBlocker} /> : <LinkGoogleButton />}
          />
        </ul>
      </CardContent>
    </Card>
  );
}

function MethodRow({
  icon,
  title,
  detail,
  status,
  action,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
  status?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <li className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-md border bg-surface">
          {icon}
        </span>
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
            {title} {status}
          </p>
          <p className="text-xs [overflow-wrap:anywhere] text-muted-foreground">{detail}</p>
        </div>
      </div>
      {action && <div className="shrink-0 sm:ml-auto">{action}</div>}
    </li>
  );
}

function LinkGoogleButton() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Back from Google with the browser's Back button: the page may come from the cache.
  useEffect(() => {
    const reset = (e: PageTransitionEvent) => {
      if (e.persisted) setPending(false);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  if (!googleLoginEnabled())
    return <p className="text-xs text-muted-foreground">Not available on this server</p>;

  const start = async () => {
    if (pending) return;
    setError(null);
    setPending(true);
    try {
      const { error: e } = await createClient().auth.linkIdentity({
        provider: "google",
        options: {
          redirectTo: callbackUrl(SETTINGS_PATH, "link"),
          queryParams: { prompt: "select_account" },
        },
      });
      if (e) {
        setPending(false);
        setError(
          e.code === "manual_linking_disabled"
            ? "Connecting accounts is not enabled on this server."
            : "Google could not be connected. Try again.",
        );
      }
    } catch {
      setPending(false);
      setError(OFFLINE);
    }
  };

  return (
    <div className="grid gap-2 sm:justify-items-end">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void start()}
        disabled={pending}
        aria-busy={pending || undefined}
      >
        {pending && <Loader2 aria-hidden className="animate-spin" />}
        {pending ? "Redirecting…" : "Connect Google"}
      </Button>
      <FormError message={error} />
    </div>
  );
}

function UnlinkGoogleButton({ blocker }: { blocker: string | null }) {
  const refresh = useRefreshAccount();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setPending(true);
    setError(null);
    try {
      const res = await unlinkGoogle();
      if (res.error) setError(res.error);
      else {
        toast.success("Google disconnected");
        await refresh();
      }
    } catch {
      setError(OFFLINE);
    } finally {
      setPending(false);
      setOpen(false);
    }
  };

  return (
    <div className="grid gap-2 sm:justify-items-end">
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-disabled={blocker ? true : undefined}
        aria-describedby={blocker ? "unlink-google-blocker" : undefined}
        disabled={pending}
        aria-busy={pending || undefined}
        onClick={() => {
          if (!blocker) setOpen(true);
        }}
        className={blocker ? "cursor-not-allowed opacity-60" : undefined}
      >
        {pending && <Loader2 aria-hidden className="animate-spin" />}
        {pending ? "Disconnecting…" : "Disconnect"}
      </Button>
      {blocker && (
        <p
          id="unlink-google-blocker"
          className="max-w-xs text-xs text-muted-foreground sm:text-right"
        >
          {blocker}
        </p>
      )}
      <FormError message={error} />
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect Google?</AlertDialogTitle>
            <AlertDialogDescription>
              You will no longer be able to sign in with Google. You can still sign in with your
              email address and password, and connect Google again later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void confirm();
              }}
              disabled={pending}
            >
              {pending ? "Disconnecting…" : "Disconnect Google"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
