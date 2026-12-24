"use client";

import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar, MultiFilter, SearchInput } from "@/components/shared/filters";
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
  ResourceRef,
  armName,
  recordCsvBase,
  useProviderRecords,
  useResourcesByKey,
} from "@/features/shared/provider-records";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useRepoQuery, useSubscriptions } from "@/lib/data/hooks";
import { useHref } from "@/lib/data/workspace-context";
import { ARM_SCOPE_LABEL, armScopeLevel, type ArmScopeLevel } from "@/lib/domain/arm-scope";
import type { ProviderRecord, ProviderRecordView } from "@/lib/domain/types";

const str = (v: unknown) => (typeof v === "string" ? v : null);

/** The assignment's level, read from the scope Microsoft returned (D-4). */
const levelOf = (r: ProviderRecord) => armScopeLevel(str(r.data.scope));

/** Microsoft's principal types in words; another value is shown as returned. */
const PRINCIPAL_TYPE: Record<string, string> = {
  User: "User",
  Group: "Group",
  ServicePrincipal: "Service principal",
  ForeignGroup: "Foreign group",
  Device: "Device",
};

/** User-assigned managed identities of the inventory by their principal id. */
function useManagedIdentities(clientId: string | null) {
  const q = useRepoQuery(["resources", "managed-identities", clientId], async (r) => {
    const { rows } = await r.listResources({
      clientId,
      providerTypes: ["microsoft.managedidentity/userassignedidentities"],
      withProperties: true,
      pageSize: 500,
    });
    return new Map(
      rows.flatMap((x) => {
        const id = str(x.properties?.principalId);
        return id ? [[id.toLowerCase(), { id: x.id, name: x.name }] as const] : [];
      }),
    );
  });
  return q.data ?? new Map<string, { id: string; name: string }>();
}

/**
 * C2: Azure role assignments (Azure RBAC) as Microsoft lists them for each subscription:
 * principal id and type, role, scope and condition. Principals are shown by id; CloudLedger does
 * not look names up (no Microsoft Graph). Only a user-assigned managed identity of the inventory
 * is named: its stored `principalId` is Microsoft's id of the same principal. This is not "effective access": deny assignments,
 * group membership, Microsoft Entra roles, classic administrators and data-plane access are
 * outside this list.
 */
export function AccessRbac({ clientId }: { clientId: string | null }) {
  const [view, setView] = useState<ProviderRecordView>("current");
  const records = useProviderRecords("rbac", ["role_assignment", "role_definition"], view);
  const connections = useConnectionsLookup(clientId);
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
  const href = useHref();
  const identities = useManagedIdentities(clientId);
  const identity = (r: ProviderRecord) =>
    identities.get((str(r.data.principalId) ?? "").toLowerCase());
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
      (!scopes.length || scopes.includes(levelOf(r))) &&
      (!q ||
        [identity(r)?.name, str(r.data.principalId), role(r), str(r.data.scope)]
          .join(" ")
          .toLowerCase()
          .includes(q))
    );
  });

  const columns: ColumnDef<ProviderRecord>[] = [
    {
      id: "principal",
      header: "Principal",
      cell: ({ row: { original: r } }) => (
        <div className="text-xs">
          {identity(r) && (
            <p className="text-sm font-medium wrap-anywhere">
              <Link href={href(`/inventory/${identity(r)!.id}`)} className="hover:underline">
                {identity(r)!.name}
              </Link>{" "}
              <span className="text-xs font-normal text-muted-foreground">managed identity</span>
            </p>
          )}
          <p className="font-mono break-all">
            <span className="font-sans text-muted-foreground">Id </span>
            {str(r.data.principalId) ?? "Not reported"}
          </p>
          <div className="mt-0.5 flex flex-wrap gap-1">
            <Badge variant="outline" title={r.state ?? undefined}>
              {r.state ? (PRINCIPAL_TYPE[r.state] ?? r.state) : "Type not reported"}
            </Badge>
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
      cell: ({ row: { original: r } }) => {
        const level = levelOf(r);
        const scope = str(r.data.scope);
        return (
          <div className="text-xs">
            <p>{scope ? ARM_SCOPE_LABEL[level] : "Not reported"}</p>
            {level === "resource" ? (
              <ResourceRef resourceKey={r.resourceKey ?? scope} resources={resources} />
            ) : level === "resource_group" ? (
              // Resource groups are containers, not inventory rows: name only.
              <p className="font-medium" title={scope ?? undefined}>
                {armName(scope)}
              </p>
            ) : (
              <p className="font-mono break-all text-muted-foreground">{scope}</p>
            )}
            {(level === "root" || level === "management_group") && (
              <p className="text-muted-foreground">
                Inherited by this subscription (assigned above it)
              </p>
            )}
          </div>
        );
      },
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
        assignments inherited from management groups). Microsoft&apos;s list contains the id and
        type of each principal, not its name. Names of users, groups and applications are in
        Microsoft Entra ID, which CloudLedger has no permission to read, so the id is shown; a
        managed identity from your inventory is named. This is not effective access: deny
        assignments, group membership, Microsoft Entra roles, classic administrators and data-plane
        permissions are not included.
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
          options={distinct(
            assignments.map((r) => r.state),
            (v) => PRINCIPAL_TYPE[v] ?? v,
          )}
          selected={types}
          onChange={setTypes}
        />
        <MultiFilter
          label="Scope"
          options={distinct(assignments.map(levelOf), (v) => ARM_SCOPE_LABEL[v as ArmScopeLevel])}
          selected={scopes}
          onChange={setScopes}
        />
        <div className="ml-auto">
          <ExportCsvButton<ProviderRecord>
            name="role-assignments"
            disabled={!rows.length}
            load={() => rows}
            columns={[
              { header: "Managed identity", value: (r) => identity(r)?.name ?? "" },
              { header: "Principal id", value: (r) => str(r.data.principalId) ?? "" },
              { header: "Principal type", value: (r) => r.state ?? "" },
              { header: "Role", value: (r) => role(r) },
              { header: "Role definition id", value: (r) => str(r.data.roleDefinitionId) ?? "" },
              { header: "Scope", value: (r) => str(r.data.scope) ?? "" },
              { header: "Scope level", value: levelOf },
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
