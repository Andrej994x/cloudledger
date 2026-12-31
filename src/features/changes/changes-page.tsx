"use client";

import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import {
  ClearFilters,
  ExportCsvButton,
  FilterBar,
  MultiFilter,
  SearchInput,
} from "@/components/shared/filters";
import { PageHeader } from "@/components/shared/page-header";
import { ErrorState } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { fetchAllRows } from "@/lib/data/fetch-all";
import { useClientName, usePagedQuery } from "@/lib/data/hooks";
import type { ChangeQuery } from "@/lib/data/repository";
import { isRefined, useScope } from "@/lib/data/scope-context";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useCan, useHref, useRepository } from "@/lib/data/workspace-context";
import { RANGE_PRESET_LABELS, rangeFromPreset, type RangePreset } from "@/lib/domain/dates";
import { formatDate } from "@/lib/domain/format";
import type { Change, ChangeType } from "@/lib/domain/types";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useQueryParams } from "@/lib/data/use-query-param";
import { ActivityLogView } from "./activity-log";
import { AzureChangeHistory } from "./azure-change-history";
import { IdentityChanges } from "./identity-changes";
import { CHANGE_SOURCE_LABELS, CHANGE_TYPE_LABELS, ChangeDiff, DetectedFacts } from "./change-diff";

const TYPE_VARIANT: Partial<Record<ChangeType, "success" | "danger" | "warning" | "muted">> = {
  created: "success",
  deleted: "danger",
  finding_opened: "warning",
  finding_resolved: "success",
};

const CHANGE_TABS = ["detected", "azure", "activity", "identity"] as const;

export function ChangesPage() {
  const { clientId } = useScope();
  const identity = useCan()("identity.view");
  const [params, setParams] = useQueryParams();
  const asked = params.get("tab") ?? "";
  const tab =
    (CHANGE_TABS as readonly string[]).includes(asked) && (asked !== "identity" || identity)
      ? asked
      : "detected";
  return (
    <>
      <PageHeader
        title="Changes"
        description="Separate Microsoft and CloudLedger records, never merged."
      />
      <Tabs
        value={tab}
        // The filters in the address belong to the identity tab alone.
        onValueChange={(v) =>
          setParams({
            tab: v === "detected" ? null : v,
            connection: null,
            area: null,
            action: null,
            object: null,
          })
        }
      >
        <TabsList>
          <TabsTrigger value="detected">Detected by CloudLedger</TabsTrigger>
          <TabsTrigger value="azure">Azure change history</TabsTrigger>
          <TabsTrigger value="activity">Activity Log</TabsTrigger>
          {identity && <TabsTrigger value="identity">Microsoft Entra ID</TabsTrigger>}
        </TabsList>
        <TabsContent value="detected">
          <DetectedChanges />
        </TabsContent>
        <TabsContent value="azure">
          <AzureChangeHistory clientId={clientId} />
        </TabsContent>
        <TabsContent value="activity">
          <ActivityLogView clientId={clientId} />
        </TabsContent>
        {identity && (
          <TabsContent value="identity">
            <IdentityChanges />
          </TabsContent>
        )}
      </Tabs>
    </>
  );
}

function DetectedChanges() {
  // Filtered in the database, so the scope's resources are not loaded here.
  const { clientId, subscriptionId, projectId, environmentId } = useScope();
  const href = useHref();
  const repo = useRepository();
  const clientName = useClientName();
  const [preset, setPreset] = useState<RangePreset>("30d");
  const [types, setTypes] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const range = rangeFromPreset(preset);
  const query: ChangeQuery = {
    clientId,
    // Changes of resources in the top-bar scope (G-01), filtered in the database.
    scope: { subscriptionId, projectId, environmentId },
    from: range.from,
    to: range.to,
    changeTypes: types as ChangeType[],
    search,
  };
  const changes = usePagedQuery(["changes", "list", query], (r, at) =>
    r.listChanges({ ...query, ...at }),
  );
  const reset = () => {
    setTypes([]);
    setSearch("");
  };

  const columns = useMemo<ColumnDef<Change>[]>(
    () => [
      {
        accessorKey: "detectedAt",
        header: "Detected",
        enableSorting: false,
        cell: ({ getValue }) => (
          <span className="whitespace-nowrap tabular-nums">
            {formatDate(getValue() as string, { time: true })}
          </span>
        ),
        meta: { className: "w-40 align-top" },
      },
      {
        id: "change",
        header: "Change",
        enableSorting: false,
        cell: ({ row: { original: c } }) => (
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={TYPE_VARIANT[c.changeType] ?? "outline"}>
                {CHANGE_TYPE_LABELS[c.changeType]}
              </Badge>
              {c.resourceId ? (
                <Link
                  href={href(`/inventory/${c.resourceId}`)}
                  className="font-medium hover:underline"
                >
                  {c.resourceName}
                </Link>
              ) : (
                <span className="font-medium">{c.resourceName}</span>
              )}
            </div>
            <p className="line-clamp-2 text-sm wrap-anywhere text-muted-foreground">{c.summary}</p>
            <ChangeDiff
              diff={c.diff}
              title={`${c.resourceName}: ${c.summary}`}
              facts={<DetectedFacts change={c} client={clientName(c.clientId)} />}
            />
          </div>
        ),
        // On a phone the table scrolls sideways instead of crushing the change text into a
        // few characters per line (visual review, G-08).
        meta: { className: "min-w-64 align-top" },
      },
      {
        id: "who",
        header: "Actor & source",
        enableSorting: false,
        cell: ({ row: { original: c } }) => (
          <div className="text-xs">
            <p>{c.actor ?? <span className="text-muted-foreground">Not reported</span>}</p>
            <p className="text-muted-foreground">{CHANGE_SOURCE_LABELS[c.source]}</p>
            {!clientId && <p className="text-muted-foreground">{clientName(c.clientId)}</p>}
          </div>
        ),
        meta: { className: "w-48 align-top" },
      },
    ],
    [href, clientName, clientId],
  );

  return (
    <>
      <CapabilityReadState
        capability="inventory"
        provider="Azure inventory"
        clientId={clientId}
        about={
          <p>
            Differences between the inventory of two successive syncs: resources created or deleted,
            configuration, tags and status. A change made and reverted between two syncs is not
            seen.
          </p>
        }
      />
      <ScopeNotice
        filter={{
          refined: isRefined({ subscriptionId, projectId, environmentId }),
          error: null,
          truncated: false,
          excludedClientLevel: null,
        }}
        message="Changes no longer linked to a resource are not shown in this scope."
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
          placeholder="Search resource or summary…"
        />
        <MultiFilter
          label="Type"
          options={(Object.keys(CHANGE_TYPE_LABELS) as ChangeType[]).map((t) => ({
            value: t,
            label: CHANGE_TYPE_LABELS[t],
          }))}
          selected={types}
          onChange={setTypes}
        />
        <ClearFilters onClear={reset} active={types.length > 0 || !!search} />
        <div className="ml-auto">
          <ExportCsvButton<Change>
            name={`changes-${range.from}-${range.to}`}
            disabled={!changes.total}
            load={() => fetchAllRows((at) => repo.listChanges({ ...query, ...at }))}
            columns={[
              { header: "Detected", value: (c) => c.detectedAt },
              { header: "Client", value: (c) => clientName(c.clientId) },
              { header: "Resource", value: (c) => c.resourceName },
              { header: "Type", value: (c) => c.changeType },
              { header: "Summary", value: (c) => c.summary },
              { header: "Actor", value: (c) => c.actor ?? "" },
              { header: "Source", value: (c) => c.source },
              { header: "Changed paths", value: (c) => c.diff.map((d) => d.path).join("; ") },
            ]}
          />
        </div>
      </FilterBar>
      {changes.error ? (
        <ErrorState error={changes.error} onRetry={() => void changes.refetch()} />
      ) : (
        <DataTable
          data={changes.rows}
          columns={columns}
          isLoading={changes.isLoading}
          busy={changes.busy}
          getRowId={(c) => c.id}
          empty={
            types.length > 0 || search
              ? "No changes match these filters."
              : "No changes detected in this period."
          }
          pagination={changes.pagination}
          caption="Detected changes"
        />
      )}
    </>
  );
}
