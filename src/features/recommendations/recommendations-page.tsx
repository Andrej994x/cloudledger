"use client";

import { DETAILED_PAGE_SIZE } from "@/lib/use-page";
import { cn } from "@/lib/utils";
import type { ColumnDef } from "@tanstack/react-table";
import { ExternalLink, Lightbulb, PiggyBank } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import {
  PriorityBadge,
  RECOMMENDATION_STATUS_LABELS,
  RecommendationStatusBadge,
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
import { ErrorState } from "@/components/shared/states";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { IdentityAdvice } from "@/features/identity/identity-advice";
import { StatTile, TILE_GRID } from "@/components/shared/stat-tile";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useMemberName,
  useRepoMutation,
  useRepoQuery,
  useClientName,
  useResourcesById,
  useSubscriptions,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useQueryParam, useQueryParams } from "@/lib/data/use-query-param";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { formatDate, formatNumber, relativeTime, titleCase } from "@/lib/domain/format";
import {
  RECOMMENDATION_CATEGORIES,
  RECOMMENDATION_STATUSES,
  type Priority,
  type Recommendation,
  type RecommendationStatus,
  type RecordView,
} from "@/lib/domain/types";
import { connectionsLookup } from "@/features/shared/connections-lookup";
import { ACTIVE_RECOMMENDATION_STATUSES } from "@/features/shared/insights";
import { useScopeFilter } from "@/features/shared/scope-filter";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useSourceTile } from "@/features/shared/source-tile";
import { CapabilityReadState, AboutData } from "@/features/shared/capability-read-state";
import { notReturnedSince } from "@/lib/domain/not-returned";
import { RECORD_VIEW_LABEL, recordView } from "@/lib/domain/provider-state";
import {
  ADVISOR_SAVINGS_GUIDANCE_URL,
  ADVISOR_STATUS_LABEL,
  SAVINGS_PERIOD_LABEL,
  type AdvisorProviderStatus,
  SAVINGS_PERIOD_SHORT,
} from "@/lib/domain/advisor";
import { compareDecimal } from "@/lib/domain/decimal";
import {
  advisorMicrosoftState,
  TEAM_OPEN_STATUSES,
  TEAM_STATUS_LABELS,
  withoutResource,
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
import { StatePair } from "@/features/shared/state-pair";
import { ARCHIVED, NO_ROLE, RECOMMENDATION_MEANING } from "@/features/shared/workflow-meaning";
import { AdvisorSavingsCell, advisorSavingsValues } from "./advisor-savings";

const IMPACT_RANK: Record<Priority, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const impactRank = (x: Recommendation) => (x.impact ? IMPACT_RANK[x.impact] : 4);
const NOT_PROVIDED = "not_provided";
/** Shown first on a phone. */
const NARROW_ORDER = ["title", "impact", "status"];
const VIEWS: readonly RecordView[] = [
  "current",
  "closed_in_microsoft",
  "not_returned",
  "archived",
  "all",
];

/** Advisor's state as shown; "Not reported" when Advisor returned none. */
export function advisorStateLabel(x: Pick<Recommendation, "providerStatus">): string {
  return x.providerStatus
    ? (ADVISOR_STATUS_LABEL[x.providerStatus as AdvisorProviderStatus] ?? x.providerStatus)
    : "Not reported";
}

/**
 * Exact order of savings estimates within one currency (I-8): records are grouped by currency
 * and never ranked across currencies; records without an estimate come last.
 */
export function compareSavings(a: Recommendation, b: Recommendation): number {
  const va = a.advisorSavingsAmount ?? a.advisorAnnualSavingsAmount;
  const vb = b.advisorSavingsAmount ?? b.advisorAnnualSavingsAmount;
  if (!va || !vb || !a.savingsCurrency || !b.savingsCurrency) return (va ? 0 : 1) - (vb ? 0 : 1);
  if (a.savingsCurrency !== b.savingsCurrency)
    return a.savingsCurrency.localeCompare(b.savingsCurrency);
  return compareDecimal(va, vb);
}

export function RecommendationsPage() {
  const identity = useCan()("identity.view");
  const [params, setParams] = useQueryParams();
  if (!identity) return <AdvisorRecommendations />;
  const tab = params.get("tab") === "identity" ? "identity" : "advisor";
  const tabs = (
    <TabsList>
      <TabsTrigger value="advisor">Azure Advisor</TabsTrigger>
      <TabsTrigger value="identity">Identity</TabsTrigger>
    </TabsList>
  );
  return (
    <Tabs
      value={tab}
      onValueChange={(v) => setParams({ tab: v === "advisor" ? null : v, recommendation: null })}
    >
      <TabsContent value="advisor" className="pt-0">
        <AdvisorRecommendations tabs={tabs} />
      </TabsContent>
      <TabsContent value="identity" className="pt-0">
        <PageHeader
          title="Recommendations"
          description="What to do about applications that stand out in Microsoft Entra ID."
        />
        {tabs}
        <div className="mt-4">
          <IdentityAdvice />
        </div>
      </TabsContent>
    </Tabs>
  );
}

function AdvisorRecommendations({ tabs }: { tabs?: ReactNode }) {
  const { clientId } = useScope();
  const href = useHref();
  const clientName = useClientName();
  const [selectedId, setSelectedId] = useQueryParam("recommendation");
  const [view, setView] = useState<RecordView>("current");
  const [search, setSearch] = useState("");
  const [categories, setCategories] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>([...ACTIVE_RECOMMENDATION_STATUSES]);
  const [impacts, setImpacts] = useState<string[]>([]);
  const connections = useRepoQuery(["connections", "read-state", clientId], (r) =>
    r.listConnections(clientId),
  );
  const tile = useSourceTile({
    capability: "advisor",
    source: "Azure Advisor recommendations",
    connections: connectionsLookup(connections),
    isLoading: false,
    error: null,
  });
  const noSource = connections.data?.every((c) => c.status === "disabled") && !connections.error;
  const recs = useRepoQuery(["recommendations", view, clientId], (r) =>
    r.listRecommendations({ clientId, view }),
  );
  // The record a link opens, whatever list it belongs to.
  const linked = useRepoQuery(
    ["recommendations", "all", clientId],
    (r) => r.listRecommendations({ clientId, view: "all" }),
    { enabled: !!selectedId },
  );
  const scope = useScopeFilter();
  const ids = useMemo(
    () => [
      ...new Set(
        [...(recs.data ?? []), ...(linked.data ?? [])]
          .map((x) => x.resourceId)
          .filter((x): x is string => !!x),
      ),
    ],
    [recs.data, linked.data],
  );
  const resources = useResourcesById(ids);
  const resourceName = useMemo(
    () => (id: string | null) =>
      id ? (resources ? (resources.get(id)?.name ?? "Resource not found") : "…") : "",
    [resources],
  );

  const all = scope.ready ? scope.filter(recs.data ?? []) : [];
  const rows = all
    .filter(
      (x) =>
        (!categories.length || categories.includes(x.category ?? NOT_PROVIDED)) &&
        (!statuses.length || statuses.includes(x.status)) &&
        (!impacts.length || impacts.includes(x.impact ?? NOT_PROVIDED)) &&
        (!search ||
          `${x.title} ${resourceName(x.resourceId)}`.toLowerCase().includes(search.toLowerCase())),
    )
    .sort(
      (a, b) => impactRank(a) - impactRank(b) || b.firstDetectedAt.localeCompare(a.firstDetectedAt),
    );
  const open = all.filter((x) =>
    (ACTIVE_RECOMMENDATION_STATUSES as readonly string[]).includes(x.status),
  );
  const selected =
    [...(recs.data ?? []), ...(linked.data ?? [])].find((x) => x.id === selectedId) ?? null;

  const columns = useMemo<ColumnDef<Recommendation>[]>(
    () => [
      {
        id: "impact",
        header: "Impact",
        accessorFn: (x) => impactRank(x),
        cell: ({ row }) => <PriorityBadge priority={row.original.impact} />,
      },
      {
        id: "title",
        header: "Recommendation",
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
              {row.original.resourceId ? resourceName(row.original.resourceId) : "Subscription"}
              {!clientId && ` · ${clientName(row.original.clientId)}`}
            </p>
          </div>
        ),
      },
      {
        id: "category",
        header: "Category",
        accessorFn: (x) => x.category ?? "",
        cell: ({ row }) =>
          row.original.category ? (
            titleCase(row.original.category)
          ) : (
            <span className="text-muted-foreground">Not provided</span>
          ),
        meta: { className: "whitespace-nowrap" },
      },
      {
        id: "savings",
        header: `Savings estimate (${SAVINGS_PERIOD_SHORT})`,
        accessorFn: (x) => x,
        sortingFn: (a, b) => compareSavings(a.original, b.original),
        cell: ({ row }) => <AdvisorSavingsCell rec={row.original} />,
      },
      {
        id: "advisor",
        header: "Advisor state",
        accessorFn: (x) => advisorStateLabel(x),
        meta: { className: "whitespace-nowrap" },
      },
      {
        id: "status",
        header: "Your status",
        accessorKey: "status",
        cell: ({ row }) => <RecommendationStatusBadge status={row.original.status} />,
      },
    ],
    [clientId, clientName, resourceName, setSelectedId],
  );

  return (
    <>
      <PageHeader
        title="Recommendations"
        description="From Azure Advisor, unchanged, with your team's status."
        help={
          <AboutData
            title="Azure Advisor"
            text={
              <p>
                Impact, solution and savings are Microsoft&apos;s. Microsoft does not document the
                period of a savings estimate, so none is stated, and estimates are never added
                together. Your status is kept in CloudLedger and changes nothing in Azure.
              </p>
            }
          />
        }
        actions={
          <ExportCsvButton<Recommendation>
            name="recommendations"
            disabled={!rows.length}
            load={() => rows}
            columns={[
              { header: "Impact (Azure Advisor)", value: (x) => x.impact ?? "Not provided" },
              { header: "Title", value: (x) => x.title },
              { header: "Category", value: (x) => x.category ?? "Not provided" },
              { header: "Advisor state", value: (x) => advisorStateLabel(x) },
              { header: "Record", value: (x) => RECORD_VIEW_LABEL[recordView(x)] },
              { header: "Your status", value: (x) => RECOMMENDATION_STATUS_LABELS[x.status] },
              { header: "Client", value: (x) => clientName(x.clientId) },
              {
                header: "Resource",
                value: (x) => resourceName(x.resourceId),
              },
              // Exact text as Advisor returned it; never summed (CBD-28a).
              { header: "savingsAmount (Azure Advisor)", value: (x) => x.advisorSavingsAmount },
              {
                header: "annualSavingsAmount (Azure Advisor)",
                value: (x) => x.advisorAnnualSavingsAmount,
              },
              { header: "Savings currency", value: (x) => x.savingsCurrency },
              {
                header: "Savings period",
                value: (x) => (advisorSavingsValues(x).length ? SAVINGS_PERIOD_LABEL : ""),
              },
              { header: "Savings limitations", value: (x) => x.limitations ?? "" },
              {
                header: "Recommended action (Azure Advisor)",
                value: (x) => x.recommendedAction ?? "Not provided",
              },
              { header: "Azure Advisor id", value: (x) => x.externalId },
            ]}
          />
        }
      />
      {tabs && <div className="mb-4">{tabs}</div>}
      <ScopeNotice filter={scope} />
      <CapabilityReadState
        capability="advisor"
        provider="Azure Advisor"
        clientId={clientId}
        connections={connectionsLookup(connections)}
      />
      {noSource && (
        <p role="status" className="mb-4 text-sm">
          No enabled Azure connection in this scope: current recommendations are unavailable. Saved
          records stay readable.
        </p>
      )}
      {(!noSource || all.length > 0) &&
        connections.data &&
        !connections.error &&
        recs.data &&
        !recs.error &&
        scope.ready && (
          <div className={cn(TILE_GRID[3], "mb-4")}>
            <StatTile
              label={view === "current" ? "Current recommendations" : RECORD_VIEW_LABEL[view]}
              icon={<Lightbulb />}
              {...tile(all.length, `${formatNumber(open.length)} open in your workflow`, {
                brief: true,
              })}
            />
            <StatTile
              label="With a savings estimate"
              icon={<PiggyBank />}
              {...tile(
                all.filter((x) => advisorSavingsValues(x).length > 0).length,
                "Per recommendation, never added together",
                { brief: true },
              )}
            />
            <StatTile
              label="High impact"
              tone="warning"
              {...tile(all.filter((x) => x.impact === "high").length, "As rated by Azure Advisor", {
                brief: true,
              })}
            />
          </div>
        )}
      <FilterBar>
        <div className="flex items-center gap-2">
          <Label htmlFor="recommendation-view" className="text-sm">
            Show
          </Label>
          <Select value={view} onValueChange={(v) => setView(v as RecordView)}>
            <SelectTrigger id="recommendation-view" className="w-60">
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
          placeholder="Search recommendations…"
          label="Search recommendations"
        />
        <MultiFilter
          label="Category"
          options={[...RECOMMENDATION_CATEGORIES, NOT_PROVIDED].map((c) => ({
            value: c,
            label: c === NOT_PROVIDED ? "Not provided" : titleCase(c),
            count: all.filter((x) => (x.category ?? NOT_PROVIDED) === c).length,
          }))}
          selected={categories}
          onChange={setCategories}
        />
        <MultiFilter
          label="Impact"
          options={(["high", "medium", "low", NOT_PROVIDED] as const).map((p) => ({
            value: p,
            label: p === NOT_PROVIDED ? "Not provided" : titleCase(p),
            count: all.filter((x) => (x.impact ?? NOT_PROVIDED) === p).length,
          }))}
          selected={impacts}
          onChange={setImpacts}
        />
        <MultiFilter
          label="Your status"
          options={RECOMMENDATION_STATUSES.map((s) => ({
            value: s,
            label: RECOMMENDATION_STATUS_LABELS[s],
            count: all.filter((x) => x.status === s).length,
          }))}
          selected={statuses}
          onChange={setStatuses}
        />
        <ClearFilters
          active={
            !!(
              view !== "current" ||
              search ||
              categories.length ||
              impacts.length ||
              statuses.join() !== ACTIVE_RECOMMENDATION_STATUSES.join()
            )
          }
          onClear={() => {
            setView("current");
            setSearch("");
            setCategories([]);
            setImpacts([]);
            setStatuses([...ACTIVE_RECOMMENDATION_STATUSES]);
          }}
        />
      </FilterBar>
      {recs.error ? (
        <ErrorState error={recs.error} onRetry={() => void recs.refetch()} />
      ) : (
        <DataTable
          caption="Recommendations"
          pageSize={DETAILED_PAGE_SIZE}
          data={rows}
          columns={columns}
          narrowOrder={NARROW_ORDER}
          filterKey={JSON.stringify([view, search, categories, statuses, impacts, scope.scope])}
          isLoading={recs.isLoading || !scope.ready}
          getRowId={(x) => x.id}
          empty={
            noSource && !all.length
              ? "No saved recommendations in this view."
              : "No recommendations match these filters."
          }
        />
      )}
      {selected && (
        <RecommendationSheet
          rec={selected}
          resourceName={selected.resourceId ? resourceName(selected.resourceId) : null}
          resourceHref={selected.resourceId ? href(`/inventory/${selected.resourceId}`) : null}
          clientName={clientName(selected.clientId)}
          onClose={() => setSelectedId(null)}
          onOpen={setSelectedId}
        />
      )}
    </>
  );
}

/** Microsoft's public lists of the recommendations of a category, with a link to each guide. */
const ADVISOR_REFERENCE: Partial<Record<string, { name: string; href: string }>> = {
  reliability: {
    name: "reliability",
    href: "https://learn.microsoft.com/azure/advisor/advisor-reference-reliability-recommendations",
  },
  performance: {
    name: "performance",
    href: "https://learn.microsoft.com/azure/advisor/advisor-reference-performance-recommendations",
  },
  cost: {
    name: "cost",
    href: "https://learn.microsoft.com/azure/advisor/advisor-reference-cost-recommendations",
  },
  operational: {
    name: "operational excellence",
    href: "https://learn.microsoft.com/azure/advisor/advisor-reference-operational-excellence-recommendations",
  },
};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function RecommendationSheet({
  rec: x,
  resourceName,
  resourceHref,
  clientName,
  onClose,
  onOpen,
}: {
  rec: Recommendation;
  resourceName: string | null;
  resourceHref: string | null;
  clientName: string;
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
  const can = useCan();
  const memberName = useMemberName();
  const subscriptions = useSubscriptions(x.clientId);
  const history = useRepoQuery(["recommendation-history", x.id], (r) =>
    r.getRecommendationHistory(x.id),
  );
  // D4: other records of the same Advisor recommendation (earlier, archived ones).
  const related = useRepoQuery(
    ["recommendations", "related", x.providerIdentity],
    (r) => r.listRecommendations({ providerIdentity: x.providerIdentity!, view: "all" }),
    { enabled: !!x.providerIdentity },
  );
  const update = useRepoMutation(
    (r, input: WorkflowInput<RecommendationStatus>) => r.updateRecommendation(x.id, input),
    {
      success: "Recommendation updated",
      invalidate: ["recommendations", "recommendation-history", "actions"],
    },
  );
  const others = (related.data ?? []).filter((o) => o.id !== x.id);
  const archived = !!x.retiredAt;
  const microsoft = advisorMicrosoftState(x);
  const savings = advisorSavingsValues(x);
  const reference = x.category ? ADVISOR_REFERENCE[x.category] : undefined;
  const subscription = subscriptions.data?.find((s) => s.id === x.subscriptionId)?.displayName;
  return (
    <RecordPanel
      recordId={x.id}
      onClose={onClose}
      title={x.title}
      badges={
        <>
          <PriorityBadge priority={x.impact} />
          <StatePair
            className="contents"
            microsoft={microsoft}
            team={TEAM_STATUS_LABELS[x.status]}
            teamOpen={TEAM_OPEN_STATUSES.includes(x.status)}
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
            withoutResource(x.externalId)
          )}
          {" · "}
          {clientName}
        </>
      }
      workflow={{
        id: "rec",
        status: x.status,
        assignedTo: x.assignedTo,
        statuses: RECOMMENDATION_STATUSES,
        labels: RECOMMENDATION_STATUS_LABELS,
        meaning: RECOMMENDATION_MEANING,
        service: "Azure Advisor",
        locked: archived ? ARCHIVED : can("recommendations.manage") ? null : NO_ROLE,
        update,
      }}
      more={(leave) => (
        <>
          {others.length > 0 && (
            <RecordSection title="Other records of this Advisor recommendation">
              <ul className="space-y-1">
                {others.map((o) => (
                  <li key={o.id}>
                    <button
                      type="button"
                      className="text-left underline"
                      onClick={() => leave(() => onOpen(o.id))}
                    >
                      {o.retiredAt
                        ? "Earlier CloudLedger record for this Advisor recommendation (archived)"
                        : "Current record"}
                    </button>{" "}
                    <span className="text-muted-foreground">
                      · {RECOMMENDATION_STATUS_LABELS[o.status]} ·{" "}
                      {memberName(o.assignedTo) ?? "Unassigned"} · last change{" "}
                      {formatDate(o.lastEvaluatedAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </RecordSection>
          )}
          <TechnicalDetails ids={[["Azure Advisor ID", x.externalId]]} raw={x.evidence} />
          <RecordHistory
            query={history}
            statusLabel={(s) => RECOMMENDATION_STATUS_LABELS[s as RecommendationStatus] ?? s}
          />
        </>
      )}
    >
      <RecommendationStateNotice rec={x} />
      {x.notYetReread && !archived && (
        <RecordNotice>
          Values not yet re-read from Azure Advisor since the V1 update: impact, solution and
          savings show as not provided until the next Advisor read.
        </RecordNotice>
      )}
      {x.explanation && !same(x.explanation, x.title) && (
        <RecordSection title="Problem">
          <p>{x.explanation}</p>
        </RecordSection>
      )}
      <RecordSection title={archived ? "Recorded action" : "What Microsoft recommends"}>
        {!x.recommendedAction ? (
          <p className="text-muted-foreground">Azure Advisor gave no solution text.</p>
        ) : same(x.recommendedAction, x.title) ? (
          <p className="text-muted-foreground">
            The title is Azure Advisor&apos;s whole answer; it gave no further steps.
          </p>
        ) : (
          <p className="whitespace-pre-wrap">{x.recommendedAction}</p>
        )}
        {reference && !archived && (
          <p className="mt-2">
            <a
              href={reference.href}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-primary underline"
            >
              Microsoft&apos;s {reference.name} recommendations
              <ExternalLink aria-hidden className="size-3.5" />
            </a>
            <span className="block text-xs text-muted-foreground">
              A general list with a guide for each; look for this title. Your team makes the change
              in Azure.
            </span>
          </p>
        )}
      </RecordSection>
      {savings.length > 0 && (
        <RecordSection title="Savings estimate (Azure Advisor)">
          <ul className="space-y-1" data-testid="advisor-savings">
            {savings.map((v) => (
              <li key={v.field}>
                <span className="font-medium tabular-nums">{v.shown}</span>{" "}
                <span className="text-muted-foreground">
                  ({v.field}, exact value {v.exact} {x.savingsCurrency}; {SAVINGS_PERIOD_LABEL})
                </span>
              </li>
            ))}
          </ul>
          {x.limitations && (
            <p className="mt-1 text-xs text-muted-foreground">
              {/* The stored text ends with the name of the page the link opens. */}
              {x.limitations.replace(/\s*See Microsoft's guidance\.$/, "")}{" "}
              <a
                href={ADVISOR_SAVINGS_GUIDANCE_URL}
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                Microsoft&apos;s guidance
              </a>
            </p>
          )}
        </RecordSection>
      )}
      {savings.length === 0 && x.limitations && (
        <RecordSection title="Limitations">
          <p>{x.limitations}</p>
        </RecordSection>
      )}
      <Facts>
        <Fact label="Category">{x.category ? titleCase(x.category) : <NotProvided />}</Fact>
        {savings.length === 0 && (
          <Fact label="Savings estimate">
            <NotProvided />
          </Fact>
        )}
        <Fact label="Subscription">
          {subscription ?? (subscriptions.data ? "Not in the list" : "…")}
        </Fact>
        <Fact label="First detected">{formatDate(x.firstDetectedAt)}</Fact>
        <Fact label={archived ? "Last evaluated" : "Last returned by Advisor"}>
          <span title={`${formatDate(x.lastEvaluatedAt, { time: true })} UTC`}>
            {relativeTime(x.lastEvaluatedAt)}
          </span>
        </Fact>
      </Facts>
    </RecordPanel>
  );
}

const NotProvided = () => <span className="text-muted-foreground">Not provided</span>;

/** Where the record stands in Azure Advisor, separate from the customer's workflow. */
function RecommendationStateNotice({ rec: x }: { rec: Recommendation }) {
  const state = recordView(x);
  if (state === "archived")
    return (
      <RecordNotice testId="archived-notice">
        Archived {x.retiredAt ? formatDate(x.retiredAt) : ""}: CloudLedger no longer evaluates its
        own recommendation rules and keeps each Azure Advisor recommendation as its own record (V1
        product contract). This record is kept as history of your team&apos;s work; it is not a
        current recommendation.
      </RecordNotice>
    );
  if (state === "closed_in_microsoft")
    return (
      <RecordNotice tone="success">
        Azure Advisor reports this recommendation as {advisorStateLabel(x).toLowerCase()}
        {x.providerStatusAt ? ` (recorded ${formatDate(x.providerStatusAt, { time: true })})` : ""}.
        Your team&apos;s status is unchanged; update it when your team has confirmed the change.
      </RecordNotice>
    );
  if (state === "not_returned") {
    const deleted =
      typeof x.evidence.resourceDeletedAt === "string" ? x.evidence.resourceDeletedAt : null;
    const since = notReturnedSince(x.evidence);
    return (
      <RecordNotice tone="warning">
        {deleted
          ? `Azure Resource Manager confirmed the resource was deleted (${formatDate(deleted, { time: true })}).`
          : `Not returned by Azure Advisor since ${since ? formatDate(since, { time: true }) : "the last complete read"}.`}{" "}
        It is kept as it is: a recommendation Azure stops returning is not evidence that it was
        resolved, because Azure omits what this connection may not read.
      </RecordNotice>
    );
  }
  return null;
}
