"use client";

import { Archive, BellRing, ClipboardCheck, TrendingUp } from "lucide-react";
import { StatTile, TILE_GRID } from "@/components/shared/stat-tile";
import { Skeleton } from "@/components/ui/skeleton";
import { useConnectionsLookup } from "@/features/shared/connections-lookup";
import { useCostRead } from "@/features/shared/cost-read";
import { useCostOverview } from "@/features/shared/insights";
import {
  forecastState,
  ForecastTileValue,
  forecastTileHint,
  useForecast,
} from "@/features/shared/forecast";
import { useScopedAlerts } from "@/features/monitoring/monitor-alerts";
import { useProviderRecords } from "@/features/shared/provider-records";
import { useSourceTile } from "@/features/shared/source-tile";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { addDays, toISODate } from "@/lib/domain/dates";
import { formatNumber } from "@/lib/domain/format";
import { useScope } from "@/lib/data/scope-context";

/**
 * C6: Microsoft operational facts on the dashboard. Each tile is a count of Microsoft records
 * as returned (or Microsoft's forecast), attributed, with a link to the module.
 */
export function OperationsRow({ clientId }: { clientId: string | null }) {
  const can = useCan();
  const href = useHref();
  const connections = useConnectionsLookup(clientId);
  const forecast = useForecast();
  const scope = useScope();
  const costRead = useCostRead(clientId, scope.subscriptionId);
  const costs = useCostOverview(clientId, scope);
  // The spend tile already gives the reason when there is no cost at all.
  const noCosts = !costs.isLoading && !costs.error && costs.overview.length === 0;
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
  const alertTile = useSourceTile({
    capability: "monitor_alerts",
    source: "Azure Monitor alerts",
    connections,
    ...alerts,
  });
  const jobTile = useSourceTile({
    capability: "backup_jobs",
    source: "Azure Backup jobs",
    connections,
    ...jobs,
  });
  const policyTile = useSourceTile({
    capability: "policy",
    source: "Azure Policy",
    connections,
    ...policy,
  });
  return (
    <div className={TILE_GRID[4]} data-testid="operations-row">
      {can("costs.view") && (
        <StatTile
          label="Microsoft forecast, rest of month"
          icon={<TrendingUp />}
          href={href("/costs")}
          value={
            forecast.isLoading ? (
              <Skeleton className="h-7 w-20" />
            ) : (
              <ForecastTileValue forecast={forecast} />
            )
          }
          hint={forecastTileHint(forecast, noCosts ? costRead : null)}
          state={forecastState(forecast)}
        />
      )}
      {can("monitoring.view") && (
        <StatTile
          label="Azure Monitor alerts fired"
          icon={<BellRing />}
          href={href("/monitoring?tab=alerts")}
          {...alertTile(
            fired,
            severityText && fired > 0 ? severityText : "Monitor condition Fired",
          )}
        />
      )}
      {can("monitoring.view") && (
        <StatTile
          label="Failed backup jobs (14 days)"
          icon={<Archive />}
          href={href("/monitoring?tab=backup")}
          {...jobTile(failedJobs, "Azure Backup jobs with status Failed")}
        />
      )}
      {can("governance.view") && (
        <StatTile
          label="Non-compliant policy records"
          icon={<ClipboardCheck />}
          href={href("/governance?tab=policy")}
          {...policyTile(nonCompliant, "Azure Policy state records")}
        />
      )}
    </div>
  );
}
