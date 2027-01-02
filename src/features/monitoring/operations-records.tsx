"use client";

import { useSourceReads } from "@/features/shared/source-reads";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar, MultiFilter } from "@/components/shared/filters";
import { PagedResults } from "@/components/shared/pagination";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { useConnectionsLookup } from "@/features/shared/connections-lookup";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import {
  MsBadge,
  MsValue,
  MsWords,
  NotReturnedBadge,
  RecordViewSelect,
  RecordsEmpty,
  ResourceRef,
  recordCsvBase,
  useClientColumn,
  useProviderRecords,
  useResourcesByKey,
  armName,
  WordsNote,
} from "@/features/shared/provider-records";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useClientName, useRepoQuery, useSubscriptions } from "@/lib/data/hooks";
import { DETAILED_PAGE_SIZE, usePagedItems, useListKey } from "@/lib/use-page";
import { clientResourceKey } from "@/lib/data/fetch-all";
import { useScope } from "@/lib/data/scope-context";
import { formatDate } from "@/lib/domain/format";
import { impactWindowEnd } from "@/lib/domain/health-event";
import { microsoftWords } from "@/lib/domain/microsoft-values";
import type { HealthEvent, ProviderRecord, ProviderRecordView } from "@/lib/domain/types";

const str = (v: unknown) => (typeof v === "string" ? v : null);
const when = (iso: string | null) =>
  iso ? (
    formatDate(iso, { time: true })
  ) : (
    <span className="text-muted-foreground">Not reported</span>
  );

function useSubName(clientId: string | null) {
  const { data: subscriptions = [] } = useSubscriptions(clientId);
  return useMemo(() => new Map(subscriptions.map((s) => [s.id, s.displayName])), [subscriptions]);
}

const distinct = (values: (string | null)[]) =>
  [...new Set(values.filter((v): v is string => !!v))]
    .sort()
    .map((v) => ({ value: v, label: microsoftWords(v) }));

/** Every value of a record that this page writes in words. */
const ownWords = ({ state, data: d }: ProviderRecord): unknown[] => [
  state,
  d.healthStatus,
  d.protectionStatus,
  d.lastBackupStatus,
  d.operation,
  d.maintenanceScope,
  d.impactType,
  ...Object.keys(d.availablePatchCountByClassification ?? {}),
];

const VAULT_LABEL: Record<string, string> = {
  recovery_services: "Recovery Services vault",
  backup_vault: "Backup vault",
};

/**
 * C5: Azure Backup protected items and backup jobs of both vault types, as Microsoft reports
 * them. A resource without a backup record is "no record returned", never "unprotected"; a
 * protection state is Microsoft's and not a CloudLedger verdict.
 */
export function BackupView({ clientId }: { clientId: string | null }) {
  const [view, setView] = useState<ProviderRecordView>("current");
  const items = useProviderRecords("backup-items", ["backup_item"], view);
  const jobs = useProviderRecords("backup-jobs", ["backup_job"], "all");
  const connections = useConnectionsLookup(clientId);
  const subName = useSubName(clientId);
  const resources = useResourcesByKey(items.rows.map((r) => r.resourceKey));
  const [jobStates, setJobStates] = useState<string[]>([]);
  const listKey = useListKey(view, jobStates);
  const shownJobs = jobs.rows.filter((j) => !jobStates.length || jobStates.includes(j.state ?? ""));

  const clientColumn = useClientColumn<ProviderRecord>(clientId);
  const itemColumns: ColumnDef<ProviderRecord>[] = [
    {
      id: "item",
      header: "Protected item",
      accessorFn: (r) => armName(r.resourceKey) || r.title || "",
      cell: ({ row: { original: r } }) => (
        <div className="space-y-0.5">
          <ResourceRef
            clientId={r.clientId}
            resourceKey={r.resourceKey}
            resources={resources}
            fallback={r.title}
          />
          <p className="text-xs text-muted-foreground">
            {VAULT_LABEL[str(r.data.vaultType) ?? ""] ?? "Vault"} ·{" "}
            {str(r.data.vaultId)?.split("/").pop()}
          </p>
          <NotReturnedBadge since={r.notReturnedSince} />
        </div>
      ),
    },
    ...clientColumn,
    {
      id: "state",
      header: "Protection state",
      accessorFn: (r) => r.state ?? "",
      cell: ({ row: { original: r } }) => <MsBadge value={r.state} variant="outline" />,
    },
    {
      id: "health",
      header: "Health",
      cell: ({ row: { original: r } }) => (
        <MsWords value={r.data.healthStatus ?? r.data.protectionStatus} />
      ),
    },
    {
      id: "last",
      header: "Last backup",
      accessorFn: (r) => str(r.data.lastBackupTime) ?? "",
      cell: ({ row: { original: r } }) => (
        <div className="text-xs">
          <MsWords value={r.data.lastBackupStatus} />
          <p className="text-muted-foreground">
            {str(r.data.lastBackupTime)
              ? formatDate(str(r.data.lastBackupTime), { time: true })
              : ""}
          </p>
        </div>
      ),
    },
    {
      id: "policy",
      header: "Policy",
      accessorFn: (r) => str(r.data.policyName) ?? "",
      cell: ({ row: { original: r } }) => <MsValue value={r.data.policyName} />,
    },
  ];
  const jobColumns: ColumnDef<ProviderRecord>[] = [
    {
      id: "time",
      header: "Started",
      accessorFn: (r) => r.providerTime ?? "",
      cell: ({ row: { original: r } }) => (
        <span className="whitespace-nowrap">{when(r.providerTime)}</span>
      ),
    },
    {
      id: "entity",
      header: "Item",
      accessorFn: (r) => str(r.data.entityFriendlyName) ?? r.title ?? "",
      cell: ({ row: { original: r } }) => <MsValue value={r.data.entityFriendlyName ?? r.title} />,
    },
    ...clientColumn,
    {
      id: "op",
      header: "Operation",
      accessorFn: (r) => str(r.data.operation) ?? "",
      cell: ({ row: { original: r } }) => <MsWords value={r.data.operation} />,
    },
    {
      id: "status",
      header: "Status",
      accessorFn: (r) => r.state ?? "",
      cell: ({ row: { original: r } }) => (
        <MsBadge
          value={r.state}
          variant={
            r.state === "Failed" ? "danger" : r.state === "Completed" ? "success" : "outline"
          }
        />
      ),
    },
    {
      id: "vault",
      header: "Vault",
      cell: ({ row: { original: r } }) => (
        <span className="text-xs">{VAULT_LABEL[str(r.data.vaultType) ?? ""] ?? "Vault"}</span>
      ),
    },
  ];
  return (
    <section aria-label="Azure Backup">
      <CapabilityReadState
        capability="backup_items"
        provider="Azure Backup items"
        also={[{ capability: "backup_jobs", provider: "Azure Backup jobs" }]}
        clientId={clientId}
        connections={connections}
        aboutHref="https://learn.microsoft.com/azure/backup/query-backups-using-azure-resource-graph"
        about={
          <>
            <p>
              Protected items and backup jobs (last 14 days) of Recovery Services vaults and Backup
              vaults, as Microsoft reports them. A resource with no backup record returned is not
              thereby unprotected: it may be backed up elsewhere, or the vault may be outside the
              subscriptions read.
            </p>
            <WordsNote values={[...items.rows, ...jobs.rows].flatMap(ownWords)} />
          </>
        }
      />
      <ScopeNotice filter={items.scopeFilter} />
      <FilterBar>
        <RecordViewSelect id="backup-view" value={view} onChange={setView} />
        <div className="ml-auto">
          <ExportCsvButton<ProviderRecord>
            name="backup-items"
            disabled={!items.rows.length}
            load={() => items.rows}
            columns={[
              { header: "Item", value: (r) => r.title ?? "" },
              { header: "Source resource", value: (r) => r.resourceKey ?? "" },
              { header: "Vault type", value: (r) => str(r.data.vaultType) ?? "" },
              { header: "Vault", value: (r) => str(r.data.vaultId) ?? "" },
              { header: "Protection state", value: (r) => r.state ?? "" },
              { header: "Last backup status", value: (r) => str(r.data.lastBackupStatus) ?? "" },
              { header: "Last backup time", value: (r) => str(r.data.lastBackupTime) ?? "" },
              ...recordCsvBase((id) => subName.get(id) ?? id),
            ]}
          />
        </div>
      </FilterBar>
      {items.error ? (
        <ErrorState error={items.error} onRetry={() => void items.refetch()} />
      ) : !items.isLoading && items.rows.length === 0 && view === "current" ? (
        <RecordsEmpty
          capability="backup_items"
          connections={connections}
          source="Azure Backup"
          none="No protected items returned"
        />
      ) : (
        <DataTable
          data={items.rows}
          filterKey={listKey}
          columns={itemColumns}
          isLoading={items.isLoading}
          getRowId={(r) => r.id}
          empty="No items in this view."
          caption="Backup protected items"
        />
      )}
      <h3 className="mt-6 mb-2 text-sm font-semibold">Backup jobs</h3>
      <FilterBar>
        <MultiFilter
          label="Status"
          options={distinct(jobs.rows.map((j) => j.state))}
          selected={jobStates}
          onChange={setJobStates}
        />
        <div className="ml-auto">
          <ExportCsvButton<ProviderRecord>
            name="backup-jobs"
            disabled={!shownJobs.length}
            load={() => shownJobs}
            columns={[
              { header: "Started", value: (r) => r.providerTime ?? "" },
              { header: "Item", value: (r) => str(r.data.entityFriendlyName) ?? r.title ?? "" },
              { header: "Operation", value: (r) => str(r.data.operation) ?? "" },
              { header: "Status", value: (r) => r.state ?? "" },
              { header: "Vault type", value: (r) => str(r.data.vaultType) ?? "" },
              ...recordCsvBase((id) => subName.get(id) ?? id),
            ]}
          />
        </div>
      </FilterBar>
      {jobs.error ? (
        <ErrorState error={jobs.error} onRetry={() => void jobs.refetch()} />
      ) : !jobs.isLoading && jobs.rows.length === 0 ? (
        <RecordsEmpty
          capability="backup_jobs"
          connections={connections}
          source="Azure Backup jobs"
          none="No backup jobs returned"
        />
      ) : (
        <DataTable
          data={shownJobs}
          filterKey={listKey}
          columns={jobColumns}
          isLoading={jobs.isLoading}
          getRowId={(r) => r.id}
          empty="No jobs match these filters."
          caption="Backup jobs"
        />
      )}
    </section>
  );
}

/**
 * C5: the latest patch assessment Azure Update Manager recorded per machine (read only; no
 * assessment is triggered). Counts by classification are Microsoft's.
 */
export function PatchView({ clientId }: { clientId: string | null }) {
  const [view, setView] = useState<ProviderRecordView>("current");
  const records = useProviderRecords("patch", ["patch_assessment"], view);
  const listKey = useListKey(view);
  const connections = useConnectionsLookup(clientId);
  const subName = useSubName(clientId);
  const resources = useResourcesByKey(records.rows.map((r) => r.resourceKey));
  const counts = (r: ProviderRecord) =>
    (r.data.availablePatchCountByClassification ?? {}) as Record<string, number>;
  const clientColumn = useClientColumn<ProviderRecord>(clientId);
  const columns: ColumnDef<ProviderRecord>[] = [
    {
      id: "machine",
      header: "Machine",
      accessorFn: (r) => armName(r.resourceKey),
      cell: ({ row: { original: r } }) => (
        <div className="space-y-0.5">
          <ResourceRef clientId={r.clientId} resourceKey={r.resourceKey} resources={resources} />
          <NotReturnedBadge since={r.notReturnedSince} />
        </div>
      ),
    },
    ...clientColumn,
    {
      id: "os",
      header: "OS",
      accessorFn: (r) => str(r.data.osType) ?? "",
      cell: ({ row: { original: r } }) => <MsValue value={r.data.osType} />,
    },
    {
      id: "status",
      header: "Assessment status",
      accessorFn: (r) => r.state ?? "",
      cell: ({ row: { original: r } }) => <MsBadge value={r.state} variant="outline" />,
    },
    {
      id: "available",
      header: "Available updates",
      cell: ({ row: { original: r } }) => {
        const c = Object.entries(counts(r));
        if (!c.length) return <span className="text-muted-foreground">Not reported</span>;
        return (
          <div className="flex flex-wrap gap-1 text-xs">
            {c.map(([k, n]) => (
              <Badge
                key={k}
                variant={n > 0 && (k === "critical" || k === "security") ? "warning" : "outline"}
              >
                {microsoftWords(k)} {n}
              </Badge>
            ))}
          </div>
        );
      },
    },
    {
      id: "reboot",
      header: "Reboot pending",
      cell: ({ row: { original: r } }) => (
        <MsValue
          value={
            typeof r.data.rebootPending === "boolean" ? (r.data.rebootPending ? "Yes" : "No") : null
          }
        />
      ),
    },
    {
      id: "time",
      header: "Assessed",
      accessorFn: (r) => r.providerTime ?? "",
      cell: ({ row: { original: r } }) => when(r.providerTime),
    },
  ];
  return (
    <section aria-label="Update assessments">
      <CapabilityReadState
        capability="patch_assessment"
        provider="Update Manager assessments"
        clientId={clientId}
        connections={connections}
        aboutHref="https://learn.microsoft.com/azure/update-manager/query-logs"
        about={
          <>
            <p>
              The latest patch assessment Azure Update Manager recorded for each machine.
              CloudLedger reads it only; it never starts an assessment or installs updates. A
              machine without an assessment returned is not thereby up to date.
            </p>
            <WordsNote values={records.rows.flatMap(ownWords)} />
          </>
        }
      />
      <ScopeNotice filter={records.scopeFilter} />
      <FilterBar>
        <RecordViewSelect id="patch-view" value={view} onChange={setView} />
        <div className="ml-auto">
          <ExportCsvButton<ProviderRecord>
            name="patch-assessments"
            disabled={!records.rows.length}
            load={() => records.rows}
            columns={[
              { header: "Machine", value: (r) => r.resourceKey ?? "" },
              { header: "OS", value: (r) => str(r.data.osType) ?? "" },
              { header: "Status", value: (r) => r.state ?? "" },
              {
                header: "Available by classification",
                value: (r) =>
                  Object.entries(counts(r))
                    .map(([k, n]) => `${k}=${n}`)
                    .join("; "),
              },
              { header: "Reboot pending", value: (r) => String(r.data.rebootPending ?? "") },
              { header: "Assessed", value: (r) => r.providerTime ?? "" },
              ...recordCsvBase((id) => subName.get(id) ?? id),
            ]}
          />
        </div>
      </FilterBar>
      {records.error ? (
        <ErrorState error={records.error} onRetry={() => void records.refetch()} />
      ) : !records.isLoading && records.rows.length === 0 && view === "current" ? (
        <RecordsEmpty
          capability="patch_assessment"
          connections={connections}
          source="Update Manager"
          none="No patch assessments returned"
        />
      ) : (
        <DataTable
          data={records.rows}
          filterKey={listKey}
          columns={columns}
          isLoading={records.isLoading}
          getRowId={(r) => r.id}
          empty="No assessments in this view."
          caption="Patch assessments"
        />
      )}
    </section>
  );
}

/**
 * C5: planned maintenance and impact, kept apart: Service Health events (type, Microsoft status,
 * window), the resources Microsoft lists as impacted by an event, and scheduled maintenance
 * updates (`Microsoft.Maintenance/updates`) with their status. A resource Microsoft does not list
 * as impacted is not thereby unaffected.
 */
export function MaintenanceView({ clientId }: { clientId: string | null }) {
  const { subscriptionId } = useScope();
  const records = useProviderRecords(
    "maintenance",
    ["maintenance_update", "impacted_resource"],
    "current",
  );
  const connections = useConnectionsLookup(clientId);
  const subName = useSubName(clientId);
  const updates = records.rows.filter((r) => r.source === "maintenance_update");
  const impacted = records.rows.filter((r) => r.source === "impacted_resource");
  const resources = useResourcesByKey(records.rows.map((r) => r.resourceKey));
  const events = useRepoQuery(["health-events", "service", clientId], (r) =>
    r.listHealthEvents({ clientId }),
  );
  const serviceEvents = (events.data ?? []).filter(
    (e: HealthEvent) =>
      e.source === "service_health" && (!subscriptionId || e.subscriptionId === subscriptionId),
  );
  const clientName = useClientName();
  const impactReads = useSourceReads(connections.connections, "impacted_resources");
  // Microsoft listed none only where the list was read completely.
  const noneListed = records.error
    ? "Impacted resources could not be loaded"
    : records.isLoading || connections.state === "loading"
      ? "Impacted resources: loading…"
      : connections.state === "ready" &&
          impactReads.length > 0 &&
          impactReads.every((r) => r.hasCompleteRead)
        ? impactReads.every((r) => r.state === "complete")
          ? "No impacted resources listed"
          : "No impacted resources in the last complete read, which is not current"
        : "Impacted resources: not read completely, so some can be missing";
  const listKey = useListKey();
  const eventPages = usePagedItems(serviceEvents, listKey, DETAILED_PAGE_SIZE);
  const impactedBy = useMemo(() => {
    const m = new Map<string, ProviderRecord[]>();
    for (const r of impacted) {
      // Two clients can read the same subscription, so an event is found by client as well.
      const ev = clientResourceKey(r.clientId, str(r.data.eventId) ?? "");
      m.set(ev, [...(m.get(ev) ?? []), r]);
    }
    return m;
  }, [impacted]);

  const clientColumn = useClientColumn<ProviderRecord>(clientId);
  const updateColumns: ColumnDef<ProviderRecord>[] = [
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
      id: "scope",
      header: "Maintenance scope",
      accessorFn: (r) => str(r.data.maintenanceScope) ?? "",
      cell: ({ row: { original: r } }) => <MsWords value={r.data.maintenanceScope} />,
    },
    {
      id: "status",
      header: "Status",
      accessorFn: (r) => r.state ?? "",
      cell: ({ row: { original: r } }) => <MsBadge value={r.state} variant="outline" />,
    },
    {
      id: "impact",
      header: "Impact",
      cell: ({ row: { original: r } }) => (
        <span className="text-xs">
          <MsWords value={r.data.impactType} />
          {typeof r.data.impactDurationInSec === "number"
            ? ` · ${r.data.impactDurationInSec} s`
            : ""}
        </span>
      ),
    },
    {
      id: "notBefore",
      header: "Not before",
      accessorFn: (r) => r.providerTime ?? "",
      cell: ({ row: { original: r } }) => when(r.providerTime),
    },
  ];

  return (
    <section aria-label="Maintenance and impact">
      <CapabilityReadState
        capability="service_health"
        provider="Service Health"
        also={[
          { capability: "impacted_resources", provider: "Service Health impacted resources" },
          { capability: "maintenance", provider: "Maintenance updates" },
        ]}
        clientId={clientId}
        connections={connections}
        aboutHref="https://learn.microsoft.com/azure/service-health/resource-graph-impacted-samples"
        about={
          <>
            <p>
              Service Health events with Microsoft&apos;s event type, status and window; the
              resources Microsoft lists as impacted by each event; and scheduled maintenance updates
              per resource. CloudLedger does not infer impact: a resource not listed is not thereby
              unaffected.
            </p>
            <WordsNote
              values={[
                ...updates.flatMap(ownWords),
                ...serviceEvents.flatMap((e) => [e.eventType, e.providerStatus]),
              ]}
            />
          </>
        }
      />
      <ScopeNotice filter={records.scopeFilter} />
      <h3 className="mb-2 text-sm font-semibold">Service Health events</h3>
      {events.error ? (
        <ErrorState error={events.error} onRetry={() => void events.refetch()} />
      ) : events.isLoading ? (
        <LoadingBlock rows={3} />
      ) : serviceEvents.length === 0 ? (
        <RecordsEmpty
          capability="service_health"
          connections={connections}
          source="Service Health"
          none="No Service Health events returned"
        />
      ) : (
        <PagedResults
          pagination={eventPages.pagination}
          label="Service Health events"
          className="mb-6 rounded-md border"
          footerClassName="border-t"
        >
          <ul className="divide-y">
            {eventPages.visible.map((e) => {
              const windowEnd = impactWindowEnd(e, (iso) => formatDate(iso, { time: true }));
              const list = impactedBy.get(clientResourceKey(e.clientId, e.externalId ?? "")) ?? [];
              return (
                <li key={e.id} className="space-y-0.5 px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium wrap-anywhere">{e.title}</span>
                    {e.eventType && <MsBadge value={e.eventType} variant="outline" />}
                    <MsBadge value={e.providerStatus} none="Status not reported" variant="muted" />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {!clientId && `${clientName(e.clientId)} · `}
                    {e.impactedService ?? "Service not reported"}
                    {e.impactedRegion ? ` · ${e.impactedRegion}` : ""} ·{" "}
                    {e.eventType === "PlannedMaintenance" ? "window starts" : "started"}{" "}
                    {formatDate(e.startedAt, { time: true })}
                    {windowEnd ? ` · ${windowEnd}` : ""}
                    {e.providerUpdatedAt
                      ? ` · updated ${formatDate(e.providerUpdatedAt, { time: true })}`
                      : ""}
                  </p>
                  {/* Lines as high as a finger-sized target needs: the names are links. */}
                  <p className="text-xs leading-6">
                    {list.length ? "Impacted resources: " : noneListed}
                    {list.map((r, i) => (
                      <span key={r.id}>
                        {i > 0 && ", "}
                        <ResourceRef
                          clientId={r.clientId}
                          resourceKey={r.resourceKey}
                          resources={resources}
                          fallback={r.title}
                        />
                      </span>
                    ))}
                  </p>
                </li>
              );
            })}
          </ul>
        </PagedResults>
      )}
      <h3 className="mb-2 text-sm font-semibold">Scheduled maintenance updates</h3>
      {records.error ? (
        <ErrorState error={records.error} onRetry={() => void records.refetch()} />
      ) : !records.isLoading && updates.length === 0 ? (
        <RecordsEmpty
          capability="maintenance"
          connections={connections}
          source="Maintenance updates"
          none="No scheduled maintenance updates returned"
        />
      ) : (
        <>
          <div className="mb-2 flex justify-end">
            <ExportCsvButton<ProviderRecord>
              name="maintenance-updates"
              disabled={!updates.length}
              load={() => updates}
              columns={[
                { header: "Resource", value: (r) => r.resourceKey ?? "" },
                { header: "Scope", value: (r) => str(r.data.maintenanceScope) ?? "" },
                { header: "Status", value: (r) => r.state ?? "" },
                { header: "Impact type", value: (r) => str(r.data.impactType) ?? "" },
                { header: "Not before", value: (r) => r.providerTime ?? "" },
                ...recordCsvBase((id) => subName.get(id) ?? id),
              ]}
            />
          </div>
          <DataTable
            data={updates}
            filterKey={listKey}
            columns={updateColumns}
            isLoading={records.isLoading}
            getRowId={(r) => r.id}
            empty="No updates."
            caption="Scheduled maintenance updates"
          />
        </>
      )}
    </section>
  );
}
