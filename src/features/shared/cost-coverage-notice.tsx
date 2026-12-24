"use client";

import { AlertTriangle, Clock } from "lucide-react";
import Link from "next/link";
import { useHref } from "@/lib/data/workspace-context";
import { costReadNote } from "@/lib/domain/cost-read";
import { sourceReadText } from "@/lib/domain/read-status";
import { CostReadDetails, useCostRead } from "./cost-read";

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
  // Amounts of a complete but older read are the whole scope's, only not current.
  const complete = read.connections.every((c) => c.state === "complete");
  const covered = complete && read.uncoveredSubscriptions === 0;
  const scope = read.total === 1 ? "this connection" : "the connections in scope";
  return (
    <div
      role="status"
      data-testid="cost-coverage-notice"
      className="mb-4 flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm"
    >
      {covered ? (
        <Clock aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
      ) : (
        <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
      )}
      <div className="min-w-0 space-y-1">
        <p className="font-medium">
          {covered
            ? "Cost data is not current: amounts and budgets below are as of the last complete read."
            : `Cost data is incomplete: amounts and budgets below do not fully cover ${scope}.`}
        </p>
        <ul className="space-y-0.5 text-muted-foreground">
          {affected.map((a) => (
            <li key={a.connectionId} className="wrap-anywhere">
              <Link href={href("/connections")} className="font-medium hover:underline">
                {a.name}
              </Link>
              : {sourceReadText(a.read)}
            </li>
          ))}
          {read.uncoveredSubscriptions > 0 && (
            <li>
              {read.uncoveredSubscriptions} selected subscription
              {read.uncoveredSubscriptions === 1 ? "" : "s"} without a complete cost history
            </li>
          )}
        </ul>
        <CostReadDetails read={read} />
      </div>
    </div>
  );
}
