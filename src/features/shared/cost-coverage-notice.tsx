"use client";

import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { useHref } from "@/lib/data/workspace-context";
import { costReadNote, type CostReadState } from "@/lib/domain/cost-read";
import { useCostRead } from "./cost-read";

const STATE_TEXT: Record<CostReadState, string | null> = {
  never_collected: "not read yet",
  failed: "could not be read",
  throttled: "throttled by Azure (request limit)",
  partial: "incomplete",
  unavailable: "unavailable (missing permission or not available for this subscription)",
  complete: null,
};

/**
 * Discloses the cost read state of the scope (F-503, F-504, F-01 CBD-31): connections whose cost
 * data was never read, failed, was throttled, is incomplete, unavailable or stale, and selected
 * subscriptions without a complete cost history. Amounts and budgets on the page then do not
 * fully cover the scope; missing data is never shown as zero.
 */
export function CostCoverageNotice({
  clientId,
  subscriptionId,
}: {
  clientId: string | null;
  subscriptionId?: string | null;
}) {
  const href = useHref();
  const read = useCostRead(clientId, subscriptionId);
  if (!read || read.total === 0 || !costReadNote(read)) return null;
  const affected = read.connections.filter(
    (c) => c.state !== "complete" || c.stale || c.latestAttempt,
  );
  return (
    <div
      role="status"
      data-testid="cost-coverage-notice"
      className="mb-4 flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm"
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
      <div className="min-w-0 space-y-1">
        <p className="font-medium">
          Cost data is incomplete: amounts and budgets below do not fully cover{" "}
          {read.total === 1 ? "this connection" : "the connections in scope"}.
        </p>
        <ul className="space-y-0.5 text-muted-foreground">
          {affected.map((a) => (
            <li key={a.connectionId}>
              <Link href={href("/connections")} className="font-medium hover:underline">
                {a.name}
              </Link>
              :{" "}
              {a.state !== "complete"
                ? `costs ${a.state === "unavailable" && a.message ? "unavailable" : STATE_TEXT[a.state]}`
                : [
                    a.stale ? "last complete cost read is stale" : null,
                    a.latestAttempt
                      ? `latest cost read ${a.latestAttempt === "unavailable" && a.message ? "unavailable" : STATE_TEXT[a.latestAttempt]}; amounts are as of the last complete read`
                      : null,
                  ]
                    .filter(Boolean)
                    .join("; ")}
              {a.message ? ` — ${a.message}` : ""}
            </li>
          ))}
          {read.uncoveredSubscriptions > 0 && (
            <li>
              {read.uncoveredSubscriptions} selected subscription
              {read.uncoveredSubscriptions === 1 ? "" : "s"} without a complete cost history
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
