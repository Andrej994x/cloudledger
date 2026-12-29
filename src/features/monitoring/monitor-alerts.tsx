"use client";

import { useListKey } from "@/lib/use-page";
import { cn } from "@/lib/utils";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar, MultiFilter } from "@/components/shared/filters";
import { HistoryTimeline } from "@/components/shared/history";
import { StatTile, TILE_GRID } from "@/components/shared/stat-tile";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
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
  useMemberName,
  useMembers,
  useRepoMutation,
  useRepoQuery,
  useSubscriptions,
} from "@/lib/data/hooks";
import { useQueryParam } from "@/lib/data/use-query-param";
import { useCan } from "@/lib/data/workspace-context";
import { formatDate } from "@/lib/domain/format";
import { alertMicrosoftState, TEAM_STATUS_LABELS } from "@/lib/domain/record-state";
import { MicrosoftStateBadge, TeamStateBadge } from "@/features/shared/state-pair";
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

const TEAM_OPEN = ["open", "acknowledged", "in_progress"];

/** Your team's status of the alert, kept in CloudLedger. */
export function AlertTeamState({ a }: { a: MonitorAlert }) {
  return (
    <TeamStateBadge label={TEAM_STATUS_LABELS[a.status]} open={TEAM_OPEN.includes(a.status)} />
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
  const resources = useResourcesByKey(alerts.rows.map((a) => a.targetResourceKey));
  const memberName = useMemberName();
  const [selectedId, setSelectedId] = useQueryParam("alert");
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
  const selected = alerts.rows.find((a) => a.id === selectedId) ?? null;
  const teamOpen = alerts.rows.filter((a) => TEAM_OPEN.includes(a.status));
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
        />
      )}
      <AlertSheet
        alert={selected}
        subscriptionName={selected ? (subName.get(selected.subscriptionId) ?? "Subscription") : ""}
        onClose={() => setSelectedId(null)}
      />
    </section>
  );
}

export function AlertSheet({
  alert: a,
  subscriptionName,
  onClose,
}: {
  alert: MonitorAlert | null;
  subscriptionName: string;
  onClose: () => void;
}) {
  const can = useCan();
  const memberName = useMemberName();
  const { data: members = [] } = useMembers();
  const [status, setStatus] = useState<AlertWorkflowStatus | "">("");
  const [note, setNote] = useState("");
  const history = useRepoQuery(["alert-history", a?.id], (r) => r.getMonitorAlertHistory(a!.id), {
    enabled: !!a,
  });
  const update = useRepoMutation(
    (
      r,
      input: { status?: AlertWorkflowStatus; note?: string | null; assignedTo?: string | null },
    ) => r.updateMonitorAlert(a!.id, input),
    {
      success: "Alert workflow updated",
      invalidate: ["monitor-alerts", "alert-history", "actions"],
      onSuccess: () => {
        setNote("");
        setStatus("");
      },
    },
  );
  const editable = can("monitoring.manage");
  return (
    <Sheet open={!!a} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="sm:max-w-xl">
        {a && (
          <>
            <SheetHeader>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={SEV_VARIANT[a.severity ?? ""] ?? "outline"}>
                  {a.severity ?? "Severity not reported"}
                </Badge>
                <MicrosoftStateBadge value={alertMicrosoftState(a)} />
                <AlertTeamState a={a} />
              </div>
              <SheetTitle className="mt-2">{a.name ?? "Unnamed alert"}</SheetTitle>
              <SheetDescription>
                {subscriptionName}
                {a.targetResourceName ? ` · ${a.targetResourceName}` : ""}
              </SheetDescription>
            </SheetHeader>
            <SheetBody className="space-y-6">
              {a.notReturnedSince && (
                <p className="rounded-md border px-3 py-2 text-sm">
                  Not returned by Azure Monitor since{" "}
                  {formatDate(a.notReturnedSince, { time: true })}. Kept as last observed; this does
                  not mean the alert was resolved.
                </p>
              )}
              {!a.notReturnedSince &&
                a.monitorCondition === "Resolved" &&
                TEAM_OPEN.includes(a.status) && (
                  <p className="rounded-md border px-3 py-2 text-sm" data-testid="alert-two-states">
                    Azure reports this condition as resolved. The alert stays open here until your
                    team closes it, and closing it changes nothing in Azure.
                  </p>
                )}
              <section>
                <h3 className="text-sm font-semibold">Azure Monitor</h3>
                <p className="mt-1 text-sm whitespace-pre-wrap">
                  {a.description ?? (
                    <span className="text-muted-foreground">
                      Description not provided by Microsoft.
                    </span>
                  )}
                </p>
              </section>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">Monitor condition (Microsoft)</dt>
                  <dd>
                    <MsValue value={a.monitorCondition} />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Alert state (Microsoft)</dt>
                  <dd>
                    <MsValue value={a.alertState} />
                  </dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-xs text-muted-foreground">Last read from Azure</dt>
                  <dd>{formatDate(a.observedAt, { time: true })}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Signal type</dt>
                  <dd>
                    <MsValue value={a.signalType} />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Monitor service</dt>
                  <dd>
                    <MsValue value={a.monitorService} />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Started</dt>
                  <dd>{a.startedAt ? formatDate(a.startedAt, { time: true }) : "Not reported"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Condition resolved (Microsoft)</dt>
                  <dd>
                    {a.conditionResolvedAt
                      ? formatDate(a.conditionResolvedAt, { time: true })
                      : "Not reported"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Last modified (Microsoft)</dt>
                  <dd>
                    {a.lastModifiedAt
                      ? formatDate(a.lastModifiedAt, { time: true })
                      : "Not reported"}
                    {a.lastModifiedBy ? ` by ${a.lastModifiedBy}` : ""}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Assigned to</dt>
                  <dd>{memberName(a.assignedTo) ?? "Unassigned"}</dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-xs text-muted-foreground">Alert rule</dt>
                  <dd>
                    <MsValue value={a.alertRule} mono />
                  </dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-xs text-muted-foreground">Microsoft id</dt>
                  <dd className="font-mono text-xs break-all">{a.externalId}</dd>
                </div>
              </dl>
              {editable && (
                <section className="space-y-3 rounded-lg border p-4">
                  <h3 className="text-sm font-semibold">Your workflow</h3>
                  <p className="text-xs text-muted-foreground">
                    Kept in CloudLedger only. Synchronization never changes it, and it is not sent
                    to Azure Monitor.
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <Label htmlFor="alert-status">Status</Label>
                      <Select
                        value={status || a.status}
                        onValueChange={(v) => setStatus(v as AlertWorkflowStatus)}
                      >
                        <SelectTrigger id="alert-status" className="mt-1 w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {ALERT_STATUSES.map((s) => (
                            <SelectItem key={s} value={s}>
                              {ALERT_STATUS_LABELS[s]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor="alert-assignee">Assignee</Label>
                      <Select
                        value={a.assignedTo ?? "__none__"}
                        onValueChange={(v) =>
                          update.mutate({ assignedTo: v === "__none__" ? null : v })
                        }
                      >
                        <SelectTrigger id="alert-assignee" className="mt-1 w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none__">Unassigned</SelectItem>
                          {members.map((m) => (
                            <SelectItem key={m.userId} value={m.userId}>
                              {m.fullName ?? m.email}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div>
                    <Label htmlFor="alert-note">Note</Label>
                    <Textarea
                      id="alert-note"
                      className="mt-1"
                      rows={3}
                      maxLength={2000}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="Optional note"
                    />
                  </div>
                  <Button
                    size="sm"
                    disabled={
                      update.isPending || ((!status || status === a.status) && !note.trim())
                    }
                    onClick={() =>
                      update.mutate({
                        status: status && status !== a.status ? status : undefined,
                        note: note.trim() || null,
                      })
                    }
                  >
                    {update.isPending ? "Saving…" : "Save"}
                  </Button>
                </section>
              )}
              <section>
                <h3 className="mb-2 text-sm font-semibold">History</h3>
                {history.isLoading ? (
                  <LoadingBlock rows={2} />
                ) : (
                  <HistoryTimeline
                    entries={history.data ?? []}
                    statusLabel={(s) => ALERT_STATUS_LABELS[s as AlertWorkflowStatus] ?? s}
                  />
                )}
              </section>
            </SheetBody>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
