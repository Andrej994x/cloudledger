"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { Lightbulb, PiggyBank } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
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
import { HistoryTimeline } from "@/components/shared/history";
import { CurrencyAmounts } from "@/components/shared/money";
import { PageHeader } from "@/components/shared/page-header";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { StatTile } from "@/components/shared/stat-tile";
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
import {
  useClientMap,
  useMemberName,
  useMembers,
  useRepoMutation,
  useRepoQuery,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useQueryParam } from "@/lib/data/use-query-param";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import {
  formatCurrency,
  formatDate,
  formatNumber,
  relativeTime,
  titleCase,
} from "@/lib/domain/format";
import {
  RECOMMENDATION_CATEGORIES,
  RECOMMENDATION_STATUSES,
  type Priority,
  type Recommendation,
  type RecommendationStatus,
} from "@/lib/domain/types";
import { ACTIVE_RECOMMENDATION_STATUSES } from "@/features/shared/insights";
import { useScopeFilter } from "@/features/shared/scope-filter";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { notReturnedSince } from "@/lib/domain/not-returned";
import { overlapNote, recommendationOrigin, savingsSummary } from "@/lib/domain/recommendations";
import { RecommendationBasisSection } from "@/features/recommendations/recommendation-basis";

const PRIORITY_RANK: Record<Priority, number> = { critical: 0, high: 1, medium: 2, low: 3 };

export function RecommendationsPage() {
  const { clientId } = useScope();
  const { organization } = useWorkspace();
  const href = useHref();
  const clients = useClientMap();
  const [selectedId, setSelectedId] = useQueryParam("recommendation");
  const [search, setSearch] = useState("");
  const [categories, setCategories] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>([...ACTIVE_RECOMMENDATION_STATUSES]);
  const [priorities, setPriorities] = useState<string[]>([]);
  const recs = useRepoQuery(["recommendations", "all", clientId], (r) =>
    r.listRecommendations({ clientId }),
  );
  const scope = useScopeFilter();
  const ids = useMemo(
    () => [...new Set((recs.data ?? []).map((x) => x.resourceId).filter((x): x is string => !!x))],
    [recs.data],
  );
  const resources = useRepoQuery(["resources", "names", ids], async (r) =>
    ids.length ? (await r.listResources({ ids, pageSize: 500, includeDeleted: true })).rows : [],
  );
  const resourceName = useMemo(
    () => new Map((resources.data ?? []).map((r) => [r.id, r.name])),
    [resources.data],
  );

  const all = scope.ready ? scope.filter(recs.data ?? []) : [];
  const rows = all
    .filter(
      (x) =>
        (!categories.length || categories.includes(x.category)) &&
        (!statuses.length || statuses.includes(x.status)) &&
        (!priorities.length || priorities.includes(x.priority)) &&
        (!search ||
          `${x.title} ${resourceName.get(x.resourceId ?? "") ?? ""}`
            .toLowerCase()
            .includes(search.toLowerCase())),
    )
    .sort(
      (a, b) =>
        PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
        (b.estimatedMonthlySavings ?? 0) - (a.estimatedMonthlySavings ?? 0),
    );
  const open = all.filter((x) =>
    (ACTIVE_RECOMMENDATION_STATUSES as readonly string[]).includes(x.status),
  );
  // Overlapping estimates on the same resource are counted once (F-06).
  const { totals: savings, overlapping } = savingsSummary(open);
  const selected = (recs.data ?? []).find((x) => x.id === selectedId) ?? null;

  const columns = useMemo<ColumnDef<Recommendation>[]>(
    () => [
      {
        id: "priority",
        header: "Priority",
        accessorFn: (x) => PRIORITY_RANK[x.priority],
        cell: ({ row }) => <PriorityBadge priority={row.original.priority} />,
      },
      {
        id: "title",
        header: "Recommendation",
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
        id: "category",
        header: "Category",
        accessorKey: "category",
        cell: ({ row }) => titleCase(row.original.category),
        meta: { className: "hidden whitespace-nowrap md:table-cell" },
      },
      {
        id: "savings",
        header: "Est. savings / month",
        accessorFn: (x) => x.estimatedMonthlySavings ?? -1,
        cell: ({ row }) =>
          row.original.estimatedMonthlySavings != null && row.original.savingsCurrency ? (
            <span className="whitespace-nowrap tabular-nums">
              {formatCurrency(row.original.estimatedMonthlySavings, row.original.savingsCurrency)}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
        meta: { className: "hidden lg:table-cell" },
      },
      {
        id: "status",
        header: "Status",
        accessorKey: "status",
        cell: ({ row }) => <RecommendationStatusBadge status={row.original.status} />,
      },
    ],
    [clientId, clients, resourceName, setSelectedId],
  );

  return (
    <>
      <PageHeader
        title="Recommendations"
        description="Cost, security, reliability and operational improvements from CloudLedger's rules and Azure Advisor, deduplicated."
        actions={
          <ExportCsvButton<Recommendation>
            name="recommendations"
            disabled={!rows.length}
            load={() => rows}
            columns={[
              { header: "Priority", value: (x) => x.priority },
              { header: "Title", value: (x) => x.title },
              { header: "Category", value: (x) => x.category },
              { header: "Status", value: (x) => RECOMMENDATION_STATUS_LABELS[x.status] },
              { header: "Client", value: (x) => clients.get(x.clientId)?.name },
              {
                header: "Resource",
                value: (x) => (x.resourceId ? resourceName.get(x.resourceId) : ""),
              },
              { header: "Estimated monthly savings", value: (x) => x.estimatedMonthlySavings },
              { header: "Currency", value: (x) => x.savingsCurrency },
              { header: "Confidence", value: (x) => x.confidence },
              { header: "Recommended action", value: (x) => x.recommendedAction },
              {
                header: "Source",
                value: (x) => recommendationOrigin(x, { demo: organization.isDemo }),
              },
            ]}
          />
        }
      />
      <ScopeNotice filter={scope} />
      <div className="mb-5 grid gap-4 sm:grid-cols-3">
        <StatTile
          label="Open recommendations"
          icon={<Lightbulb />}
          value={formatNumber(open.length)}
        />
        <StatTile
          label="Estimated savings / month"
          icon={<PiggyBank />}
          tone="success"
          value={<CurrencyAmounts totals={savings} compact empty="—" />}
          hint={[
            "Estimates, not guarantees — see each item's assumptions.",
            overlapNote(overlapping),
          ]
            .filter(Boolean)
            .join(" ")}
        />
        <StatTile
          label="High priority"
          tone="warning"
          value={formatNumber(
            open.filter((x) => x.priority === "critical" || x.priority === "high").length,
          )}
        />
      </div>
      <FilterBar>
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search recommendations…"
          label="Search recommendations"
        />
        <MultiFilter
          label="Category"
          options={RECOMMENDATION_CATEGORIES.map((c) => ({
            value: c,
            label: titleCase(c),
            count: all.filter((x) => x.category === c).length,
          }))}
          selected={categories}
          onChange={setCategories}
        />
        <MultiFilter
          label="Priority"
          options={(["critical", "high", "medium", "low"] as const).map((p) => ({
            value: p,
            label: titleCase(p),
            count: all.filter((x) => x.priority === p).length,
          }))}
          selected={priorities}
          onChange={setPriorities}
        />
        <MultiFilter
          label="Status"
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
              search ||
              categories.length ||
              priorities.length ||
              statuses.join() !== ACTIVE_RECOMMENDATION_STATUSES.join()
            )
          }
          onClear={() => {
            setSearch("");
            setCategories([]);
            setPriorities([]);
            setStatuses([...ACTIVE_RECOMMENDATION_STATUSES]);
          }}
        />
      </FilterBar>
      {recs.error ? (
        <ErrorState error={recs.error} onRetry={() => void recs.refetch()} />
      ) : (
        <DataTable
          caption="Recommendations"
          data={rows}
          columns={columns}
          isLoading={recs.isLoading || !scope.ready}
          getRowId={(x) => x.id}
          empty="No recommendations match these filters."
        />
      )}
      <RecommendationSheet
        rec={selected}
        resourceName={selected?.resourceId ? (resourceName.get(selected.resourceId) ?? null) : null}
        resourceHref={selected?.resourceId ? href(`/inventory/${selected.resourceId}`) : null}
        clientName={selected ? (clients.get(selected.clientId)?.name ?? "") : ""}
        onClose={() => setSelectedId(null)}
      />
    </>
  );
}

function RecommendationSheet({
  rec: x,
  resourceName,
  resourceHref,
  clientName,
  onClose,
}: {
  rec: Recommendation | null;
  resourceName: string | null;
  resourceHref: string | null;
  clientName: string;
  onClose: () => void;
}) {
  const can = useCan();
  const { organization } = useWorkspace();
  const memberName = useMemberName();
  const { data: members = [] } = useMembers();
  const [status, setStatus] = useState<RecommendationStatus | "">("");
  const [note, setNote] = useState("");
  const history = useRepoQuery(
    ["recommendation-history", x?.id],
    (r) => r.getRecommendationHistory(x!.id),
    {
      enabled: !!x,
    },
  );
  const update = useRepoMutation(
    (
      r,
      input: { status?: RecommendationStatus; note?: string | null; assignedTo?: string | null },
    ) => r.updateRecommendation(x!.id, input),
    {
      success: "Recommendation updated",
      invalidate: ["recommendations", "recommendation-history", "actions"],
      onSuccess: () => {
        setNote("");
        setStatus("");
      },
    },
  );
  return (
    <Sheet open={!!x} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="sm:max-w-xl">
        {x && (
          <>
            <SheetHeader>
              <div className="flex flex-wrap items-center gap-2">
                <PriorityBadge priority={x.priority} />
                <RecommendationStatusBadge status={x.status} />
                <Badge variant="outline">{titleCase(x.category)}</Badge>
              </div>
              <SheetTitle className="mt-2">{x.title}</SheetTitle>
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
                <h3 className="text-sm font-semibold">Why</h3>
                <p className="mt-1 text-sm">{x.explanation}</p>
              </section>
              <section>
                <h3 className="text-sm font-semibold">Recommended action</h3>
                <p className="mt-1 text-sm whitespace-pre-wrap">{x.recommendedAction}</p>
              </section>
              <section className="rounded-lg border bg-surface-muted p-3 text-sm">
                <p>
                  <span className="text-muted-foreground">Estimated savings: </span>
                  {x.estimatedMonthlySavings != null && x.savingsCurrency
                    ? `${formatCurrency(x.estimatedMonthlySavings, x.savingsCurrency)} per month`
                    : "Not quantified"}
                </p>
                <p>
                  <span className="text-muted-foreground">Confidence: </span>
                  {titleCase(x.confidence)}
                </p>
                {x.limitations && (
                  <p className="mt-1 text-xs text-muted-foreground">{x.limitations}</p>
                )}
                <p className="mt-1 text-xs text-muted-foreground">
                  Source: {recommendationOrigin(x, { demo: organization.isDemo })}
                </p>
              </section>
              {notReturnedSince(x.evidence) && (
                <p className="rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm">
                  Not returned by Azure Advisor since{" "}
                  {formatDate(notReturnedSince(x.evidence)!, { time: true })}. It is kept as it is:
                  a recommendation Azure stops returning is not evidence that it was resolved,
                  because Azure omits what this connection may not read.
                </p>
              )}
              <RecommendationBasisSection rec={x} />
              {Object.keys(x.evidence).length > 0 && (
                <section>
                  <h3 className="text-sm font-semibold">Evidence</h3>
                  <pre className="mt-1 max-h-48 overflow-auto rounded-md bg-muted p-3 font-mono text-xs">
                    {JSON.stringify(x.evidence, null, 2)}
                  </pre>
                </section>
              )}
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">First detected</dt>
                  <dd>{formatDate(x.firstDetectedAt)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Last evaluated</dt>
                  <dd>{relativeTime(x.lastEvaluatedAt)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Assigned to</dt>
                  <dd>{memberName(x.assignedTo) ?? "Unassigned"}</dd>
                </div>
              </dl>
              {can("recommendations.manage") && (
                <section className="space-y-3 rounded-lg border p-4">
                  <h3 className="text-sm font-semibold">Update</h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <Label htmlFor="rec-status">Status</Label>
                      <Select
                        value={status || x.status}
                        onValueChange={(v) => setStatus(v as RecommendationStatus)}
                      >
                        <SelectTrigger id="rec-status" className="mt-1 w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {RECOMMENDATION_STATUSES.map((s) => (
                            <SelectItem key={s} value={s}>
                              {RECOMMENDATION_STATUS_LABELS[s]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor="rec-assignee">Assignee</Label>
                      <Select
                        value={x.assignedTo ?? "__none__"}
                        onValueChange={(v) =>
                          update.mutate({ assignedTo: v === "__none__" ? null : v })
                        }
                      >
                        <SelectTrigger id="rec-assignee" className="mt-1 w-full">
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
                    <Label htmlFor="rec-note">Note</Label>
                    <Textarea
                      id="rec-note"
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
                      update.isPending || ((!status || status === x.status) && !note.trim())
                    }
                    onClick={() =>
                      update.mutate({
                        status: status && status !== x.status ? status : undefined,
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
                    statusLabel={(s) =>
                      RECOMMENDATION_STATUS_LABELS[s as RecommendationStatus] ?? s
                    }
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
