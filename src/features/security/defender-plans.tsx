"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar, MultiFilter } from "@/components/shared/filters";
import { StatTile } from "@/components/shared/stat-tile";
import { ErrorState } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { useConnectionsLookup } from "@/features/shared/connections-lookup";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import {
  MicrosoftSource,
  MsValue,
  NotReturnedBadge,
  RecordViewSelect,
  RecordsEmpty,
  recordCsvBase,
  useProviderRecords,
} from "@/features/shared/provider-records";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useSourceTile } from "@/features/shared/source-tile";
import { useSubscriptions } from "@/lib/data/hooks";
import { formatDate } from "@/lib/domain/format";
import type { ProviderRecord, ProviderRecordView } from "@/lib/domain/types";

interface Extension {
  name: string | null;
  isEnabled: string | null;
  operationStatus: string | null;
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

/**
 * C4: Microsoft Defender for Cloud plan settings per subscription (`Microsoft.Security/pricings`):
 * pricing tier, sub-plan, extensions, enablement time and Microsoft's coverage status, as
 * returned. A plan setting is not protection, and a plan that is not listed is "not returned",
 * never "disabled". No per-resource settings are read.
 */
export function DefenderPlans({ clientId }: { clientId: string | null }) {
  const [view, setView] = useState<ProviderRecordView>("current");
  const records = useProviderRecords("defender-plans", ["defender_plan"], view);
  const connections = useConnectionsLookup(clientId);
  const tile = useSourceTile({
    capability: "defender_plans",
    source: "Defender plan settings",
    connections,
    ...records,
  });
  const { data: subscriptions = [] } = useSubscriptions(clientId);
  const subName = useMemo(
    () => new Map(subscriptions.map((s) => [s.id, s.displayName])),
    [subscriptions],
  );
  const [tiers, setTiers] = useState<string[]>([]);
  const rows = records.rows.filter((r) => !tiers.length || tiers.includes(r.state ?? ""));
  const tierOptions = [...new Set(records.rows.map((r) => r.state ?? "Not reported"))]
    .sort()
    .map((t) => ({ value: t, label: t }));
  const subsRead = new Set(records.rows.map((r) => r.subscriptionId)).size;

  const columns = useMemo<ColumnDef<ProviderRecord>[]>(
    () => [
      {
        id: "plan",
        header: "Plan (Microsoft)",
        cell: ({ row: { original: r } }) => (
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{r.title}</span>
            <NotReturnedBadge since={r.notReturnedSince} />
            {r.data.deprecated === true && <Badge variant="muted">Deprecated (Microsoft)</Badge>}
          </div>
        ),
      },
      {
        id: "subscription",
        header: "Subscription",
        cell: ({ row: { original: r } }) => subName.get(r.subscriptionId) ?? "Subscription",
      },
      {
        id: "tier",
        header: "Pricing tier",
        cell: ({ row: { original: r } }) => (
          <Badge variant={r.state === "Standard" ? "info" : "outline"}>
            {r.state ?? "Not reported"}
          </Badge>
        ),
      },
      {
        id: "subPlan",
        header: "Sub-plan",
        cell: ({ row: { original: r } }) => <MsValue value={r.data.subPlan} />,
      },
      {
        id: "extensions",
        header: "Extensions (Microsoft)",
        cell: ({ row: { original: r } }) => {
          const ext = (Array.isArray(r.data.extensions) ? r.data.extensions : []) as Extension[];
          if (!ext.length) return <span className="text-muted-foreground">None returned</span>;
          return (
            <ul className="text-xs">
              {ext.map((e) => (
                <li key={e.name ?? ""}>
                  {e.name}: isEnabled {e.isEnabled ?? "not reported"}
                  {e.operationStatus ? ` (${e.operationStatus})` : ""}
                </li>
              ))}
            </ul>
          );
        },
      },
      {
        id: "coverage",
        header: "Coverage status (Microsoft)",
        cell: ({ row: { original: r } }) => <MsValue value={r.data.resourcesCoverageStatus} />,
      },
      {
        id: "enabled",
        header: "Enablement time",
        cell: ({ row: { original: r } }) =>
          str(r.data.enablementTime) ? (
            formatDate(str(r.data.enablementTime))
          ) : (
            <span className="text-muted-foreground">Not reported</span>
          ),
      },
    ],
    [subName],
  );

  return (
    <section aria-label="Defender plans">
      <MicrosoftSource href="https://learn.microsoft.com/rest/api/defenderforcloud/pricings/list">
        Defender for Cloud plan settings of each subscription as Microsoft returns them. A plan
        setting describes configuration and billing tier; it is not a statement that resources are
        protected. A plan Microsoft did not return is unknown, not disabled.
      </MicrosoftSource>
      <CapabilityReadState
        capability="defender_plans"
        provider="Defender plan settings"
        clientId={clientId}
        connections={connections}
      />
      <ScopeNotice
        filter={records.scopeFilter}
        message="Plan settings belong to a subscription; a project or environment scope does not narrow them."
      />
      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <StatTile
          label="Plans returned"
          {...tile(
            records.rows.length,
            `Across ${subsRead} subscription${subsRead === 1 ? "" : "s"} read`,
            { brief: true },
          )}
        />
        <StatTile
          label="Standard tier"
          {...tile(
            records.rows.filter((r) => r.state === "Standard").length,
            "Pricing tier as returned by Microsoft",
            { brief: true },
          )}
        />
        <StatTile
          label="Free tier"
          {...tile(
            records.rows.filter((r) => r.state === "Free").length,
            "Pricing tier as returned by Microsoft",
            { brief: true },
          )}
        />
      </div>
      <FilterBar>
        <RecordViewSelect id="plan-view" value={view} onChange={setView} />
        <MultiFilter label="Tier" options={tierOptions} selected={tiers} onChange={setTiers} />
        <div className="ml-auto">
          <ExportCsvButton<ProviderRecord>
            name="defender-plans"
            disabled={!rows.length}
            load={() => rows}
            columns={[
              { header: "Plan", value: (r) => r.title ?? "" },
              { header: "Pricing tier", value: (r) => r.state ?? "" },
              { header: "Sub-plan", value: (r) => str(r.data.subPlan) ?? "" },
              {
                header: "Coverage status",
                value: (r) => str(r.data.resourcesCoverageStatus) ?? "",
              },
              { header: "Enablement time", value: (r) => str(r.data.enablementTime) ?? "" },
              {
                header: "Extensions",
                value: (r) =>
                  ((r.data.extensions as Extension[] | undefined) ?? [])
                    .map((e) => `${e.name}=${e.isEnabled}`)
                    .join("; "),
              },
              ...recordCsvBase((id) => subName.get(id) ?? id),
            ]}
          />
        </div>
      </FilterBar>
      {records.error ? (
        <ErrorState error={records.error} onRetry={() => void records.refetch()} />
      ) : !records.isLoading && records.rows.length === 0 && view === "current" ? (
        <RecordsEmpty
          capability="defender_plans"
          connections={connections}
          source="Defender plan settings"
          none="No Defender plan settings returned"
        />
      ) : (
        <DataTable
          data={rows}
          columns={columns}
          isLoading={records.isLoading}
          getRowId={(r) => r.id}
          empty="No plans match these filters."
          caption="Defender for Cloud plan settings"
        />
      )}
    </section>
  );
}
