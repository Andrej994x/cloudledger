"use client";

import { DetailsPopover } from "@/features/shared/read-details";
import { syncStatusLabel } from "@/components/shared/badges";
import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import { formatDate, relativeTime } from "@/lib/domain/format";
import {
  DATA_STATE_WORD,
  openReadsText,
  type LastSync,
  type Read,
  type ReadSummary,
  type ServiceStatus,
} from "@/lib/domain/service-status";
import type { SourceReadState } from "@/lib/domain/read-status";
import { cn } from "@/lib/utils";
import { SYNC_KIND_LABEL } from "./capability-status";
import { ServiceStatusBadge } from "./service-row";

/**
 * Three answers that are easily taken for one another, each in its own place (owner request
 * 2026-12-30): is the connection accepted, how did the last sync end, and how old is the data.
 */

/** The connection, and beside it the sync that runs or waits right now. */
export function ConnectionState({
  connection,
  activity,
}: {
  connection: ServiceStatus;
  activity: ServiceStatus | null;
}) {
  const detail = activity?.detail ?? connection.detail;
  return (
    <>
      <span className="flex flex-wrap gap-1.5">
        <ServiceStatusBadge status={connection} accessOnly testId="connection-status" />
        {activity && <ServiceStatusBadge status={activity} testId="sync-activity" />}
      </span>
      {detail && (
        <p className="text-xs wrap-anywhere text-muted-foreground" data-testid="status-detail">
          {detail}
        </p>
      )}
    </>
  );
}

const RESULT_TONE: Partial<Record<NonNullable<LastSync["status"]>, string>> = {
  partial: "text-warning",
  failed: "text-danger",
};

/** "Partial · 3 days ago": the result of the sync itself, never "successful" for a partial one. */
export function LastSyncText({
  last,
  exact = false,
}: {
  last: LastSync | "not_loaded" | null | undefined;
  /** The date and time instead of the age. */
  exact?: boolean;
}) {
  const now = useNow();
  if (last === undefined) return <>…</>;
  if (last === null) return <span className="font-normal text-muted-foreground">None yet</span>;
  if (last === "not_loaded")
    return <span className="font-normal text-muted-foreground">Not loaded</span>;
  const kind = last.kind ? SYNC_KIND_LABEL[last.kind] : null;
  return (
    <span
      data-testid="last-sync"
      title={`${formatDate(last.at, { time: true })} UTC${last.status ? "" : ". The result is in the sync history."}`}
    >
      {last.status && (
        <>
          <span className={cn(RESULT_TONE[last.status])}>{syncStatusLabel(last.status)}</span>
          {" · "}
        </>
      )}
      {exact ? `${formatDate(last.at, { time: true })} UTC` : relativeTime(last.at, now)}
      {kind && (
        <span className="block text-xs font-normal text-muted-foreground">Only the {kind}</span>
      )}
    </span>
  );
}

/**
 * How many sources are current, and behind the numbers of the others which ones they are and
 * what their state means.
 */
export function DataState({
  reads,
  noun,
  of,
}: {
  reads: ReadSummary;
  noun: "sources" | "sets";
  /** The connection, for the name of the details. */
  of: string;
}) {
  const open = openReadsText(reads);
  if (!reads.read) return <span className="font-normal text-muted-foreground">Not read yet</span>;
  return (
    <span className="grid justify-items-start" data-testid="data-state">
      <span>
        {reads.complete} of {reads.total} up to date
      </span>
      {open && (
        <DetailsPopover label={open} title={`Data ${noun} of ${of}`} className="text-left">
          <DataExplained reads={reads} />
        </DetailsPopover>
      )}
    </span>
  );
}

function DataExplained({ reads }: { reads: ReadSummary }) {
  const now = useNow();
  const { organization } = useWorkspace();
  const hours = organization.settings.stale_after_hours;
  const meaning = (state: SourceReadState, rows: readonly Read[]): string => {
    const oldest = rows.flatMap((r) => (r.at ? [r.at] : [])).sort()[0];
    // A read with limits is never called a complete one.
    const limited = rows.some((r) => r.limited);
    switch (state) {
      case "complete":
        return `Read completely in the last ${hours} hours.`;
      case "limited":
        return "Read as far as possible. Entries can be missing, and another sync does not change that.";
      case "stale":
        return `Last ${limited ? "" : "complete "}read ${oldest ? relativeTime(oldest, now) : "at a time not recorded"}, longer than ${hours} hours. The stored data stays visible.`;
      case "outdated":
        return `The latest attempt did not complete. ${limited ? "What was read before" : "The last complete read"} stays visible.`;
      case "partial":
        return "Only a part was read.";
      case "unavailable":
        return "The latest attempt returned no data.";
      case "not_read":
        return "No sync has read them yet.";
    }
  };
  return (
    <dl className="grid max-h-80 gap-3 overflow-y-auto text-xs">
      {DATA_STATE_WORD.map(([state, word]) => {
        const rows = reads.reads.filter((r) => r.state === state);
        if (!rows.length) return null;
        // Named one by one only where each has a reason of its own.
        const reasons = new Map<string, string[]>();
        if (state !== "complete" && state !== "stale")
          for (const r of rows)
            if (r.reason) reasons.set(r.reason, [...(reasons.get(r.reason) ?? []), r.name]);
        const named = new Set([...reasons.values()].flat());
        const rest = rows.filter((r) => !named.has(r.name)).map((r) => r.name);
        return (
          <div key={state}>
            <dt className="text-sm font-medium">
              {rows.length} {word}
            </dt>
            <dd className="grid gap-1 text-muted-foreground">
              <p>{meaning(state, rows)}</p>
              {[...reasons].map(([reason, names]) => (
                <p key={reason} className="wrap-anywhere">
                  <span className="text-foreground">{names.join(", ")}</span>: {reason}
                </p>
              ))}
              {rest.length > 0 && <p className="text-foreground">{rest.join(", ")}</p>}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
