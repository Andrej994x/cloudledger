"use client";

import { Cable, Plus, RefreshCw } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { ConnectionStatusBadge, SyncStatusBadge } from "@/components/shared/badges";
import { DataTable } from "@/components/shared/data-table";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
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
  useRefreshOnSyncFinished,
  useRepoMutation,
  useRepoQuery,
  useSubscriptions,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useQueryParam } from "@/lib/data/use-query-param";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { azureHealth } from "@/lib/domain/access-health";
import { formatDate, relativeTime } from "@/lib/domain/format";
import { connectionFreshness, type CapabilityFreshness } from "@/lib/domain/freshness";
import { sourceRead, type SourceRead } from "@/lib/domain/read-status";
import {
  AddDirectoryButton,
  FoundDirectories,
  useAzureDirectories,
} from "@/features/identity/directories";
import { SourceStateBadge } from "@/features/shared/capability-read-state";
import { DetailsPopover, StoredText } from "@/features/shared/read-details";
import { connectionStatusMessage, readableSummary } from "@/lib/domain/connection-state";
import { applicationPartner, isGraph, sameTenant } from "@/lib/domain/shared-application";
import { StartedCell } from "./started-cell";
import { AccessHealthLine, AccessHealthView } from "./access-health";
import { ApplicationSection } from "./application-section";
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
import { CapabilityFreshnessLine, ConnectionReadNotes } from "./freshness";
import { useNow } from "@/lib/data/use-now";
import { CredentialExpiry, credentialExpiryText } from "./credential-expiry";
import { activeJobOf, fullSyncBlocked, syncStateOf } from "./job-state";
import { SubscriptionStateBadge, SubscriptionStates } from "@/features/shared/subscription-state";

const AUTH_LABEL: Record<Connection["authMethod"], string> = {
  service_principal: "Service principal",
  multi_tenant_consent: "Multi-tenant app consent",
  synthetic: "Synthetic demo data",
};

/** Null while the list is not known, so that "none" is never shown for it. */
const visibleSubscriptions = (list: readonly Subscription[] | undefined, connectionId: string) =>
  list ? list.filter((s) => s.connectionId === connectionId).length : null;

export function ConnectionsPage() {
  const { clientId } = useScope();
  const { mode, organization } = useWorkspace();
  const can = useCan();
  const href = useHref();
  const clients = useClientMap();
  const connections = useConnections(clientId);
  const graph = useGraphConnections(clientId);
  const { found, failed, checked, kindOf } = useAzureDirectories(clientId);
  const allSubs = useSubscriptions(clientId);
  // Exact per-connection state from the database, polled fast while a job is queued or running
  // and otherwise once a minute, so a scheduled or automatic job that starts and finishes
  // between two looks is noticed (CX-C1-R-04, CX-C1-R2-03). The history list below is a
  // display of the newest jobs only; nothing on this page is derived from it.
  const states = useRepoQuery(["sync-states", clientId], (r) => r.getSyncStates(clientId), {
    refetchInterval: (q) =>
      q.state.data?.connections.some((c) => c.active.length > 0) ? 5_000 : 60_000,
  });
  const jobs = useRepoQuery(["sync-jobs", clientId], (r) =>
    r.listSyncJobs({ clientId, limit: 200 }),
  );
  useRefreshOnSyncFinished(states.data);
  const [selected, setSelected] = useQueryParam("connection");
  const sync = useRepoMutation((r, id: string) => r.requestSync(id), {
    success: "Synchronization queued",
    invalidate: ["sync-jobs", "sync-states", "connections", "graph-connections"],
  });
  const current = connections.data?.find((c) => c.id === selected) ?? null;
  const currentGraph = graph.data?.find((c) => c.id === selected) ?? null;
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

  return (
    <>
      <PageHeader
        scoped="client"
        title="Cloud connections"
        description="Read-only connections to client tenants: Azure, and optionally Microsoft Entra ID through Microsoft Graph. CloudLedger only reads; it never creates, changes or deletes anything there."
        actions={
          can("connections.manage") &&
          (mode === "live" ? (
            <Button size="sm" asChild>
              <Link href={href("/connections/new")}>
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
      <h2 className="mb-3 text-base font-semibold">Azure</h2>
      {connections.error ? (
        <ErrorState error={connections.error} onRetry={() => void connections.refetch()} />
      ) : connections.isLoading ? (
        <LoadingBlock rows={5} />
      ) : !connections.data?.length ? (
        <EmptyState
          icon={Cable}
          title="No Azure connection yet"
          description="Connect a client's Azure tenant with a read-only service principal or multi-tenant consent."
          action={
            can("connections.manage") &&
            mode === "live" && (
              <Button size="sm" asChild>
                <Link href={href("/connections/new?type=azure")}>Connect Azure</Link>
              </Button>
            )
          }
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {connections.data.map((c) => {
            const state = syncStateOf(states.data, c.id);
            const job = activeJobOf(state);
            const caps = CAPABILITIES.map((k) => c.capabilities[k]?.status ?? "unknown");
            const ok = caps.filter((s) => s === "available").length;
            const incomplete = caps.filter((s) => s === "partial").length;
            // S-3: the state of all capabilities, not only the latest job's message.
            const statusMessage = connectionStatusMessage(c);
            return (
              <Card key={c.id} className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => setSelected(c.id)}
                      className="text-left font-semibold wrap-anywhere hover:underline"
                    >
                      {c.displayName}
                    </button>
                    <p className="text-xs text-muted-foreground">
                      {clients.get(c.clientId)?.name} · {AUTH_LABEL[c.authMethod]}
                    </p>
                    <SubscriptionStates
                      subscriptions={(allSubs.data ?? []).filter((s) => s.connectionId === c.id)}
                      compact
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    {c.isSynthetic && <Badge variant="muted">Synthetic</Badge>}
                    <ConnectionStatusBadge status={c.status} />
                  </div>
                </div>
                <div className="mt-2 grid gap-1.5">
                  <AccessHealthLine
                    service="Azure"
                    health={azureHealth(c, visibleSubscriptions(allSubs.data, c.id))}
                  />
                  <ConnectionReadNotes
                    connection={c}
                    staleAfterHours={organization.settings.stale_after_hours}
                    message={statusMessage}
                  />
                </div>
                <dl className="mt-4 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                  <div>
                    <dt className="text-muted-foreground">Last sync attempt</dt>
                    <dd className="font-medium">
                      {state.lastFinished?.finishedAt
                        ? `${relativeTime(state.lastFinished.finishedAt)}, ${state.lastFinished.status}`
                        : c.lastSyncAt
                          ? relativeTime(c.lastSyncAt)
                          : "None yet"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Last successful sync</dt>
                    <dd
                      className="font-medium"
                      title="Complete or partial; each source's last complete read is in the details"
                    >
                      {c.lastSuccessfulSyncAt ? relativeTime(c.lastSuccessfulSyncAt) : "None yet"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Data sources</dt>
                    <dd className="font-medium">
                      {ok} of {CAPABILITIES.length} read completely
                      {incomplete > 0 && `, ${incomplete} in part`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Credential expires</dt>
                    <dd className="font-medium">{credentialExpiryText(c)}</dd>
                  </div>
                </dl>
                {job && (
                  <div className="mt-4">
                    <p className="mb-1 text-xs text-muted-foreground">
                      {job.status === "queued"
                        ? "Queued"
                        : `Syncing${job.stage ? `: ${job.stage}` : ""}`}
                    </p>
                    <Progress value={job.progress} aria-label="Sync progress" className="h-1.5" />
                  </div>
                )}
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => setSelected(c.id)}>
                    Details
                  </Button>
                  {can("sync.trigger") && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={
                        !states.data ||
                        fullSyncBlocked(state) ||
                        sync.isPending ||
                        c.status === "disabled"
                      }
                      onClick={() => sync.mutate(c.id)}
                    >
                      <RefreshCw
                        aria-hidden
                        className={job?.status === "running" ? "animate-spin" : undefined}
                      />{" "}
                      Sync now
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
      <div className="mt-8 mb-3 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="mb-1 text-base font-semibold">Microsoft Graph</h2>
          <p className="max-w-3xl text-sm text-muted-foreground">
            Optional. Users, groups and applications of Microsoft Entra ID. Each directory (tenant)
            has its own connection, credential and synchronization; if one fails, the others go on.
            Azure works without it.
          </p>
        </div>
        {!!graph.data?.length && <AddDirectoryButton clientId={clientId} />}
      </div>
      {graph.error ? (
        <ErrorState error={graph.error} onRetry={() => void graph.refetch()} />
      ) : graph.isLoading ? (
        <LoadingBlock rows={2} />
      ) : !graph.data?.length ? (
        <p className="rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground">
          {clientId
            ? "Microsoft Graph is not connected for this client."
            : "Microsoft Graph is not connected for any client."}{" "}
          {can("connections.manage") && mode === "live" && (
            <Link
              href={href("/connections/new")}
              className="font-medium text-primary hover:underline"
            >
              Connect Microsoft Graph
            </Link>
          )}
        </p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {graph.data.map((c) => (
            <GraphConnectionCard
              key={c.id}
              connection={c}
              client={clients.get(c.clientId)?.name ?? "Client"}
              kind={kindOf(c)}
              state={syncStateOf(states.data, c.id)}
              statesLoaded={!!states.data}
              // Only its own request holds a directory's button, never another directory's.
              syncing={sync.isPending && sync.variables === c.id}
              onSync={() => sync.mutate(c.id)}
              onOpen={() => setSelected(c.id)}
            />
          ))}
        </div>
      )}
      {graph.data && (found.length > 0 || failed || checked) && (
        <div className="mt-4">
          <FoundDirectories
            found={found}
            failed={failed}
            checked={checked}
            clientName={clientId ? undefined : (id) => clients.get(id)?.name ?? "Client"}
          />
        </div>
      )}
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
  const mine = (subs.data ?? []).filter((s) => s.connectionId === c.id);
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
        <AccessHealthView
          service="Azure"
          health={azureHealth(c, visibleSubscriptions(subs.data, c.id))}
        />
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
        <section>
          <h3 className="mb-2 font-medium">Subscriptions ({mine.length})</h3>
          {manageable && mine.length > 0 && (
            <p className="mb-2 text-xs text-muted-foreground">
              Only monitored subscriptions are synchronized. Excluding one keeps its existing data
              but stops updating it.
            </p>
          )}
          <ul className="grid gap-1.5">
            {mine.map((s) =>
              manageable ? (
                <SubscriptionToggle key={s.id} subscription={s} />
              ) : (
                <li key={s.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="font-medium wrap-anywhere">{s.displayName}</span>
                  {!s.isSelected && <Badge variant="muted">Excluded</Badge>}
                  <code className="min-w-0 text-xs break-all text-muted-foreground">
                    {s.externalId}
                  </code>
                </li>
              ),
            )}
          </ul>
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

function SubscriptionToggle({ subscription: s }: { subscription: Subscription }) {
  const id = `sub-${s.id}`;
  const toggle = useRepoMutation(
    (r, selected: boolean) => r.setSubscriptionSelected(s.id, selected),
    {
      success: (_, selected) =>
        selected ? `${s.displayName} will be synchronized` : `${s.displayName} excluded`,
      invalidate: ["subscriptions"],
    },
  );
  return (
    <li className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 pointer-coarse:min-h-10">
      <Checkbox
        id={id}
        checked={s.isSelected}
        disabled={toggle.isPending}
        onCheckedChange={(v) => toggle.mutate(v === true)}
      />
      <label htmlFor={id} className="min-w-0 font-medium wrap-anywhere max-sm:flex-1">
        {s.displayName}
      </label>
      <SubscriptionStateBadge state={s.state} />
      {!s.isSelected && <Badge variant="muted">Excluded</Badge>}
      <code className="min-w-0 text-xs break-all text-muted-foreground">{s.externalId}</code>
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
