"use client";

import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  CircleDashed,
  CircleHelp,
  Clock,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { useRepoQuery } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import { formatDate, relativeTime } from "@/lib/domain/format";
import { SOURCE_READ_LABEL, type SourceRead, type SourceReadState } from "@/lib/domain/read-status";
import type { Capability } from "@/lib/domain/types";
import {
  CONNECTIONS_FAILED,
  connectionsLookup,
  type ConnectionsLookup,
} from "./connections-lookup";
import { DetailsPopover, ReadDetails, SourceReadList } from "./read-details";
import { useSourceReads } from "./source-reads";

const STATE_STYLE: Record<
  SourceReadState,
  { variant: "success" | "warning" | "danger" | "muted"; icon: LucideIcon }
> = {
  complete: { variant: "success", icon: CheckCircle2 },
  outdated: { variant: "warning", icon: AlertTriangle },
  stale: { variant: "warning", icon: Clock },
  partial: { variant: "warning", icon: CircleDashed },
  unavailable: { variant: "danger", icon: Ban },
  not_read: { variant: "muted", icon: CircleHelp },
};

export function SourceStateBadge({ state }: { state: SourceReadState }) {
  const { variant, icon: Icon } = STATE_STYLE[state];
  return (
    <Badge variant={variant} data-testid="source-state">
      <Icon aria-hidden />
      {SOURCE_READ_LABEL[state]}
    </Badge>
  );
}

/** Connections listed before "Show all"; the ones with something to explain come first. */
const FIRST = 3;

/**
 * N10, N13 and C7.3: the state of one source's reads for each connection in scope, beside the
 * records it produced: a word for the state, when it was last read completely and, apart from
 * that, when a later attempt did not complete and why. It never claims that a scope is complete
 * beyond that. The stored message with Microsoft's code is under "View details".
 */
export function CapabilityReadState({
  capability,
  provider,
  clientId,
  connections: given,
  onlyWhenComplete = false,
  foldComplete = false,
}: {
  capability: Capability;
  /** Microsoft source name, for example "Azure Advisor". */
  provider: string;
  clientId: string | null;
  /** Connections already loaded by the page; read here otherwise. */
  connections?: ConnectionsLookup;
  /** Another notice on the page explains reads that did not complete or are stale. */
  onlyWhenComplete?: boolean;
  /**
   * Several complete reads take one line, with the oldest of them, so that the list below stays
   * on the first screen of a phone. A read with something to explain always keeps its own row.
   */
  foldComplete?: boolean;
}) {
  const loaded = useRepoQuery(
    ["connections", "read-state", clientId],
    (r) => r.listConnections(clientId),
    { enabled: !given },
  );
  const { organization } = useWorkspace();
  const lookup = given ?? connectionsLookup(loaded);
  const [all, setAll] = useState(false);
  const reads = useSourceReads(lookup.connections, capability);
  if (lookup.state === "failed")
    return (
      <p className="mb-4 text-xs text-muted-foreground" data-testid={`read-state-${capability}`}>
        {provider} read state unknown: {CONNECTIONS_FAILED}
      </p>
    );
  if (!reads.length) return null;
  if (onlyWhenComplete && reads.some((r) => r.state !== "complete")) return null;
  const sorted = [...reads].sort(
    (a, b) => Number(a.state === "complete") - Number(b.state === "complete"),
  );
  const complete = reads.filter((r) => r.state === "complete");
  const folded =
    foldComplete && complete.length > 1 && complete.every((r) => r.lastCompleteAt) ? complete : [];
  const rows = folded.length ? sorted.filter((r) => r.state !== "complete") : sorted;
  const shown = all ? rows : rows.slice(0, FIRST);
  const open = reads.filter((r) => r.state !== "complete").length;
  return (
    <div
      className="mb-4 rounded-md border bg-surface-muted px-3 py-2 text-xs"
      data-testid={`read-state-${capability}`}
    >
      <ul className="space-y-2 sm:space-y-1.5" aria-label={`${provider} read state`}>
        {shown.map((r) => (
          <SourceReadRow
            key={r.connectionId}
            read={r}
            provider={provider}
            staleAfterHours={organization.settings.stale_after_hours}
          />
        ))}
        {folded.length > 0 && <CompleteReadsRow reads={folded} provider={provider} />}
      </ul>
      {rows.length > FIRST && (
        <button
          type="button"
          className="mt-2 text-xs font-medium text-primary hover:underline print:hidden"
          aria-expanded={all}
          onClick={() => setAll((v) => !v)}
        >
          {all
            ? "Show fewer connections"
            : folded.length
              ? `Show all ${open} connections not read completely or stale`
              : `Show all ${reads.length} connections (${open} not read completely or stale)`}
        </button>
      )}
    </div>
  );
}

/** Connections whose last read was complete and is not stale, as one line. */
function CompleteReadsRow({ reads, provider }: { reads: readonly SourceRead[]; provider: string }) {
  const now = useNow();
  const oldest = reads
    .map((r) => r.lastCompleteAt!)
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0]!;
  return (
    <li className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <SourceStateBadge state="complete" />
      <span className="min-w-0 font-medium wrap-anywhere">
        {provider}{" "}
        <span className="font-normal text-muted-foreground">· {reads.length} connections</span>
      </span>
      <span className="text-muted-foreground" title={`${formatDate(oldest, { time: true })} UTC`}>
        Oldest complete read {relativeTime(oldest, now)}
      </span>
      <DetailsPopover title={`${provider}, ${reads.length} connections`}>
        <SourceReadList reads={reads} />
      </DetailsPopover>
    </li>
  );
}

function SourceReadRow({
  read: r,
  provider,
  staleAfterHours,
}: {
  read: SourceRead;
  provider: string;
  staleAfterHours: number;
}) {
  const now = useNow();
  return (
    <li className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <SourceStateBadge state={r.state} />
      <span className="min-w-0 font-medium wrap-anywhere">
        {provider} <span className="font-normal text-muted-foreground">· {r.connection}</span>
      </span>
      {r.state !== "not_read" && (
        <span
          className={r.state === "stale" ? "font-medium text-warning" : "text-muted-foreground"}
          title={
            r.state === "stale"
              ? `Older than the ${staleAfterHours}-hour threshold set in the organization settings`
              : undefined
          }
        >
          {r.lastCompleteAt
            ? `Last complete read ${formatDate(r.lastCompleteAt, { time: true })} (${relativeTime(r.lastCompleteAt, now)})`
            : r.hasCompleteRead
              ? "Last complete read: time not recorded"
              : "No complete read yet"}
        </span>
      )}
      {r.reason && (
        <span className="text-muted-foreground">
          Last attempt{r.lastAttemptAt ? ` ${formatDate(r.lastAttemptAt, { time: true })}` : ""}:{" "}
          {r.reason}
        </span>
      )}
      {r.message && <ReadDetails reads={[r]} title={`${provider}, ${r.connection}`} />}
    </li>
  );
}
