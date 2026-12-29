"use client";

import { cn } from "@/lib/utils";
import type { ColumnDef } from "@tanstack/react-table";
import { ListFilter, MoreHorizontal, Play, Plus, Wand2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { PageHeader } from "@/components/shared/page-header";
import { StatTile, TILE_GRID } from "@/components/shared/stat-tile";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  useEnvironments,
  useProjects,
  useRepoMutation,
  useRepoQuery,
  useClientName,
} from "@/lib/data/hooks";
import { fetchAllResources, truncationNotice } from "@/lib/data/fetch-all";
import { UNASSIGNED } from "@/lib/data/repository";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { planClassification, sortRules } from "@/lib/domain/classification";
import { startOfMonth, todayISO } from "@/lib/domain/dates";
import { formatCurrency, formatNumber, pluralize } from "@/lib/domain/format";
import type { ClassificationRule, CostRow, Project } from "@/lib/domain/types";
import { costEmptyLabel } from "@/lib/domain/cost-read";
import { CostCoverageNotice } from "@/features/shared/cost-coverage-notice";
import { useCostRead } from "@/features/shared/cost-read";
import { useConnectionsLookup } from "@/features/shared/connections-lookup";
import { useSourceTile } from "@/features/shared/source-tile";
import { ProjectDialog } from "./project-dialog";
import { MATCH_TYPE_LABELS, RuleDialog } from "./rule-dialog";

/** Shown when CloudLedger's own cost query failed: the stored cost read says nothing then. */
const COST_QUERY_FAILED = "Spend could not be loaded";

/**
 * Month-to-date amounts of one project or environment, per currency (never summed). Without
 * records, `empty` says why (F-01): "None returned" only after a complete cost read, and only
 * once CloudLedger's own query for these amounts succeeded (CX-31-01).
 */
export function amounts(
  query: { data?: readonly CostRow[]; error: unknown; isLoading: boolean },
  key: string,
  empty: string,
): string {
  if (query.error) return COST_QUERY_FAILED;
  if (query.isLoading || !query.data) return "…";
  const mine = query.data.filter((r) => r.key === key);
  if (!mine.length) return empty;
  return mine
    .sort((a, b) => b.amount - a.amount)
    .map((r) => formatCurrency(r.amount, r.currency))
    .join(" + ");
}

/**
 * C6 (approved mapping §2): Microsoft records narrowed to a project or environment. The link
 * sets the top-bar scope, so each module filters its own records by the resources assigned to
 * it; records about a subscription or a scope above a resource are not shown (the module says
 * so). No project-level forecast: Microsoft forecasts per subscription only.
 */
const SCOPED_VIEWS = [
  { label: "Azure change history", path: "/changes?tab=azure", permission: "changes.view" },
  { label: "Azure Monitor alerts", path: "/monitoring?tab=alerts", permission: "monitoring.view" },
  { label: "Azure Policy states", path: "/governance?tab=policy", permission: "governance.view" },
  { label: "Backup", path: "/monitoring?tab=backup", permission: "monitoring.view" },
] as const;

function ScopedViewsMenu({
  name,
  clientId,
  projectId,
  environmentId,
}: {
  name: string;
  clientId: string | null;
  projectId?: string;
  environmentId?: string;
}) {
  const can = useCan();
  const href = useHref();
  const router = useRouter();
  const scope = useScope();
  const views = SCOPED_VIEWS.filter((v) => can(v.permission));
  if (views.length === 0) return null;
  const open = (path: string) => {
    if (projectId) {
      scope.setClientId(clientId);
      scope.setRefinement({ projectId, subscriptionId: null });
    } else scope.setRefinement({ environmentId: environmentId ?? null });
    router.push(href(path));
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="ghost" aria-label={`Microsoft records in ${name}`}>
          <ListFilter aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Microsoft records in {name}</DropdownMenuLabel>
        {views.map((v) => (
          <DropdownMenuItem key={v.path} onSelect={() => open(v.path)}>
            {v.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ProjectsPage() {
  const { clientId } = useScope();
  const costRead = useCostRead(clientId);
  const emptyCost = costRead ? costEmptyLabel(costRead) : "—";
  const can = useCan();
  const href = useHref();
  const clientName = useClientName();
  const projects = useProjects(clientId);
  const listedEnvironments = useEnvironments();
  const environments = listedEnvironments.data ?? [];
  const today = todayISO();
  const from = startOfMonth(today);
  const projectCosts = useRepoQuery(["costs", "by-project", clientId, from, today], (r) =>
    r.costSummary({ from, to: today, groupBy: "project", clientId }),
  );
  const envCosts = useRepoQuery(["costs", "by-environment", clientId, from, today], (r) =>
    r.costSummary({ from, to: today, groupBy: "environment", clientId }),
  );
  const coverage = useRepoQuery(["resources", "classification-coverage", clientId], async (r) => {
    const [all, noProject, noEnv] = await Promise.all([
      r.listResources({ clientId, pageSize: 1 }),
      r.listResources({ clientId, projectIds: [UNASSIGNED], pageSize: 1 }),
      r.listResources({ clientId, environmentIds: [UNASSIGNED], pageSize: 1 }),
    ]);
    return { total: all.total, noProject: noProject.total, noEnv: noEnv.total };
  });
  const tile = useSourceTile({
    capability: "inventory",
    source: "Inventory",
    connections: useConnectionsLookup(clientId),
    isLoading: coverage.isLoading,
    error: coverage.error,
  });
  const [editingProject, setEditingProject] = useState<Project | "new" | null>(null);

  const projectColumns = useMemo<ColumnDef<Project>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Project",
        cell: ({ row: { original: p } }) => (
          <div className="flex items-center gap-2">
            <span
              aria-hidden
              className="size-2.5 shrink-0 rounded-full"
              style={{ background: p.color }}
            />
            <Link href={href(`/inventory?project=${p.id}`)} className="font-medium hover:underline">
              {p.name}
            </Link>
          </div>
        ),
      },
      ...(clientId
        ? []
        : [
            {
              id: "client",
              header: "Client",
              accessorFn: (p: Project) => clientName(p.clientId),
            } satisfies ColumnDef<Project>,
          ]),
      { accessorKey: "ownerName", header: "Owner", cell: ({ getValue }) => getValue() ?? "—" },
      {
        id: "mtd",
        header: "Spend this month",
        cell: ({ row }) => (
          <span className="tabular-nums">{amounts(projectCosts, row.original.id, emptyCost)}</span>
        ),
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        cell: ({ row }) => (
          <div className="flex justify-end">
            <ScopedViewsMenu
              name={row.original.name}
              clientId={row.original.clientId}
              projectId={row.original.id}
            />
            {can("projects.manage") && (
              <Button size="sm" variant="ghost" onClick={() => setEditingProject(row.original)}>
                Edit
              </Button>
            )}
          </div>
        ),
        meta: { className: "w-28 text-right" },
      },
    ],
    [clientId, clientName, href, can, projectCosts, emptyCost],
  );

  return (
    <>
      <PageHeader
        scoped="client"
        title="Projects & Environments"
        description="Group resources by workload and stage. A manual choice on a resource always wins over a rule."
        actions={
          can("projects.manage") && (
            <Button size="sm" onClick={() => setEditingProject("new")}>
              <Plus aria-hidden /> New project
            </Button>
          )
        }
      />
      <CostCoverageNotice clientId={clientId} />
      <div className={cn(TILE_GRID[3], "mb-4")}>
        <StatTile
          label="Resources"
          {...tile(coverage.data?.total ?? 0, undefined)}
          href={href("/inventory")}
        />
        <StatTile
          label="Without a project"
          {...tile(coverage.data?.noProject ?? 0, undefined, { brief: true })}
          tone={coverage.data?.noProject ? "warning" : "default"}
          href={href(`/inventory?project=${UNASSIGNED}`)}
        />
        <StatTile
          label="Without an environment"
          {...tile(coverage.data?.noEnv ?? 0, undefined, { brief: true })}
          tone={coverage.data?.noEnv ? "warning" : "default"}
          href={href(`/inventory?environment=${UNASSIGNED}`)}
        />
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader>
            <CardTitle>Projects</CardTitle>
          </CardHeader>
          <CardContent>
            {projects.error ? (
              <ErrorState error={projects.error} onRetry={() => void projects.refetch()} />
            ) : (
              <DataTable
                data={projects.data ?? []}
                filterKey={clientId ?? ""}
                columns={projectColumns}
                isLoading={projects.isLoading}
                getRowId={(p) => p.id}
                empty="No projects yet."
                dense
              />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Environments</CardTitle>
              <CardDescription>Shared by all clients. Spend this month.</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            {listedEnvironments.error ? (
              <ErrorState
                error={listedEnvironments.error}
                onRetry={() => void listedEnvironments.refetch()}
              />
            ) : listedEnvironments.isLoading ? (
              <LoadingBlock rows={4} />
            ) : null}
            <ul className="divide-y">
              {environments.map((e) => (
                <li key={e.id} className="flex items-center gap-3 py-1.5 text-sm">
                  <span
                    aria-hidden
                    className="size-2.5 rounded-full"
                    style={{ background: e.color }}
                  />
                  <Link
                    href={href(`/inventory?environment=${e.id}`)}
                    className="flex-1 font-medium hover:underline"
                  >
                    {e.name}
                  </Link>
                  <span className="text-muted-foreground tabular-nums">
                    {amounts(envCosts, e.id, emptyCost)}
                  </span>
                  <ScopedViewsMenu name={e.name} clientId={clientId} environmentId={e.id} />
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>
      <RulesCard />
      {editingProject && (
        <ProjectDialog
          project={editingProject === "new" ? null : editingProject}
          clientId={clientId}
          onClose={() => setEditingProject(null)}
        />
      )}
    </>
  );
}

function RulesCard() {
  const can = useCan();
  const { clientId } = useScope();
  const clientName = useClientName();
  const projects = useProjects();
  const environments = useEnvironments();
  const rules = useRepoQuery(["rules"], (r) => r.listClassificationRules());
  const [editing, setEditing] = useState<ClassificationRule | "new" | null>(null);
  const [deleting, setDeleting] = useState<ClassificationRule | null>(null);
  const [preview, setPreview] = useState<{
    changes: { id: string; project_id: string | null; environment_id: string | null }[];
    scanned: number;
    truncated: string | null;
  } | null>(null);
  const remove = useRepoMutation((r, id: string) => r.deleteClassificationRule(id), {
    success: "Rule deleted",
    invalidate: ["rules"],
    onSuccess: () => setDeleting(null),
  });
  const runPreview = useRepoMutation(
    async (r, _: void) => {
      const [res, subs, allRules] = await Promise.all([
        fetchAllResources(r, { clientId }),
        r.listSubscriptions(clientId),
        r.listClassificationRules(),
      ]);
      return {
        changes: planClassification(res.rows, allRules, subs),
        scanned: res.rows.length,
        truncated: res.truncated ? truncationNotice(res) : null,
      };
    },
    { onSuccess: (p) => setPreview(p) },
  );
  const apply = useRepoMutation(
    (r, changes: { id: string; project_id: string | null; environment_id: string | null }[]) =>
      r.applyClassification(changes),
    {
      success: (n) => `${pluralize(n, "resource")} reclassified`,
      invalidate: ["resources", "resource", "costs", "facets"],
      onSuccess: () => setPreview(null),
    },
  );
  /** The name, or why there is none: a list still loading or not loaded is not a missing name. */
  const nameIn = (
    list: { data?: readonly { id: string; name: string }[]; error: unknown },
    id: string,
  ) =>
    list.data
      ? (list.data.find((x) => x.id === id)?.name ?? "removed")
      : list.error
        ? "name not loaded"
        : "…";
  const sorted = sortRules(
    (rules.data ?? []).filter((r) => !clientId || !r.clientId || r.clientId === clientId),
  );

  return (
    <Card className="mt-4">
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <CardTitle>Classification rules</CardTitle>
          <CardDescription>
            Order: tag, resource group, subscription, name; the lower priority number first.
          </CardDescription>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => runPreview.mutate()}
            disabled={runPreview.isPending || !sorted.length}
          >
            <Wand2 aria-hidden /> {runPreview.isPending ? "Evaluating…" : "Preview changes"}
          </Button>
          {can("classification.manage") && (
            <Button size="sm" onClick={() => setEditing("new")}>
              <Plus aria-hidden /> New rule
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {preview && (
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-md border bg-muted/40 px-3 py-2 text-sm">
            <span>
              {preview.changes.length === 0
                ? `All ${formatNumber(preview.scanned)} resources already match the current rules.`
                : `${pluralize(preview.changes.length, "resource")} of ${formatNumber(preview.scanned)} would change project or environment.`}
              {preview.truncated && ` ${preview.truncated}`}
            </span>
            {preview.changes.length > 0 && can("classification.manage") && (
              <Button
                size="sm"
                onClick={() => apply.mutate(preview.changes)}
                disabled={apply.isPending}
              >
                <Play aria-hidden /> Apply
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>
              Dismiss
            </Button>
          </div>
        )}
        {rules.error ? (
          <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />
        ) : (
          <DataTable<ClassificationRule>
            data={sorted}
            filterKey={""}
            isLoading={rules.isLoading}
            getRowId={(r) => r.id}
            dense
            empty="No rules yet. Resources keep their manual assignments."
            columns={[
              {
                accessorKey: "name",
                header: "Rule",
                enableSorting: false,
                cell: ({ row: { original: r } }) => (
                  <div>
                    <span className="font-medium">{r.name}</span>
                    {!r.enabled && (
                      <Badge variant="muted" className="ml-2">
                        Disabled
                      </Badge>
                    )}
                    <p className="text-xs text-muted-foreground">
                      {r.clientId ? clientName(r.clientId) : "All clients"}
                    </p>
                  </div>
                ),
              },
              {
                id: "match",
                header: "When",
                enableSorting: false,
                cell: ({ row: { original: r } }) => (
                  <span>
                    {MATCH_TYPE_LABELS[r.matchType]}
                    {r.matchKey && <code className="mx-1 text-xs">{r.matchKey}</code>} matches{" "}
                    <code className="text-xs">{r.matchValue}</code>
                  </span>
                ),
              },
              {
                id: "assign",
                header: "Assigns",
                enableSorting: false,
                cell: ({ row: { original: r } }) =>
                  [
                    r.projectId && `Project: ${nameIn(projects, r.projectId)}`,
                    r.environmentId && `Environment: ${nameIn(environments, r.environmentId)}`,
                  ]
                    .filter(Boolean)
                    .join(" · "),
              },
              { accessorKey: "priority", header: "Priority", enableSorting: false },
              {
                id: "actions",
                header: () => <span className="sr-only">Actions</span>,
                enableSorting: false,
                meta: { className: "w-12 text-right" },
                cell: ({ row: { original: r } }) =>
                  can("classification.manage") && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${r.name}`}>
                          <MoreHorizontal aria-hidden />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setEditing(r)}>Edit</DropdownMenuItem>
                        <DropdownMenuItem
                          className="text-destructive"
                          onSelect={() => setDeleting(r)}
                        >
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ),
              },
            ]}
          />
        )}
      </CardContent>
      {editing && (
        <RuleDialog rule={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
      )}
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete rule “{deleting?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              Resources keep their current assignment until rules are applied again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleting && remove.mutate(deleting.id)}
            >
              Delete rule
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
