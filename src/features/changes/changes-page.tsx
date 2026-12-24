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
import { useClientMap, useRepoQuery } from "@/lib/data/hooks";
import type { ChangeQuery } from "@/lib/data/repository";
import { isRefined, useScope } from "@/lib/data/scope-context";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useHref, useRepository } from "@/lib/data/workspace-context";
import { RANGE_PRESET_LABELS, rangeFromPreset, type RangePreset } from "@/lib/domain/dates";
import { formatDate } from "@/lib/domain/format";
import type { Change, ChangeType } from "@/lib/domain/types";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useQueryParam } from "@/lib/data/use-query-param";
import { ActivityLogView } from "./activity-log";
import { AzureChangeHistory } from "./azure-change-history";
import { CHANGE_SOURCE_LABELS, CHANGE_TYPE_LABELS, ChangeDiff } from "./change-diff";

const PAGE_SIZE = 50;
const TYPE_VARIANT: Partial<Record<ChangeType, "success" | "danger" | "warning" | "muted">> = {
  created: "success",
  deleted: "danger",
  finding_opened: "warning",
  finding_resolved: "success",
};

const CHANGE_TABS = ["detected", "azure", "activity"] as const;

export function ChangesPage() {
  const { clientId } = useScope();
  const [tabParam, setTab] = useQueryParam("tab");
  const tab = (CHANGE_TABS as readonly string[]).includes(tabParam ?? "") ? tabParam! : "detected";
  return (
    <>
      <PageHeader
        title="Changes"
        description="Three separate records of change: what CloudLedger detected between synchronizations, what Azure Resource Graph recorded, and the Azure Activity Log. They are shown side by side, never merged; a shared correlation id relates records but does not show cause."
      />
      <Tabs value={tab} onValueChange={(v) => setTab(v === "detected" ? null : v)}>
        <TabsList>
          <TabsTrigger value="detected">Detected by CloudLedger</TabsTrigger>
          <TabsTrigger value="azure">Azure change history</TabsTrigger>
          <TabsTrigger value="activity">Activity Log</TabsTrigger>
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
      </Tabs>
    </>
  );
}

function DetectedChanges() {
  // Filtered in the database, so the scope's resources are not loaded here.
  const { clientId, subscriptionId, projectId, environmentId } = useScope();
  const href = useHref();
  const repo = useRepository();
  const clients = useClientMap();
  const [preset, setPreset] = useState<RangePreset>("30d");
  const [types, setTypes] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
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
  const changes = useRepoQuery(["changes", "list", query, page], (r) =>
    r.listChanges({ ...query, page, pageSize: PAGE_SIZE }),
  );
  const reset = () => {
    setTypes([]);
    setSearch("");
    setPage(1);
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
            <p className="mt-1 line-clamp-3 text-sm wrap-anywhere">{c.summary}</p>
            <ChangeDiff diff={c.diff} title={`${c.resourceName}: ${c.summary}`} />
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
            {!clientId && <p className="text-muted-foreground">{clients.get(c.clientId)?.name}</p>}
          </div>
        ),
        meta: { className: "w-48 align-top" },
      },
    ],
    [href, clients, clientId],
  );

  return (
    <>
      <p className="mb-3 text-xs text-muted-foreground">
        What changed in your estate: resources created or deleted, configuration, tags and status.
        Detected by comparing the inventory snapshots of successive synchronizations; a change made
        and reverted between two synchronizations is not seen.
      </p>
      <ScopeNotice
        filter={{
          refined: isRefined({ subscriptionId, projectId, environmentId }),
          error: null,
          truncated: false,
          excludedClientLevel: null,
        }}
        message="Showing changes of resources in the selected scope. Changes no longer linked to a resource are not shown."
      />
      <FilterBar>
        <Select
          value={preset}
          onValueChange={(v) => {
            setPreset(v as RangePreset);
            setPage(1);
          }}
        >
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
          onChange={(v) => {
            setSearch(v);
            setPage(1);
          }}
          placeholder="Search resource or summary…"
        />
        <MultiFilter
          label="Type"
          options={(Object.keys(CHANGE_TYPE_LABELS) as ChangeType[]).map((t) => ({
            value: t,
            label: CHANGE_TYPE_LABELS[t],
          }))}
          selected={types}
          onChange={(v) => {
            setTypes(v);
            setPage(1);
          }}
        />
        <ClearFilters onClear={reset} active={types.length > 0 || !!search} />
        <div className="ml-auto">
          <ExportCsvButton<Change>
            name={`changes-${range.from}-${range.to}`}
            load={async () => {
              const out: Change[] = [];
              for (let p = 1; p <= 25; p++) {
                const res = await repo.listChanges({ ...query, page: p, pageSize: 200 });
                out.push(...res.rows);
                if (out.length >= res.total || res.rows.length === 0) break;
              }
              return out;
            }}
            columns={[
              { header: "Detected", value: (c) => c.detectedAt },
              { header: "Client", value: (c) => clients.get(c.clientId)?.name ?? "" },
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
          data={changes.data?.rows ?? []}
          columns={columns}
          isLoading={changes.isLoading}
          getRowId={(c) => c.id}
          empty="No changes match these filters."
          pagination={{
            page,
            pageSize: PAGE_SIZE,
            total: changes.data?.total ?? 0,
            onPageChange: setPage,
          }}
          caption="Detected changes"
        />
      )}
    </>
  );
}
