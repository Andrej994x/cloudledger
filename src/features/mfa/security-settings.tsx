"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut, MonitorSmartphone, Plus, ShieldCheck, Smartphone } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { LoadingBlock } from "@/components/shared/states";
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
import { FormError } from "@/features/auth/form-kit";
import { formatShortDate, relativeTime } from "@/lib/domain/format";
import { mfaUrl } from "@/lib/mfa/step-up";
import { createClient } from "@/lib/supabase/client";
import { EnrollFlow } from "./enroll-flow";
import { ensureRecentMfa } from "./ensure-recent-mfa";
import { mfaErrorMessage } from "./mfa-messages";
import { activityLabel, describeUserAgent } from "./security-labels";
import { FACTORS_QUERY_KEY } from "./verify-form";

/**
 * Settings → Security: authenticator apps, active sessions and recent security activity of
 * the signed-in user. Everything here acts on the caller's own account through Supabase Auth
 * (factors, sign-out scopes) and SECURITY DEFINER functions that only return the caller's rows
 * (`my_sessions`, `my_security_activity`, aal2 when MFA applies).
 */
export function SecuritySettings() {
  return (
    <div className="grid max-w-2xl gap-6">
      <AuthenticatorsCard />
      <SessionsCard />
      <ActivityCard />
    </div>
  );
}

interface FactorRow {
  id: string;
  name: string;
  createdAt: string;
}

function useAllFactors() {
  return useQuery({
    queryKey: [...FACTORS_QUERY_KEY, "settings"],
    queryFn: async (): Promise<FactorRow[]> => {
      const { data, error } = await createClient().auth.mfa.listFactors();
      if (error) throw error;
      return data.totp
        .filter((f) => f.status === "verified")
        .map((f) => ({
          id: f.id,
          name: f.friendly_name || "Authenticator app",
          createdAt: f.created_at,
        }));
    },
  });
}

function AuthenticatorsCard() {
  const factors = useAllFactors();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  // Authenticator changes also change the session's assurance level and add security events.
  const refresh = async () => {
    await Promise.all(
      [FACTORS_QUERY_KEY, ["my-sessions"], ["my-security-activity"]].map((queryKey) =>
        qc.invalidateQueries({ queryKey }),
      ),
    );
  };

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-2">
            Two-step verification
            {factors.data && factors.data.length > 0 && (
              <Badge variant="secondary" className="gap-1">
                <ShieldCheck aria-hidden className="size-3.5" /> On
              </Badge>
            )}
          </CardTitle>
          <CardDescription>
            Codes from an authenticator app protect your organizations&apos; cloud data. Keep a
            second authenticator so you can still sign in if you lose a phone.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4">
        {factors.isPending ? (
          <LoadingBlock rows={2} />
        ) : factors.isError ? (
          <FormError message="Your authenticators could not be loaded. Reload the page." />
        ) : (
          <ul className="divide-y rounded-lg border" aria-label="Authenticator apps">
            {factors.data.length === 0 && (
              <li className="px-4 py-3 text-sm text-muted-foreground">
                No authenticator app is set up.
              </li>
            )}
            {factors.data.map((f) => (
              <FactorItem
                key={f.id}
                factor={f}
                isLast={factors.data.length === 1}
                onRemoved={refresh}
              />
            ))}
          </ul>
        )}
        {adding ? (
          <div className="rounded-lg border p-4">
            <EnrollFlow
              idPrefix="add-factor"
              askName
              defaultName={factors.data?.length ? "Backup authenticator" : "Authenticator app"}
              onEnrolled={async () => {
                setAdding(false);
                toast.success("Authenticator added");
                await refresh();
              }}
              onCancel={() => setAdding(false)}
            />
          </div>
        ) : (
          <div>
            <Button
              type="button"
              variant="outline"
              onClick={async () => {
                // Adding a factor is a sensitive change: confirm with an existing one first.
                if (factors.data?.length && !(await ensureRecentMfa())) return;
                setAdding(true);
              }}
            >
              <Plus aria-hidden /> Add authenticator app
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function FactorItem({
  factor,
  isLast,
  onRemoved,
}: {
  factor: FactorRow;
  isLast: boolean;
  onRemoved: () => Promise<void>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setError(null);
    setPending(true);
    try {
      if (!(await ensureRecentMfa())) return;
      const db = createClient();
      const { error: e } = await db.auth.mfa.unenroll({ factorId: factor.id });
      if (e) {
        setError(mfaErrorMessage(e));
        return;
      }
      // Supabase Auth lowers every session last verified with this authenticator to aal1
      // (this one too, if it was); take the new token now, the old one is refused from here on.
      await db.auth.refreshSession();
      setOpen(false);
      toast.success("Authenticator removed");
      await onRemoved();
      const { data } = await db.auth.getClaims();
      if ((data?.claims as { aal?: string } | undefined)?.aal !== "aal2") {
        // Verify with a remaining authenticator, or set up a new one if none is left.
        router.replace(mfaUrl("/app/settings?tab=security"));
        router.refresh();
        return;
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <Smartphone aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <p className="text-sm font-medium wrap-anywhere">{factor.name}</p>
          <p className="text-xs text-muted-foreground">Added {formatShortDate(factor.createdAt)}</p>
        </div>
      </div>
      <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)}>
        Remove
      </Button>
      <FormError message={error} />
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove “{factor.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {isLast
                ? "This is your only authenticator. Your organizations' cloud data stays locked until you set up a new one, which you will do right away."
                : "Codes from this authenticator will no longer work. You will get an email about this change."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void remove();
              }}
              disabled={pending}
            >
              {pending ? "Removing…" : "Remove authenticator"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

interface SessionRow {
  id: string;
  created_at: string;
  last_active_at: string;
  aal: string;
  user_agent: string | null;
  ip: string | null;
  is_current: boolean;
}

function SessionsCard() {
  const sessions = useQuery({
    queryKey: ["my-sessions"],
    queryFn: async (): Promise<SessionRow[]> => {
      const { data, error } = await createClient().rpc("my_sessions");
      if (error) throw error;
      return (data ?? []) as SessionRow[];
    },
  });
  const router = useRouter();
  const [busy, setBusy] = useState<"others" | "global" | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Ends one other session (Supabase Auth itself can only end this, all other or all sessions):
  // the database deletes the session, so it can no longer be refreshed or read any data.
  const revoke = async (session: SessionRow) => {
    setError(null);
    setRevoking(session.id);
    try {
      const { data, error: e } = await createClient().rpc("revoke_my_session", {
        p_session_id: session.id,
      });
      if (e) {
        setError("The session could not be signed out. Try again.");
        return;
      }
      toast.success(data ? "Session signed out" : "That session had already ended");
      await sessions.refetch();
    } catch {
      setError("The session could not be signed out. Try again.");
    } finally {
      setRevoking(null);
    }
  };

  const signOut = async (scope: "others" | "global") => {
    setError(null);
    setBusy(scope);
    try {
      const { error: e } = await createClient().auth.signOut({ scope });
      if (e) {
        setError("The sessions could not be signed out. Try again.");
        return;
      }
      if (scope === "global") {
        router.replace("/login?notice=signed_out_everywhere");
        router.refresh();
        return;
      }
      toast.success("Other sessions signed out");
      await sessions.refetch();
    } finally {
      setBusy(null);
    }
  };

  const others = (sessions.data ?? []).filter((s) => !s.is_current).length;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Active sessions</CardTitle>
          <CardDescription>
            Browsers and devices signed in to your account. Signing a session out ends its access to
            CloudLedger data at once.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4">
        {sessions.isPending ? (
          <LoadingBlock rows={2} />
        ) : sessions.isError ? (
          <FormError message="Your sessions could not be loaded. Reload the page." />
        ) : (
          <ul className="divide-y rounded-lg border" aria-label="Active sessions">
            {sessions.data.map((s) => (
              <li key={s.id} className="flex items-start gap-3 px-4 py-3">
                <MonitorSmartphone
                  aria-hidden
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {describeUserAgent(s.user_agent)}
                    {s.is_current && <Badge variant="secondary">This session</Badge>}
                    {s.aal === "aal2" && (
                      <span className="text-xs font-normal text-muted-foreground">verified</span>
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Signed in {formatShortDate(s.created_at)} · active{" "}
                    {relativeTime(s.last_active_at)}
                    {s.ip ? ` · ${s.ip}` : ""}
                  </p>
                </div>
                {!s.is_current && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy !== null || revoking !== null}
                    aria-label={`Sign out ${describeUserAgent(s.user_agent)}, signed in ${formatShortDate(s.created_at)}`}
                    onClick={() => void revoke(s)}
                  >
                    {revoking === s.id ? "Signing out…" : "Sign out"}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <FormError message={error} />
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy !== null || revoking !== null || others === 0}
            onClick={() => void signOut("others")}
          >
            <LogOut aria-hidden />
            {busy === "others" ? "Signing out…" : "Sign out other sessions"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy !== null || revoking !== null}
            onClick={() => void signOut("global")}
          >
            {busy === "global" ? "Signing out…" : "Sign out everywhere"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function ActivityCard() {
  const activity = useQuery({
    queryKey: ["my-security-activity"],
    queryFn: async () => {
      const { data, error } = await createClient().rpc("my_security_activity", { p_limit: 30 });
      if (error) throw error;
      return data ?? [];
    },
  });
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Recent security activity</CardTitle>
          <CardDescription>
            Sign-ins, failed attempts and changes to how you sign in, from the last 90 days.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        {activity.isPending ? (
          <LoadingBlock rows={3} />
        ) : activity.isError ? (
          <FormError message="Your security activity could not be loaded." />
        ) : activity.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No recent activity.</p>
        ) : (
          <ul className="divide-y rounded-lg border text-sm" aria-label="Security activity">
            {activity.data.map((a, i) => (
              <li
                key={`${a.occurred_at}-${i}`}
                className="flex flex-wrap justify-between gap-2 px-4 py-2.5"
              >
                <span>{activityLabel(a.action)}</span>
                <span className="text-xs text-muted-foreground">
                  {formatShortDate(a.occurred_at)} · {relativeTime(a.occurred_at)}
                  {a.ip ? ` · ${a.ip}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
