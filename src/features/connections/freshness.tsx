"use client";

import { AlertTriangle, Clock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useNow } from "@/lib/data/use-now";
import { formatDate, relativeTime } from "@/lib/domain/format";
import {
  connectionFreshness,
  formatAge,
  listCapabilitiesShort,
  NO_COMPLETE_READ_TEXT,
  noCompleteRead,
  type CapabilityFreshness,
} from "@/lib/domain/freshness";
import { DetailsPopover, SourceReadList } from "@/features/shared/read-details";
import { sourceRead } from "@/lib/domain/read-status";
import { CAPABILITIES, type Connection } from "@/lib/domain/types";

/**
 * C1-13: data freshness on the C1 surfaces (connections list and details, dashboard connection
 * tile; the Action Center item is built in the domain). Evaluated at render time from each
 * capability's last complete result and the organization's threshold, so it is correct with no
 * synchronization running. Stale data stays visible as of its last complete read.
 */
export function ConnectionFreshnessNote({
  connection,
  staleAfterHours,
  compact = false,
}: {
  connection: Pick<Connection, "capabilities" | "status">;
  staleAfterHours: number;
  compact?: boolean;
}) {
  const now = useNow();
  if (connection.status === "disabled") return null;
  const f = connectionFreshness(connection, now, staleAfterHours);
  if (f.state === "fresh") return null;
  if (f.state === "never_collected" || f.state === "never_checked")
    return (
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        <Clock aria-hidden className="size-3 shrink-0" />{" "}
        {f.state === "never_checked"
          ? "Not read yet"
          : Object.values(f.byCapability).some((c) => c.attempted)
            ? "No complete read yet"
            : "Not read yet"}
      </span>
    );
  const caps = listCapabilitiesShort(f.stale.map((x) => x.capability));
  const oldest = f.stale[0]!;
  return (
    <span
      className="flex w-fit items-start gap-1.5 rounded-md bg-warning-soft px-2 py-1 text-xs text-warning"
      data-testid="connection-freshness"
      title={`Older than the ${staleAfterHours}-hour threshold set in the organization settings`}
    >
      <Clock aria-hidden className="mt-0.5 size-3 shrink-0" />
      <span>
        <span className="font-semibold">Stale data: {caps}</span>
        {compact
          ? `, oldest complete read ${formatAge(oldest.ageHours!)} ago`
          : `, oldest complete read ${formatDate(oldest.lastCompleteAt, { time: true })} (${relativeTime(oldest.lastCompleteAt, now)}, older than ${staleAfterHours} hours)`}
      </span>
    </span>
  );
}

/**
 * What needs explaining about a connection's reads, in two short lines and one "View details"
 * (C7.3): sources that are unavailable or partly read, and stale data. The details list every
 * one of them with its last attempt, last complete read and unchanged message.
 */
export function ConnectionReadNotes({
  connection: c,
  staleAfterHours,
  message,
  compact = false,
}: {
  connection: Connection;
  staleAfterHours: number;
  /** The connection's status message, when the surface shows one. */
  message: string | null;
  compact?: boolean;
}) {
  const now = useNow();
  const reads = CAPABILITIES.map((k) => sourceRead(c, k, now, staleAfterHours)).filter(
    (r) => r.state !== "complete" && r.state !== "not_read",
  );
  // Only the engine's own summary is explained by the reads; another reason stands by itself.
  const explained = c.status !== "disabled" && reads.length > 0;
  return (
    <span className="grid justify-items-start gap-1.5">
      {message && (
        <span
          className={`flex items-start gap-1.5 text-warning ${compact ? "text-xs" : "text-sm"}`}
          data-testid="connection-message"
        >
          <AlertTriangle
            aria-hidden
            className={`mt-0.5 shrink-0 ${compact ? "size-3" : "size-4"}`}
          />
          <span className="wrap-anywhere">{message}</span>
        </span>
      )}
      <ConnectionFreshnessNote connection={c} staleAfterHours={staleAfterHours} compact={compact} />
      {explained && (
        <DetailsPopover
          title={`${c.displayName}, sources that are unavailable, partly read or stale`}
          label={`View details (${reads.length})`}
        >
          <SourceReadList reads={reads} by="source" />
        </DetailsPopover>
      )}
    </span>
  );
}

/** One capability's freshness in the connection details. */
export function CapabilityFreshnessLine({ f }: { f: CapabilityFreshness | undefined }) {
  if (!f) return null;
  const none = noCompleteRead(f);
  if (none)
    return (
      <p className="text-xs text-muted-foreground" data-testid="capability-no-complete-read">
        {NO_COMPLETE_READ_TEXT[none]}
        {none !== "not_read" && f.latestAttemptAt
          ? ` (latest attempt ${formatDate(f.latestAttemptAt, { time: true })})`
          : ""}
      </p>
    );
  return (
    <p className={`text-xs ${f.state === "stale" ? "text-warning" : "text-muted-foreground"}`}>
      {f.state === "stale" ? (
        <Badge variant="warning" className="mr-1 px-1.5 py-0 text-[11px]">
          Stale
        </Badge>
      ) : null}
      {f.state === "stale" ? "Last complete result " : "Complete as of "}
      {formatDate(f.lastCompleteAt, { time: true })}
      {f.state === "stale" && ` (${formatAge(f.ageHours!)} ago)`}
    </p>
  );
}
