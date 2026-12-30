"use client";

import { useListKey } from "@/lib/use-page";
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
  MsValue,
  RecordsEmpty,
  ResourceRef,
  armName,
  recordCsvBase,
  useProviderRecords,
  useResourcesByKey,
} from "@/features/shared/provider-records";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useSubscriptions } from "@/lib/data/hooks";
import { formatDate } from "@/lib/domain/format";
import { typeLabel } from "@/lib/domain/resource-types";
import type { ProviderRecord } from "@/lib/domain/types";
import { Fact, Facts, TechnicalDetails } from "@/features/shared/record-panel";
import { ChangeDetails, ValueChangeLine, ValueChangeList, valueText } from "./change-diff";

interface PropertyChange {
  path: string;
  propertyChangeType: string | null;
  changeCategory: string | null;
  previousValue: string | null;
  newValue: string | null;
}

/** Longer values were cut to this length when they were read (`sources.ts`). */
const STORED_VALUE_LIMIT = 500;

const CHANGE_VARIANT: Record<string, "success" | "danger" | "info"> = {
  Create: "success",
  Delete: "danger",
  Update: "info",
};

const str = (v: unknown) => (typeof v === "string" ? v : null);

/** Property changes of a record as stored, secrets replaced; `total` is Microsoft's number. */
function propertyChanges(r: ProviderRecord) {
  const stored = (
    Array.isArray(r.data.propertyChanges) ? r.data.propertyChanges : []
  ) as PropertyChange[];
  return {
    changes: stored.map((c) => ({
      path: c.path,
      type: c.propertyChangeType,
      kind: [c.propertyChangeType, c.changeCategory && `category ${c.changeCategory}`]
        .filter(Boolean)
        .join(" · "),
      before: valueText(c.path, c.previousValue),
      after: valueText(c.path, c.newValue),
      cut: [c.previousValue, c.newValue].some((v) => (v?.length ?? 0) >= STORED_VALUE_LIMIT),
    })),
    total:
      typeof r.data.propertyChangesTotal === "number" ? r.data.propertyChangesTotal : stored.length,
  };
}

/** Everything stored about one change Microsoft recorded. */
export function AzureChangeDetails({
  record: r,
  subscription,
}: {
  record: ProviderRecord;
  subscription: string;
}) {
  const { changes, total } = propertyChanges(r);
  const type = str(r.data.targetResourceType) ?? r.title;
  return (
    <ChangeDetails
      title={`${r.state ?? "Change"} of ${armName(r.resourceKey) || "a resource"}`}
      source="Recorded by Azure Resource Graph. Shown as stored; secrets are replaced."
    >
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Property changes ({total})</h3>
        {changes.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No property values are stored for this change.
          </p>
        ) : (
          <ValueChangeList changes={changes} />
        )}
        {(total > changes.length || changes.some((c) => c.cut)) && (
          <p className="text-xs text-muted-foreground">
            CloudLedger keeps the first 50 properties of a change and the first {STORED_VALUE_LIMIT}{" "}
            characters of each value; the rest was not stored.
          </p>
        )}
      </section>
      <Facts>
        <Fact label="Resource type">
          <span title={type ?? undefined}>{type ? typeLabel(type) : "Not reported"}</span>
        </Fact>
        <Fact label="Changed at">
          {r.providerTime ? `${formatDate(r.providerTime, { time: true })} UTC` : "Not reported"}
        </Fact>
        <Fact label="Actor">
          <Actor value={r.data.changedBy} />
          {known(r.data.changedByType) && ` (${known(r.data.changedByType)})`}
        </Fact>
        <Fact label="Application used">
          <Actor value={r.data.clientType} />
        </Fact>
        <Fact label="Subscription">{subscription}</Fact>
      </Facts>
      <TechnicalDetails
        ids={[
          ["Resource ID", r.resourceKey],
          ["Correlation ID", str(r.data.correlationId)],
        ]}
      >
        <Fact label="Resource type (Microsoft)">
          <MsValue value={type} mono />
        </Fact>
        <Fact label="Operation permission used">
          <MsValue value={r.data.operation} mono />
        </Fact>
        {str(r.data.correlationId) && (
          <p className="text-xs text-muted-foreground">
            An Activity Log event with the same correlation ID is related by ID only; this does not
            show cause.
          </p>
        )}
      </TechnicalDetails>
    </ChangeDetails>
  );
}

/** Microsoft writes "Unspecified" when it had no information about the actor or application. */
const known = (v: unknown) => {
  const text = str(v);
  return text && text !== "Unspecified" ? text : null;
};

function Actor({ value }: { value: unknown }) {
  return str(value) === "Unspecified" ? (
    <span
      className="text-muted-foreground"
      title='Microsoft returned "Unspecified": it had no information about this'
    >
      Not known to Microsoft
    </span>
  ) : (
    <MsValue value={value} />
  );
}

/**
 * C2: Azure Resource Graph change history (`resourcechanges`, `resourcecontainerchanges`),
 * as Microsoft recorded it: change type, time, actor, application and property changes. Kept apart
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
  const listKey = useListKey(types, actorTypes, search);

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
        accessorFn: (r) => r.providerTime ?? "",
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
        accessorFn: (r) => armName(r.resourceKey),
        cell: ({ row: { original: r } }) => {
          const { changes, total } = propertyChanges(r);
          const type = str(r.data.targetResourceType) ?? r.title;
          return (
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={CHANGE_VARIANT[r.state ?? ""] ?? "outline"}>
                  {r.state ?? "Not reported"}
                </Badge>
                <ResourceRef
                  clientId={r.clientId}
                  resourceKey={r.resourceKey}
                  resources={resources}
                />
                <span className="text-xs text-muted-foreground" title={type ?? undefined}>
                  {type ? typeLabel(type) : "Type not reported"}
                </span>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-3 text-xs">
                {changes[0] && (
                  <ul className="min-w-0">
                    <ValueChangeLine change={changes[0]} />
                  </ul>
                )}
                {total > 1 && (
                  <p className="text-muted-foreground">
                    and {total - 1} more propert{total === 2 ? "y" : "ies"}
                  </p>
                )}
                <AzureChangeDetails
                  record={r}
                  subscription={subName.get(r.subscriptionId) ?? "Subscription"}
                />
              </div>
            </div>
          );
        },
        meta: { className: "min-w-64 align-top" },
      },
      {
        id: "who",
        header: "Actor (Microsoft)",
        accessorFn: (r) => str(r.data.changedBy) ?? "",
        cell: ({ row: { original: r } }) => (
          <div className="text-xs">
            <p className="wrap-anywhere">
              <Actor value={r.data.changedBy} />
            </p>
            <p className="text-muted-foreground">
              {[known(r.data.changedByType), known(r.data.clientType)].filter(Boolean).join(" · ")}
            </p>
          </div>
        ),
        meta: { className: "w-56 align-top" },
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
    ],
    [resources, subName],
  );

  return (
    <section aria-label="Azure change history">
      <CapabilityReadState
        capability="change_history"
        provider="Resource Graph change history"
        clientId={clientId}
        connections={connections}
        aboutHref="https://learn.microsoft.com/azure/governance/resource-graph/how-to/get-resource-changes"
        about={
          <p>
            Changes Azure Resource Graph recorded for resources and resource containers in the last
            14 days, with Microsoft&apos;s actor, the application used (for example Azure Portal)
            and the property changes. Kept by CloudLedger for your change retention period. Not
            every change is recorded by Microsoft.
          </p>
        }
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
              {
                header: "Application used (clientType)",
                value: (r) => str(r.data.clientType) ?? "",
              },
              { header: "Operation", value: (r) => str(r.data.operation) ?? "" },
              { header: "Correlation id", value: (r) => str(r.data.correlationId) ?? "" },
              {
                header: "Property changes",
                value: (r) =>
                  propertyChanges(r)
                    .changes.map(
                      (c) => `${c.path} ${c.type ?? ""}: ${c.before ?? ""} -> ${c.after ?? ""}`,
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
          filterKey={listKey}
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
