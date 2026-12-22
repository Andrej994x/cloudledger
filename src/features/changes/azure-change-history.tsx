"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import {
  ClearFilters,
  ExportCsvButton,
  FilterBar,
  MultiFilter,
  SearchInput,
} from "@/components/shared/filters";
import { ErrorState } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { useConnectionsLookup } from "@/features/shared/connections-lookup";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import {
  MicrosoftSource,
  MsValue,
  RecordsEmpty,
  ResourceRef,
  recordCsvBase,
  useProviderRecords,
  useResourcesByKey,
} from "@/features/shared/provider-records";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useSubscriptions } from "@/lib/data/hooks";
import { formatDate } from "@/lib/domain/format";
import type { ProviderRecord } from "@/lib/domain/types";

interface PropertyChange {
  path: string;
  propertyChangeType: string | null;
  changeCategory: string | null;
  previousValue: string | null;
  newValue: string | null;
}

const CHANGE_VARIANT: Record<string, "success" | "danger" | "info"> = {
  Create: "success",
  Delete: "danger",
  Update: "info",
};

const str = (v: unknown) => (typeof v === "string" ? v : null);

/**
 * C2: Azure Resource Graph change history (`resourcechanges`, `resourcecontainerchanges`),
 * as Microsoft recorded it: change type, time, actor, client and property changes. Kept apart
 * from CloudLedger's snapshot comparison and from the Activity Log; a shared correlation id is
 * shown but never presented as cause.
 */
export function AzureChangeHistory({ clientId }: { clientId: string | null }) {
  const records = useProviderRecords("change-history", ["resource_change"], "all");
  const connections = useConnectionsLookup(clientId);
  const { data: subscriptions = [] } = useSubscriptions(clientId);
  const subName = useMemo(
    () => new Map(subscriptions.map((s) => [s.id, s.displayName])),
    [subscriptions],
  );
  const resources = useResourcesByKey(records.rows.map((r) => r.resourceKey));
  const [types, setTypes] = useState<string[]>([]);
  const [actorTypes, setActorTypes] = useState<string[]>([]);
  const [search, setSearch] = useState("");

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records.rows.filter(
      (r) =>
        (!types.length || types.includes(r.state ?? "")) &&
        (!actorTypes.length || actorTypes.includes(str(r.data.changedByType) ?? "")) &&
        (!q ||
          [r.resourceKey, str(r.data.changedBy), str(r.data.operation), str(r.data.correlationId)]
            .join(" ")
            .toLowerCase()
            .includes(q)),
    );
  }, [records.rows, types, actorTypes, search]);
  const distinct = (pick: (r: ProviderRecord) => string | null) =>
    [...new Set(records.rows.map(pick).filter((v): v is string => !!v))]
      .sort()
      .map((v) => ({ value: v, label: v }));

  const columns = useMemo<ColumnDef<ProviderRecord>[]>(
    () => [
      {
        id: "time",
        header: "Changed (Microsoft)",
        cell: ({ row: { original: r } }) => (
          <span className="whitespace-nowrap tabular-nums">
            {r.providerTime ? formatDate(r.providerTime, { time: true }) : "Not reported"}
          </span>
        ),
        meta: { className: "w-40 align-top" },
      },
      {
        id: "change",
        header: "Change",
        cell: ({ row: { original: r } }) => {
          const changes = (
            Array.isArray(r.data.propertyChanges) ? r.data.propertyChanges : []
          ) as PropertyChange[];
          const total =
            typeof r.data.propertyChangesTotal === "number"
              ? r.data.propertyChangesTotal
              : changes.length;
          return (
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={CHANGE_VARIANT[r.state ?? ""] ?? "outline"}>
                  {r.state ?? "Not reported"}
                </Badge>
                <ResourceRef resourceKey={r.resourceKey} resources={resources} />
                <span className="text-xs text-muted-foreground">
                  {str(r.data.targetResourceType) ?? r.title}
                </span>
              </div>
              {changes.length > 0 && (
                <ul className="space-y-0.5 text-xs">
                  {changes.slice(0, 5).map((c) => (
                    <li key={c.path} className="break-all">
                      <span className="font-mono">{c.path}</span>{" "}
                      <span className="text-muted-foreground">
                        {c.propertyChangeType ?? ""}
                        {c.previousValue !== null || c.newValue !== null ? ": " : ""}
                      </span>
                      {c.previousValue !== null && (
                        <span className="line-through">{c.previousValue}</span>
                      )}
                      {c.previousValue !== null && c.newValue !== null && " → "}
                      {c.newValue !== null && <span>{c.newValue}</span>}
                    </li>
                  ))}
                  {total > 5 && (
                    <li className="text-muted-foreground">
                      {total - 5} more property change{total - 5 === 1 ? "" : "s"} (see export)
                    </li>
                  )}
                </ul>
              )}
            </div>
          );
        },
        meta: { className: "min-w-64 align-top" },
      },
      {
        id: "who",
        header: "Actor (Microsoft)",
        cell: ({ row: { original: r } }) => (
          <div className="text-xs">
            <p>
              <MsValue value={r.data.changedBy} />
            </p>
            <p className="text-muted-foreground">
              {[str(r.data.changedByType), str(r.data.clientType)].filter(Boolean).join(" · ")}
            </p>
            {str(r.data.correlationId) && (
              <p
                className="font-mono text-[11px] text-muted-foreground"
                title="Correlation id. A matching Activity Log event is related by id only; this does not show cause."
              >
                {str(r.data.correlationId)}
              </p>
            )}
          </div>
        ),
        meta: { className: "w-56 align-top" },
      },
      {
        id: "subscription",
        header: "Subscription",
        cell: ({ row: { original: r } }) => (
          <span className="text-xs">{subName.get(r.subscriptionId) ?? "Subscription"}</span>
        ),
        meta: { className: "w-40 align-top" },
      },
    ],
    [resources, subName],
  );

  return (
    <section aria-label="Azure change history">
      <MicrosoftSource href="https://learn.microsoft.com/azure/governance/resource-graph/how-to/get-resource-changes">
        Changes Azure Resource Graph recorded for resources and resource containers in the last 14
        days, with Microsoft&apos;s actor, client and property changes. Kept by CloudLedger for your
        change retention period. Not every change is recorded by Microsoft.
      </MicrosoftSource>
      <CapabilityReadState
        capability="change_history"
        provider="Resource Graph change history"
        clientId={clientId}
        connections={connections}
      />
      <ScopeNotice filter={{ ...records.scopeFilter, truncated: records.scopeFilter.truncated }} />
      <FilterBar>
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search resource, actor, operation…"
        />
        <MultiFilter
          label="Change type"
          options={distinct((r) => r.state)}
          selected={types}
          onChange={setTypes}
        />
        <MultiFilter
          label="Actor type"
          options={distinct((r) => str(r.data.changedByType))}
          selected={actorTypes}
          onChange={setActorTypes}
        />
        <ClearFilters
          onClear={() => {
            setTypes([]);
            setActorTypes([]);
            setSearch("");
          }}
          active={types.length > 0 || actorTypes.length > 0 || !!search}
        />
        <div className="ml-auto">
          <ExportCsvButton<ProviderRecord>
            name="azure-change-history"
            disabled={!rows.length}
            load={() => rows}
            columns={[
              { header: "Changed at (Microsoft)", value: (r) => r.providerTime ?? "" },
              { header: "Change type", value: (r) => r.state ?? "" },
              { header: "Resource id", value: (r) => r.resourceKey ?? "" },
              { header: "Resource type", value: (r) => str(r.data.targetResourceType) ?? "" },
              { header: "Changed by", value: (r) => str(r.data.changedBy) ?? "" },
              { header: "Changed by type", value: (r) => str(r.data.changedByType) ?? "" },
              { header: "Client type", value: (r) => str(r.data.clientType) ?? "" },
              { header: "Operation", value: (r) => str(r.data.operation) ?? "" },
              { header: "Correlation id", value: (r) => str(r.data.correlationId) ?? "" },
              {
                header: "Property changes",
                value: (r) =>
                  ((r.data.propertyChanges as PropertyChange[] | undefined) ?? [])
                    .map(
                      (c) =>
                        `${c.path} ${c.propertyChangeType ?? ""}: ${c.previousValue ?? ""} -> ${c.newValue ?? ""}`,
                    )
                    .join("; "),
              },
              ...recordCsvBase((id) => subName.get(id) ?? id),
            ]}
          />
        </div>
      </FilterBar>
      {records.error ? (
        <ErrorState error={records.error} onRetry={() => void records.refetch()} />
      ) : !records.isLoading && records.rows.length === 0 ? (
        <RecordsEmpty
          capability="change_history"
          connections={connections}
          source="Resource Graph change history"
          none="No changes recorded by Microsoft"
        />
      ) : (
        <DataTable
          data={rows}
          columns={columns}
          isLoading={records.isLoading}
          getRowId={(r) => r.id}
          empty="No changes match these filters."
          caption="Azure Resource Graph change history"
        />
      )}
    </section>
  );
}
