"use client";

import { AlertTriangle, CheckCircle2, CircleHelp, XCircle, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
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
    <span className="flex items-start gap-1">
      <Icon aria-hidden className={cn("mt-0.5 size-3 shrink-0", color)} />
      <span className="min-w-0 wrap-anywhere">{fact.text}</span>
    </span>
  );
}

/**
 * Sign-in, permissions and synchronization of one connection, each answered on its own, with the
 * other facts of the card after them.
 */
export function ServiceFactsList({
  facts,
  more = [],
}: {
  facts: ServiceFacts;
  more?: readonly { label: string; value: ReactNode; title?: string }[];
}) {
  const rows: { label: string; value: ReactNode; title?: string }[] = [
    { label: "Sign-in", value: <State fact={facts.signIn} /> },
    { label: "Permissions", value: <State fact={facts.permissions} /> },
    { label: "Last synchronization", value: <State fact={facts.sync} /> },
    ...more,
  ];
  return (
    <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2.5 text-xs">
      {rows.map((r) => (
        <div key={r.label} className="min-w-0" data-testid={`fact-${r.label.toLowerCase()}`}>
          <dt className="text-muted-foreground">{r.label}</dt>
          <dd className="font-medium" title={r.title}>
            {r.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
