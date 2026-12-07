"use client";

import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { useConnections } from "@/lib/data/hooks";
import { useHref } from "@/lib/data/workspace-context";
import type { CapabilityState } from "@/lib/domain/types";

const STATE_TEXT: Partial<Record<CapabilityState, string>> = {
  partial: "incomplete",
  missing_permission: "missing permission",
  unsupported: "not available for this subscription type",
  error: "could not be read",
};

/**
 * Discloses connections whose cost data is incomplete or unavailable (F-503, F-504): totals,
 * budgets and forecasts on the page then do not cover those subscriptions, and missing data is
 * never shown as zero.
 */
export function CostCoverageNotice({ clientId }: { clientId: string | null }) {
  const href = useHref();
  const { data: connections = [] } = useConnections(clientId);
  const affected = connections.flatMap((c) => {
    const s = c.capabilities.costs;
    const text = s ? STATE_TEXT[s.status] : undefined;
    return text ? [{ id: c.id, name: c.displayName, text, message: s?.message }] : [];
  });
  if (affected.length === 0) return null;
  return (
    <div
      role="status"
      className="mb-4 flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm"
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
      <div className="min-w-0 space-y-1">
        <p className="font-medium">
          Cost data is incomplete: amounts, budgets and forecasts below do not fully cover{" "}
          {affected.length === 1 ? "this connection" : `these ${affected.length} connections`}.
        </p>
        <ul className="space-y-0.5 text-muted-foreground">
          {affected.map((a) => (
            <li key={a.id}>
              <Link href={href("/connections")} className="font-medium hover:underline">
                {a.name}
              </Link>
              : costs {a.text}
              {a.message ? ` — ${a.message}` : ""}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
