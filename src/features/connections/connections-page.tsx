"use client";

import type { SyncJobSortField } from "@/lib/data/repository";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { SyncStatusBadge } from "@/components/shared/badges";
import { DataTable, useServerSorting, type ServerSorting } from "@/components/shared/data-table";
import { PageHeader } from "@/components/shared/page-header";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { HowDetectionWorks, useAzureDirectories } from "@/features/identity/directories";
import { StoredText } from "@/features/shared/read-details";
import {
  useClientMap,
  useConnections,
  useGraphConnections,
  useRepoMutation,
  usePagedQuery,
  useRepoQuery,
  useSubscriptions,
  useSyncStates,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useQueryParam } from "@/lib/data/use-query-param";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { readableSummary } from "@/lib/domain/connection-state";
import { applicationPartner, isGraph, sameTenant } from "@/lib/domain/shared-application";
import { groupByTenant } from "@/lib/domain/tenant-groups";
import type { Connection, GraphConnection, SyncJob } from "@/lib/domain/types";
import { AzureRow } from "./azure-row";
import { ConnectFirst } from "./connect-first";
import { connectDirectoryPath, connectPath } from "./connect-path";
import { AzureDetail, GraphDetail, type DetailTab } from "./connection-detail";
import { GraphRow } from "./graph-row";
import { knownSyncState, syncStateOf } from "./job-state";
import { StartedCell } from "./started-cell";
import {
  ClientSection,
  TenantSection,
  UnconfirmedSection,
  type ListState,
} from "./tenant-sections";

/** A list that failed on its first attempt does not hold back the other one. */
const listState = (q: { data?: unknown; isFetched: boolean; failureCount: number }): ListState =>
  q.data ? "ready" : q.isFetched || q.failureCount > 0 ? "failed" : "loading";

function ListError({
  title,
  error,
  onRetry,
}: {
  title: string;
  error: unknown;
  onRetry: () => void;
}) {
  return (
    <section aria-label={title} className="grid gap-2">
      <h2 className="text-base font-semibold">{title}</h2>
      <ErrorState error={error} onRetry={onRetry} />
    </section>
  );
}

export function ConnectionsPage() {
  const { clientId } = useScope();
  const { mode } = useWorkspace();
  const can = useCan();
  const href = useHref();
  const clients = useClientMap();
  const connections = useConnections(clientId);
  const graph = useGraphConnections(clientId);
  const { found, failed, checked, kindOf, linkOf } = useAzureDirectories(clientId);
  const allSubs = useSubscriptions(clientId);
  const states = useSyncStates(clientId);
  const [selected, setSelected] = useQueryParam("connection");
  const [view, setView] = useQueryParam("view");
  /** The part of the details that was asked for; null opens the one with work to do. */
  const [tab, setTab] = useState<DetailTab | null>(null);
  /**
   * "Azure + Entra ID" with two App Registrations, back from the administrator consent for
   * Azure: the connection whose client continues with Microsoft Graph. It stays after the
   * details are closed.
   */
  const [then, setThen] = useQueryParam("then");
  const sync = useRepoMutation((r, id: string) => r.requestSync(id), {
    success: "Sync queued",
    invalidate: ["sync-jobs", "sync-states", "connections", "graph-connections"],
  });
  const current = connections.data?.find((c) => c.id === selected) ?? null;
  const currentGraph = graph.data?.find((c) => c.id === selected) ?? null;
  const firstPart = (then && connections.data?.find((c) => c.id === then)) || null;
  // Unknown while the other list is loading or could not be read; never shown as "none".
  const applicationOf = (c: Connection | GraphConnection) => {
    const others: readonly (Connection | GraphConnection)[] | undefined = isGraph(c)
      ? connections.data
      : graph.data;
    const partner = others && applicationPartner(c, others);
    return {
      partner,
      separate: !partner && !!others?.some((o) => sameTenant(c, o) && o.status !== "disabled"),
    };
  };

  const azureList = listState(connections);
  const graphList = listState(graph);
  // The tenant of an Azure connection is a section of its own already.
  const detected = found.filter((d) => d.kind !== "azure");
  const clientName = (id: string) => clients.get(id)?.name ?? "Client";
  const groups = groupByTenant(connections.data ?? [], graph.data ?? [], detected).sort((a, b) =>
    clientName(a.clientId).localeCompare(clientName(b.clientId)),
  );
  const counts = useRepoQuery(
    ["directory", "counts", clientId],
    (r) => r.directoryCounts(clientId),
    { enabled: can("identity.view") && !!graph.data?.length },
  );
  const names = new Map((connections.data ?? []).map((c) => [c.id, c.displayName]));
  const open = (id: string, part: DetailTab | null = null) => {
    setTab(part);
    setSelected(id);
  };
  const close = () => {
    setTab(null);
    setSelected(null);
  };
  const rowProps = (c: Connection | GraphConnection, of: string, note?: ReactNode) => ({
    of,
    note,
    state: knownSyncState(states, c.id),
    // Only its own request holds a connection's button, never another one's.
    syncing: sync.isPending && sync.variables === c.id,
    onSync: () => sync.mutate(c.id),
    onOpen: (part?: DetailTab) => open(c.id, part),
  });
  const azureRow = (c: Connection, of: string, note?: ReactNode) => (
    <AzureRow
      key={c.id}
      connection={c}
      subscriptions={allSubs.data}
      subscriptionsFailed={!!allSubs.error}
      names={names}
      {...rowProps(c, of, note)}
    />
  );
  const graphRow = (c: GraphConnection, of: string, note?: ReactNode) => (
    <GraphRow
      key={c.id}
      connection={c}
      counts={can("identity.view") ? (counts.error ? "failed" : counts.data?.get(c.id)) : undefined}
      {...rowProps(c, of, note)}
    />
  );
  const canAdd = can("connections.manage") && mode === "live";
  const detail = (c: Connection | GraphConnection) => ({
    ...applicationOf(c),
    state: syncStateOf(states.data, c.id),
    sync: knownSyncState(states, c.id),
    manageable: canAdd && !c.isSynthetic,
    tab,
    onTab: setTab,
    onRemoved: close,
  });
  const loading = azureList === "loading" || graphList === "loading";
  const nothing = groups.length === 0 && azureList === "ready" && graphList === "ready";
  // Also when a list failed: the history can say more about it.
  const tabs =
    !!connections.data?.length ||
    !!graph.data?.length ||
    azureList === "failed" ||
    graphList === "failed";

  const list = (
    <div className="grid gap-6">
      {groups.length === 0 && loading ? (
        <LoadingBlock rows={6} />
      ) : (
        groups.map((g) => (
          <ClientSection key={g.clientId} clientId={g.clientId} client={clients.get(g.clientId)}>
            {g.tenants.map((t) => (
              <TenantSection
                key={t.tenantId}
                group={t}
                link={linkOf(t.clientId, t.tenantId)}
                kind={
                  t.graph[0] ? kindOf(t.graph[0]) : (linkOf(t.clientId, t.tenantId)?.kind ?? null)
                }
                azure={azureList}
                graph={graphList}
                azureRow={azureRow}
                graphRow={graphRow}
              />
            ))}
            <UnconfirmedSection {...g.unconfirmed} azureRow={azureRow} graphRow={graphRow} />
          </ClientSection>
        ))
      )}
      {groups.length > 0 && (failed || checked) && (
        <div
          className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground"
          data-testid="discovery-note"
        >
          {failed
            ? "Further directories in Azure could not be checked."
            : `${detected.length || "No"} further ${detected.length === 1 ? "directory" : "directories"} detected in Azure.`}
          <HowDetectionWorks />
        </div>
      )}
    </div>
  );

  return (
    <>
      <PageHeader
        scoped="client"
        title="Cloud connections"
        description="Azure and Microsoft Graph per client and tenant. Read-only."
        actions={
          can("connections.manage") &&
          // The empty state has the same action.
          !(nothing && canAdd) &&
          (canAdd ? (
            <Button size="sm" asChild>
              <Link href={href(connectPath({ client: clientId }))}>
                <Plus aria-hidden /> Add connection
              </Link>
            </Button>
          ) : (
            <Button
              size="sm"
              onClick={() =>
                toast.info("Not available in the public demo", {
                  description:
                    "Connecting a real tenant needs an account. The demo never touches real cloud credentials.",
                })
              }
            >
              <Plus aria-hidden /> Add connection
            </Button>
          ))
        }
      />
      <div className="grid gap-6">
        {firstPart && canAdd && (
          <section
            aria-label="Next: Microsoft Entra ID"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4 text-sm"
          >
            <p className="min-w-0">
              <span className="font-medium">Next: Microsoft Entra ID.</span>{" "}
              <span className="text-muted-foreground">It uses its own App Registration.</span>
            </p>
            <span className="flex flex-wrap gap-2">
              <Button size="sm" asChild>
                <Link href={href(connectDirectoryPath(firstPart.clientId))}>
                  Connect Microsoft Entra ID
                </Link>
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setThen(null)}>
                Not now
              </Button>
            </span>
          </section>
        )}
        {connections.error && (
          <ListError
            title="Azure connections"
            error={connections.error}
            onRetry={() => void connections.refetch()}
          />
        )}
        {graph.error && (
          <ListError
            title="Microsoft Graph connections"
            error={graph.error}
            onRetry={() => void graph.refetch()}
          />
        )}
        {nothing ? (
          <ConnectFirst clientId={clientId} />
        ) : tabs ? (
          <Tabs
            value={view === "history" ? "history" : "connections"}
            onValueChange={(v) => setView(v === "history" ? v : null)}
          >
            <TabsList>
              <TabsTrigger value="connections">Connections</TabsTrigger>
              <TabsTrigger value="history">Sync history</TabsTrigger>
            </TabsList>
            <TabsContent value="connections">{list}</TabsContent>
            <TabsContent value="history">
              <History connections={[...(connections.data ?? []), ...(graph.data ?? [])]} />
            </TabsContent>
          </Tabs>
        ) : (
          list
        )}
      </div>
      <Sheet open={!!current || !!currentGraph} onOpenChange={(o) => !o && close()}>
        <SheetContent className="w-full sm:max-w-2xl">
          {current && <AzureDetail key={current.id} connection={current} {...detail(current)} />}
          {currentGraph && (
            <GraphDetail
              key={currentGraph.id}
              connection={currentGraph}
              {...detail(currentGraph)}
            />
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}

/** The newest jobs, only to look at; nothing on the page is derived from them. */
function History({ connections }: { connections: Pick<Connection, "id" | "displayName">[] }) {
  const { clientId } = useScope();
  const { sort, serverSorting } = useServerSorting<SyncJobSortField>({
    field: "createdAt",
    desc: true,
  });
  const jobs = usePagedQuery(["sync-jobs", clientId, sort], (r, at) =>
    r.listSyncJobs({ clientId, sort, ...at }),
  );
  if (jobs.error) return <ErrorState error={jobs.error} onRetry={() => void jobs.refetch()} />;
  if (jobs.data?.total === 0)
    return (
      <p className="py-6 text-sm text-muted-foreground">
        No syncs yet. The first one appears here as soon as it is queued.
      </p>
    );
  return <JobsTable jobs={jobs} connections={connections} serverSorting={serverSorting} />;
}

function JobsTable({
  jobs,
  connections,
  serverSorting,
}: {
  serverSorting: ServerSorting;
  jobs: ReturnType<typeof usePagedQuery<SyncJob>>;
  connections: Pick<Connection, "id" | "displayName">[];
}) {
  const name = new Map(connections.map((c) => [c.id, c.displayName]));
  return (
    <DataTable<SyncJob>
      data={jobs.rows}
      isLoading={jobs.isLoading}
      busy={jobs.busy}
      pagination={jobs.pagination}
      serverSorting={serverSorting}
      caption="Syncs"
      getRowId={(j) => j.id}
      dense
      empty="No syncs yet."
      columns={[
        {
          accessorKey: "createdAt",
          header: "Started",
          // A job that has not started shows no start time (CBD-29); a queued one says when it
          // may run.
          cell: ({ row }) => <StartedCell job={row.original} />,
        },
        {
          id: "connection",
          header: "Connection",
          accessorFn: (j) => name.get(j.connectionId) ?? "—",
          meta: { className: "min-w-44" },
        },
        {
          accessorKey: "kind",
          header: "Kind",
          cell: ({ getValue }) => (
            <span className="whitespace-nowrap capitalize">
              {getValue() === "identity" ? "Microsoft Entra ID" : String(getValue())}
            </span>
          ),
        },
        {
          accessorKey: "trigger",
          header: "Trigger",
          cell: ({ getValue }) => <span className="capitalize">{String(getValue())}</span>,
        },
        {
          accessorKey: "status",
          header: "Status",
          cell: ({ row }) => <SyncStatusBadge status={row.original.status} />,
        },
        {
          id: "duration",
          header: "Duration",
          enableSorting: false,
          accessorFn: (j) =>
            j.startedAt && j.finishedAt ? Date.parse(j.finishedAt) - Date.parse(j.startedAt) : -1,
          cell: ({ getValue }) => {
            const ms = getValue() as number;
            return ms < 0
              ? "—"
              : ms < 60_000
                ? `${Math.round(ms / 1000)} s`
                : `${Math.round(ms / 60_000)} min`;
          },
        },
        {
          accessorKey: "errorSummary",
          header: "Notes",
          enableSorting: false,
          cell: ({ getValue }) => (
            <StoredText
              text={readableSummary((getValue() as string | null) ?? "")}
              original={getValue() as string | null}
              title="Note as stored"
              className="max-w-md min-w-48 text-xs text-muted-foreground"
            />
          ),
        },
      ]}
    />
  );
}
