"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { ExternalLink, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import {
  FINDING_STATUS_LABELS,
  FindingStatusBadge,
  SEVERITY_META,
  SeverityBadge,
} from "@/components/shared/badges";
import { DataTable } from "@/components/shared/data-table";
import {
  ClearFilters,
  ExportCsvButton,
  FilterBar,
  MultiFilter,
  SearchInput,
} from "@/components/shared/filters";
import { HistoryTimeline } from "@/components/shared/history";
import { PageHeader } from "@/components/shared/page-header";
import { DataUnavailable, ErrorState, LoadingBlock } from "@/components/shared/states";
import { StatTile } from "@/components/shared/stat-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { Textarea } from "@/components/ui/input";
import {
  useClientMap,
  useMemberName,
  useMembers,
  useRepoMutation,
  useRepoQuery,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useQueryParam } from "@/lib/data/use-query-param";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { formatDate, formatNumber, formatPercent, relativeTime } from "@/lib/domain/format";
import { notReturnedSince } from "@/lib/domain/not-returned";
import {
  FINDING_STATUSES,
  SEVERITIES,
  type Finding,
  type FindingSource,
  type FindingStatus,
  type Severity,
} from "@/lib/domain/types";
import { ACTIVE_FINDING_STATUSES, usePosture } from "@/features/shared/insights";
import {
  POSTURE_REFINED,
  POSTURE_SHORT,
  postureProvenance,
} from "@/features/shared/posture-provenance";
import { useScopeFilter } from "@/features/shared/scope-filter";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { RuleBasis } from "@/features/security/rule-basis";

const SOURCE_LABELS: Record<FindingSource, string> = {
  cloudledger: "CloudLedger rule",
  defender: "Microsoft Defender",
  advisor: "Azure Advisor",
};

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  informational: 4,
};

export function SecurityPage() {
  const { clientId } = useScope();
  const href = useHref();
  const clients = useClientMap();
  const [selectedId, setSelectedId] = useQueryParam("finding");
  const [search, setSearch] = useState("");
  const [severities, setSeverities] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>([...ACTIVE_FINDING_STATUSES]);
  const [sources, setSources] = useState<string[]>([]);

  const findings = useRepoQuery(["findings", "all", clientId], (r) => r.listFindings({ clientId }));
  const posture = usePosture(clientId);
  const scope = useScopeFilter();
  const resourceIds = useMemo(
    () => [
      ...new Set((findings.data ?? []).map((f) => f.resourceId).filter((x): x is string => !!x)),
    ],
    [findings.data],
  );
  const resources = useRepoQuery(["resources", "names", resourceIds], async (r) =>
    resourceIds.length
      ? (await r.listResources({ ids: resourceIds, pageSize: 500, includeDeleted: true })).rows
      : [],
  );
  const resourceName = useMemo(
    () => new Map((resources.data ?? []).map((r) => [r.id, r.name])),
    [resources.data],
  );

  const all = scope.ready ? scope.filter(findings.data ?? []) : [];
  const rows = all
    .filter(
      (f) =>
        (!severities.length || severities.includes(f.severity)) &&
        (!statuses.length || statuses.includes(f.status)) &&
        (!sources.length || sources.includes(f.source)) &&
        (!search ||
          `${f.title} ${resourceName.get(f.resourceId ?? "") ?? ""} ${f.ruleId}`
            .toLowerCase()
            .includes(search.toLowerCase())),
    )
    .sort(
      (a, b) =>
        SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
        b.firstDetectedAt.localeCompare(a.firstDetectedAt),
    );
  const active = all.filter((f) =>
    (ACTIVE_FINDING_STATUSES as readonly string[]).includes(f.status),
  );
  const selected = (findings.data ?? []).find((f) => f.id === selectedId) ?? null;

  const columns = useMemo<ColumnDef<Finding>[]>(
    () => [
      {
        id: "severity",
        header: "Severity",
        accessorFn: (f) => SEVERITY_RANK[f.severity],
        cell: ({ row }) => <SeverityBadge severity={row.original.severity} />,
      },
      {
        id: "title",
        header: "Finding",
        accessorKey: "title",
        cell: ({ row }) => (
          <div className="max-w-xl min-w-0">
            <button
              type="button"
              onClick={() => setSelectedId(row.original.id)}
              className="text-left font-medium hover:underline focus-visible:underline focus-visible:outline-none"
            >
              {row.original.title}
            </button>
            <p className="truncate text-xs text-muted-foreground">
              {row.original.resourceId
                ? (resourceName.get(row.original.resourceId) ?? "Resource")
                : "Subscription"}
              {!clientId && ` · ${clients.get(row.original.clientId)?.name ?? ""}`}
            </p>
          </div>
        ),
      },
      {
        id: "source",
        header: "Source",
        accessorKey: "source",
        cell: ({ row }) => SOURCE_LABELS[row.original.source],
        meta: { className: "hidden whitespace-nowrap lg:table-cell" },
      },
      {
        id: "status",
        header: "Status",
        accessorKey: "status",
        cell: ({ row }) => <FindingStatusBadge status={row.original.status} />,
      },
      {
        id: "firstDetectedAt",
        header: "Detected",
        accessorKey: "firstDetectedAt",
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-muted-foreground">
            {relativeTime(row.original.firstDetectedAt)}
          </span>
        ),
        meta: { className: "hidden md:table-cell" },
      },
    ],
    [clientId, clients, resourceName, setSelectedId],
  );

  const p = scope.refined ? undefined : posture.data;
  return (
    <>
      <PageHeader
        title="Security posture"
        description="Configuration checks evaluated by CloudLedger, plus Microsoft Defender and Azure Advisor findings where the connection has access."
        actions={
          <ExportCsvButton<Finding>
            name="security-findings"
            disabled={!rows.length}
            load={() => rows}
            columns={[
              { header: "Severity", value: (f) => SEVERITY_META[f.severity].label },
              { header: "Title", value: (f) => f.title },
              { header: "Status", value: (f) => FINDING_STATUS_LABELS[f.status] },
              { header: "Client", value: (f) => clients.get(f.clientId)?.name },
              {
                header: "Resource",
                value: (f) => (f.resourceId ? resourceName.get(f.resourceId) : ""),
              },
              { header: "Source", value: (f) => SOURCE_LABELS[f.source] },
              { header: "Rule", value: (f) => f.ruleId },
              { header: "First detected", value: (f) => f.firstDetectedAt },
              { header: "Remediation", value: (f) => f.remediation },
            ]}
          />
        }
      />
      <ScopeNotice filter={scope} />
      <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Posture score"
          icon={<ShieldCheck />}
          value={
            scope.refined ? (
              <span className="text-base text-muted-foreground">Not available in this scope</span>
            ) : posture.isLoading ? (
              "…"
            ) : p?.score == null ? (
              <span className="text-base text-muted-foreground">Not assessed</span>
            ) : (
              <>
                {p.score}
                <span className="text-sm font-normal text-muted-foreground"> / 100</span>
              </>
            )
          }
          hint={
            scope.refined
              ? POSTURE_REFINED
              : p?.asOf
                ? `${POSTURE_SHORT} · as of ${relativeTime(p.asOf)}${p.coverage != null ? ` · ${formatPercent(p.coverage)} coverage` : ""}`
                : POSTURE_SHORT
          }
        />
        <StatTile
          label="Active findings"
          value={formatNumber(active.length)}
          hint="Open, acknowledged or in progress"
        />
        <StatTile
          label="Critical & high"
          tone="danger"
          value={formatNumber(
            active.filter((f) => f.severity === "critical" || f.severity === "high").length,
          )}
          hint="Prioritize these first"
        />
        <StatTile
          label="Resolved (30 days)"
          tone="success"
          value={formatNumber(
            all.filter(
              (f) =>
                f.status === "resolved" &&
                f.resolvedAt &&
                Date.now() - new Date(f.resolvedAt).getTime() < 30 * 86_400_000,
            ).length,
          )}
        />
      </div>
      {p && (
        <p className="-mt-2 mb-4 text-xs text-muted-foreground" data-testid="posture-provenance">
          {postureProvenance(p)}
        </p>
      )}
      {p && p.missingConnections > 0 && (
        <DataUnavailable
          className="mb-4"
          title={`${p.missingConnections} connection(s) have no security assessment yet`}
          reason="The score only covers connections whose last synchronization evaluated security rules."
        />
      )}
      <FilterBar>
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search findings…"
          label="Search findings"
        />
        <MultiFilter
          label="Severity"
          options={SEVERITIES.map((s) => ({
            value: s,
            label: SEVERITY_META[s].label,
            count: all.filter((f) => f.severity === s).length,
          }))}
          selected={severities}
          onChange={setSeverities}
        />
        <MultiFilter
          label="Status"
          options={FINDING_STATUSES.map((s) => ({
            value: s,
            label: FINDING_STATUS_LABELS[s],
            count: all.filter((f) => f.status === s).length,
          }))}
          selected={statuses}
          onChange={setStatuses}
        />
        <MultiFilter
          label="Source"
          options={(Object.keys(SOURCE_LABELS) as FindingSource[]).map((s) => ({
            value: s,
            label: SOURCE_LABELS[s],
            count: all.filter((f) => f.source === s).length,
          }))}
          selected={sources}
          onChange={setSources}
        />
        <ClearFilters
          active={
            !!(
              search ||
              severities.length ||
              sources.length ||
              statuses.join() !== ACTIVE_FINDING_STATUSES.join()
            )
          }
          onClear={() => {
            setSearch("");
            setSeverities([]);
            setSources([]);
            setStatuses([...ACTIVE_FINDING_STATUSES]);
          }}
        />
      </FilterBar>
      {findings.error ? (
        <ErrorState error={findings.error} onRetry={() => void findings.refetch()} />
      ) : (
        <DataTable
          caption="Security findings"
          data={rows}
          columns={columns}
          isLoading={findings.isLoading || !scope.ready}
          getRowId={(f) => f.id}
          empty="No findings match these filters."
        />
      )}
      <FindingSheet
        finding={selected}
        resourceName={selected?.resourceId ? (resourceName.get(selected.resourceId) ?? null) : null}
        resourceHref={selected?.resourceId ? href(`/inventory/${selected.resourceId}`) : null}
        clientName={selected ? (clients.get(selected.clientId)?.name ?? "") : ""}
        onClose={() => setSelectedId(null)}
      />
    </>
  );
}

function FindingSheet({
  finding: f,
  resourceName,
  resourceHref,
  clientName,
  onClose,
}: {
  finding: Finding | null;
  resourceName: string | null;
  resourceHref: string | null;
  clientName: string;
  onClose: () => void;
}) {
  const can = useCan();
  const memberName = useMemberName();
  const { data: members = [] } = useMembers();
  const [status, setStatus] = useState<FindingStatus | "">("");
  const [note, setNote] = useState("");
  const history = useRepoQuery(["finding-history", f?.id], (r) => r.getFindingHistory(f!.id), {
    enabled: !!f,
  });
  const update = useRepoMutation(
    (r, input: { status?: FindingStatus; note?: string | null; assignedTo?: string | null }) =>
      r.updateFinding(f!.id, input),
    {
      success: "Finding updated",
      invalidate: ["findings", "finding-history", "posture", "actions"],
      onSuccess: () => {
        setNote("");
        setStatus("");
      },
    },
  );
  const editable = can("security.manage");

  return (
    <Sheet open={!!f} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="sm:max-w-xl">
        {f && (
          <>
            <SheetHeader>
              <div className="flex flex-wrap items-center gap-2">
                <SeverityBadge severity={f.severity} />
                <FindingStatusBadge status={f.status} />
                <Badge variant="outline">{SOURCE_LABELS[f.source]}</Badge>
              </div>
              <SheetTitle className="mt-2">{f.title}</SheetTitle>
              <SheetDescription>
                {clientName}
                {resourceName && (
                  <>
                    {" · "}
                    {resourceHref ? (
                      <Link href={resourceHref} className="underline">
                        {resourceName}
                      </Link>
                    ) : (
                      resourceName
                    )}
                  </>
                )}
              </SheetDescription>
            </SheetHeader>
            <SheetBody className="space-y-6">
              <section>
                <h3 className="text-sm font-semibold">What we found</h3>
                <p className="mt-1 text-sm">{f.description}</p>
              </section>
              {f.risk && (
                <section>
                  <h3 className="text-sm font-semibold">Why it matters</h3>
                  <p className="mt-1 text-sm">{f.risk}</p>
                </section>
              )}
              {f.remediation && (
                <section>
                  <h3 className="text-sm font-semibold">How to fix</h3>
                  <p className="mt-1 text-sm whitespace-pre-wrap">{f.remediation}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    CloudLedger is read-only: changes are made by your team in Azure.
                  </p>
                </section>
              )}
              {notReturnedSince(f.evidence) && (
                <p className="rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm">
                  Not returned by Defender for Cloud since{" "}
                  {formatDate(notReturnedSince(f.evidence)!, { time: true })}. It is kept as it is:
                  an assessment Azure stops returning is not evidence that it was fixed, because
                  Azure omits what this connection may not read.
                </p>
              )}
              {f.source === "cloudledger" && <RuleBasis ruleId={f.ruleId} />}
              {Object.keys(f.evidence).length > 0 && (
                <section>
                  <h3 className="text-sm font-semibold">Evidence</h3>
                  <pre className="mt-1 max-h-48 overflow-auto rounded-md bg-muted p-3 font-mono text-xs">
                    {JSON.stringify(f.evidence, null, 2)}
                  </pre>
                </section>
              )}
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">First detected</dt>
                  <dd>{formatDate(f.firstDetectedAt, { time: true })}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Last observed</dt>
                  <dd>{formatDate(f.lastObservedAt, { time: true })}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Rule</dt>
                  <dd className="font-mono text-xs">{f.ruleId}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Assigned to</dt>
                  <dd>{memberName(f.assignedTo) ?? "Unassigned"}</dd>
                </div>
              </dl>
              {f.portalUrl && (
                <Button asChild variant="outline" size="sm">
                  <a href={f.portalUrl} target="_blank" rel="noreferrer">
                    Open in Azure portal <ExternalLink aria-hidden />
                  </a>
                </Button>
              )}
              {editable && (
                <section className="space-y-3 rounded-lg border p-4">
                  <h3 className="text-sm font-semibold">Update</h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <Label htmlFor="finding-status">Status</Label>
                      <Select
                        value={status || f.status}
                        onValueChange={(v) => setStatus(v as FindingStatus)}
                      >
                        <SelectTrigger id="finding-status" className="mt-1 w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {FINDING_STATUSES.map((s) => (
                            <SelectItem key={s} value={s}>
                              {FINDING_STATUS_LABELS[s]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor="finding-assignee">Assignee</Label>
                      <Select
                        value={f.assignedTo ?? "__none__"}
                        onValueChange={(v) =>
                          update.mutate({ assignedTo: v === "__none__" ? null : v })
                        }
                      >
                        <SelectTrigger id="finding-assignee" className="mt-1 w-full">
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
                    <Label htmlFor="finding-note">Note</Label>
                    <Textarea
                      id="finding-note"
                      className="mt-1"
                      rows={3}
                      maxLength={2000}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder={
                        status === "accepted_risk"
                          ? "Explain why the risk is accepted (recommended)"
                          : "Optional note"
                      }
                    />
                  </div>
                  <Button
                    size="sm"
                    disabled={
                      update.isPending || ((!status || status === f.status) && !note.trim())
                    }
                    onClick={() =>
                      update.mutate({
                        status: status && status !== f.status ? status : undefined,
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
                    statusLabel={(s) => FINDING_STATUS_LABELS[s as FindingStatus] ?? s}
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
