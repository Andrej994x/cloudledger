"use client";

import { DETAILED_PAGE_SIZE, useListKey } from "@/lib/use-page";
import { cn } from "@/lib/utils";
import type { ColumnDef } from "@tanstack/react-table";
import { ExternalLink } from "lucide-react";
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
import { PageHeader } from "@/components/shared/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { IdentityFindings } from "@/features/identity/identity-findings";
import { AccessRbac } from "./access-rbac";
import { DefenderPlans } from "./defender-plans";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { StatTile, TILE_GRID } from "@/components/shared/stat-tile";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { TableScroll } from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useRepoMutation,
  useRepoQuery,
  useClientName,
  useResourcesById,
  useSubscriptions,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useQueryParam, useQueryParams } from "@/lib/data/use-query-param";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { formatDate, formatNumber, relativeTime } from "@/lib/domain/format";
import { notReturnedSince } from "@/lib/domain/not-returned";
import {
  countLabel,
  emptyReadText,
  emptyValueLabel,
  readCoverageNote,
  SECURE_SCORE_NONE_RETURNED,
  SECURE_SCORE_SOURCE,
} from "@/lib/domain/read-coverage";
import { RECORD_VIEW_LABEL, recordView } from "@/lib/domain/provider-state";
import {
  defenderMicrosoftState,
  TEAM_OPEN_STATUSES,
  TEAM_STATUS_LABELS,
  withoutResource,
} from "@/lib/domain/record-state";
import {
  FINDING_STATUSES,
  type Finding,
  type FindingSource,
  type FindingStatus,
  type RecordView,
  type SecureScore,
  type Severity,
} from "@/lib/domain/types";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import { ACTIVE_FINDING_STATUSES, useSecureScores } from "@/features/shared/insights";
import {
  CountNotLoaded,
  CountValue,
  useReadCoverage,
  NOT_LOADED_HINT,
} from "@/features/shared/read-coverage";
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
import { DetailsPopover } from "@/features/shared/read-details";
import { useScopeFilter } from "@/features/shared/scope-filter";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { StatePair } from "@/features/shared/state-pair";
import { ARCHIVED, FINDING_MEANING, NO_ROLE } from "@/features/shared/workflow-meaning";

const SOURCE_LABELS: Record<FindingSource, string> = {
  cloudledger: "CloudLedger check (archived)",
  defender: "Microsoft Defender for Cloud",
  advisor: "Azure Advisor",
};

/** Defender for Cloud reports High, Medium or Low, newer plans also Critical. */
const PROVIDER_SEVERITIES = ["critical", "high", "medium", "low"] as const;
const NOT_PROVIDED = "not_provided";
/** Shown first on a phone. */
const NARROW_ORDER = ["title", "severity", "status"];
const SEVERITY_RANK: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  informational: 4,
};
const rank = (s: Severity | null) => (s === null ? 9 : SEVERITY_RANK[s]);
const VIEWS: RecordView[] = ["current", "closed_in_microsoft", "not_returned", "archived", "all"];

const providerStateLabel = (f: Finding) =>
  f.retiredAt
    ? "Archived"
    : f.providerStatus === "Healthy"
      ? "Healthy (closed in Microsoft)"
      : f.isCurrent
        ? "Unhealthy"
        : deletedAt(f)
          ? "Resource deleted"
          : "Not returned";

function deletedAt(f: Finding): string | null {
  const v = f.evidence.resourceDeletedAt;
  return typeof v === "string" ? v : null;
}

const SECURITY_TABS = ["findings", "plans", "access", "identity"] as const;

export function SecurityPage() {
  const { clientId } = useScope();
  const identity = useCan()("identity.view");
  const [params, setParams] = useQueryParams();
  const asked = params.get("tab") ?? "";
  const tab =
    (SECURITY_TABS as readonly string[]).includes(asked) && (asked !== "identity" || identity)
      ? asked
      : "findings";
  return (
    <>
      <PageHeader title="Microsoft security" />
      <Tabs
        value={tab}
        onValueChange={(v) =>
          setParams({ tab: v === "findings" ? null : v, check: null, connection: null })
        }
      >
        <TabsList>
          <TabsTrigger value="findings">Findings &amp; Secure Score</TabsTrigger>
          <TabsTrigger value="plans">Defender plans</TabsTrigger>
          <TabsTrigger value="access">Access (Azure RBAC)</TabsTrigger>
          {identity && <TabsTrigger value="identity">Identity checks</TabsTrigger>}
        </TabsList>
        <TabsContent value="findings">
          <SecurityFindings />
        </TabsContent>
        <TabsContent value="plans">
          <DefenderPlans clientId={clientId} />
        </TabsContent>
        <TabsContent value="access">
          <AccessRbac clientId={clientId} />
        </TabsContent>
        {identity && (
          <TabsContent value="identity">
            <IdentityFindings />
          </TabsContent>
        )}
      </Tabs>
    </>
  );
}

function SecurityFindings() {
  const { clientId } = useScope();
  const href = useHref();
  const clientName = useClientName();
  const [selectedId, setSelectedId] = useQueryParam("finding");
  const [view, setView] = useState<RecordView>("current");
  const [search, setSearch] = useState("");
  const [severities, setSeverities] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>([...ACTIVE_FINDING_STATUSES]);
  const listKey = useListKey(view, search, severities, statuses);

  const findings = useRepoQuery(["findings", view, clientId], (r) =>
    r.listFindings({ clientId, view }),
  );
  // The record a link opens, whatever list it belongs to.
  const linked = useRepoQuery(
    ["findings", "all", clientId],
    (r) => r.listFindings({ clientId, view: "all" }),
    { enabled: !!selectedId },
  );
  const scores = useSecureScores(clientId);
  const subscriptions = useRepoQuery(["subscriptions", clientId], (r) =>
    r.listSubscriptions(clientId),
  );
  const scope = useScopeFilter();
  const resourceIds = useMemo(
    () => [
      ...new Set(
        [...(findings.data ?? []), ...(linked.data ?? [])]
          .map((f) => f.resourceId)
          .filter((x): x is string => !!x),
      ),
    ],
    [findings.data, linked.data],
  );
  const resources = useResourcesById(resourceIds);
  const resourceName = useMemo(
    () => new Map([...(resources ?? [])].map(([id, r]) => [id, r.name])),
    [resources],
  );
  const subscriptionName = useMemo(
    () => new Map((subscriptions.data ?? []).map((s) => [s.id, s.displayName])),
    [subscriptions.data],
  );

  const all = scope.ready ? scope.filter(findings.data ?? []) : [];
  // UI-1: a count is zero only after a complete Defender for Cloud read of every connection in
  // scope; otherwise the tile says why there is no number (I-5).
  const coverage = useReadCoverage("defender", scope);
  const secureCoverage = useReadCoverage("secure_score", scope);
  const readNote = coverage && readCoverageNote(coverage, "Microsoft Defender for Cloud");
  const rows = all
    .filter(
      (f) =>
        (!severities.length || severities.includes(f.severity ?? NOT_PROVIDED)) &&
        (!statuses.length || statuses.includes(f.status)) &&
        (!search ||
          `${f.title} ${resourceName.get(f.resourceId ?? "") ?? ""}`
            .toLowerCase()
            .includes(search.toLowerCase())),
    )
    .sort(
      (a, b) =>
        rank(a.severity) - rank(b.severity) || b.firstDetectedAt.localeCompare(a.firstDetectedAt),
    );
  const open = all.filter((f) => (ACTIVE_FINDING_STATUSES as readonly string[]).includes(f.status));
  const severe = all.filter((f) => f.severity === "critical" || f.severity === "high").length;
  const count = (n: number) =>
    findings.error ? (
      <CountNotLoaded />
    ) : findings.isLoading || !coverage ? (
      "…"
    ) : (
      <CountValue count={n} coverage={coverage} />
    );
  const selected =
    [...(findings.data ?? []), ...(linked.data ?? [])].find((f) => f.id === selectedId) ?? null;
  const scopedScores = (scores.data ?? []).filter(
    (s) => !scope.refined || scope.matches({ subscriptionId: s.subscriptionId }),
  );

  const columns = useMemo<ColumnDef<Finding>[]>(
    () => [
      {
        id: "severity",
        header: "Severity (Microsoft)",
        accessorFn: (f) => rank(f.severity),
        cell: ({ row }) => <SeverityBadge severity={row.original.severity} />,
      },
      {
        id: "title",
        header: "Assessment",
        accessorKey: "title",
        cell: ({ row }) => (
          <div className="max-w-xl min-w-48 wrap-anywhere">
            <button
              type="button"
              onClick={() => setSelectedId(row.original.id)}
              className="text-left font-medium hover:underline focus-visible:underline focus-visible:outline-none"
            >
              {row.original.title}
            </button>
            <p className="text-xs text-muted-foreground">
              {row.original.resourceId
                ? (resourceName.get(row.original.resourceId) ?? "Resource")
                : "Subscription"}
              {!clientId && ` · ${clientName(row.original.clientId)}`}
            </p>
          </div>
        ),
      },
      {
        id: "provider",
        header: "Microsoft state",
        accessorFn: (f) => providerStateLabel(f),
        cell: ({ row }) => (
          <span className="whitespace-nowrap">{providerStateLabel(row.original)}</span>
        ),
      },
      {
        id: "status",
        header: "Your workflow",
        accessorKey: "status",
        cell: ({ row }) => <FindingStatusBadge status={row.original.status} />,
      },
      {
        id: "firstDetectedAt",
        header: "First seen",
        accessorKey: "firstDetectedAt",
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-muted-foreground">
            {relativeTime(row.original.firstDetectedAt)}
          </span>
        ),
      },
    ],
    [clientId, clientName, resourceName, setSelectedId],
  );

  return (
    <>
      <ScopeNotice filter={scope} />
      <CapabilityReadState
        capability="defender"
        provider="Microsoft Defender for Cloud"
        also={SECURE_SCORE_READ}
        clientId={clientId}
        about={
          <p>
            Defender for Cloud assessments and Secure Score as Microsoft reports them. Your
            team&apos;s status, assignee and notes are kept in CloudLedger and are never written to
            Azure.
          </p>
        }
      />
      <SecureScoreCard
        scores={scopedScores}
        outOfScope={scope.refined && scopedScores.length === 0 && (scores.data?.length ?? 0) > 0}
        isLoading={scores.isLoading}
        error={scores.error}
        subscriptionName={(id) => subscriptionName.get(id) ?? "Subscription"}
        empty={
          secureCoverage && {
            label: emptyValueLabel(secureCoverage),
            text: emptyReadText(secureCoverage, SECURE_SCORE_SOURCE, SECURE_SCORE_NONE_RETURNED),
          }
        }
      />
      <div className={cn(TILE_GRID[3], "mb-3")}>
        <StatTile
          label={view === "current" ? "Current Defender findings" : RECORD_VIEW_LABEL[view]}
          value={count(all.length)}
          hint={
            findings.error
              ? NOT_LOADED_HINT
              : coverage && countLabel(all.length, coverage)
                ? readNote
                : undefined
          }
        />
        <StatTile label="Open in your workflow" value={count(open.length)} />
        <StatTile
          label="Microsoft severity Critical or High"
          tone={severe ? "danger" : "default"}
          value={count(severe)}
        />
      </div>
      <FilterBar>
        <div className="flex items-center gap-2">
          <Label htmlFor="finding-view" className="text-sm">
            Show
          </Label>
          <Select value={view} onValueChange={(v) => setView(v as RecordView)}>
            <SelectTrigger id="finding-view" className="w-60">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {VIEWS.map((v) => (
                <SelectItem key={v} value={v}>
                  {RECORD_VIEW_LABEL[v]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search assessments…"
          label="Search assessments"
        />
        <MultiFilter
          label="Severity (Microsoft)"
          options={[
            // "Critical" shows as a choice only when Microsoft returned one.
            ...PROVIDER_SEVERITIES.filter(
              (s) => s !== "critical" || all.some((f) => f.severity === s),
            ).map((s) => ({
              value: s as string,
              label: SEVERITY_META[s].label,
              count: all.filter((f) => f.severity === s).length,
            })),
            {
              value: NOT_PROVIDED,
              label: "Not provided",
              count: all.filter((f) => f.severity === null).length,
            },
          ]}
          selected={severities}
          onChange={setSeverities}
        />
        <MultiFilter
          label="Workflow status"
          options={FINDING_STATUSES.map((s) => ({
            value: s,
            label: FINDING_STATUS_LABELS[s],
            count: all.filter((f) => f.status === s).length,
          }))}
          selected={statuses}
          onChange={setStatuses}
        />
        <ClearFilters
          active={
            !!(
              search ||
              severities.length ||
              view !== "current" ||
              statuses.join() !== ACTIVE_FINDING_STATUSES.join()
            )
          }
          onClear={() => {
            setSearch("");
            setSeverities([]);
            setView("current");
            setStatuses([...ACTIVE_FINDING_STATUSES]);
          }}
        />
        <div className="ml-auto">
          <ExportCsvButton<Finding>
            name="security-findings"
            disabled={!rows.length}
            load={() => rows}
            columns={[
              {
                header: "Severity (Microsoft)",
                value: (f) => (f.severity ? SEVERITY_META[f.severity].label : "Not provided"),
              },
              { header: "Title", value: (f) => f.title },
              { header: "Microsoft state", value: (f) => providerStateLabel(f) },
              { header: "Workflow status", value: (f) => FINDING_STATUS_LABELS[f.status] },
              { header: "Client", value: (f) => clientName(f.clientId) },
              {
                header: "Resource",
                value: (f) => (f.resourceId ? resourceName.get(f.resourceId) : ""),
              },
              { header: "Source", value: (f) => SOURCE_LABELS[f.source] },
              { header: "Microsoft identity", value: (f) => f.providerIdentity ?? "" },
              { header: "First seen", value: (f) => f.firstDetectedAt },
              { header: "Last returned as unhealthy", value: (f) => f.lastObservedAt },
              { header: "Archived at", value: (f) => f.retiredAt ?? "" },
              { header: "Remediation (Microsoft)", value: (f) => f.remediation ?? "" },
            ]}
          />
        </div>
      </FilterBar>
      {findings.error ? (
        <ErrorState error={findings.error} onRetry={() => void findings.refetch()} />
      ) : (
        <DataTable
          caption="Microsoft Defender for Cloud assessments"
          pageSize={DETAILED_PAGE_SIZE}
          data={rows}
          filterKey={listKey}
          columns={columns}
          narrowOrder={NARROW_ORDER}
          isLoading={findings.isLoading || !scope.ready}
          getRowId={(f) => f.id}
          empty="No assessments match these filters."
        />
      )}
      {selected && (
        <FindingSheet
          finding={selected}
          resourceName={
            selected.resourceId ? (resourceName.get(selected.resourceId) ?? null) : null
          }
          resourceHref={selected.resourceId ? href(`/inventory/${selected.resourceId}`) : null}
          clientName={clientName(selected.clientId)}
          onClose={() => setSelectedId(null)}
        />
      )}
    </>
  );
}

/** Scores listed before "Show all": the findings below are what the page is for. */
const SCORES_SHOWN = 3;
/** Read with the findings: in the same state both take one line. */
const SECURE_SCORE_READ = [{ capability: "secure_score", provider: "Secure Score" }] as const;

/**
 * Microsoft Secure Score per subscription, as Microsoft returned it. Scores of different
 * subscriptions are listed side by side, never averaged or combined.
 */
function SecureScoreCard({
  scores,
  isLoading,
  error,
  subscriptionName,
  outOfScope = false,
  empty,
}: {
  scores: SecureScore[];
  /** Scores exist, but the refined scope (project or environment) cannot contain one. */
  outOfScope?: boolean;
  /** Why no score is shown, from the Secure Score read state; null while it loads. */
  empty: { label: string; text: string } | null;
  isLoading: boolean;
  error: unknown;
  subscriptionName: (id: string) => string;
}) {
  const [all, setAll] = useState(false);
  const value = (n: number | null) =>
    n === null ? "Not provided" : formatNumber(n, { maximumFractionDigits: 2 });
  // Without a score one line is enough; how the source was read is in the strip above.
  if (!error && !isLoading && !outOfScope && scores.length === 0)
    return (
      <Card
        className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3 text-sm"
        data-testid="secure-score"
      >
        <h2 className="font-semibold">Microsoft Secure Score</h2>
        {empty ? (
          <span className="flex flex-wrap items-center gap-x-3 text-muted-foreground">
            {/* S-1: a complete read in which Microsoft returned no score is not "not read yet". */}
            <span data-testid="secure-score-empty">{empty.label}</span>
            <DetailsPopover title="Microsoft Secure Score">
              <p>{empty.text}.</p>
            </DetailsPopover>
          </span>
        ) : (
          <span>…</span>
        )}
      </Card>
    );
  return (
    <Card className="mb-3" data-testid="secure-score">
      <CardHeader>
        <CardTitle>Microsoft Secure Score by subscription</CardTitle>
      </CardHeader>
      <CardContent>
        {error ? (
          <p className="text-sm text-muted-foreground">The Secure Score could not be loaded.</p>
        ) : isLoading ? (
          <LoadingBlock rows={2} />
        ) : outOfScope ? (
          <p className="text-sm text-muted-foreground">
            Not available in this scope: Microsoft reports Secure Score per subscription, not per
            project or environment.
          </p>
        ) : (
          <ul className="-my-2 divide-y">
            {(all ? scores : scores.slice(0, SCORES_SHOWN)).map((s) => (
              <li key={s.id} className="py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium">
                    {subscriptionName(s.subscriptionId)}
                    {s.displayName ? (
                      <span className="text-xs font-normal text-muted-foreground">
                        {" "}
                        · {s.displayName}
                      </span>
                    ) : null}
                  </span>
                  <span className="tabular-nums">
                    {value(s.current)} of {value(s.max)}
                    {s.percentage !== null ? (
                      <span className="text-muted-foreground">
                        {" "}
                        ({formatNumber(s.percentage * 100, { maximumFractionDigits: 2 })}% as
                        reported)
                      </span>
                    ) : null}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Read {relativeTime(s.observedAt)}
                  {s.notReturnedSince
                    ? ` · not returned by Microsoft since ${formatDate(s.notReturnedSince, { time: true })}`
                    : ""}
                  {s.controlsComplete
                    ? ""
                    : " · controls may be incomplete (last read was partial)"}
                </p>
                {s.controls.length > 0 && (
                  <details className="mt-0.5 text-xs">
                    <summary className="cursor-pointer text-muted-foreground">
                      {s.controls.length} security controls
                    </summary>
                    <TableScroll className="mt-2">
                      <table className="w-full text-xs [&_td:not(:last-child)]:pr-3 [&_th:not(:last-child)]:pr-3">
                        <thead className="text-muted-foreground">
                          <tr>
                            <th className="py-1 text-left font-normal">Control</th>
                            <th className="py-1 text-right font-normal">Score</th>
                            <th className="py-1 text-right font-normal">Healthy</th>
                            <th className="py-1 text-right font-normal">Unhealthy</th>
                            <th className="py-1 text-right font-normal">Not applicable</th>
                          </tr>
                        </thead>
                        <tbody>
                          {s.controls.map((c) => (
                            <tr key={c.externalId} className="border-t">
                              <td className="py-1">{c.displayName ?? c.name ?? "Not provided"}</td>
                              <td className="py-1 text-right tabular-nums">
                                {value(c.current)} of {value(c.max)}
                              </td>
                              <td className="py-1 text-right tabular-nums">{value(c.healthy)}</td>
                              <td className="py-1 text-right tabular-nums">{value(c.unhealthy)}</td>
                              <td className="py-1 text-right tabular-nums">
                                {value(c.notApplicable)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </TableScroll>
                  </details>
                )}
              </li>
            ))}
            {scores.length > SCORES_SHOWN && (
              <li className="py-2">
                <button
                  type="button"
                  className="min-h-6 text-xs font-medium text-primary hover:underline"
                  aria-expanded={all}
                  onClick={() => setAll((v) => !v)}
                >
                  {all ? "Show fewer" : `Show all ${scores.length} subscriptions`}
                </button>
              </li>
            )}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function FindingSheet({
  finding: f,
  resourceName,
  resourceHref,
  clientName,
  onClose,
}: {
  finding: Finding;
  resourceName: string | null;
  resourceHref: string | null;
  clientName: string;
  onClose: () => void;
}) {
  const can = useCan();
  const subscriptions = useSubscriptions(f.clientId);
  const history = useRepoQuery(["finding-history", f.id], (r) => r.getFindingHistory(f.id));
  const update = useRepoMutation(
    (r, input: WorkflowInput<FindingStatus>) => r.updateFinding(f.id, input),
    { success: "Finding updated", invalidate: ["findings", "finding-history", "actions"] },
  );
  const archived = !!f.retiredAt;
  const microsoft = f.source !== "cloudledger";
  const subscription = subscriptions.data?.find((s) => s.id === f.subscriptionId)?.displayName;
  return (
    <RecordPanel
      recordId={f.id}
      onClose={onClose}
      title={f.title}
      badges={
        <>
          <SeverityBadge severity={f.severity} />
          <StatePair
            className="contents"
            microsoft={defenderMicrosoftState(f)}
            team={TEAM_STATUS_LABELS[f.status]}
            teamOpen={TEAM_OPEN_STATUSES.includes(f.status)}
          />
        </>
      }
      subtitle={
        <>
          {resourceName ? (
            resourceHref ? (
              <Link href={resourceHref} className="font-medium text-foreground underline">
                {resourceName}
              </Link>
            ) : (
              resourceName
            )
          ) : (
            withoutResource(f.providerIdentity)
          )}
          {" · "}
          {clientName}
        </>
      }
      workflow={{
        id: "finding",
        status: f.status,
        assignedTo: f.assignedTo,
        statuses: FINDING_STATUSES,
        labels: FINDING_STATUS_LABELS,
        meaning: FINDING_MEANING,
        service: "Defender for Cloud",
        locked: archived ? ARCHIVED : can("security.manage") ? null : NO_ROLE,
        update,
      }}
      more={
        <>
          <TechnicalDetails
            ids={[
              [
                f.providerIdentity ? "Microsoft identity" : "Record key",
                f.providerIdentity ?? f.ruleId,
              ],
            ]}
            raw={f.evidence}
          />
          <RecordHistory
            query={history}
            statusLabel={(s) => FINDING_STATUS_LABELS[s as FindingStatus] ?? s}
          />
        </>
      }
    >
      <RecordStateNotice finding={f} />
      <RecordSection title={microsoft ? "What Microsoft reports" : "Description"}>
        <p className="whitespace-pre-wrap">
          {f.description ?? (
            <span className="text-muted-foreground">Microsoft gave no description.</span>
          )}
        </p>
      </RecordSection>
      {f.risk && !microsoft && (
        <RecordSection title="Recorded risk text (archived check)">
          <p>{f.risk}</p>
        </RecordSection>
      )}
      {(f.remediation || f.portalUrl) && (
        <RecordSection title={microsoft ? "How to fix it (Microsoft)" : "Recorded remediation"}>
          {f.remediation && <p className="whitespace-pre-wrap">{f.remediation}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            {f.portalUrl && (
              <Button asChild variant="outline" size="sm">
                <a href={f.portalUrl} target="_blank" rel="noreferrer">
                  Open in Azure portal <ExternalLink aria-hidden />
                </a>
              </Button>
            )}
            <span className="text-xs text-muted-foreground">
              CloudLedger only reads: your team makes the change in Azure.
            </span>
          </div>
        </RecordSection>
      )}
      <Facts>
        <Fact label="Source">{SOURCE_LABELS[f.source]}</Fact>
        <Fact label="Subscription">
          {subscription ??
            (f.subscriptionId ? (subscriptions.data ? "Not in the list" : "…") : "—")}
        </Fact>
        <Fact label="First seen">{formatDate(f.firstDetectedAt, { time: true })}</Fact>
        <Fact label={archived ? "Last evaluated" : "Last returned as unhealthy"}>
          {formatDate(f.lastObservedAt, { time: true })}
        </Fact>
        {f.providerStatusAt && (
          <Fact label="Microsoft state since">
            {formatDate(f.providerStatusAt, { time: true })}
          </Fact>
        )}
      </Facts>
    </RecordPanel>
  );
}

/** Where the record stands in Microsoft, separate from the customer's workflow. */
function RecordStateNotice({ finding: f }: { finding: Finding }) {
  const state = recordView(f);
  if (state === "archived")
    return (
      <RecordNotice testId="archived-notice">
        Archived {f.retiredAt ? formatDate(f.retiredAt) : ""}: CloudLedger no longer evaluates its
        own security checks (V1 product contract). This record is kept as history of your
        team&apos;s work; it is not a current finding and not a Microsoft finding.
      </RecordNotice>
    );
  if (state === "closed_in_microsoft")
    return (
      <RecordNotice tone="success">
        Microsoft Defender for Cloud reports this assessment as healthy
        {f.providerStatusAt ? ` since ${formatDate(f.providerStatusAt, { time: true })}` : ""}. Your
        team&apos;s status is unchanged; update it when your team has confirmed the change.
      </RecordNotice>
    );
  if (state === "not_returned") {
    const deleted = deletedAt(f);
    const since = notReturnedSince(f.evidence);
    return (
      <RecordNotice tone="warning">
        {deleted
          ? `Azure Resource Manager confirmed the resource was deleted (${formatDate(deleted, { time: true })}).`
          : `Not returned by Defender for Cloud since ${since ? formatDate(since, { time: true }) : "the last complete read"}.`}{" "}
        It is kept as it is: an assessment Azure stops returning is not evidence that it was fixed,
        because Azure omits what this connection may not read.
      </RecordNotice>
    );
  }
  return null;
}
