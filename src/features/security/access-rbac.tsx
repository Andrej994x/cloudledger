"use client";

import { DETAILED_PAGE_SIZE, useListKey } from "@/lib/use-page";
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
  MsValue,
  NotReturnedBadge,
  RecordViewSelect,
  RecordsEmpty,
  ResourceRef,
  armName,
  recordCsvBase,
  useClientColumn,
  useProviderRecords,
  useResourcesByKey,
} from "@/features/shared/provider-records";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useRepoQuery, useSubscriptions } from "@/lib/data/hooks";
import { useHref } from "@/lib/data/workspace-context";
import { objectHref } from "@/lib/domain/directory-findings";
import {
  NAME_CAUSE_LABEL,
  NAME_CAUSES,
  type NameCause,
  type PrincipalLookup,
} from "@/lib/domain/directory-read";
import { ARM_SCOPE_LABEL, armScopeLevel, type ArmScopeLevel } from "@/lib/domain/arm-scope";
import type { ProviderRecord, ProviderRecordView } from "@/lib/domain/types";
import { fetchAllResources } from "@/lib/data/fetch-all";
import { CopyId } from "@/components/shared/copy-id";
import { formatDate } from "@/lib/domain/format";

const str = (v: unknown) => (typeof v === "string" ? v : null);

/** The assignment's level, read from the scope Microsoft returned (D-4). */
const levelOf = (r: ProviderRecord) => armScopeLevel(str(r.data.scope));

/** Whether a principal has a name, and why not; only two of them say something about it. */
type NameState = NameCause | "named" | "gone";
const NAME_STATES = ["named", "gone", ...NAME_CAUSES] as const;
const NAME_STATE_LABEL: Record<NameState, string> = {
  named: "With a name",
  gone: "No longer returned by the directory",
  ...NAME_CAUSE_LABEL,
};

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
    const { rows } = await fetchAllResources(r, {
      clientId,
      providerTypes: ["microsoft.managedidentity/userassignedidentities"],
      withProperties: true,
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
          createdOn: str(r.data.createdOn),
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
  const [causes, setCauses] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const listKey = useListKey(view, types, scopes, causes, search);
  const role = (r: ProviderRecord) =>
    roleName.get(`${r.subscriptionId}|${str(r.data.roleDefinitionName) ?? ""}`) ||
    str(r.data.roleDefinitionName) ||
    "";
  /** "named", or why there is only an id; null while names are loading or not shown to this role. */
  const nameState = (r: ProviderRecord): NameState | null => {
    if (identity(r)) return "named";
    const n = named(r);
    return n?.kind === "name" ? (n.gone ? "gone" : "named") : (n?.cause ?? null);
  };
  const rows = assignments.filter((r) => {
    const q = search.trim().toLowerCase();
    return (
      (!types.length || types.includes(r.state ?? "")) &&
      (!scopes.length || scopes.includes(levelOf(r))) &&
      (!causes.length || causes.includes(nameState(r) ?? "")) &&
      (!q ||
        [identity(r)?.name, nameText(r), str(r.data.principalId), role(r), str(r.data.scope)]
          .join(" ")
          .toLowerCase()
          .includes(q))
    );
  });

  // One reason for all of them is said once, not in every row. A row without an ID has none.
  const reasons = new Set(
    rows.flatMap((r) => {
      const n = identity(r) ? undefined : named(r);
      return n === undefined || n?.kind === "name" ? [] : [n?.reason ?? null];
    }),
  );
  const sharedReason = rows.length > 1 && reasons.size === 1 ? ([...reasons][0] ?? null) : null;

  const clientColumn = useClientColumn<ProviderRecord>(clientId);
  const columns: ColumnDef<ProviderRecord>[] = [
    {
      id: "principal",
      header: "Principal",
      accessorFn: (r) => identity(r)?.name || nameText(r) || str(r.data.principalId) || "",
      cell: ({ row: { original: r } }) => {
        const id = str(r.data.principalId);
        return (
          <div className="text-xs leading-snug">
            {identity(r) ? (
              <p className="text-sm font-medium wrap-anywhere">
                <Link href={href(`/inventory/${identity(r)!.id}`)} className="hover:underline">
                  {identity(r)!.name}
                </Link>{" "}
                <span className="text-xs font-normal text-muted-foreground">managed identity</span>
              </p>
            ) : (
              <PrincipalName lookup={named(r)} shared={sharedReason} />
            )}
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <Badge variant="outline" title={r.state ?? undefined}>
                {r.state ? (PRINCIPAL_TYPE[r.state] ?? r.state) : "Type not reported"}
              </Badge>
              {id ? (
                <CopyId id={id} label="principal ID" className="text-muted-foreground" />
              ) : (
                <span className="text-muted-foreground">ID not reported</span>
              )}
              <NotReturnedBadge since={r.notReturnedSince} />
            </div>
          </div>
        );
      },
      meta: { className: "min-w-56 align-top" },
    },
    ...clientColumn,
    {
      id: "role",
      header: "Role",
      accessorFn: role,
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
      accessorFn: (r) => str(r.data.scope) ?? "",
      cell: ({ row: { original: r } }) => {
        const level = levelOf(r);
        const scope = str(r.data.scope);
        const inherited = level === "root" || level === "management_group";
        return (
          <div className="text-xs">
            <p className="text-muted-foreground">
              {scope ? ARM_SCOPE_LABEL[level] : "Not reported"}
              {inherited && " · inherited"}
            </p>
            {level === "resource" ? (
              <ResourceRef
                clientId={r.clientId}
                resourceKey={r.resourceKey ?? scope}
                resources={resources}
              />
            ) : level === "subscription" ? (
              <p className="font-medium wrap-anywhere" title={scope ?? undefined}>
                {subName.get(r.subscriptionId) ?? armName(scope)}
              </p>
            ) : (
              // Containers above a resource, not inventory rows: name only, the full scope on hover.
              <p className="font-medium wrap-anywhere" title={scope ?? undefined}>
                {armName(scope) || scope}
              </p>
            )}
          </div>
        );
      },
      meta: { className: "min-w-56 align-top" },
    },
    {
      id: "subscription",
      header: "Subscription",
      accessorFn: (r) => subName.get(r.subscriptionId) ?? "",
      cell: ({ row: { original: r } }) => (
        <span className="text-xs">{subName.get(r.subscriptionId) ?? "Subscription"}</span>
      ),
      meta: { className: "w-40 align-top" },
    },
    {
      id: "created",
      header: "Created",
      accessorFn: (r) => str(r.data.createdOn) ?? "",
      cell: ({ row: { original: r } }) => (
        <MsValue value={str(r.data.createdOn) ? formatDate(str(r.data.createdOn)) : null} />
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
      <CapabilityReadState
        capability="rbac"
        provider="Azure role assignments"
        clientId={clientId}
        connections={connections}
        aboutHref="https://learn.microsoft.com/azure/role-based-access-control/role-assignments-list-rest"
        about={
          <p>
            Azure role assignments that apply to each subscription, as Microsoft lists them
            (including assignments inherited from management groups). Microsoft&apos;s list contains
            the id and type of each principal, not its name.{" "}
            {directory.allowed &&
              "Names come from the client's optional Microsoft Graph connection and are shown only when tenant, type and object ID match; otherwise the id stays, with the reason."}{" "}
            A principal that is not found may have been deleted or belong to another directory;
            which of the two is not known. A managed identity from your inventory is named. This is
            not effective access: deny assignments, group membership, Microsoft Entra roles, classic
            administrators and data-plane permissions are not included.
          </p>
        }
      />
      <ScopeNotice filter={records.scopeFilter} />
      {!directory.allowed && (
        <p className="mb-3 text-xs text-muted-foreground">
          Your role does not include names from Microsoft Entra ID, so principals are shown by ID.
        </p>
      )}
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
        {directory.allowed && (
          <MultiFilter
            label="Name"
            options={NAME_STATES.map((v) => ({
              value: v,
              label: NAME_STATE_LABEL[v],
              count: assignments.filter((r) => nameState(r) === v).length,
            })).filter((o) => o.count > 0 || causes.includes(o.value))}
            selected={causes}
            onChange={setCauses}
          />
        )}
        <div className="ml-auto">
          <ExportCsvButton<ProviderRecord>
            name="role-assignments"
            disabled={!rows.length}
            load={() => rows}
            columns={[
              { header: "Managed identity", value: (r) => identity(r)?.name ?? "" },
              { header: "Name (Microsoft Entra ID)", value: nameText },
              {
                header: "Name state",
                value: (r) => {
                  const state = nameState(r);
                  return state ? NAME_STATE_LABEL[state] : "";
                },
              },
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
      {sharedReason && (
        <p className="mb-2 text-xs text-muted-foreground" data-testid="principal-ids-only">
          Principals without a name are shown by ID. {sharedReason}.
        </p>
      )}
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
          filterKey={listKey}
          columns={columns}
          isLoading={records.isLoading}
          getRowId={(r) => r.id}
          empty="No assignments match these filters."
          caption="Azure role assignments"
          pageSize={DETAILED_PAGE_SIZE}
        />
      )}
    </section>
  );
}

/** The directory name of a principal, or why only its id is shown. */
function PrincipalName({
  lookup,
  shared,
}: {
  lookup: PrincipalLookup | null;
  /** The reason every row without a name has; it is said once above the table. */
  shared: string | null;
}) {
  const href = useHref();
  if (!lookup) return null;
  if (lookup.kind === "id")
    return lookup.reason && lookup.reason !== shared ? (
      <p className="text-muted-foreground">{lookup.reason}</p>
    ) : null;
  return (
    <div data-testid="principal-name">
      <Link
        href={href(objectHref(lookup.object))}
        className="text-sm font-medium wrap-anywhere hover:underline"
      >
        {lookup.name}
      </Link>
      {lookup.secondary && <p className="wrap-anywhere">{lookup.secondary}</p>}
      {lookup.note && <p className="text-muted-foreground">{lookup.note}</p>}
    </div>
  );
}
