"use client";

import { AlertTriangle, Clock } from "lucide-react";
import Link from "next/link";
import { DetailsPopover, DirectoryReadList, SourceReadList } from "@/features/shared/read-details";
import type { ScopeFilter } from "@/features/shared/scope-filter";
import { connectionLabel } from "@/lib/domain/connection-name";
import { useConnections, useGraphConnections } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useHref, useWorkspace } from "@/lib/data/workspace-context";
import { DIRECTORY_SHORT, joinNames } from "@/lib/domain/directory";
import { directoryReads } from "@/lib/domain/directory-read";
import { formatAge, listCapabilitiesShort } from "@/lib/domain/freshness";
import { pluralize } from "@/lib/domain/format";
import { sourceRead, type SourceReadState } from "@/lib/domain/read-status";
import { CAPABILITIES } from "@/lib/domain/types";

/** One connection's sources that were not read completely and recently, in a few words. */
function summary<R extends { state: SourceReadState; ageHours: number | null }>(
  all: readonly R[],
  names: (reads: readonly R[]) => string,
) {
  const reads = all.filter((r) => r.state !== "complete" && r.state !== "not_read");
  const stale = reads.filter((r) => r.state === "stale");
  const partial = reads.filter((r) => r.state === "partial");
  const missing = reads.filter((r) => r.state === "unavailable");
  const oldest = Math.max(...stale.map((r) => r.ageHours ?? 0));
  const parts = [
    stale.length
      ? `stale, last complete read ${formatAge(oldest)} ago${
          stale.length <= 3 ? ` (${names(stale)})` : ""
        }`
      : null,
    missing.length ? `not available: ${names(missing)}` : null,
    partial.length ? `read only in part: ${names(partial)}` : null,
    reads.length && reads.every((r) => r.state === "outdated")
      ? "a later sync did not complete"
      : null,
  ].filter(Boolean);
  return { reads, stale: stale.length > 0, text: parts.join("; ") };
}

/**
 * The one place on the dashboard that says how old and how complete the data is, per connection of
 * Azure and Microsoft Graph. A subscription narrows only the first: a directory belongs to a whole
 * tenant, and its items stay on the page.
 * The tiles below only carry a short state, so the same sentence does not stand in each of them.
 * Nothing is shown when every source was read completely and recently.
 */
export function DashboardDataNotice({ scope }: { scope: ScopeFilter }) {
  const { organization } = useWorkspace();
  const href = useHref();
  const now = useNow();
  const staleAfter = organization.settings.stale_after_hours;
  const connections = useConnections(scope.scope.clientId);
  const graph = useGraphConnections(scope.scope.clientId);
  const rows = [
    ...(connections.data ?? [])
      .filter((c) => c.status !== "disabled" && scope.reads(c.id))
      .map((c) => {
        const { reads, ...said } = summary(
          CAPABILITIES.map((k) => sourceRead(c, k, now, staleAfter)),
          (rows) => listCapabilitiesShort(rows.map((r) => r.capability)),
        );
        return { c, ...said, details: <SourceReadList reads={reads} by="source" /> };
      }),
    ...(graph.data ?? [])
      .filter((c) => c.status !== "disabled")
      .map((c) => {
        const { reads, ...said } = summary(directoryReads(c, now, staleAfter), (rows) =>
          joinNames(rows.map((r) => DIRECTORY_SHORT[r.type])),
        );
        return {
          c,
          ...said,
          details: <DirectoryReadList reads={reads.map((read) => ({ read }))} />,
        };
      }),
  ].filter((r) => r.text);
  if (!rows.length) return null;
  const Icon = rows.some((r) => r.stale) ? Clock : AlertTriangle;
  const shown = rows.slice(0, 3);
  return (
    <div
      role="status"
      data-testid="dashboard-data-notice"
      className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/5 px-3 py-2 text-sm"
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
      <ul className="min-w-0 flex-1 space-y-0.5">
        {shown.map(({ c, details, text }) => (
          <li key={c.id} className="flex flex-wrap items-baseline gap-x-2">
            <span className="min-w-0 wrap-anywhere">
              <Link
                href={href(`/connections?connection=${c.id}`)}
                className="font-medium hover:underline"
              >
                {connectionLabel(c)}
              </Link>
              : {text}
            </span>
            <DetailsPopover title={`${connectionLabel(c)}, state of the data`}>
              {details}
            </DetailsPopover>
          </li>
        ))}
        {rows.length > shown.length && (
          <li>
            <Link href={href("/connections")} className="text-primary hover:underline">
              {pluralize(rows.length - shown.length, "more connection")}
            </Link>
          </li>
        )}
      </ul>
    </div>
  );
}
