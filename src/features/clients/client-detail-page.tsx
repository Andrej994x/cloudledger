"use client";

import { cn } from "@/lib/utils";
import {
  Archive,
  ArchiveRestore,
  ExternalLink,
  Globe,
  LayoutDashboard,
  Mail,
  Pencil,
  Phone,
  Plus,
  User,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { TimeSeriesChart } from "@/components/shared/charts";
import { DataTable } from "@/components/shared/data-table";
import { CurrencyAmounts } from "@/components/shared/money";
import { PageHeader } from "@/components/shared/page-header";
import { StatTile, TILE_GRID } from "@/components/shared/stat-tile";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useClients,
  useConnections,
  useProjects,
  useRepoMutation,
  useRepoQuery,
  useSubscriptions,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { denseDailySeries, totalsByCurrency } from "@/lib/domain/costs";
import { useCostCoverage } from "@/features/shared/insights";
import {
  CostEmpty,
  CostIncompleteNote,
  CostUnavailable,
  useCostRead,
} from "@/features/shared/cost-read";
import { addDays, todayISO } from "@/lib/domain/dates";
import { formatCurrency, formatDate, relativeTime } from "@/lib/domain/format";
import { monitoredText } from "@/lib/domain/subscription-choice";
import type { Client, Project, Subscription } from "@/lib/domain/types";
import type { Permission } from "@/lib/permissions";
import { ConnectFirst, useNothingConnected } from "@/features/connections/connect-first";
import { connectPath } from "@/features/connections/connect-path";
import { ConnectionList } from "@/features/connections/connection-list";
import { ClientIdentityCard } from "@/features/identity/client-identity-card";
import { useCanConnect } from "@/features/identity/directories";
import { ProjectDialog } from "@/features/projects/project-dialog";
import { ConnectionsPending } from "@/features/shared/connections-lookup";
import {
  ForecastTileValue,
  forecastState,
  forecastTileHint,
  useForecast,
} from "@/features/shared/forecast";
import {
  GOVERNANCE_COUNTS,
  HEALTH_COUNTS,
  RecordCounts,
  SECURITY_COUNTS,
  useReportRecords,
  type Count,
} from "@/features/reports/report-c2c6";
import { ClientDialog } from "./client-dialog";
import { CountNotLoaded, NOT_LOADED_HINT } from "@/features/shared/read-coverage";
import { dataState } from "@/features/shared/data-state";
import type { TileCount } from "@/features/shared/tile-count";
import { useClientStats } from "./client-stats";

export function ClientDetailPage() {
  const { id } = useParams<{ id: string }>();
  const clients = useClients({ includeArchived: true });
  const client = clients.data?.find((c) => c.id === id);
  if (clients.error)
    return <ErrorState error={clients.error} onRetry={() => void clients.refetch()} />;
  if (clients.isLoading) return <LoadingBlock rows={8} />;
  if (!client)
    return (
      <EmptyState
        title="Client not found"
        description="It may have been removed, or you may not have access to it."
      />
    );
  return <ClientDetail client={client} />;
}

/**
 * Selects the whole client: the numbers here are the client's, so what they open must not stay
 * narrowed to another client, or to a subscription, project or environment chosen before.
 */
function useWholeClient(clientId: string) {
  const { setClientId, setRefinement } = useScope();
  return () => {
    setClientId(clientId);
    setRefinement({ subscriptionId: null, projectId: null, environmentId: null });
  };
}

function ClientDetail({ client: c }: { client: Client }) {
  const can = useCan();
  const href = useHref();
  const router = useRouter();
  const openForClient = useWholeClient(c.id);
  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const canConnect = useCanConnect() && !c.archivedAt;
  const nothing = useNothingConnected(c.id);
  // Numbers and charts come from Azure; without it there is nothing they could show.
  const noAzure = useConnections(c.id).data?.length === 0;
  const stats = useClientStats([c]);
  const s = stats.data?.get(c.id);
  // A failed read ends the waiting and is not a count.
  const pending = stats.error ? <CountNotLoaded /> : "…";
  const archive = useRepoMutation((r, archived: boolean) => r.archiveClient(c.id, archived), {
    success: (_r, archived) => (archived ? "Client archived" : "Client restored"),
    invalidate: ["clients"],
    onSuccess: () => setArchiving(false),
  });

  return (
    <>
      <PageHeader
        scoped={false}
        title={c.name}
        description={c.description ?? c.industry ?? undefined}
        actions={
          <>
            {!c.archivedAt && nothing === false && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  openForClient();
                  router.push(href("/"));
                }}
              >
                <LayoutDashboard aria-hidden /> Open dashboard
              </Button>
            )}
            {can("clients.manage") && (
              <>
                <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                  <Pencil aria-hidden /> Edit
                </Button>
                {c.archivedAt ? (
                  <Button size="sm" variant="outline" onClick={() => archive.mutate(false)}>
                    <ArchiveRestore aria-hidden /> Restore
                  </Button>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setArchiving(true)}>
                    <Archive aria-hidden /> Archive
                  </Button>
                )}
              </>
            )}
            {canConnect && nothing === false && (
              <Button asChild size="sm">
                <Link href={href(connectPath({ client: c.id }))}>
                  <Plus aria-hidden /> Add connection
                </Link>
              </Button>
            )}
          </>
        }
      />
      {c.archivedAt && (
        <p className="mb-4 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
          Archived {formatDate(c.archivedAt)}. Data is kept but the client is hidden from scopes and
          lists.
        </p>
      )}
      {nothing === null ? (
        <LoadingBlock rows={6} />
      ) : nothing ? (
        <div className="grid gap-4">
          {!c.archivedAt && <ConnectFirst clientId={c.id} />}
          <div className="grid gap-4 lg:grid-cols-2">
            <ContactCard client={c} />
            <ProjectsCard clientId={c.id} />
          </div>
        </div>
      ) : (
        <>
          {!noAzure && (
            <div className={cn(TILE_GRID[4], "mb-4")}>
              <StatTile
                label="Spend this month"
                value={
                  !s ? (
                    pending
                  ) : Object.keys(s.monthToDate).length === 0 ? (
                    <CostEmpty read={s.costRead} compact />
                  ) : (
                    <CurrencyAmounts totals={s.monthToDate} />
                  )
                }
                hint={
                  s && Object.keys(s.monthToDate).length > 0 ? (
                    <CostIncompleteNote read={s.costRead} withDetails={false} />
                  ) : stats.error ? (
                    NOT_LOADED_HINT
                  ) : undefined
                }
                state={dataState(
                  s?.costRead.connections.map((x) => x.read),
                  "Cost data",
                )}
                {...(can("costs.view") && { href: href("/costs"), onOpen: openForClient })}
              />
              <StatTile
                label="Resources"
                value={s ? shownValue(s.shown.resources) : pending}
                hint={s?.shown.resources.hint}
                state={dataState(s?.shown.resources.reads, "Inventory")}
                href={href("/inventory")}
                onOpen={openForClient}
              />
              <StatTile
                label="Open Defender findings"
                value={s ? shownValue(s.shown.findings) : pending}
                hint={
                  s
                    ? (s.shown.findings.hint ?? `${s.severeFindings} critical or high (Microsoft)`)
                    : undefined
                }
                state={dataState(s?.shown.findings.reads, "Microsoft Defender for Cloud")}
                tone={s && s.severeFindings > 0 ? "danger" : "default"}
                {...(can("security.view") && { href: href("/security"), onOpen: openForClient })}
              />
              <StatTile
                label="Open recommendations"
                value={s ? shownValue(s.shown.recommendations) : pending}
                hint={s?.shown.recommendations.hint}
                state={dataState(s?.shown.recommendations.reads, "Azure Advisor")}
                {...(can("recommendations.view") && {
                  href: href("/recommendations"),
                  onOpen: openForClient,
                })}
              />
            </div>
          )}
          <Tabs defaultValue="overview">
            <TabsList>
              <TabsTrigger value="overview">Overview</TabsTrigger>
              <TabsTrigger value="cloud">Connections &amp; subscriptions</TabsTrigger>
              <TabsTrigger value="projects">Projects</TabsTrigger>
            </TabsList>
            <TabsContent value="overview" className="mt-4 grid gap-4 lg:grid-cols-3">
              {!noAzure && <SpendCard clientId={c.id} />}
              <ContactCard client={c} />
              {!noAzure && <MicrosoftSummaryCard clientId={c.id} />}
              <ClientIdentityCard clientId={c.id} />
            </TabsContent>
            <TabsContent value="cloud" className="mt-4">
              <CloudCard clientId={c.id} />
            </TabsContent>
            <TabsContent value="projects" className="mt-4">
              <ProjectsCard clientId={c.id} />
            </TabsContent>
          </Tabs>
        </>
      )}
      {editing && <ClientDialog client={c} onClose={() => setEditing(false)} />}
      <AlertDialog open={archiving} onOpenChange={setArchiving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {c.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The client is hidden from lists and the client switcher. Its data, connections and
              history are kept, and you can restore it later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => archive.mutate(true)}>
              Archive client
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** A count, or in smaller type the word that stands for it. */
function shownValue(t: TileCount) {
  return t.value && /^\d/.test(t.value) ? (
    t.value
  ) : (
    <span className="text-base text-muted-foreground">{t.value}</span>
  );
}

function SpendCard({ clientId }: { clientId: string }) {
  const to = todayISO();
  const from = addDays(to, -29);
  const q = useRepoQuery(["costs", "client-daily", clientId, from, to], (r) =>
    r.costSummary({ from, to, groupBy: "day", clientId }),
  );
  const coverage = useCostCoverage(clientId).data ?? null;
  const costRead = useCostRead(clientId);
  const forecast = useForecast({ clientId, subscriptionId: null, narrowed: false });
  const totals = totalsByCurrency(q.data ?? []);
  const currencies = Object.keys(totals).sort((a, b) => totals[b]! - totals[a]!);
  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <div>
          <CardTitle>Daily spend, last 30 days</CardTitle>
        </div>
      </CardHeader>
      <CardContent className="grid gap-6">
        {q.error ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : q.isLoading || !coverage || !costRead ? (
          <ConnectionsPending clientId={clientId}>
            <LoadingBlock rows={4} />
          </ConnectionsPending>
        ) : currencies.length === 0 ? (
          <CostUnavailable read={costRead} />
        ) : (
          currencies.map((cur) => (
            <div key={cur}>
              <p className="mb-2 text-sm text-muted-foreground">
                {cur} · {formatCurrency(totals[cur]!, cur)} in 30 days
              </p>
              <TimeSeriesChart
                kind="bar"
                height={180}
                data={denseDailySeries(q.data ?? [], cur, from, to, coverage).map((p) => ({
                  date: p.date,
                  amount: p.amount,
                }))}
                series={[{ key: "amount", label: `Spend (${cur})` }]}
                format={(v) => formatCurrency(v, cur)}
                summary={`Daily ${cur} spend from ${from} to ${to}, totalling ${formatCurrency(totals[cur]!, cur)}.`}
              />
            </div>
          ))
        )}
        {currencies.length > 0 && <CostIncompleteNote read={costRead} />}
        <div className="grid gap-1 border-t pt-4 text-sm" data-testid="client-forecast">
          <p className="font-medium">Forecast, rest of month (Microsoft)</p>
          {forecast.isLoading ? (
            <LoadingBlock rows={1} />
          ) : (
            <>
              <ForecastTileValue forecast={forecast} />
              <p className="text-muted-foreground">{forecastTileHint(forecast)}</p>
              {forecastState(forecast)}
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * C6 (approved mapping §2): per-client summary of Microsoft facts — Defender plan settings,
 * role assignments, NonCompliant Policy records, failed Backup jobs and fired alerts. Counts of
 * records as returned, only for areas the user may view; a source not completely read shows
 * its read state instead of a number. No score.
 */
const CLIENT_COUNTS: { count: Count; permission: Permission }[] = [
  { count: SECURITY_COUNTS[0]!, permission: "security.view" },
  { count: SECURITY_COUNTS[2]!, permission: "security.view" },
  { count: GOVERNANCE_COUNTS[1]!, permission: "governance.view" },
  { count: HEALTH_COUNTS[1]!, permission: "monitoring.view" },
  { count: HEALTH_COUNTS[0]!, permission: "monitoring.view" },
];

function MicrosoftSummaryCard({ clientId }: { clientId: string }) {
  const can = useCan();
  const counts = CLIENT_COUNTS.filter((c) => can(c.permission)).map((c) => c.count);
  const sources = [...new Set(counts.map((c) => c.source))].filter((x) => x !== "alert");
  const q = useReportRecords(
    { client: clientId, subscription: null, project: null, environment: null },
    sources as Exclude<Count["source"], "alert">[],
    counts.some((c) => c.source === "alert"),
  );
  if (counts.length === 0) return null;
  return (
    <Card className="lg:col-span-3" data-testid="client-microsoft-summary">
      {/* The section of the reports starts with a line, which a card does not need. */}
      <CardContent className="[&>section]:border-0">
        {q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : q.isLoading || !q.data ? (
          <LoadingBlock rows={2} />
        ) : (
          <RecordCounts
            title="Microsoft records"
            note="Records as Microsoft returned them; not a score."
            data={q.data}
            counts={counts}
          />
        )}
      </CardContent>
    </Card>
  );
}

function ContactCard({ client: c }: { client: Client }) {
  const rows = [
    { icon: User, label: "Contact", value: c.contactName },
    {
      icon: Mail,
      label: "Email",
      value: c.contactEmail && <a href={`mailto:${c.contactEmail}`}>{c.contactEmail}</a>,
    },
    { icon: Phone, label: "Phone", value: c.contactPhone },
    {
      icon: Globe,
      label: "Website",
      value: c.website && (
        <a
          href={c.website}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1"
        >
          {c.website.replace(/^https?:\/\//, "")} <ExternalLink aria-hidden className="size-3" />
        </a>
      ),
    },
  ].filter((r) => r.value);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Details</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        {rows.length === 0 && <p className="text-muted-foreground">No contact details.</p>}
        <dl className="grid gap-2.5 empty:hidden">
          {rows.map(({ icon: Icon, label, value }) => (
            <div key={label} className="flex items-start gap-2">
              <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <dt className="sr-only">{label}</dt>
              <dd className="min-w-0 break-words [&_a]:text-primary [&_a]:underline-offset-2 hover:[&_a]:underline">
                {value}
              </dd>
            </div>
          ))}
        </dl>
        {c.tags.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {c.tags.map((t) => (
              <Badge key={t} variant="outline">
                {t}
              </Badge>
            ))}
          </div>
        )}
        {c.notes && (
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">Notes</p>
            <p className="whitespace-pre-wrap">{c.notes}</p>
          </div>
        )}
        <p className="text-xs text-muted-foreground">Client since {formatDate(c.createdAt)}</p>
      </CardContent>
    </Card>
  );
}

function CloudCard({ clientId }: { clientId: string }) {
  const connections = useConnections(clientId);
  const subs = useSubscriptions(clientId);
  const connName = new Map((connections.data ?? []).map((c) => [c.id, c.displayName]));
  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Connections</CardTitle>
        </CardHeader>
        <CardContent>
          <ConnectionList clientId={clientId} />
        </CardContent>
      </Card>
      {!!connections.data?.length && (
        <Card>
          <CardHeader>
            <CardTitle>Subscriptions</CardTitle>
          </CardHeader>
          <CardContent>
            {subs.error && !subs.data ? (
              <ErrorState error={subs.error} onRetry={() => void subs.refetch()} />
            ) : (
              <DataTable<Subscription>
                data={subs.data ?? []}
                filterKey={clientId}
                isLoading={subs.isLoading}
                dense
                getRowId={(s) => s.id}
                empty="No subscriptions discovered yet."
                columns={[
                  { accessorKey: "displayName", header: "Name" },
                  {
                    accessorKey: "externalId",
                    header: "Subscription ID",
                    cell: ({ getValue }) => <code className="text-xs">{String(getValue())}</code>,
                  },
                  {
                    id: "connection",
                    header: "Connection",
                    accessorFn: (s) => connName.get(s.connectionId) ?? "—",
                  },
                  {
                    accessorKey: "state",
                    header: "State",
                    cell: ({ getValue }) => getValue() ?? "—",
                  },
                  {
                    accessorKey: "isSelected",
                    header: "Synced",
                    cell: ({ row }) => monitoredText(row.original),
                  },
                  {
                    accessorKey: "lastSyncAt",
                    header: "Last sync",
                    cell: ({ getValue }) => relativeTime(getValue() as string | null),
                  },
                ]}
              />
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ProjectsCard({ clientId }: { clientId: string }) {
  const can = useCan();
  const href = useHref();
  const projects = useProjects(clientId);
  const openForClient = useWholeClient(clientId);
  const [editing, setEditing] = useState<Project | "new" | null>(null);
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <div>
          <CardTitle>Projects</CardTitle>
          <CardDescription>
            <Link
              href={href("/projects")}
              onClick={openForClient}
              className="text-primary underline underline-offset-2 hover:decoration-2"
            >
              Rules and environments
            </Link>
          </CardDescription>
        </div>
        {can("projects.manage") && (
          <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
            <Plus aria-hidden /> New project
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {projects.error ? (
          <ErrorState error={projects.error} onRetry={() => void projects.refetch()} />
        ) : projects.isLoading ? (
          <LoadingBlock rows={3} />
        ) : !projects.data?.length ? (
          <p className="text-sm text-muted-foreground">No projects for this client.</p>
        ) : (
          <ul className="divide-y">
            {projects.data.map((p) => (
              <li key={p.id} className="flex items-center gap-3 py-2.5 text-sm">
                <span
                  aria-hidden
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ background: p.color }}
                />
                <div className="min-w-0 flex-1">
                  <Link
                    href={href(`/inventory?project=${p.id}`)}
                    onClick={openForClient}
                    className="font-medium hover:underline"
                  >
                    {p.name}
                  </Link>
                  <p className="text-xs wrap-anywhere text-muted-foreground">
                    {[p.ownerName && `Owner: ${p.ownerName}`, p.description]
                      .filter(Boolean)
                      .join(" · ") || "No description"}
                  </p>
                </div>
                {can("projects.manage") && (
                  <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>
                    Edit
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {editing && (
        <ProjectDialog
          project={editing === "new" ? null : editing}
          clientId={clientId}
          onClose={() => setEditing(null)}
        />
      )}
    </Card>
  );
}
