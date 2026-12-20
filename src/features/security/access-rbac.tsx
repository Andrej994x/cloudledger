"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar, MultiFilter, SearchInput } from "@/components/shared/filters";
import { ErrorState } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import {
  MicrosoftSource,
  MsValue,
  NotReturnedBadge,
  RecordViewSelect,
  RecordsEmpty,
  ResourceRef,
  recordCsvBase,
  useProviderRecords,
  useResourcesByKey,
} from "@/features/shared/provider-records";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useConnections, useSubscriptions } from "@/lib/data/hooks";
import type { ProviderRecord, ProviderRecordView } from "@/lib/domain/types";

const str = (v: unknown) => (typeof v === "string" ? v : null);

const SCOPE_LABEL: Record<string, string> = {
  root: "Root (/)",
  management_group: "Management group",
  subscription: "Subscription",
  resource_group: "Resource group",
  resource: "Resource",
  unknown: "Not reported",
};

/**
 * C2: Azure role assignments (Azure RBAC) as Microsoft lists them for each subscription:
 * principal id and type, role, scope and condition. Principals are shown by id; CloudLedger does
 * not look names up (no Microsoft Graph). This is not "effective access": deny assignments,
 * group membership, Microsoft Entra roles, classic administrators and data-plane access are
 * outside this list.
 */
export function AccessRbac({ clientId }: { clientId: string | null }) {
  const [view, setView] = useState<ProviderRecordView>("current");
  const records = useProviderRecords("rbac", ["role_assignment", "role_definition"], view);
  const { data: connections = [] } = useConnections(clientId);
  const { data: subscriptions = [] } = useSubscriptions(clientId);
  const subName = useMemo(
    () => new Map(subscriptions.map((s) => [s.id, s.displayName])),
    [subscriptions],
  );
  const assignments = records.rows.filter((r) => r.source === "role_assignment");
  const roleName = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of records.rows)
      if (d.source === "role_definition")
        m.set(`${d.subscriptionId}|${str(d.data.name) ?? ""}`, d.title ?? "");
    return m;
  }, [records.rows]);
  const resources = useResourcesByKey(assignments.map((r) => r.resourceKey));
  const [types, setTypes] = useState<string[]>([]);
  const [scopes, setScopes] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const role = (r: ProviderRecord) =>
    roleName.get(`${r.subscriptionId}|${str(r.data.roleDefinitionName) ?? ""}`) ||
    str(r.data.roleDefinitionName) ||
    "";
  const rows = assignments.filter((r) => {
    const q = search.trim().toLowerCase();
    return (
      (!types.length || types.includes(r.state ?? "")) &&
      (!scopes.length || scopes.includes(str(r.data.scopeLevel) ?? "unknown")) &&
      (!q ||
        [str(r.data.principalId), role(r), str(r.data.scope)].join(" ").toLowerCase().includes(q))
    );
  });

  const columns: ColumnDef<ProviderRecord>[] = [
    {
      id: "principal",
      header: "Principal (id · type)",
      cell: ({ row: { original: r } }) => (
        <div className="text-xs">
          <p className="font-mono break-all">{str(r.data.principalId) ?? "Not reported"}</p>
          <div className="mt-0.5 flex flex-wrap gap-1">
            <Badge variant="outline">{r.state ?? "Type not reported"}</Badge>
            <NotReturnedBadge since={r.notReturnedSince} />
          </div>
        </div>
      ),
      meta: { className: "min-w-56 align-top" },
    },
    {
      id: "role",
      header: "Role",
      cell: ({ row: { original: r } }) => (
        <div className="text-sm">
          <p className="font-medium">{role(r) || "Not reported"}</p>
          {str(r.data.condition) && (
            <p className="text-xs text-muted-foreground">Has a condition (ABAC)</p>
          )}
        </div>
      ),
      meta: { className: "align-top" },
    },
    {
      id: "scope",
      header: "Scope",
      cell: ({ row: { original: r } }) => (
        <div className="text-xs">
          <p>{SCOPE_LABEL[str(r.data.scopeLevel) ?? "unknown"]}</p>
          {str(r.data.scopeLevel) === "resource" || str(r.data.scopeLevel) === "resource_group" ? (
            <ResourceRef resourceKey={r.resourceKey} resources={resources} />
          ) : (
            <p className="font-mono break-all text-muted-foreground">{str(r.data.scope)}</p>
          )}
          {str(r.data.scopeLevel) !== "subscription" &&
            str(r.data.scopeLevel) !== "resource" &&
            str(r.data.scopeLevel) !== "resource_group" && (
              <p className="text-muted-foreground">
                Inherited by this subscription (assigned above it)
              </p>
            )}
        </div>
      ),
      meta: { className: "min-w-56 align-top" },
    },
    {
      id: "subscription",
      header: "Listed for subscription",
      cell: ({ row: { original: r } }) => (
        <span className="text-xs">{subName.get(r.subscriptionId) ?? "Subscription"}</span>
      ),
      meta: { className: "w-40 align-top" },
    },
    {
      id: "created",
      header: "Created (Microsoft)",
      cell: ({ row: { original: r } }) => (
        <MsValue value={str(r.data.createdOn)?.slice(0, 10) ?? null} />
      ),
      meta: { className: "w-32 align-top" },
    },
  ];
  const distinct = (values: (string | null)[], label?: (v: string) => string) =>
    [...new Set(values.map((v) => v ?? "unknown"))]
      .sort()
      .map((v) => ({ value: v, label: label ? label(v) : v }));

  return (
    <section aria-label="Access (Azure RBAC)">
      <MicrosoftSource href="https://learn.microsoft.com/azure/role-based-access-control/role-assignments-list-rest">
        Azure role assignments that apply to each subscription, as Microsoft lists them (including
        assignments inherited from management groups). Principals are shown by Microsoft id and type
        only. This is not effective access: deny assignments, group membership, Microsoft Entra
        roles, classic administrators and data-plane permissions are not included.
      </MicrosoftSource>
      <CapabilityReadState
        capability="rbac"
        provider="Azure role assignments"
        clientId={clientId}
        connections={connections}
      />
      <ScopeNotice filter={records.scopeFilter} />
      <FilterBar>
        <RecordViewSelect id="rbac-view" value={view} onChange={setView} />
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search principal id, role, scope…"
        />
        <MultiFilter
          label="Principal type"
          options={distinct(assignments.map((r) => r.state))}
          selected={types}
          onChange={setTypes}
        />
        <MultiFilter
          label="Scope"
          options={distinct(
            assignments.map((r) => str(r.data.scopeLevel)),
            (v) => SCOPE_LABEL[v] ?? v,
          )}
          selected={scopes}
          onChange={setScopes}
        />
        <div className="ml-auto">
          <ExportCsvButton<ProviderRecord>
            name="role-assignments"
            disabled={!rows.length}
            load={() => rows}
            columns={[
              { header: "Principal id", value: (r) => str(r.data.principalId) ?? "" },
              { header: "Principal type", value: (r) => r.state ?? "" },
              { header: "Role", value: (r) => role(r) },
              { header: "Role definition id", value: (r) => str(r.data.roleDefinitionId) ?? "" },
              { header: "Scope", value: (r) => str(r.data.scope) ?? "" },
              { header: "Scope level", value: (r) => str(r.data.scopeLevel) ?? "" },
              { header: "Condition", value: (r) => str(r.data.condition) ?? "" },
              { header: "Created on", value: (r) => str(r.data.createdOn) ?? "" },
              ...recordCsvBase((id) => subName.get(id) ?? id),
            ]}
          />
        </div>
      </FilterBar>
      {records.error ? (
        <ErrorState error={records.error} onRetry={() => void records.refetch()} />
      ) : !records.isLoading && assignments.length === 0 && view === "current" ? (
        <RecordsEmpty
          capability="rbac"
          connections={connections}
          source="Azure role assignments"
          none="No role assignments returned"
        />
      ) : (
        <DataTable
          data={rows}
          columns={columns}
          isLoading={records.isLoading}
          getRowId={(r) => r.id}
          empty="No assignments match these filters."
          caption="Azure role assignments"
        />
      )}
    </section>
  );
}
