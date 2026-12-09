"use client";

import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Loader2,
  MailX,
  ShieldAlert,
  UserRoundX,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ROLE_LABELS } from "@/lib/permissions";
import { acceptInvitation, switchInvitationAccount, type InvitationResult } from "@/server/actions";

type Problem = Exclude<InvitationResult["status"], "joined" | "already_accepted">;

const PROBLEMS: Record<Problem, { icon: LucideIcon; title: string; body: string }> = {
  wrong_account: {
    icon: UserRoundX,
    title: "This invitation is for a different email address",
    body: "Sign in with the address the invitation was sent to — with a password or with Google — to accept it.",
  },
  expired: {
    icon: Clock,
    title: "This invitation has expired",
    body: "Invitations are valid for a limited time. Ask an administrator of the workspace to send you a new one.",
  },
  revoked: {
    icon: MailX,
    title: "This invitation was withdrawn",
    body: "An administrator cancelled it. Ask them to invite you again if you still need access.",
  },
  used: {
    icon: MailX,
    title: "This invitation was already used",
    body: "It was accepted by another account. Ask an administrator for a new invitation if you need access.",
  },
  invalid: {
    icon: ShieldAlert,
    title: "This invitation link is not valid",
    body: "Check that you opened the complete link from the email, or ask an administrator for a new invitation.",
  },
  rate_limited: {
    icon: ShieldAlert,
    title: "Too many attempts",
    body: "Wait a while and try again.",
  },
  error: {
    icon: ShieldAlert,
    title: "The invitation could not be accepted",
    body: "Something went wrong on our side. Try again in a moment.",
  },
};

function StateCard({
  icon: Icon,
  tone,
  title,
  children,
}: {
  icon: LucideIcon;
  tone: "success" | "danger";
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className="flex items-start gap-3.5 rounded-xl border bg-surface/80 p-4"
    >
      <span
        className={
          tone === "success"
            ? "flex size-10 shrink-0 items-center justify-center rounded-lg bg-success-soft text-success"
            : "flex size-10 shrink-0 items-center justify-center rounded-lg bg-danger-soft text-danger"
        }
      >
        <Icon aria-hidden className="size-5" />
      </span>
      <div className="grid gap-1">
        <p className="font-semibold text-foreground">{title}</p>
        <div className="text-sm leading-relaxed text-muted-foreground">{children}</div>
      </div>
    </div>
  );
}

const BIG = "h-11 text-[15px] font-semibold";

export function AcceptInvitation({ token }: { token: string }) {
  const [result, setResult] = useState<InvitationResult | null>(null);
  const [pending, setPending] = useState(false);
  const [switching, startSwitch] = useTransition();
  const busy = useRef(false);

  const accept = async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      setResult(await acceptInvitation(token));
    } catch {
      setResult({ status: "error" });
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  if (result?.status === "joined" || result?.status === "already_accepted") {
    const org = result.organization ?? "the workspace";
    const role = result.role ? ROLE_LABELS[result.role] : null;
    return (
      <div className="grid gap-6">
        <StateCard
          icon={CheckCircle2}
          tone="success"
          title={
            result.status === "joined"
              ? `You've joined ${org}`
              : `You're already a member of ${org}`
          }
        >
          {role ? (
            <>
              Your role is <span className="font-medium text-foreground">{role}</span>.
            </>
          ) : (
            "Your access is ready."
          )}{" "}
          {result.status === "already_accepted" && "This invitation was accepted earlier."}
        </StateCard>
        <Button asChild className={BIG}>
          <Link href="/app">
            Continue to {org}
            <ArrowRight aria-hidden />
          </Link>
        </Button>
      </div>
    );
  }

  if (result) {
    const problem = PROBLEMS[result.status];
    const retryable = result.status === "error" || result.status === "rate_limited";
    return (
      <div className="grid gap-4">
        <StateCard icon={problem.icon} tone="danger" title={problem.title}>
          {problem.body}
        </StateCard>
        {result.status === "wrong_account" && (
          <Button
            className={BIG}
            disabled={switching}
            aria-busy={switching || undefined}
            onClick={() => startSwitch(() => switchInvitationAccount(token))}
          >
            {switching && <Loader2 aria-hidden className="animate-spin" />}
            {switching ? "Signing out…" : "Sign in with a different account"}
          </Button>
        )}
        {retryable && (
          <Button className={BIG} onClick={accept} disabled={pending}>
            {pending && <Loader2 aria-hidden className="animate-spin" />}
            Try again
          </Button>
        )}
        <Button asChild variant="outline" className="h-11">
          <Link href="/app">Go to CloudLedger</Link>
        </Button>
      </div>
    );
  }

  return (
    <Button className={BIG} onClick={accept} disabled={pending} aria-busy={pending || undefined}>
      {pending && <Loader2 aria-hidden className="animate-spin" />}
      {pending ? "Joining…" : "Accept invitation"}
    </Button>
  );
}
