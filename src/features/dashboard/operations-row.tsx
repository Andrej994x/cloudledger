"use client";

import { Archive, BellRing, ClipboardCheck, TrendingUp } from "lucide-react";
import { StatTile } from "@/components/shared/stat-tile";
import { Skeleton } from "@/components/ui/skeleton";
import { ForecastTileValue, forecastTileHint, useForecast } from "@/features/shared/forecast";
import { useScopedAlerts } from "@/features/monitoring/monitor-alerts";
import { useProviderRecords } from "@/features/shared/provider-records";
import { readStateText } from "@/features/shared/capability-read-state";
import { useConnections } from "@/lib/data/hooks";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { addDays, toISODate } from "@/lib/domain/dates";
import { formatNumber } from "@/lib/domain/format";
import type { Capability, Connection } from "@/lib/domain/types";

/** A count, or why there is none: never 0 for a source that was not read. */
function countOrState(
  n: number,
  capability: Capability,
  connections: readonly Connection[],
  source: string,
): { value: string; hint: string | null } {
  const live = connections.filter((c) => c.status !== "disabled");
  const read = live.filter((c) => {
    const s = c.capabilities[capability];
    return s && s.status !== "unknown" && s.source !== "connection_check";
  });
  if (
    n > 0 ||
    (read.length > 0 && read.every((c) => c.capabilities[capability]!.status === "available"))
  )
    return { value: formatNumber(n), hint: null };
  if (live.length === 0) return { value: "—", hint: "No cloud connection" };
  return {
    value: read.length === 0 ? "Not read yet" : "Not available",
    hint: live.map((c) => `${c.displayName}: ${readStateText(c, capability, source)}`).join(" "),
  };
}

/**
 * C6: Microsoft operational facts on the dashboard. Each tile is a count of Microsoft records
 * as returned (or Microsoft's forecast), attributed, with a link to the module.
 */
export function OperationsRow({ clientId }: { clientId: string | null }) {
  const can = useCan();
  const href = useHref();
  const { data: connections = [] } = useConnections(clientId);
  const forecast = useForecast();
  const alerts = useScopedAlerts("current");
  const since = addDays(toISODate(new Date()), -14);
  const jobs = useProviderRecords("dash-backup-jobs", ["backup_job"], "all", { from: since });
  const policy = useProviderRecords("dash-policy", ["policy_state"], "current");
  const firedRows = alerts.rows.filter((a) => a.monitorCondition === "Fired");
  const fired = firedRows.length;
  // Microsoft's severities as returned (Sev0 most severe); an absent severity is counted apart.
  const bySeverity = new Map<string, number>();
  for (const x of firedRows) {
    const k = x.severity ?? "Severity not returned";
    bySeverity.set(k, (bySeverity.get(k) ?? 0) + 1);
  }
  const severityText = [...bySeverity.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, n]) => `${k} ${formatNumber(n)}`)
    .join(" · ");
  const failedJobs = jobs.rows.filter((j) => j.state === "Failed").length;
  const nonCompliant = policy.rows.filter((p) => p.state === "NonCompliant").length;
  const loading = <Skeleton className="h-7 w-20" />;
  const a = countOrState(fired, "monitor_alerts", connections, "Azure Monitor alerts");
  const b = countOrState(failedJobs, "backup_jobs", connections, "Azure Backup jobs");
  const p = countOrState(nonCompliant, "policy", connections, "Azure Policy");
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" data-testid="operations-row">
      {can("costs.view") && (
        <StatTile
          label="Forecast, rest of month (Microsoft)"
          icon={<TrendingUp />}
          href={href("/costs")}
          value={forecast.isLoading ? loading : <ForecastTileValue forecast={forecast} />}
          hint={forecastTileHint(forecast)}
        />
      )}
      {can("monitoring.view") && (
        <StatTile
          label="Azure Monitor alerts fired"
          icon={<BellRing />}
          href={href("/monitoring?tab=alerts")}
          value={alerts.isLoading ? loading : a.value}
          hint={
            a.hint ??
            (severityText
              ? `${severityText} (Microsoft severity). Monitor condition Fired, as returned by Azure Monitor`
              : "Monitor condition Fired, as returned by Azure Monitor")
          }
        />
      )}
      {can("monitoring.view") && (
        <StatTile
          label="Failed backup jobs (14 days)"
          icon={<Archive />}
          href={href("/monitoring?tab=backup")}
          value={jobs.isLoading ? loading : b.value}
          hint={b.hint ?? "Job status Failed, as returned by Azure Backup"}
        />
      )}
      {can("governance.view") && (
        <StatTile
          label="NonCompliant policy records"
          icon={<ClipboardCheck />}
          href={href("/governance?tab=policy")}
          value={policy.isLoading ? loading : p.value}
          hint={p.hint ?? "Policy state records, as returned by Azure Policy (not a percentage)"}
        />
      )}
    </div>
  );
}
