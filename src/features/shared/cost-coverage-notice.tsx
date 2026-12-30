"use client";

import { AlertTriangle, Clock } from "lucide-react";
import Link from "next/link";
import { useHref } from "@/lib/data/workspace-context";
import { costReadNote } from "@/lib/domain/cost-read";
import { pluralize } from "@/lib/domain/format";
import { shortReadText } from "@/lib/domain/read-status";
import { CostReadDetails, useCostRead } from "./cost-read";

/** Connections named in the notice; the details have all of them. */
const NAMED = 4;

/**
 * Discloses the cost read state of the scope (F-503, F-504, F-01 CBD-31): connections whose cost
 * data was never read, failed, was throttled, is incomplete, unavailable or stale, and selected
 * subscriptions without a complete cost history. Amounts and budgets on the page then do not
 * fully cover the scope; missing data is never shown as zero. One line for one connection; times
 * and Microsoft's own message are under its details.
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
  const none = read.connections.every((c) => c.state !== "complete" && c.state !== "partial");
  // A connection without a complete read has no complete subscriptions either: said once.
  const uncovered = complete ? read.uncoveredSubscriptions : 0;
  const Icon = covered ? Clock : AlertTriangle;
  const single = read.total === 1 ? affected[0] : undefined;
  return (
    <div
      role="status"
      data-testid="cost-coverage-notice"
      className="mb-4 flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning/5 px-3 py-2 text-sm"
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="font-medium">
            {covered
              ? "Cost data is not current."
              : none
                ? "Cost data is unavailable."
                : "Cost data is incomplete."}
          </span>
          {single && <span className="text-muted-foreground">{shortReadText(single.read)}</span>}
          {uncovered > 0 && (
            <span className="text-muted-foreground">
              {pluralize(uncovered, "selected subscription")} without a complete cost history.
            </span>
          )}
          <CostReadDetails read={read} />
        </div>
        {!single && affected.length > 0 && (
          <ul className="mt-0.5 text-muted-foreground">
            {affected.slice(0, NAMED).map((a) => (
              <li key={a.connectionId} className="wrap-anywhere">
                <Link
                  href={href(`/connections?connection=${a.connectionId}`)}
                  className="font-medium hover:underline"
                >
                  {a.name}
                </Link>
                : {shortReadText(a.read)}
              </li>
            ))}
            {affected.length > NAMED && (
              <li>{pluralize(affected.length - NAMED, "more connection")}: see the details</li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
