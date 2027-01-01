"use client";

import { DETAILED_PAGE_SIZE, useListKey } from "@/lib/use-page";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar, MultiFilter } from "@/components/shared/filters";
import { ErrorState } from "@/components/shared/states";
import { useConnectionsLookup } from "@/features/shared/connections-lookup";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import {
  MsBadge,
  MsValue,
  NotReturnedBadge,
  RecordViewSelect,
  armName,
  RecordsEmpty,
  ResourceRef,
  recordCsvBase,
  useClientColumn,
  useProviderRecords,
  useResourcesByKey,
  WordsNote,
} from "@/features/shared/provider-records";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useSubscriptions } from "@/lib/data/hooks";
import { microsoftWords } from "@/lib/domain/microsoft-values";
import type { ProviderRecord, ProviderRecordView } from "@/lib/domain/types";

const str = (v: unknown) => (typeof v === "string" ? v : null);
const LEVEL_LABEL: Record<string, string> = {
  subscription: "Subscription",
  resource_group: "Resource group",
  resource: "Resource",
};

/**
 * C2: Azure management locks as Microsoft lists them for each subscription. The table shows
 * where each lock is defined (its scope); a lock on a subscription or resource group also
 * applies to what is inside it, which CloudLedger states as Microsoft documents it and does not
 * expand into per-resource claims.
 */
export function AzureLocks({ clientId }: { clientId: string | null }) {
  const [view, setView] = useState<ProviderRecordView>("current");
  const records = useProviderRecords("locks", ["lock"], view);
  const connections = useConnectionsLookup(clientId);
  const { data: subscriptions = [] } = useSubscriptions(clientId);
  const subName = useMemo(
    () => new Map(subscriptions.map((s) => [s.id, s.displayName])),
    [subscriptions],
  );
  const resources = useResourcesByKey(records.rows.map((r) => r.resourceKey));
  const [levels, setLevels] = useState<string[]>([]);
  const listKey = useListKey(view, levels);
  const rows = records.rows.filter((r) => !levels.length || levels.includes(r.state ?? ""));

  const clientColumn = useClientColumn<ProviderRecord>(clientId);
  const columns: ColumnDef<ProviderRecord>[] = [
    {
      id: "name",
      header: "Lock",
      accessorFn: (r) => r.title ?? "",
      cell: ({ row: { original: r } }) => (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{r.title ?? "Not reported"}</span>
          <NotReturnedBadge since={r.notReturnedSince} />
        </div>
      ),
    },
    ...clientColumn,
    {
      id: "level",
      header: "Level",
      accessorFn: (r) => r.state ?? "",
      cell: ({ row: { original: r } }) => (
        <MsBadge value={r.state} variant={r.state === "ReadOnly" ? "warning" : "outline"} />
      ),
    },
    {
      id: "scope",
      header: "Defined on",
      accessorFn: (r) => r.resourceKey ?? subName.get(r.subscriptionId) ?? "",
      cell: ({ row: { original: r } }) => {
        const level = str(r.data.scopeLevel) ?? "";
        return (
          <div className="text-xs">
            <p className="text-muted-foreground">
              {LEVEL_LABEL[level] ?? "Scope"}
              {level !== "resource" && " and everything in it"}
            </p>
            {level === "subscription" ? (
              <p className="font-medium wrap-anywhere">{subName.get(r.subscriptionId)}</p>
            ) : level === "resource_group" ? (
              // Resource groups are containers, not inventory rows: name only.
              <p className="font-medium" title={r.resourceKey ?? undefined}>
                {r.resourceKey ? armName(r.resourceKey) : "Not reported"}
              </p>
            ) : (
              <ResourceRef
                clientId={r.clientId}
                resourceKey={r.resourceKey}
                resources={resources}
              />
            )}
          </div>
        );
      },
    },
    {
      id: "notes",
      header: "Notes",
      cell: ({ row: { original: r } }) => <MsValue value={r.data.notes} />,
    },
  ];

  return (
    <section aria-label="Management locks">
      <CapabilityReadState
        capability="locks"
        provider="Management locks"
        clientId={clientId}
        connections={connections}
        aboutHref="https://learn.microsoft.com/azure/azure-resource-manager/management/lock-resources"
        about={
          <>
            <p>
              Management locks as Microsoft lists them for each subscription, by the scope they are
              defined on. A missing lock list means it could not be read, not that nothing is
              locked.
            </p>
            <WordsNote values={records.rows.map((r) => r.state)} />
          </>
        }
      />
      <ScopeNotice filter={records.scopeFilter} />
      <FilterBar>
        <RecordViewSelect id="lock-view" value={view} onChange={setView} />
        <MultiFilter
          label="Level"
          options={[...new Set(records.rows.map((r) => r.state ?? ""))]
            .filter(Boolean)
            .sort()
            .map((v) => ({ value: v, label: microsoftWords(v) }))}
          selected={levels}
          onChange={setLevels}
        />
        <div className="ml-auto">
          <ExportCsvButton<ProviderRecord>
            name="management-locks"
            disabled={!rows.length}
            load={() => rows}
            columns={[
              { header: "Lock", value: (r) => r.title ?? "" },
              { header: "Level", value: (r) => r.state ?? "" },
              { header: "Defined on", value: (r) => str(r.data.scope) ?? "" },
              { header: "Scope level", value: (r) => str(r.data.scopeLevel) ?? "" },
              { header: "Notes", value: (r) => str(r.data.notes) ?? "" },
              ...recordCsvBase((id) => subName.get(id) ?? id),
            ]}
          />
        </div>
      </FilterBar>
      {records.error ? (
        <ErrorState error={records.error} onRetry={() => void records.refetch()} />
      ) : !records.isLoading && records.rows.length === 0 && view === "current" ? (
        <RecordsEmpty
          capability="locks"
          connections={connections}
          source="Management locks"
          none="No management locks returned"
        />
      ) : (
        <DataTable
          data={rows}
          filterKey={listKey}
          columns={columns}
          isLoading={records.isLoading}
          getRowId={(r) => r.id}
          empty="No locks match these filters."
          caption="Management locks"
          pageSize={DETAILED_PAGE_SIZE}
        />
      )}
    </section>
  );
}
