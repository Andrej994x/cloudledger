"use client";

import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/domain/format";
import {
  formatAge,
  NO_COMPLETE_READ_TEXT,
  noCompleteRead,
  type CapabilityFreshness,
} from "@/lib/domain/freshness";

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
