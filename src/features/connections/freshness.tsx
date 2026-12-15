"use client";

import { Clock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useNow } from "@/lib/data/use-now";
import { formatDate, relativeTime } from "@/lib/domain/format";
import {
  connectionFreshness,
  formatAge,
  listCapabilities,
  NO_COMPLETE_READ_TEXT,
  noCompleteRead,
  type CapabilityFreshness,
} from "@/lib/domain/freshness";
import type { Connection } from "@/lib/domain/types";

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
      <p className="flex items-center gap-1 text-xs text-muted-foreground">
        <Clock aria-hidden className="size-3 shrink-0" />{" "}
        {f.state === "never_checked"
          ? "Not read yet"
          : Object.values(f.byCapability).some((c) => c.attempted)
            ? "No complete read yet"
            : "Not read yet"}
      </p>
    );
  const caps = listCapabilities(f.stale.map((x) => x.capability));
  const oldest = f.stale[0]!;
  return (
    <p
      className="flex items-start gap-1 text-xs text-warning"
      data-testid="connection-freshness"
      title={`Older than the ${staleAfterHours}-hour threshold set in the organization settings`}
    >
      <Clock aria-hidden className="mt-0.5 size-3 shrink-0" />
      <span className={compact ? "line-clamp-2" : undefined}>
        Stale data: {caps}
        {compact
          ? ` (oldest ${formatAge(oldest.ageHours!)})`
          : `, last complete ${relativeTime(oldest.lastCompleteAt, now)} (older than ${staleAfterHours} hours)`}
      </span>
    </p>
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
