"use client";

import { AlertTriangle, CheckCircle2, CircleHelp, XCircle, type LucideIcon } from "lucide-react";
import type { ServiceFacts, StateFact, Tone } from "@/lib/domain/service-state";
import { cn } from "@/lib/utils";

const LOOK: Record<Tone, [LucideIcon, string]> = {
  ok: [CheckCircle2, "text-success"],
  warning: [AlertTriangle, "text-warning"],
  danger: [XCircle, "text-danger"],
  muted: [CircleHelp, "text-muted-foreground"],
};

function State({ fact }: { fact: StateFact }) {
  const [Icon, color] = LOOK[fact.tone];
  return (
    <span className="flex items-start gap-1.5">
      <Icon aria-hidden className={cn("mt-0.75 size-3.5 shrink-0", color)} />
      <span className="min-w-0 wrap-anywhere">{fact.text}</span>
    </span>
  );
}

/** Sign-in and permissions, each answered on its own. The main state answers for the last sync. */
export function ServiceFactsList({ facts }: { facts: ServiceFacts }) {
  const rows = [
    { label: "Sign-in", value: <State fact={facts.signIn} /> },
    { label: "Permissions", value: <State fact={facts.permissions} /> },
  ];
  return (
    <dl className="grid grid-cols-2 gap-3">
      {rows.map((r) => (
        <div key={r.label} className="min-w-0" data-testid={`fact-${r.label.toLowerCase()}`}>
          <dt className="text-xs text-muted-foreground">{r.label}</dt>
          <dd>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
