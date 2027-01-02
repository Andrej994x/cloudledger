"use client";

import { DETAILED_PAGE_SIZE, useListKey } from "@/lib/use-page";
import { cn } from "@/lib/utils";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar, MultiFilter } from "@/components/shared/filters";
import { StatTile, TILE_GRID } from "@/components/shared/stat-tile";
import { ErrorState } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { useConnectionsLookup } from "@/features/shared/connections-lookup";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import {
  MsValue,
  MsWords,
  NotReturnedBadge,
  RecordViewSelect,
  RecordsEmpty,
  recordCsvBase,
  useClientColumn,
  useProviderRecords,
  WordsNote,
} from "@/features/shared/provider-records";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useSourceTile } from "@/features/shared/source-tile";
import { useSubscriptions } from "@/lib/data/hooks";
import { formatDate } from "@/lib/domain/format";
import { microsoftWords } from "@/lib/domain/microsoft-values";
import type { ProviderRecord, ProviderRecordView } from "@/lib/domain/types";
import { DetailsPopover } from "@/features/shared/read-details";

interface Extension {
  name: string | null;
  /** Documented as "True" or "False"; a real boolean is kept as one when it is stored. */
  isEnabled: string | boolean | null;
  operationStatus: string | null;
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

/**
 * C4: Microsoft Defender for Cloud plan settings per subscription (`Microsoft.Security/pricings`):
 * pricing tier, sub-plan, extensions, enablement time and Microsoft's coverage status, as
 * returned. A plan setting is not protection, and a plan that is not listed is "not returned",
 * never "disabled". No per-resource settings are read.
 */
/** Only Microsoft's "True" is on and only its "False" is off; anything else is named apart. */
export function extensionsText(ext: readonly Pick<Extension, "isEnabled">[]): string {
  const states = ext.map((e) => String(e.isEnabled).toLowerCase());
  const on = states.filter((s) => s === "true").length;
  const unknown = states.filter((s) => s !== "true" && s !== "false").length;
  if (unknown === ext.length) return `${ext.length}, state unknown`;
  return `${on} of ${ext.length} enabled${unknown ? `, ${unknown} unknown` : ""}`;
}

/** Every value of a plan that this page writes in words. */
const ownWords = ({ title, data: d }: ProviderRecord): unknown[] => [
  title,
  d.resourcesCoverageStatus,
  ...(Array.isArray(d.extensions)
    ? (d.extensions as Extension[]).flatMap((e) => [e.name, e.isEnabled])
    : []),
];
const SWITCH: Record<string, string> = {
  True: "enabled",
  true: "enabled",
  False: "not enabled",
  false: "not enabled",
};

/** Microsoft's "True" and "False" of an extension; any other value stays as returned. */
const switchWord = (isEnabled: string | boolean | null) =>
  isEnabled == null ? "not reported" : (SWITCH[String(isEnabled)] ?? String(isEnabled));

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
  const listKey = useListKey(view, tiers);
  const rows = records.rows.filter(
    (r) => !tiers.length || tiers.includes(r.state ?? "Not reported"),
  );
  const tierOptions = [...new Set(records.rows.map((r) => r.state ?? "Not reported"))]
    .sort()
    .map((t) => ({ value: t, label: t }));
  const subsRead = new Set(records.rows.map((r) => r.subscriptionId)).size;

  const clientColumn = useClientColumn<ProviderRecord>(clientId);
  const columns = useMemo<ColumnDef<ProviderRecord>[]>(
    () => [
      {
        id: "plan",
        header: "Plan",
        accessorFn: (r) => r.title ?? "",
        cell: ({ row: { original: r } }) => (
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">
              <MsWords value={r.title} />
            </span>
            <NotReturnedBadge since={r.notReturnedSince} />
            {r.data.deprecated === true && <Badge variant="muted">Deprecated (Microsoft)</Badge>}
          </div>
        ),
      },
      ...clientColumn,
      {
        id: "subscription",
        header: "Subscription",
        accessorFn: (r) => subName.get(r.subscriptionId) ?? "",
        cell: ({ row: { original: r } }) => subName.get(r.subscriptionId) ?? "Subscription",
      },
      {
        id: "tier",
        header: "Pricing tier",
        accessorFn: (r) => r.state ?? "",
        cell: ({ row: { original: r } }) => (
          <Badge variant={r.state === "Standard" ? "info" : "outline"}>
            {r.state ?? "Not reported"}
          </Badge>
        ),
      },
      {
        id: "subPlan",
        header: "Sub-plan",
        accessorFn: (r) => str(r.data.subPlan) ?? "",
        cell: ({ row: { original: r } }) => <MsValue value={r.data.subPlan} />,
      },
      {
        id: "extensions",
        header: "Extensions",
        cell: ({ row: { original: r } }) => {
          const ext = (Array.isArray(r.data.extensions) ? r.data.extensions : []) as Extension[];
          if (!ext.length) return <span className="text-muted-foreground">None returned</span>;
          return (
            <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
              <span>{extensionsText(ext)}</span>
              <DetailsPopover
                title={`Extensions of ${r.title ? microsoftWords(r.title) : "the plan"}`}
                label="Details"
              >
                <ul className="space-y-1">
                  {ext.map((e) => (
                    <li key={e.name ?? ""} className="wrap-anywhere">
                      <MsWords value={e.name} />: {switchWord(e.isEnabled)}
                      {e.operationStatus ? ` (${e.operationStatus})` : ""}
                    </li>
                  ))}
                </ul>
              </DetailsPopover>
            </div>
          );
        },
      },
      {
        id: "coverage",
        header: "Coverage status",
        accessorFn: (r) => str(r.data.resourcesCoverageStatus) ?? "",
        cell: ({ row: { original: r } }) => <MsWords value={r.data.resourcesCoverageStatus} />,
      },
      {
        id: "enabled",
        header: "Enabled since",
        accessorFn: (r) => str(r.data.enablementTime) ?? "",
        cell: ({ row: { original: r } }) =>
          str(r.data.enablementTime) ? (
            formatDate(str(r.data.enablementTime))
          ) : (
            <span className="text-muted-foreground">Not reported</span>
          ),
      },
    ],
    [subName, clientColumn],
  );

  return (
    <section aria-label="Defender plans">
      <CapabilityReadState
        capability="defender_plans"
        provider="Defender plan settings"
        clientId={clientId}
        connections={connections}
        aboutHref="https://learn.microsoft.com/rest/api/defenderforcloud/pricings/list"
        about={
          <>
            <p>
              Defender for Cloud plan settings of each subscription as Microsoft returns them. A
              plan setting describes configuration and billing tier; it is not a statement that
              resources are protected. A plan Microsoft did not return is unknown, not disabled.
            </p>
            <WordsNote values={records.rows.flatMap(ownWords)} own={SWITCH} />
          </>
        }
      />
      <ScopeNotice
        filter={records.scopeFilter}
        message="Plan settings belong to a subscription, not to a project or environment."
      />
      <div className={cn(TILE_GRID[3], "mb-3")}>
        <StatTile
          label="Plans returned"
          {...tile(records.rows.length, `In ${subsRead} subscription${subsRead === 1 ? "" : "s"}`, {
            brief: true,
          })}
        />
        <StatTile
          label="Standard tier"
          {...tile(records.rows.filter((r) => r.state === "Standard").length, undefined, {
            brief: true,
          })}
        />
        <StatTile
          label="Free tier"
          {...tile(records.rows.filter((r) => r.state === "Free").length, undefined, {
            brief: true,
          })}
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
          filterKey={listKey}
          columns={columns}
          isLoading={records.isLoading}
          getRowId={(r) => r.id}
          empty="No plans match these filters."
          caption="Defender for Cloud plan settings"
          pageSize={DETAILED_PAGE_SIZE}
        />
      )}
    </section>
  );
}
