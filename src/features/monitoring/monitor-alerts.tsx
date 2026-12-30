"use client";

import { DETAILED_PAGE_SIZE, useListKey } from "@/lib/use-page";
import { cn } from "@/lib/utils";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar, MultiFilter } from "@/components/shared/filters";
import { StatTile, TILE_GRID } from "@/components/shared/stat-tile";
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
  scopedQueryState,
  useResourcesByKey,
  useClientColumn,
  useScopedRecordKeys,
  armName,
} from "@/features/shared/provider-records";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useSourceTile } from "@/features/shared/source-tile";
import {
  useClientName,
  useMemberName,
  useRepoMutation,
  useRepoQuery,
  useSubscriptions,
} from "@/lib/data/hooks";
import { useQueryParam } from "@/lib/data/use-query-param";
import { useCan } from "@/lib/data/workspace-context";
import { formatDate } from "@/lib/domain/format";
import {
  alertMicrosoftState,
  TEAM_OPEN_STATUSES,
  TEAM_STATUS_LABELS,
} from "@/lib/domain/record-state";
import {
  Fact,
  Facts,
  RecordHistory,
  RecordNotice,
  RecordPanel,
  RecordSection,
  TechnicalDetails,
  type WorkflowInput,
} from "@/features/shared/record-panel";
import { MicrosoftStateBadge, TeamStateBadge } from "@/features/shared/state-pair";
import { ALERT_MEANING, NO_ROLE } from "@/features/shared/workflow-meaning";
import type { AlertWorkflowStatus, MonitorAlert, ProviderRecordView } from "@/lib/domain/types";

export const ALERT_STATUSES: AlertWorkflowStatus[] = [
  "open",
  "acknowledged",
  "in_progress",
  "resolved",
  "dismissed",
];
export const ALERT_STATUS_LABELS: Record<AlertWorkflowStatus, string> = {
  open: "Open",
  acknowledged: "Acknowledged",
  in_progress: "In progress",
  resolved: "Resolved (your team)",
  dismissed: "Dismissed",
};
const SEV_VARIANT: Record<string, "danger" | "warning" | "info" | "muted"> = {
  Sev0: "danger",
  Sev1: "danger",
  Sev2: "warning",
  Sev3: "info",
  Sev4: "muted",
};

/** Azure's condition in plain words, with Microsoft's two fields as returned under it (O-2). */
export function AlertMicrosoftState({ a }: { a: MonitorAlert }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 text-xs">
      <MicrosoftStateBadge value={alertMicrosoftState(a)} />
      <span className="text-muted-foreground">
        Condition {a.monitorCondition ?? "not reported"}, alert state{" "}
        {a.alertState ?? "not reported"}
      </span>
    </span>
  );
}

/** Your team's status of the alert, kept in CloudLedger. */
export function AlertTeamState({ a }: { a: MonitorAlert }) {
  return (
    <TeamStateBadge
      label={TEAM_STATUS_LABELS[a.status]}
      open={TEAM_OPEN_STATUSES.includes(a.status)}
    />
  );
}

export function useScopedAlerts(view: ProviderRecordView) {
  const s = useScopedRecordKeys();
  const query = useRepoQuery(["monitor-alerts", s.scope.clientId, view], (r) =>
    r.listMonitorAlerts({ clientId: s.scope.clientId, view }),
  );
  const rows = useMemo(
    () =>
      (query.data ?? []).filter(
        (a) =>
          (!s.scope.subscriptionId || a.subscriptionId === s.scope.subscriptionId) &&
          s.keep({ resourceKey: a.targetResourceKey }),
      ),
    [query.data, s],
  );
  return { rows, ...scopedQueryState(query, s), refetch: query.refetch, scopeFilter: s };
}

/**
 * C5: Azure Monitor fired alerts (Alerts Management, via Resource Graph `alertsmanagementresources`).
 * Microsoft's severity, monitor condition and alert state are shown as returned; your team's
 * status and assignee are CloudLedger workflow and are never changed by synchronization or sent
 * to Azure. An alert no longer returned is kept as "not returned", never as resolved.
 */
export function MonitorAlerts({ clientId }: { clientId: string | null }) {
  const [view, setView] = useState<ProviderRecordView>("current");
  const alerts = useScopedAlerts(view);
  const connections = useConnectionsLookup(clientId);
  const tile = useSourceTile({
    capability: "monitor_alerts",
    source: "Azure Monitor alerts",
    connections,
    ...alerts,
  });
  const { data: subscriptions = [] } = useSubscriptions(clientId);
  const subName = useMemo(
    () => new Map(subscriptions.map((s) => [s.id, s.displayName])),
    [subscriptions],
  );
  const [selectedId, setSelectedId] = useQueryParam("alert");
  // The record a link opens, whatever list it belongs to; a refreshed list does not close it.
  const linked = useRepoQuery(
    ["monitor-alerts", clientId, "all"],
    (r) => r.listMonitorAlerts({ clientId, view: "all" }),
    { enabled: !!selectedId },
  );
  const found = [...alerts.rows, ...(linked.data ?? [])].find((a) => a.id === selectedId) ?? null;
  // An open alert, with what was typed, also survives a refresh that has it in neither list.
  const [held, setHeld] = useState(found);
  if (found && found !== held) setHeld(found);
  const selected =
    found ??
    (held && held.id === selectedId && (!clientId || held.clientId === clientId) ? held : null);
  const resources = useResourcesByKey(
    [...alerts.rows, ...(selected ? [selected] : [])].map((a) => a.targetResourceKey),
  );
  const memberName = useMemberName();
  const [severities, setSeverities] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [conditions, setConditions] = useState<string[]>([]);
  const listKey = useListKey(view, severities, statuses, conditions);
  const rows = alerts.rows.filter(
    (a) =>
      (!severities.length || severities.includes(a.severity ?? "")) &&
      (!statuses.length || statuses.includes(a.status)) &&
      (!conditions.length || conditions.includes(a.monitorCondition ?? "")),
  );
  const teamOpen = alerts.rows.filter((a) => TEAM_OPEN_STATUSES.includes(a.status));
  const resolvedOpen = teamOpen.filter((a) => alertMicrosoftState(a).state === "resolved").length;
  const distinct = (values: (string | null)[]) =>
    [...new Set(values.filter((v): v is string => !!v))]
      .sort()
      .map((v) => ({ value: v, label: v }));

  const clientColumn = useClientColumn<MonitorAlert>(clientId);
  const columns: ColumnDef<MonitorAlert>[] = [
    {
      id: "sev",
      header: "Severity (Microsoft)",
      accessorFn: (a) => a.severity ?? "",
      cell: ({ row: { original: a } }) => (
        <Badge variant={SEV_VARIANT[a.severity ?? ""] ?? "outline"}>
          {a.severity ?? "Not reported"}
        </Badge>
      ),
      meta: { className: "w-28 align-top" },
    },
    {
      id: "alert",
      header: "Alert",
      accessorFn: (a) => a.name ?? "",
      cell: ({ row: { original: a } }) => (
        <div className="min-w-0 space-y-0.5">
          <button
            type="button"
            className="block text-left font-medium wrap-anywhere hover:underline"
            onClick={() => setSelectedId(a.id)}
          >
            {a.name ?? "Unnamed alert"}
          </button>
          <AlertMicrosoftState a={a} />
          <NotReturnedBadge since={a.notReturnedSince} />
        </div>
      ),
      meta: { className: "min-w-64 align-top" },
    },
    ...clientColumn,
    {
      id: "target",
      header: "Target",
      accessorFn: (a) => a.targetResourceName ?? armName(a.targetResourceKey),
      cell: ({ row: { original: a } }) => (
        <ResourceRef
          clientId={a.clientId}
          resourceKey={a.targetResourceKey}
          resources={resources}
          fallback={a.targetResourceName}
        />
      ),
      meta: { className: "align-top" },
    },
    {
      id: "started",
      header: "Started",
      accessorFn: (a) => a.startedAt ?? "",
      cell: ({ row: { original: a } }) => (
        <span className="whitespace-nowrap tabular-nums">
          {a.startedAt ? formatDate(a.startedAt, { time: true }) : "Not reported"}
        </span>
      ),
      meta: { className: "w-40 align-top" },
    },
    {
      id: "workflow",
      header: "Your workflow",
      accessorFn: (a) => a.status,
      cell: ({ row: { original: a } }) => (
        <div className="text-xs">
          <AlertTeamState a={a} />
          <p className="mt-0.5 text-muted-foreground">{memberName(a.assignedTo) ?? "Unassigned"}</p>
        </div>
      ),
      meta: { className: "w-40 align-top" },
    },
  ];

  return (
    <section aria-label="Azure Monitor alerts">
      <CapabilityReadState
        capability="monitor_alerts"
        provider="Azure Monitor alerts"
        clientId={clientId}
        connections={connections}
        aboutHref="https://learn.microsoft.com/azure/azure-monitor/alerts/alerts-overview"
        about={
          <p>
            Fired alerts from Azure Monitor (last 30 days, as Alerts Management returns them). The
            monitor condition and the Azure alert state are Microsoft&apos;s; your team&apos;s
            status and assignee are kept in CloudLedger and are never written to Azure.
          </p>
        }
      />
      <ScopeNotice
        filter={alerts.scopeFilter}
        note="Alerts without a target resource are not shown in a project or environment scope."
      />
      <div className={cn(TILE_GRID[3], "mb-3")}>
        <StatTile
          label="Active in Azure"
          {...tile(
            alerts.rows.filter((a) => a.monitorCondition === "Fired").length,
            "Monitor condition Fired",
            { brief: true },
          )}
          tone="warning"
        />
        <StatTile
          label="Microsoft severity Sev0 or Sev1"
          {...tile(
            alerts.rows.filter((a) => a.severity === "Sev0" || a.severity === "Sev1").length,
            undefined,
            { brief: true },
          )}
          tone="danger"
        />
        <StatTile
          label="Open in your workflow"
          {...tile(
            teamOpen.length,
            resolvedOpen ? `${resolvedOpen} of them already resolved in Azure` : undefined,
            { brief: true },
          )}
        />
      </div>
      <FilterBar>
        <RecordViewSelect id="alert-view" value={view} onChange={setView} />
        <MultiFilter
          label="Severity"
          options={distinct(alerts.rows.map((a) => a.severity))}
          selected={severities}
          onChange={setSeverities}
        />
        <MultiFilter
          label="Condition"
          options={distinct(alerts.rows.map((a) => a.monitorCondition))}
          selected={conditions}
          onChange={setConditions}
        />
        <MultiFilter
          label="Workflow"
          options={ALERT_STATUSES.map((s) => ({ value: s, label: ALERT_STATUS_LABELS[s] }))}
          selected={statuses}
          onChange={setStatuses}
        />
        <div className="ml-auto">
          <ExportCsvButton<MonitorAlert>
            name="azure-monitor-alerts"
            disabled={!rows.length}
            load={() => rows}
            columns={[
              { header: "Alert", value: (a) => a.name ?? "" },
              { header: "Severity (Microsoft)", value: (a) => a.severity ?? "" },
              { header: "Monitor condition (Microsoft)", value: (a) => a.monitorCondition ?? "" },
              { header: "Alert state (Microsoft)", value: (a) => a.alertState ?? "" },
              { header: "Signal type", value: (a) => a.signalType ?? "" },
              { header: "Monitor service", value: (a) => a.monitorService ?? "" },
              { header: "Target resource", value: (a) => a.targetResourceKey ?? "" },
              { header: "Started", value: (a) => a.startedAt ?? "" },
              { header: "Condition resolved", value: (a) => a.conditionResolvedAt ?? "" },
              { header: "Subscription", value: (a) => subName.get(a.subscriptionId) ?? "" },
              { header: "Workflow status", value: (a) => ALERT_STATUS_LABELS[a.status] },
              { header: "Assignee", value: (a) => memberName(a.assignedTo) ?? "" },
              { header: "Not returned since", value: (a) => a.notReturnedSince ?? "" },
            ]}
          />
        </div>
      </FilterBar>
      {alerts.error ? (
        <ErrorState error={alerts.error} onRetry={() => void alerts.refetch()} />
      ) : !alerts.isLoading && alerts.rows.length === 0 && view === "current" ? (
        <RecordsEmpty
          capability="monitor_alerts"
          connections={connections}
          source="Azure Monitor alerts"
          none="No fired alerts returned"
        />
      ) : (
        <DataTable
          data={rows}
          filterKey={listKey}
          columns={columns}
          isLoading={alerts.isLoading}
          getRowId={(a) => a.id}
          empty="No alerts match these filters."
          caption="Azure Monitor alerts"
          pageSize={DETAILED_PAGE_SIZE}
        />
      )}
      {selected && (
        <AlertSheet
          alert={selected}
          subscriptionName={subName.get(selected.subscriptionId) ?? "Subscription"}
          onClose={() => setSelectedId(null)}
        />
      )}
    </section>
  );
}

export function AlertSheet({
  alert: a,
  subscriptionName,
  onClose,
}: {
  alert: MonitorAlert;
  subscriptionName: string;
  onClose: () => void;
}) {
  const can = useCan();
  const clientName = useClientName();
  const resources = useResourcesByKey(useMemo(() => [a.targetResourceKey], [a.targetResourceKey]));
  const history = useRepoQuery(["alert-history", a.id], (r) => r.getMonitorAlertHistory(a.id));
  const update = useRepoMutation(
    (r, input: WorkflowInput<AlertWorkflowStatus>) => r.updateMonitorAlert(a.id, input),
    {
      success: "Alert workflow updated",
      invalidate: ["monitor-alerts", "alert-history", "actions"],
    },
  );
  const time = (iso: string | null) => (iso ? formatDate(iso, { time: true }) : "Not reported");
  return (
    <RecordPanel
      recordId={a.id}
      onClose={onClose}
      title={a.name ?? "Unnamed alert"}
      badges={
        <>
          <Badge variant={SEV_VARIANT[a.severity ?? ""] ?? "outline"}>
            {a.severity ?? "Severity not reported"}
          </Badge>
          <MicrosoftStateBadge value={alertMicrosoftState(a)} />
          <AlertTeamState a={a} />
        </>
      }
      subtitle={
        <span className="flex flex-wrap items-center gap-x-1.5">
          {a.targetResourceKey ? (
            <ResourceRef
              clientId={a.clientId}
              resourceKey={a.targetResourceKey}
              resources={resources}
              fallback={a.targetResourceName}
            />
          ) : (
            (a.targetResourceName ?? "Target not reported")
          )}
          <span>· {clientName(a.clientId)}</span>
        </span>
      }
      workflow={{
        id: "alert",
        status: a.status,
        assignedTo: a.assignedTo,
        statuses: ALERT_STATUSES,
        labels: ALERT_STATUS_LABELS,
        meaning: ALERT_MEANING,
        service: "Azure Monitor",
        locked: can("monitoring.manage") ? null : NO_ROLE,
        update,
      }}
      more={
        <>
          <TechnicalDetails
            ids={[
              ["Alert ID (Microsoft)", a.externalId],
              ["Alert rule", a.alertRule],
              ["Target resource ID", a.targetResourceKey],
            ]}
          >
            <Fact label="Monitor condition (Microsoft)">
              <MsValue value={a.monitorCondition} />
            </Fact>
            <Fact label="Alert state (Microsoft)">
              <MsValue value={a.alertState} />
            </Fact>
            <Fact label="Last modified (Microsoft)">
              {time(a.lastModifiedAt)}
              {a.lastModifiedBy ? ` by ${a.lastModifiedBy}` : ""}
            </Fact>
          </TechnicalDetails>
          <RecordHistory
            query={history}
            statusLabel={(s) => ALERT_STATUS_LABELS[s as AlertWorkflowStatus] ?? s}
          />
        </>
      }
    >
      {a.notReturnedSince && (
        <RecordNotice tone="warning">
          Not returned by Azure Monitor since {formatDate(a.notReturnedSince, { time: true })}. Kept
          as last observed; this does not mean the alert was resolved.
        </RecordNotice>
      )}
      {!a.notReturnedSince &&
        a.monitorCondition === "Resolved" &&
        TEAM_OPEN_STATUSES.includes(a.status) && (
          <RecordNotice testId="alert-two-states">
            Azure reports this condition as resolved. The alert stays open here until your team
            closes it, and closing it changes nothing in Azure.
          </RecordNotice>
        )}
      <RecordSection title="What Azure Monitor reports">
        <p className="whitespace-pre-wrap">
          {a.description ?? (
            <span className="text-muted-foreground">Microsoft gave no description.</span>
          )}
        </p>
      </RecordSection>
      <Facts>
        <Fact label="Started">{time(a.startedAt)}</Fact>
        <Fact label="Condition resolved">{time(a.conditionResolvedAt)}</Fact>
        <Fact label="Last read from Azure">{time(a.observedAt)}</Fact>
        <Fact label="Monitor service">
          <MsValue value={a.monitorService} />
        </Fact>
        <Fact label="Signal type">
          <MsValue value={a.signalType} />
        </Fact>
        <Fact label="Subscription">{subscriptionName}</Fact>
      </Facts>
    </RecordPanel>
  );
}
