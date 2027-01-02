"use client";

import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar, SearchInput } from "@/components/shared/filters";
import { ErrorState } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useConnectionsLookup } from "@/features/shared/connections-lookup";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import { MsValue, RecordsEmpty, armName } from "@/features/shared/provider-records";
import { fetchAllRows } from "@/lib/data/fetch-all";
import { usePagedQuery, useSubscriptions } from "@/lib/data/hooks";
import type { ActivityQuery } from "@/lib/data/repository";
import { useScope } from "@/lib/data/scope-context";
import { useHref, useRepository } from "@/lib/data/workspace-context";
import { RANGE_PRESET_LABELS, rangeFromPreset, type RangePreset } from "@/lib/domain/dates";
import { formatDate } from "@/lib/domain/format";
import type { ActivityLogEntry } from "@/lib/domain/types";
import { DetailsPopover, DetailLine } from "@/features/shared/read-details";

/**
 * C2: Azure Activity Log events as collected by synchronization (control-plane operations,
 * kept 90 days). Microsoft's operation, status, caller and correlation id are shown as returned;
 * the caller is personal data and is shown only to members who can see the client.
 */
export function ActivityLogView({ clientId }: { clientId: string | null }) {
  const { subscriptionId } = useScope();
  const repo = useRepository();
  const href = useHref();
  const connections = useConnectionsLookup(clientId);
  const { data: subscriptions = [] } = useSubscriptions(clientId);
  const subName = useMemo(
    () => new Map(subscriptions.map((s) => [s.id, s.displayName])),
    [subscriptions],
  );
  const [preset, setPreset] = useState<RangePreset>("30d");
  const [search, setSearch] = useState("");
  const range = rangeFromPreset(preset);
  const query: ActivityQuery = { clientId, subscriptionId, from: range.from, to: range.to, search };
  const events = usePagedQuery(["activity-log", query], (r, at) =>
    r.listActivityLog({ ...query, ...at }),
  );

  const columns = useMemo<ColumnDef<ActivityLogEntry>[]>(
    () => [
      {
        accessorKey: "eventTime",
        header: "Event time (Microsoft)",
        enableSorting: false,
        cell: ({ getValue }) => (
          <span className="whitespace-nowrap tabular-nums">
            {formatDate(getValue() as string, { time: true })}
          </span>
        ),
        meta: { className: "w-40 align-top" },
      },
      {
        id: "operation",
        header: "Operation",
        enableSorting: false,
        cell: ({ row: { original: e } }) => (
          <div className="min-w-0 text-sm">
            <p className="font-mono text-xs break-all">{e.operationName}</p>
            <div className="flex flex-wrap items-baseline gap-x-3 text-xs">
              {e.resourceId ? (
                <Link href={href(`/inventory/${e.resourceId}`)} className="hover:underline">
                  {armName(e.resourceExternalId)}
                </Link>
              ) : (
                <span title={e.resourceExternalId ?? undefined}>
                  {armName(e.resourceExternalId) || "No resource"}
                </span>
              )}
              <DetailsPopover title={e.operationName} label="Details">
                <dl className="grid gap-1.5">
                  <DetailLine label="Resource id">
                    <MsValue value={e.resourceExternalId} mono />
                  </DetailLine>
                  <DetailLine label="Category">
                    <MsValue value={e.category} />
                  </DetailLine>
                  <DetailLine label="Correlation id">
                    <MsValue value={e.correlationId} mono />
                  </DetailLine>
                </dl>
              </DetailsPopover>
            </div>
          </div>
        ),
        meta: { className: "min-w-64 align-top" },
      },
      {
        id: "status",
        header: "Status · level",
        enableSorting: false,
        cell: ({ row: { original: e } }) => (
          <div className="flex gap-1 text-xs">
            <Badge variant={e.status === "Failed" ? "danger" : "outline"}>
              {e.status ?? "Not reported"}
            </Badge>
            {e.level && <Badge variant="muted">{e.level}</Badge>}
          </div>
        ),
        meta: { className: "w-40 align-top" },
      },
      {
        id: "caller",
        header: "Caller (Microsoft)",
        enableSorting: false,
        cell: ({ row: { original: e } }) => (
          <div className="text-xs">
            <p className="wrap-anywhere">
              <MsValue value={e.caller} />
            </p>
            <p className="text-muted-foreground">
              {subName.get(e.subscriptionId) ?? "Subscription"}
            </p>
          </div>
        ),
        meta: { className: "w-64 min-w-56 align-top" },
      },
    ],
    [href, subName],
  );

  return (
    <section aria-label="Azure Activity Log">
      <CapabilityReadState
        capability="activity"
        provider="Azure Activity Log"
        clientId={clientId}
        connections={connections}
        aboutHref="https://learn.microsoft.com/azure/azure-monitor/essentials/activity-log"
        about={
          <p>
            Control-plane operations from the Azure Activity Log as last collected (CloudLedger
            keeps 90 days). Events are Microsoft&apos;s records; CloudLedger does not interpret
            them.
          </p>
        }
      />
      <FilterBar>
        <Select value={preset} onValueChange={(v) => setPreset(v as RangePreset)}>
          <SelectTrigger className="h-8 w-40" aria-label="Date range">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(RANGE_PRESET_LABELS) as RangePreset[]).map((p) => (
              <SelectItem key={p} value={p}>
                {RANGE_PRESET_LABELS[p]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search operation, caller, correlation id…"
        />
        <div className="ml-auto">
          <ExportCsvButton<ActivityLogEntry>
            name={`activity-log-${range.from}-${range.to}`}
            disabled={!events.total}
            load={() => fetchAllRows((at) => repo.listActivityLog({ ...query, ...at }))}
            columns={[
              { header: "Event time", value: (e) => e.eventTime },
              { header: "Subscription", value: (e) => subName.get(e.subscriptionId) ?? "" },
              { header: "Operation", value: (e) => e.operationName },
              { header: "Status", value: (e) => e.status ?? "" },
              { header: "Level", value: (e) => e.level ?? "" },
              { header: "Category", value: (e) => e.category ?? "" },
              { header: "Caller", value: (e) => e.caller ?? "" },
              { header: "Resource id", value: (e) => e.resourceExternalId ?? "" },
              { header: "Correlation id", value: (e) => e.correlationId ?? "" },
            ]}
          />
        </div>
      </FilterBar>
      {events.error ? (
        <ErrorState error={events.error} onRetry={() => void events.refetch()} />
      ) : !events.isLoading && events.total === 0 && !search ? (
        <RecordsEmpty
          capability="activity"
          connections={connections}
          source="Azure Activity Log"
          none="No Activity Log events in this period"
        />
      ) : (
        <DataTable
          data={events.rows}
          columns={columns}
          isLoading={events.isLoading}
          busy={events.busy}
          getRowId={(e) => e.id}
          empty="No events match these filters."
          pagination={events.pagination}
          caption="Azure Activity Log events"
        />
      )}
    </section>
  );
}
