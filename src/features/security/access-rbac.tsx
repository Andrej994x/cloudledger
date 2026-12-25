"use client";

import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar, MultiFilter, SearchInput } from "@/components/shared/filters";
import { ErrorState } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { usePrincipalNames, type PrincipalRef } from "@/features/identity/principal-names";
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
import type { PrincipalLookup } from "@/lib/domain/directory-read";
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

interface ManagedIdentity {
  id: string;
  name: string;
  clientId: string;
  connectionId: string;
}

/** User-assigned managed identities of the inventory by their principal id. */
function useManagedIdentities(clientId: string | null) {
  const q = useRepoQuery(["resources", "managed-identities", clientId], async (r) => {
    const { rows } = await r.listResources({
      clientId,
      providerTypes: ["microsoft.managedidentity/userassignedidentities"],
      withProperties: true,
      pageSize: 500,
    });
    const byPrincipal = new Map<string, ManagedIdentity[]>();
    for (const x of rows) {
      const id = str(x.properties?.principalId)?.toLowerCase();
      if (!id) continue;
      const { id: resource, name, clientId: client, connectionId } = x;
      const entry = { id: resource, name, clientId: client, connectionId };
      byPrincipal.set(id, [...(byPrincipal.get(id) ?? []), entry]);
    }
    return byPrincipal;
  });
  return q.data ?? new Map<string, ManagedIdentity[]>();
}

/**
 * C2: Azure role assignments (Azure RBAC) as Microsoft lists them for each subscription:
 * principal id and type, role, scope and condition. A name is shown only for a certain match: the
 * same client, tenant, principal type and object id in the connected Microsoft Entra directory
 * (`principalName`), or a user-assigned managed identity in the inventory of the same client and
 * tenant whose stored `principalId` is that id. Otherwise the id stays, with the reason. This is
 * not "effective access": deny assignments, group membership, Microsoft Entra roles, classic administrators and
 * data-plane access are outside this list.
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
  const connectionOf = useMemo(
    () => new Map(subscriptions.map((s) => [s.id, s.connectionId])),
    [subscriptions],
  );
  const ref = (r: ProviderRecord): PrincipalRef | null => {
    const id = str(r.data.principalId);
    return id
      ? {
          id,
          type: r.state,
          clientId: r.clientId,
          connectionId: connectionOf.get(r.subscriptionId) ?? null,
        }
      : null;
  };
  const directory = usePrincipalNames(
    assignments.flatMap((r) => ref(r) ?? []),
    connections.connections,
    clientId,
  );
  const named = (r: ProviderRecord) => {
    const p = ref(r);
    return p && directory.lookup(p);
  };
  const nameText = (r: ProviderRecord) => {
    const n = named(r);
    return n?.kind === "name" ? `${n.name} ${n.secondary ?? ""}` : "";
  };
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
  const tenantOf = (connectionId: string) =>
    connections.connections.find((c) => c.id === connectionId)?.externalTenantId?.toLowerCase();
  const identity = (r: ProviderRecord) => {
    const p = ref(r);
    if (!p?.connectionId || p.type !== "ServicePrincipal") return undefined;
    const tenant = tenantOf(p.connectionId);
    return identities
      .get(p.id.toLowerCase())
      ?.find(
        (i) =>
          i.clientId === p.clientId &&
          (i.connectionId === p.connectionId || (!!tenant && tenantOf(i.connectionId) === tenant)),
      );
  };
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
        [identity(r)?.name, nameText(r), str(r.data.principalId), role(r), str(r.data.scope)]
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
          {identity(r) ? (
            <p className="text-sm font-medium wrap-anywhere">
              <Link href={href(`/inventory/${identity(r)!.id}`)} className="hover:underline">
                {identity(r)!.name}
              </Link>{" "}
              <span className="text-xs font-normal text-muted-foreground">managed identity</span>
            </p>
          ) : (
            <PrincipalName lookup={named(r)} />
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
        type of each principal, not its name.{" "}
        {directory.allowed
          ? "Names come from the client's optional Microsoft Graph connection and are shown only when tenant, type and object ID match; otherwise the id stays, with the reason."
          : "Your role does not include names from Microsoft Entra ID, so the id is shown."}{" "}
        A managed identity from your inventory is named. This is not effective access: deny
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
          placeholder="Search principal, role, scope…"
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

/** The directory name of a principal, or why only its id is shown. */
function PrincipalName({ lookup }: { lookup: PrincipalLookup | null }) {
  if (!lookup) return null;
  if (lookup.kind === "id")
    return lookup.reason ? <p className="text-muted-foreground">{lookup.reason}</p> : null;
  return (
    <div data-testid="principal-name">
      <p className="text-sm font-medium wrap-anywhere">{lookup.name}</p>
      {lookup.secondary && <p className="wrap-anywhere">{lookup.secondary}</p>}
      {lookup.note && <p className="text-muted-foreground">{lookup.note}</p>}
    </div>
  );
}
