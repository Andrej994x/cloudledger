"use client";

import { useListKey } from "@/lib/use-page";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar, SearchInput } from "@/components/shared/filters";
import { ErrorState } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { useConnectionsLookup } from "@/features/shared/connections-lookup";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import {
  MsValue,
  NotReturnedBadge,
  RecordViewSelect,
  RecordsEmpty,
  ResourceRef,
  recordCsvBase,
  useClientColumn,
  useProviderRecords,
  useResourcesByKey,
  armName,
} from "@/features/shared/provider-records";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useSubscriptions } from "@/lib/data/hooks";
import { formatDate } from "@/lib/domain/format";
import { DetailLine, DetailsPopover } from "@/features/shared/read-details";
import type { ProviderRecord, ProviderRecordView } from "@/lib/domain/types";
import { CopyId } from "@/components/shared/copy-id";

const str = (v: unknown) => (typeof v === "string" ? v : null);
const STATE_VARIANT: Record<string, "danger" | "warning" | "success" | "outline"> = {
  NonCompliant: "danger",
  Error: "warning",
  Conflicting: "warning",
  Compliant: "success",
};

/** Microsoft's state counts as returned, e.g. "NonCompliant 3 · Compliant 7"; never a percentage. */
function StateCounts({ counts }: { counts: unknown }) {
  if (!counts || typeof counts !== "object")
    return <span className="text-muted-foreground">No state records returned</span>;
  const entries = Object.entries(counts as Record<string, number>).sort((a, b) => b[1] - a[1]);
  return (
    <div className="flex flex-wrap gap-1">
      {entries.map(([state, n]) => (
        <Badge key={state} variant={STATE_VARIANT[state] ?? "outline"}>
          {state} {n}
        </Badge>
      ))}
    </div>
  );
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The definition's name as Microsoft returned it, when that is a name and not only an id. */
function policyTitle(r: ProviderRecord): string | null {
  const title = r.title ?? str(r.data.definitionName);
  return title && !GUID.test(title) ? title : null;
}

/**
 * LIM-POLICY-ID: policy state records carry the definition's id, not its display name. What is
 * shown is Microsoft's own value and says what it is; no name is made up from it.
 */
function PolicyName({ r }: { r: ProviderRecord }) {
  const title = policyTitle(r);
  if (title) return <p className="font-medium wrap-anywhere">{title}</p>;
  const reference = str(r.data.definitionReferenceId);
  const id = r.title ?? str(r.data.definitionName);
  if (!reference && id && GUID.test(id))
    return (
      <p className="flex flex-wrap items-center gap-x-1">
        <span className="text-muted-foreground">Policy definition</span>
        <CopyId id={id} label="policy definition ID" />
      </p>
    );
  return (
    <p className="wrap-anywhere">
      <span className="text-muted-foreground">
        {reference ? "Microsoft reference: " : id ? "Policy definition id: " : ""}
      </span>
      <span className={reference || id ? "font-mono" : "text-muted-foreground"}>
        {reference ?? id ?? "Not reported"}
      </span>
    </p>
  );
}

function PolicyDetails({ r, assignment }: { r: ProviderRecord; assignment: string }) {
  return (
    <DetailsPopover title={policyTitle(r) ?? str(r.data.definitionReferenceId) ?? "Policy record"}>
      <dl className="grid gap-1.5 text-xs">
        {policyTitle(r) && <DetailLine label="Policy">{policyTitle(r)}</DetailLine>}
        <DetailLine label="Reference">
          <MsValue value={r.data.definitionReferenceId} mono />
        </DetailLine>
        <DetailLine label="Definition id">
          <MsValue value={r.data.definitionId ?? r.data.definitionName} mono />
        </DetailLine>
        <DetailLine label="Effect">
          <MsValue value={r.data.definitionAction} />
        </DetailLine>
        <DetailLine label="Assignment">{assignment}</DetailLine>
        <DetailLine label="Assignment id">
          <MsValue value={r.data.assignmentId} mono />
        </DetailLine>
      </dl>
      {!policyTitle(r) && (
        <p className="mt-2 border-t pt-2 text-xs text-muted-foreground">{POLICY_NAME_NOTE}</p>
      )}
    </DetailsPopover>
  );
}

const POLICY_NAME_NOTE =
  "Microsoft's policy state records contain the policy's id and reference, not its display name. CloudLedger does not read policy definitions, so the name is not available here.";

/**
 * C5: Azure Policy compliance as Microsoft evaluates it: per assignment the counts of policy
 * state records by compliance state (no percentage), and the NonCompliant, Error and Conflicting
 * records themselves. CloudLedger does not evaluate policy, trigger evaluations or remediate.
 */
export function AzurePolicy({ clientId }: { clientId: string | null }) {
  const [view, setView] = useState<ProviderRecordView>("current");
  const records = useProviderRecords("policy", ["policy_assignment", "policy_state"], view);
  const connections = useConnectionsLookup(clientId);
  const { data: subscriptions = [] } = useSubscriptions(clientId);
  const subName = useMemo(
    () => new Map(subscriptions.map((s) => [s.id, s.displayName])),
    [subscriptions],
  );
  const assignments = records.rows.filter((r) => r.source === "policy_assignment");
  const states = records.rows.filter((r) => r.source === "policy_state");
  // Microsoft's display name of an assignment is stored with the assignment itself; both carry
  // Microsoft's id of it, so the match is exact.
  const assignmentTitles = new Map(
    assignments.filter((r) => r.title).map((r) => [r.externalId.toLowerCase(), r.title!]),
  );
  const assignmentName = (r: ProviderRecord) =>
    assignmentTitles.get((str(r.data.assignmentId) ?? "").toLowerCase()) ??
    str(r.data.assignmentName) ??
    "Not reported";
  const resources = useResourcesByKey(states.map((r) => r.resourceKey));
  const [search, setSearch] = useState("");
  const listKey = useListKey(view, search);
  const q = search.trim().toLowerCase();
  const shownStates = states.filter(
    (r) =>
      !q ||
      [r.title, r.resourceKey, str(r.data.definitionReferenceId), assignmentName(r)]
        .join(" ")
        .toLowerCase()
        .includes(q),
  );

  const clientColumn = useClientColumn<ProviderRecord>(clientId);
  const assignmentColumns: ColumnDef<ProviderRecord>[] = [
    {
      id: "name",
      header: "Assignment",
      accessorFn: (r) => r.title ?? "",
      meta: { className: "min-w-48" },
      cell: ({ row: { original: r } }) => (
        <div className="text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{r.title ?? "Not reported"}</span>
            <NotReturnedBadge since={r.notReturnedSince} />
          </div>
          {r.data.assignmentVisible === false && (
            <p className="text-xs text-muted-foreground">
              Assigned above the subscription; definition not readable here
            </p>
          )}
        </div>
      ),
    },
    ...clientColumn,
    {
      id: "subscription",
      header: "Subscription",
      accessorFn: (r) => subName.get(r.subscriptionId) ?? "",
      cell: ({ row: { original: r } }) => subName.get(r.subscriptionId) ?? "Subscription",
    },
    {
      id: "scope",
      header: "Scope",
      accessorFn: (r) => str(r.data.scopeLevel) ?? "",
      cell: ({ row: { original: r } }) => (
        <MsValue value={str(r.data.scopeLevel)?.replace("_", " ") ?? null} />
      ),
    },
    {
      id: "enforcement",
      header: "Enforcement",
      accessorFn: (r) => str(r.data.enforcementMode) ?? "",
      cell: ({ row: { original: r } }) => <MsValue value={r.data.enforcementMode} />,
    },
    {
      id: "counts",
      header: "Records by compliance state",
      cell: ({ row: { original: r } }) => <StateCounts counts={r.data.stateCounts} />,
    },
  ];
  const stateColumns: ColumnDef<ProviderRecord>[] = [
    {
      id: "state",
      header: "Compliance state",
      accessorFn: (r) => r.state ?? "",
      cell: ({ row: { original: r } }) => (
        <div className="flex flex-wrap gap-1">
          <Badge variant={STATE_VARIANT[r.state ?? ""] ?? "outline"}>
            {r.state ?? "Not reported"}
          </Badge>
          <NotReturnedBadge since={r.notReturnedSince} />
        </div>
      ),
    },
    {
      id: "resource",
      header: "Resource",
      accessorFn: (r) => armName(r.resourceKey),
      cell: ({ row: { original: r } }) => (
        <ResourceRef clientId={r.clientId} resourceKey={r.resourceKey} resources={resources} />
      ),
    },
    ...clientColumn,
    {
      id: "policy",
      header: "Policy",
      accessorFn: (r) => r.title ?? "",
      meta: { className: "min-w-48" },
      cell: ({ row: { original: r } }) => (
        <div className="min-w-0 text-xs">
          <PolicyName r={r} />
          <div className="flex flex-wrap items-baseline gap-x-3">
            <span className="min-w-0 wrap-anywhere text-muted-foreground">
              Assignment: {assignmentName(r)}
            </span>
            <PolicyDetails r={r} assignment={assignmentName(r)} />
          </div>
        </div>
      ),
    },
    {
      id: "time",
      header: "Evaluated",
      accessorFn: (r) => r.providerTime ?? "",
      cell: ({ row: { original: r } }) =>
        r.providerTime ? formatDate(r.providerTime, { time: true }) : "Not reported",
    },
  ];

  return (
    <section aria-label="Azure Policy">
      <CapabilityReadState
        capability="policy"
        provider="Azure Policy"
        clientId={clientId}
        connections={connections}
        aboutHref="https://learn.microsoft.com/azure/governance/policy/how-to/get-compliance-data"
        about={
          <p>
            Azure Policy compliance as Microsoft evaluated it. Counts are numbers of policy state
            records per compliance state, as returned; CloudLedger does not compute a compliance
            percentage, evaluate policies or remediate. Only NonCompliant, Error and Conflicting
            records are listed individually.
          </p>
        }
      />
      <ScopeNotice
        filter={records.scopeFilter}
        note="Assignments belong to a subscription or a scope above it and are not shown in a project or environment scope."
      />
      <FilterBar>
        <RecordViewSelect id="policy-view" value={view} onChange={setView} />
        <div className="ml-auto flex gap-2">
          <ExportCsvButton<ProviderRecord>
            name="policy-assignments"
            disabled={!assignments.length}
            load={() => assignments}
            columns={[
              { header: "Assignment", value: (r) => r.title ?? "" },
              { header: "Scope", value: (r) => str(r.data.scope) ?? "" },
              { header: "Enforcement mode", value: (r) => str(r.data.enforcementMode) ?? "" },
              {
                header: "State counts",
                value: (r) =>
                  Object.entries((r.data.stateCounts as Record<string, number> | null) ?? {})
                    .map(([k, v]) => `${k}=${v}`)
                    .join("; "),
              },
              ...recordCsvBase((id) => subName.get(id) ?? id),
            ]}
          />
        </div>
      </FilterBar>
      {records.error ? (
        <ErrorState error={records.error} onRetry={() => void records.refetch()} />
      ) : !records.isLoading && records.rows.length === 0 && view === "current" ? (
        <RecordsEmpty
          capability="policy"
          connections={connections}
          source="Azure Policy"
          none="No policy assignments returned"
        />
      ) : (
        <>
          <DataTable
            data={assignments}
            filterKey={listKey}
            columns={assignmentColumns}
            isLoading={records.isLoading}
            getRowId={(r) => r.id}
            empty="No assignments in this view."
            caption="Policy assignments"
          />
          <h3 className="mt-6 mb-2 text-sm font-semibold">
            NonCompliant, Error and Conflicting records
          </h3>
          {states.some((r) => !policyTitle(r)) && (
            <p className="mb-3 text-xs text-muted-foreground" data-testid="policy-name-note">
              {POLICY_NAME_NOTE}
            </p>
          )}
          <FilterBar>
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder="Search policy, resource, assignment…"
            />
            <div className="ml-auto">
              <ExportCsvButton<ProviderRecord>
                name="policy-states"
                disabled={!shownStates.length}
                load={() => shownStates}
                columns={[
                  { header: "Compliance state", value: (r) => r.state ?? "" },
                  { header: "Resource id", value: (r) => r.resourceKey ?? "" },
                  { header: "Policy definition", value: (r) => r.title ?? "" },
                  {
                    header: "Microsoft reference",
                    value: (r) => str(r.data.definitionReferenceId) ?? "",
                  },
                  { header: "Assignment name", value: assignmentName },
                  { header: "Assignment", value: (r) => str(r.data.assignmentId) ?? "" },
                  { header: "Evaluated", value: (r) => r.providerTime ?? "" },
                  ...recordCsvBase((id) => subName.get(id) ?? id),
                ]}
              />
            </div>
          </FilterBar>
          <DataTable
            data={shownStates}
            filterKey={listKey}
            columns={stateColumns}
            isLoading={records.isLoading}
            getRowId={(r) => r.id}
            empty="Microsoft returned no NonCompliant, Error or Conflicting records in this view."
            caption="Policy state records"
          />
        </>
      )}
    </section>
  );
}
