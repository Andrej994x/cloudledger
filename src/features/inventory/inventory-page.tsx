"use client";

import type { ColumnDef, SortingState } from "@tanstack/react-table";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { HealthBadge } from "@/components/shared/badges";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  useClientMap,
  useEnvironments,
  useProjects,
  useRepoQuery,
  useSubscriptions,
} from "@/lib/data/hooks";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import { SubscriptionStates } from "@/features/shared/subscription-state";
import { fetchAllResources, truncationNotice } from "@/lib/data/fetch-all";
import { UNASSIGNED, type ResourceQuery, type ResourceSortField } from "@/lib/data/repository";
import { resourceScopeQuery } from "@/features/shared/scope-filter";
import { ColumnsMenu } from "@/components/shared/columns-menu";
import {
  INVENTORY_COLUMNS,
  readHiddenColumns,
  visibilityOf,
  type InventoryColumnId,
  type InventoryView,
} from "./inventory-view";
import { SavedViewsMenu } from "./saved-views-menu";
import { TypedViews } from "./typed-views";
import { useScope } from "@/lib/data/scope-context";
import { useHref, useRepository, useWorkspace } from "@/lib/data/workspace-context";
import { relativeTime } from "@/lib/domain/format";
import { CATEGORY_LABELS, typeLabel } from "@/lib/domain/resource-types";
import type { HealthState, Resource, ResourceCategory } from "@/lib/domain/types";
import { HEALTH_LABELS, hasHealthData, healthLabel } from "@/lib/domain/health";

const PAGE_SIZE = 50;
/** Shown first on a phone. */
const NARROW_ORDER = ["name", "healthState"];

interface Filters {
  search: string;
  categories: string[];
  providerTypes: string[];
  regions: string[];
  resourceGroups: string[];
  healthStates: string[];
  environmentIds: string[];
  projectIds: string[];
  includeDeleted: boolean;
}

const EMPTY: Filters = {
  search: "",
  categories: [],
  providerTypes: [],
  regions: [],
  resourceGroups: [],
  healthStates: [],
  environmentIds: [],
  projectIds: [],
  includeDeleted: false,
};

/** Initial filters from links such as `/inventory?project=…&health=unhealthy`. */
function filtersFromParams(params: URLSearchParams): Filters {
  const list = (k: string) =>
    params
      .getAll(k)
      .flatMap((v) => v.split(","))
      .filter(Boolean);
  return {
    ...EMPTY,
    search: params.get("q") ?? "",
    categories: list("category"),
    providerTypes: list("type"),
    regions: list("region"),
    resourceGroups: list("rg"),
    healthStates: list("health"),
    environmentIds: list("environment"),
    projectIds: list("project"),
  };
}

export function InventoryPage() {
  const scope = useScope();
  const { clientId } = scope;
  const href = useHref();
  const repo = useRepository();
  const clients = useClientMap();
  // F-08: Microsoft's state of each subscription in scope (context only).
  const subscriptions = useSubscriptions(clientId);
  const params = useSearchParams();
  const [filters, setFilters] = useState<Filters>(() => filtersFromParams(params));
  const [page, setPage] = useState(1);
  const [sorting, setSorting] = useState<SortingState>([{ id: "name", desc: false }]);
  // Column selection (F-17), remembered per workspace in this browser.
  const { organization } = useWorkspace();
  const columnsKey = `cloudledger.inventory.columns.${organization.id}`;
  const [hidden, setHiddenState] = useState<InventoryColumnId[]>([]);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate from storage after mount
      setHiddenState(readHiddenColumns(window.localStorage.getItem(columnsKey)));
    } catch {
      // storage unavailable
    }
  }, [columnsKey]);
  const setHidden = (next: InventoryColumnId[]) => {
    setHiddenState(next);
    try {
      window.localStorage.setItem(columnsKey, JSON.stringify(next));
    } catch {
      // storage unavailable
    }
  };
  const [activeView, setActiveView] = useState<string | null>(null);
  const currentView: InventoryView = {
    version: 1,
    filters,
    sorting: sorting.slice(0, 1).map((x) => ({
      id: x.id as InventoryView["sorting"][number]["id"],
      desc: x.desc,
    })),
    hiddenColumns: hidden,
  };
  const applyView = (view: InventoryView, id: string) => {
    setFilters(view.filters);
    setSorting(view.sorting.length ? view.sorting : [{ id: "name", desc: false }]);
    setHidden(view.hiddenColumns);
    setPage(1);
    setActiveView(id);
  };
  const { data: projects = [] } = useProjects(clientId);
  const { data: environments = [] } = useEnvironments();
  const projectName = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const envName = useMemo(() => new Map(environments.map((e) => [e.id, e.name])), [environments]);

  const update = (patch: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };

  const query: ResourceQuery = {
    clientId,
    search: filters.search,
    categories: filters.categories as ResourceCategory[],
    providerTypes: filters.providerTypes,
    regions: filters.regions,
    resourceGroups: filters.resourceGroups,
    healthStates: filters.healthStates as HealthState[],
    // The top-bar scope (G-01) narrows the page; the page filters apply within it.
    ...resourceScopeQuery(scope),
    environmentIds: scope.environmentId ? [scope.environmentId] : filters.environmentIds,
    projectIds: scope.projectId ? [scope.projectId] : filters.projectIds,
    includeDeleted: filters.includeDeleted,
    sort: sorting[0]
      ? { field: sorting[0].id as ResourceSortField, direction: sorting[0].desc ? "desc" : "asc" }
      : undefined,
  };

  const resources = useRepoQuery(["resources", "list", query, page], (r) =>
    r.listResources({ ...query, page, pageSize: PAGE_SIZE }),
  );
  const refine = {
    subscriptionId: scope.subscriptionId,
    projectId: scope.projectId,
    environmentId: scope.environmentId,
  };
  const facets = useRepoQuery(["facets", clientId, refine], (r) =>
    r.resourceFacets(clientId, refine),
  );
  const facet = (name: string, label: (v: string) => string = (v) => v) =>
    (facets.data ?? [])
      .filter((f) => f.facet === name)
      .sort((a, b) => b.count - a.count)
      .map((f) => ({ value: f.value, label: label(f.value), count: f.count }));

  const columns = useMemo<ColumnDef<Resource>[]>(
    () => [
      {
        id: "name",
        accessorKey: "name",
        header: "Name",
        cell: ({ row }) => (
          <div className="min-w-48 wrap-anywhere">
            <Link
              href={href(`/inventory/${row.original.id}`)}
              className="font-medium hover:underline"
            >
              {row.original.name}
            </Link>
            {row.original.deletedAt && (
              <span className="ml-2 text-xs text-muted-foreground">(deleted)</span>
            )}
            {!row.original.deletedAt && row.original.missingSince && (
              <span className="ml-2 text-xs text-warning">(not returned by Azure)</span>
            )}
            <p className="text-xs text-muted-foreground">
              {typeLabel(row.original.providerType, row.original.kind)}
            </p>
          </div>
        ),
      },
      {
        id: "category",
        accessorKey: "category",
        header: "Category",
        cell: ({ row }) => CATEGORY_LABELS[row.original.category],
        meta: { className: "whitespace-nowrap" },
      },
      ...(!clientId
        ? [
            {
              id: "client",
              header: "Client",
              enableSorting: false,
              cell: ({ row }) => clients.get(row.original.clientId)?.name ?? "—",
              meta: { className: "min-w-36 wrap-anywhere" },
            } satisfies ColumnDef<Resource>,
          ]
        : []),
      {
        id: "resourceGroup",
        accessorKey: "resourceGroup",
        header: "Resource group",
        cell: ({ row }) => (
          <span className="font-mono text-xs">{row.original.resourceGroup ?? "—"}</span>
        ),
        meta: { className: "min-w-40 wrap-anywhere" },
      },
      {
        id: "region",
        accessorKey: "region",
        header: "Region",
        cell: ({ row }) => row.original.region ?? "—",
        meta: { className: "whitespace-nowrap" },
      },
      {
        id: "environment",
        header: "Environment",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.environmentId ? (
            envName.get(row.original.environmentId)
          ) : (
            <span className="text-muted-foreground">Unassigned</span>
          ),
        meta: { className: "whitespace-nowrap" },
      },
      {
        id: "project",
        header: "Project",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.projectId ? (
            projectName.get(row.original.projectId)
          ) : (
            <span className="text-muted-foreground">Unassigned</span>
          ),
        meta: { className: "min-w-32 wrap-anywhere" },
      },
      {
        id: "healthState",
        accessorKey: "healthState",
        header: "Health",
        cell: ({ row }) => (
          <HealthBadge state={row.original.healthState} noData={!hasHealthData(row.original)} />
        ),
      },
      {
        id: "lastSeenAt",
        accessorKey: "lastSeenAt",
        header: "Last seen",
        cell: ({ row }) => (
          <span className="text-muted-foreground">{relativeTime(row.original.lastSeenAt)}</span>
        ),
        meta: { className: "whitespace-nowrap" },
      },
    ],
    [clientId, clients, envName, projectName, href],
  );

  const active = JSON.stringify(filters) !== JSON.stringify(EMPTY);

  return (
    <>
      <PageHeader
        title="Inventory"
        description="Every discovered resource across tenants and subscriptions. Unknown resource types are listed with their original provider type."
        actions={
          <>
            <SavedViewsMenu
              current={currentView}
              activeId={activeView}
              onApply={applyView}
              onActiveChange={setActiveView}
            />
            <ColumnsMenu columns={INVENTORY_COLUMNS} hidden={hidden} onChange={setHidden} />
            <ExportCsvButton<Resource>
              name="inventory"
              disabled={!resources.data?.total}
              load={async () => {
                // Everything matching the filters; a bounded export says so (F-402).
                const all = await fetchAllResources(repo, query);
                return { rows: all.rows, partial: all.truncated ? truncationNotice(all) : null };
              }}
              columns={[
                { header: "Name", value: (r) => r.name },
                { header: "Type", value: (r) => r.providerType },
                { header: "Category", value: (r) => CATEGORY_LABELS[r.category] },
                { header: "Client", value: (r) => clients.get(r.clientId)?.name ?? "" },
                { header: "Resource group", value: (r) => r.resourceGroup },
                { header: "Region", value: (r) => r.region },
                {
                  header: "Environment",
                  value: (r) => (r.environmentId ? envName.get(r.environmentId) : ""),
                },
                {
                  header: "Project",
                  value: (r) => (r.projectId ? projectName.get(r.projectId) : ""),
                },
                { header: "Health (Azure Resource Health)", value: (r) => healthLabel(r) },
                { header: "SKU", value: (r) => r.sku },
                { header: "Last seen", value: (r) => r.lastSeenAt },
                { header: "Deleted at", value: (r) => r.deletedAt },
                { header: "Resource ID", value: (r) => r.externalId },
              ]}
            />
          </>
        }
      />
      <p className="-mt-2 mb-3 empty:hidden">
        <SubscriptionStates
          subscriptions={(subscriptions.data ?? []).filter(
            (s) => !scope.subscriptionId || s.id === scope.subscriptionId,
          )}
          compact
        />
      </p>
      <TypedViews
        providerTypes={filters.providerTypes}
        onChange={(providerTypes) => update({ providerTypes })}
      />
      <CapabilityReadState
        capability="inventory"
        provider="Azure inventory"
        clientId={clientId}
        foldComplete
      />
      <FilterBar>
        <SearchInput
          value={filters.search}
          onChange={(search) => update({ search })}
          placeholder="Search name, group, type, region…"
          label="Search resources"
        />
        <MultiFilter
          label="Category"
          options={facet("category", (v) => CATEGORY_LABELS[v as ResourceCategory] ?? v)}
          selected={filters.categories}
          onChange={(categories) => update({ categories })}
        />
        <MultiFilter
          label="Type"
          searchable
          options={facet("provider_type", (v) => typeLabel(v))}
          selected={filters.providerTypes}
          onChange={(providerTypes) => update({ providerTypes })}
        />
        <MultiFilter
          label="Region"
          options={facet("region")}
          selected={filters.regions}
          onChange={(regions) => update({ regions })}
        />
        <MultiFilter
          label="Resource group"
          searchable
          options={facet("resource_group")}
          selected={filters.resourceGroups}
          onChange={(resourceGroups) => update({ resourceGroups })}
        />
        <MultiFilter
          label="Health"
          // F-07: resources without Resource Health data are stored as "unknown"; the option says so.
          options={facet("health_state", (v) =>
            v === "unknown"
              ? "Unknown or no Resource Health data"
              : (HEALTH_LABELS[v as HealthState] ?? v),
          )}
          selected={filters.healthStates}
          onChange={(healthStates) => update({ healthStates })}
        />
        {!scope.environmentId && (
          <MultiFilter
            label="Environment"
            options={[
              { value: UNASSIGNED, label: "Unassigned" },
              ...environments.map((e) => ({ value: e.id, label: e.name })),
            ]}
            selected={filters.environmentIds}
            onChange={(environmentIds) => update({ environmentIds })}
          />
        )}
        {!scope.projectId && (
          <MultiFilter
            label="Project"
            searchable
            options={[
              { value: UNASSIGNED, label: "Unassigned" },
              ...projects.map((p) => ({ value: p.id, label: p.name })),
            ]}
            selected={filters.projectIds}
            onChange={(projectIds) => update({ projectIds })}
          />
        )}
        <div className="flex items-center gap-2 px-1">
          <Checkbox
            id="include-deleted"
            checked={filters.includeDeleted}
            onCheckedChange={(v) => update({ includeDeleted: v === true })}
          />
          <Label htmlFor="include-deleted" className="text-sm font-normal">
            Include deleted
          </Label>
        </div>
        <ClearFilters active={active} onClear={() => update(EMPTY)} />
      </FilterBar>
      {resources.error ? (
        <ErrorState error={resources.error} onRetry={() => void resources.refetch()} />
      ) : (
        <DataTable
          caption="Resources"
          data={resources.data?.rows ?? []}
          columns={columns}
          columnVisibility={visibilityOf(hidden)}
          narrowOrder={NARROW_ORDER}
          isLoading={resources.isLoading}
          getRowId={(r) => r.id}
          rowHref={(r) => href(`/inventory/${r.id}`)}
          empty={active ? "No resources match these filters." : "No resources discovered yet."}
          serverSorting={{ sorting, onSortingChange: (s) => (setSorting(s), setPage(1)) }}
          pagination={{
            page,
            pageSize: PAGE_SIZE,
            total: resources.data?.total ?? 0,
            onPageChange: setPage,
          }}
        />
      )}
    </>
  );
}
