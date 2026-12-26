"use client";

import { Cable, Plus } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { ConnectionStatusBadge, SyncStatusBadge } from "@/components/shared/badges";
import { DataTable } from "@/components/shared/data-table";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  useClientMap,
  useConnections,
  useGraphConnections,
  useRepoMutation,
  useRepoQuery,
  useSubscriptions,
  useSyncStates,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useQueryParam } from "@/lib/data/use-query-param";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { azureHealth } from "@/lib/domain/access-health";
import { DISCOVERY_LIMIT } from "@/lib/domain/customer-directories";
import { subscriptionCounts } from "@/lib/domain/subscription-choice";
import { groupByTenant } from "@/lib/domain/tenant-groups";
import { formatDate } from "@/lib/domain/format";
import { connectionFreshness, type CapabilityFreshness } from "@/lib/domain/freshness";
import { sourceRead, type SourceRead } from "@/lib/domain/read-status";
import { useAzureDirectories } from "@/features/identity/directories";
import { SourceStateBadge } from "@/features/shared/capability-read-state";
import { DetailsPopover, StoredText } from "@/features/shared/read-details";
import { readableSummary } from "@/lib/domain/connection-state";
import { applicationPartner, isGraph, sameTenant } from "@/lib/domain/shared-application";
import { StartedCell } from "./started-cell";
import { AccessHealthView } from "./access-health";
import { ApplicationSection } from "./application-section";
import { AUTH_LABEL, AzureConnectionCard } from "./azure-connection-card";
import { connectDirectoryPath, connectPath } from "./connect-path";
import { ConnectionManagement } from "./connection-management";
import { GraphConnectionCard, GraphConnectionDetail } from "./graph-status";
import {
  CAPABILITIES,
  type Connection,
  type ConnectionSyncState,
  type GraphConnection,
  type Subscription,
  type SyncJob,
} from "@/lib/domain/types";
import {
  CAPABILITY_COUNT_UNIT,
  CAPABILITY_LABELS,
  CONNECTION_CHECK_NOTE,
  SYNC_KIND_LABEL,
} from "./capability-status";
import { CapabilityFreshnessLine } from "./freshness";
import { useNow } from "@/lib/data/use-now";
import { CredentialExpiry } from "./credential-expiry";
import { syncStateOf } from "./job-state";
import { SubscriptionChoice } from "./subscription-choice";
import {
  ClientSection,
  TenantSection,
  UnconfirmedSection,
  type ListState,
} from "./tenant-sections";

/** A list that failed on its first attempt does not hold back the other one. */
const listState = (q: { data?: unknown; error: unknown; failureCount: number }): ListState =>
  q.data ? "ready" : q.error || q.failureCount > 0 ? "failed" : "loading";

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

/** Null while the list is not known, so that "none" is never shown for it. */
const countsOf = (list: readonly Subscription[] | undefined, connectionId: string) =>
  list ? subscriptionCounts(list.filter((s) => s.connectionId === connectionId)) : null;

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
  // The history list below is a display of the newest jobs only; nothing on this page is derived
  // from it.
  const states = useSyncStates(clientId);
  const jobs = useRepoQuery(["sync-jobs", clientId], (r) =>
    r.listSyncJobs({ clientId, limit: 200 }),
  );
  const [selected, setSelected] = useQueryParam("connection");
  /**
   * "Both" with two App Registrations, back from the administrator consent for Azure: the
   * connection whose client continues with a directory. It stays after the details are closed.
   */
  const [then, setThen] = useQueryParam("then");
  const sync = useRepoMutation((r, id: string) => r.requestSync(id), {
    success: "Synchronization queued",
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
  const cardProps = (c: Connection | GraphConnection, note?: ReactNode) => ({
    state: syncStateOf(states.data, c.id),
    statesLoaded: !!states.data,
    // Only its own request holds a connection's button, never another one's.
    syncing: sync.isPending && sync.variables === c.id,
    onSync: () => sync.mutate(c.id),
    onOpen: () => setSelected(c.id),
    note,
  });
  const azureCard = (c: Connection, note?: ReactNode) => (
    <AzureConnectionCard
      key={c.id}
      connection={c}
      subscriptions={allSubs.data}
      subscriptionsFailed={!!allSubs.error}
      names={names}
      {...cardProps(c, note)}
    />
  );
  const graphCard = (c: GraphConnection, note?: ReactNode) => (
    <GraphConnectionCard
      key={c.id}
      connection={c}
      counts={can("identity.view") ? (counts.error ? "failed" : counts.data?.get(c.id)) : undefined}
      {...cardProps(c, note)}
    />
  );

  return (
    <>
      <PageHeader
        scoped="client"
        title="Cloud connections"
        description="Each client with its Microsoft Entra tenants: Azure subscriptions and, optionally, Microsoft Graph, each with its own state. CloudLedger only reads; it never creates, changes or deletes anything there."
        actions={
          can("connections.manage") &&
          (mode === "live" ? (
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
      <div className="grid gap-8">
        {firstPart && can("connections.manage") && mode === "live" && (
          <section
            aria-label="Part 2 of 2: the directory"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4 text-sm"
          >
            <p className="min-w-0">
              <span className="font-medium">Part 2 of 2: the directory.</span>{" "}
              <span className="text-muted-foreground">
                Azure is done or waits for a role. The directory follows with its own App
                Registration.
              </span>
            </p>
            <span className="flex flex-wrap gap-2">
              <Button size="sm" asChild>
                <Link href={href(connectDirectoryPath(firstPart.clientId))}>
                  Continue with the directory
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
        {groups.length === 0 && (azureList === "loading" || graphList === "loading") ? (
          <LoadingBlock rows={6} />
        ) : groups.length === 0 ? (
          azureList === "ready" &&
          graphList === "ready" && (
            <EmptyState
              icon={Cable}
              title={clientId ? "Nothing is connected for this client" : "No connection yet"}
              description="Connect a client's Azure subscriptions, its Microsoft Entra directory, or both. Everything is read-only."
              action={
                can("connections.manage") &&
                mode === "live" && (
                  <Button size="sm" asChild>
                    <Link href={href(connectPath({ client: clientId }))}>Add connection</Link>
                  </Button>
                )
              }
            />
          )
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
                  azureCard={azureCard}
                  graphCard={graphCard}
                />
              ))}
              <UnconfirmedSection {...g.unconfirmed} azureCard={azureCard} graphCard={graphCard} />
            </ClientSection>
          ))
        )}
        {groups.length > 0 && (failed || checked) && (
          <p className="text-xs text-muted-foreground" data-testid="discovery-note">
            {failed
              ? "Whether Azure names further directories could not be checked."
              : `${detected.length ? "" : "No further directory was found in the Azure inventory. "}${DISCOVERY_LIMIT}`}
          </p>
        )}
      </div>
      <Card className="mt-6">
        <CardHeader>
          <div>
            <CardTitle>Synchronization history</CardTitle>
            <CardDescription>
              Most recent first. Partial runs keep the data that did succeed.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <JobsTable
            jobs={jobs.data ?? []}
            loading={jobs.isLoading}
            connections={[...(connections.data ?? []), ...(graph.data ?? [])]}
          />
        </CardContent>
      </Card>
      <Sheet open={!!current || !!currentGraph} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          {current && (
            <ConnectionDetail
              connection={current}
              {...applicationOf(current)}
              state={syncStateOf(states.data, current.id)}
              manageable={mode === "live" && can("connections.manage") && !current.isSynthetic}
              onRemoved={() => setSelected(null)}
            />
          )}
          {currentGraph && (
            <GraphConnectionDetail
              connection={currentGraph}
              {...applicationOf(currentGraph)}
              state={syncStateOf(states.data, currentGraph.id)}
              manageable={mode === "live" && can("connections.manage") && !currentGraph.isSynthetic}
              onRemoved={() => setSelected(null)}
            />
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}

function JobsTable({
  jobs,
  loading,
  connections,
}: {
  jobs: SyncJob[];
  loading: boolean;
  connections: Pick<Connection, "id" | "displayName">[];
}) {
  const name = new Map(connections.map((c) => [c.id, c.displayName]));
  return (
    <DataTable<SyncJob>
      data={jobs}
      isLoading={loading}
      getRowId={(j) => j.id}
      dense
      pageSize={15}
      empty="No synchronizations yet."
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
        },
        {
          accessorKey: "kind",
          header: "Kind",
          cell: ({ getValue }) => (
            <span className="capitalize">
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

function ConnectionDetail({
  connection: c,
  partner,
  separate,
  state,
  manageable,
  onRemoved,
}: {
  connection: Connection;
  partner: GraphConnection | Connection | null | undefined;
  separate: boolean;
  state: ConnectionSyncState;
  manageable: boolean;
  onRemoved: () => void;
}) {
  const subs = useSubscriptions(c.clientId);
  const { organization } = useWorkspace();
  const staleAfterHours = organization.settings.stale_after_hours;
  const now = useNow();
  const freshness = connectionFreshness(c, now, staleAfterHours);
  const sources = CAPABILITIES.map((k) => ({
    read: sourceRead(c, k, now, staleAfterHours),
    freshness: freshness.byCapability[k],
  }));
  const groups = {
    attention: sources.filter((x) => x.read.state !== "complete" && x.read.state !== "not_read"),
    complete: sources.filter((x) => x.read.state === "complete"),
    unread: sources.filter((x) => x.read.state === "not_read"),
  };
  const counts = countsOf(subs.data, c.id);
  const last = state.lastFinished;
  return (
    <>
      <SheetHeader>
        <SheetTitle>{c.displayName}</SheetTitle>
        <SheetDescription>{AUTH_LABEL[c.authMethod]} · read-only access</SheetDescription>
      </SheetHeader>
      <div className="grid gap-6 px-5 pt-4 pb-6 text-sm">
        <dl className="grid grid-cols-2 gap-3">
          <Detail label="Status" value={<ConnectionStatusBadge status={c.status} />} />
          <Detail
            label="Tenant"
            value={c.externalTenantName ?? c.externalTenantId ?? "—"}
            mono={!c.externalTenantName}
          />
          <Detail label="Application (client) ID" value={c.applicationId ?? "—"} mono />
          <Detail label="Last validated" value={formatDate(c.lastValidatedAt, { time: true })} />
          <Detail
            label="Last sync finished"
            value={
              last ? (
                <>
                  {formatDate(last.finishedAt, { time: true })}
                  <span className="text-muted-foreground">
                    {" "}
                    · {SYNC_KIND_LABEL[last.kind]} · {last.status}
                  </span>
                </>
              ) : (
                formatDate(c.lastSyncAt, { time: true })
              )
            }
          />
          <Detail
            label="Last successful sync"
            value={formatDate(c.lastSuccessfulSyncAt, { time: true })}
            hint="Complete or partial; see each capability's last complete result"
          />
          <Detail label="Connected" value={formatDate(c.createdAt)} />
          <div className="col-span-2 min-w-0">
            <dt className="text-xs text-muted-foreground">Credential expires</dt>
            <dd>
              <CredentialExpiry connection={c} partner={partner} />
            </dd>
          </div>
        </dl>
        <AccessHealthView service="Azure" health={azureHealth(c, counts)} />
        {/* Before the sources, because it decides what they read. */}
        <section aria-labelledby="connection-subscriptions">
          <h3 id="connection-subscriptions" className="mb-2 font-medium">
            Subscriptions{counts && ` (${counts.total})`}
          </h3>
          <SubscriptionChoice
            connectionId={c.id}
            clientId={c.clientId}
            state={state}
            manageable={manageable}
          />
        </section>
        <section>
          <h3 className="mb-2 font-medium">Data sources</h3>
          <p className="mb-3 text-xs text-muted-foreground">
            A source is stale when its last complete read is older than {staleAfterHours} hours
            (organization setting), whether or not a synchronization runs.
          </p>
          <div className="grid gap-4">
            <SourceGroup title="Needs attention" sources={groups.attention} {...{ c, state }} />
            <SourceGroup
              title="Read completely"
              sources={groups.complete}
              collapsed
              {...{ c, state }}
            />
            <SourceGroup title="Not read yet" sources={groups.unread} collapsed {...{ c, state }} />
          </div>
        </section>
        <ApplicationSection connection={c} {...{ partner, separate, manageable }} />
        {manageable && (
          <ConnectionManagement connection={c} partner={partner} onRemoved={onRemoved} />
        )}
        <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
          Credentials are encrypted at rest (AES-256-GCM) and never shown again after they are
          saved. CloudLedger only reads from Azure.
        </p>
      </div>
    </>
  );
}

interface SourceEntry {
  read: SourceRead;
  freshness: CapabilityFreshness | undefined;
}

/** Sources in the same situation; the ones that need nothing are folded, with their number. */
function SourceGroup({
  title,
  sources,
  collapsed = false,
  c,
  state,
}: {
  title: string;
  sources: SourceEntry[];
  collapsed?: boolean;
  c: Connection;
  state: ConnectionSyncState;
}) {
  if (!sources.length) return null;
  const heading = `${title} (${sources.length})`;
  const list = (
    <ul className="mt-2 grid gap-3">
      {sources.map((x) => (
        <SourceRow key={x.read.capability} source={x} c={c} state={state} />
      ))}
    </ul>
  );
  return collapsed ? (
    <details>
      <summary className="cursor-pointer text-sm font-medium">{heading}</summary>
      {list}
    </details>
  ) : (
    <div>
      <h4 className="text-sm font-medium">{heading}</h4>
      {list}
    </div>
  );
}

function SourceRow({
  source: { read, freshness },
  c,
  state,
}: {
  source: SourceEntry;
  c: Connection;
  state: ConnectionSyncState;
}) {
  const k = read.capability;
  const cap = c.capabilities[k];
  const own = state.capabilities[k];
  const run = own?.lastRead?.result;
  const skipped = own?.skipped?.result;
  const retry = cap?.status !== "available" ? own?.retry : undefined;
  // Every stored message, unchanged and once.
  const messages = [
    ...new Set([cap?.message, run?.message, skipped?.message].filter((m): m is string => !!m)),
  ];
  return (
    <li className="grid gap-0.5 text-xs text-muted-foreground" data-testid={`source-${k}`}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-foreground">
        {CAPABILITY_LABELS[k]}
        <SourceStateBadge state={read.state} />
      </p>
      {read.reason && <p>{read.reason}</p>}
      {cap?.source === "connection_check" && <p>{CONNECTION_CHECK_NOTE}</p>}
      <CapabilityFreshnessLine f={freshness} />
      {read.lastAttemptAt && read.lastAttemptAt !== read.lastCompleteAt && (
        <p>Last attempt {formatDate(read.lastAttemptAt, { time: true })}</p>
      )}
      {run?.count != null && (
        <p>
          Last read returned {run.count} {CAPABILITY_COUNT_UNIT[k]}
        </p>
      )}
      {skipped && <p>Not read in the latest run</p>}
      {retry && (
        <p>Automatic retry queued, not before {formatDate(retry.runAfter, { time: true })}</p>
      )}
      {messages.length > 0 && (
        <DetailsPopover title={CAPABILITY_LABELS[k]}>
          <p className="mb-1 font-medium">Technical message</p>
          {messages.map((m) => (
            <p
              key={m}
              className="mb-1.5 font-mono text-xs leading-relaxed wrap-anywhere"
              data-testid="read-message"
            >
              {m}
            </p>
          ))}
        </DetailsPopover>
      )}
    </li>
  );
}

function Detail({
  label,
  value,
  mono,
  hint,
}: {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
  hint?: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground" title={hint}>
        {label}
      </dt>
      <dd className={mono ? "font-mono text-xs break-all" : undefined}>{value}</dd>
    </div>
  );
}
