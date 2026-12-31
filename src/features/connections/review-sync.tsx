"use client";

import { CheckCircle2, CircleDashed, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { CopyId } from "@/components/shared/copy-id";
import { LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import {
  useConnections,
  useGraphConnections,
  useRepoMutation,
  useSyncStates,
} from "@/lib/data/hooks";
import { useCan } from "@/lib/data/workspace-context";
import {
  azureSourcesHealth,
  graphSourcesHealth,
  type AccessHealth,
} from "@/lib/domain/access-health";
import { subscriptionsText } from "@/lib/domain/subscription-choice";
import { readElsewhere } from "@/lib/domain/tenant-groups";
import type { Client, Connection, Subscription } from "@/lib/domain/types";
import { AccessHealthView } from "./access-health";
import { CapabilityCheckList } from "./capability-status";
import type { Outcome } from "./connect-auth";
import { GraphCheckList, PermissionCheckView } from "./graph-status";
import { knownSyncState } from "./job-state";
import {
  ChoiceFields,
  isReading,
  LATER,
  LookAgain,
  NoSubscriptions,
  requestSyncs,
  RunningNote,
  sayQueued,
  useChoice,
  useConnectionSubscriptions,
} from "./subscription-choice";

/**
 * Step 3: what Microsoft answered, what will be read, and the one action that starts reading.
 * The connections are stored already; leaving this page starts nothing.
 */
export function ReviewSync({ client, outcome }: { client: Client; outcome: Outcome }) {
  const { azure, graph } = outcome;
  const states = useSyncStates(client.id);
  const chooses = azure?.connected && azure.next !== "sync";
  const azureId = azure?.connected ? azure.connectionId : null;
  const graphId = graph?.connected ? graph.connectionId : null;
  const rest = (
    <>
      {azure && (
        <Service title="Azure" side={azure} health={healthOf(azure, "azure")}>
          {azure.connected && azure.capabilities && (
            <Expand title="Access per source">
              <CapabilityCheckList capabilities={azure.capabilities} />
            </Expand>
          )}
        </Service>
      )}
      {graph && (
        <Service title="Microsoft Graph" side={graph} health={healthOf(graph, "graph")}>
          {graph.connected && (
            <Expand title="Access per list">
              <div className="grid gap-4">
                <GraphCheckList capabilities={graph.sources} />
                <PermissionCheckView check={graph.permissions} />
              </div>
            </Expand>
          )}
        </Service>
      )}
    </>
  );
  const state = azureId ? knownSyncState(states, azureId) : undefined;
  if (chooses && azureId)
    return (
      <WithChoice client={client} azureId={azureId} graphId={graphId} state={state}>
        {rest}
      </WithChoice>
    );
  return (
    <Start client={client} azureId={azureId} graphId={graphId}>
      {rest}
    </Start>
  );
}

function healthOf(side: NonNullable<Outcome["azure"] | Outcome["graph"]>, of: "azure" | "graph") {
  if (!side.connected) return side.health ?? null;
  return of === "graph" && "sources" in side
    ? graphSourcesHealth(side.sources, side.permissions)
    : "subscriptions" in side
      ? azureSourcesHealth(side.capabilities, side.subscriptions)
      : null;
}

const CARD = "grid min-w-0 content-start gap-5 rounded-lg border bg-card p-4 text-sm sm:p-5";

function Layout({ aside, children }: { aside: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
      <div className={CARD}>{children}</div>
      <aside aria-label="Summary" className={`${CARD} lg:sticky lg:top-20`}>
        {aside}
      </aside>
    </div>
  );
}

/** Azure is new here: somebody chooses what it reads, and sees the result next to it. */
function WithChoice({
  client,
  azureId,
  graphId,
  state,
  children,
}: {
  client: Client;
  azureId: string;
  graphId: string | null;
  state: ReturnType<typeof knownSyncState>;
  children: ReactNode;
}) {
  const rows = useConnectionSubscriptions(azureId, client.id);
  if ("pending" in rows) return rows.pending;
  const { connection, subscriptions, all, names } = rows;
  if (subscriptions.length === 0)
    return (
      <Start client={client} azureId={null} graphId={graphId} listed={connection.id}>
        <div className="grid gap-3">
          <NoSubscriptions />
          <LookAgain connection={connection} state={state} />
        </div>
        {children}
      </Start>
    );
  return (
    <Choose
      {...{ client, connection, subscriptions, names, graphId }}
      all={all}
      running={isReading(state)}
      again={<LookAgain connection={connection} state={state} />}
    >
      {children}
    </Choose>
  );
}

function Choose({
  client,
  connection: c,
  subscriptions,
  all,
  names,
  graphId,
  running,
  again,
  children,
}: {
  client: Client;
  connection: Connection;
  subscriptions: Subscription[];
  all: readonly Subscription[];
  names: ReadonlyMap<string, string>;
  graphId: string | null;
  running: boolean;
  again: ReactNode;
  children: ReactNode;
}) {
  const can = useCan();
  const router = useRouter();
  const leave = () => router.push("/app/connections");
  const choice = useChoice(c, subscriptions, leave);
  const { monitored, excluded, foundSince, later, saving } = choice;
  const reads = monitored.length > 0 || !!graphId;
  const canSync = can("sync.trigger") && reads;
  const busy = saving || running;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        choice.save(canSync ? [c.id, ...(graphId ? [graphId] : [])] : []);
      }}
    >
      <Layout
        aside={
          <>
            <Summary
              client={client}
              azureId={c.id}
              graphId={graphId}
              rows={[
                [
                  "Azure",
                  monitored.length === 0
                    ? "Nothing selected, nothing is read"
                    : `${subscriptionsText(monitored.length)}${excluded ? `, ${excluded} not monitored` : ""}`,
                ],
                ...(foundSince
                  ? ([["Found meanwhile", `${foundSince}, not decided here`]] as const)
                  : []),
                ["New subscriptions", LATER[later].title],
                ...(graphId ? ([["Microsoft Entra ID", DIRECTORY]] as const) : []),
              ]}
            />
            {running && <RunningNote />}
            <Actions
              main={
                <Button type="submit" className="w-full" disabled={busy}>
                  {saving ? "Saving…" : canSync ? "Save & Sync" : "Save"}
                </Button>
              }
              other={
                canSync && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="w-full"
                    disabled={busy}
                    onClick={() => choice.save([])}
                  >
                    Save without sync
                  </Button>
                )
              }
              note={
                canSync
                  ? "The connection is stored. The sync starts only with Save & Sync."
                  : "The connection is stored."
              }
            />
          </>
        }
      >
        <ChoiceFields
          connection={c}
          {...{ choice, subscriptions, names }}
          elsewhere={readElsewhere(all, c)}
        />
        {again}
        {children}
      </Layout>
    </form>
  );
}

const DIRECTORY = "Users, groups, app registrations, enterprise apps";

/** Nothing to choose: Microsoft Graph alone, or Azure with the subscriptions chosen before. */
function Start({
  client,
  azureId,
  graphId,
  listed = null,
  children,
}: {
  client: Client;
  azureId: string | null;
  graphId: string | null;
  /** Azure without a stored subscription: connected, with nothing to synchronize yet. */
  listed?: string | null;
  children: ReactNode;
}) {
  const can = useCan();
  const router = useRouter();
  const azure = useConnections(client.id);
  const graph = useGraphConnections(client.id);
  const ids = [azureId, graphId].filter((x): x is string => !!x);
  const sync = useRepoMutation((r, targets: readonly string[]) => requestSyncs(r, targets), {
    invalidate: ["connections", "graph-connections", "sync-jobs", "sync-states"],
    onSuccess: (r) => {
      if (r.queued.length) sayQueued("Sync requested", r);
      else sayQueued("Connection stored", r);
      router.push("/app/connections");
    },
  });
  const canSync = can("sync.trigger") && ids.length > 0;
  if (!azure.data || !graph.data) return <LoadingBlock rows={4} />;
  return (
    <Layout
      aside={
        <>
          <Summary
            client={client}
            azureId={azureId ?? listed}
            graphId={graphId}
            rows={[
              ...(azureId ? ([["Azure", "Subscriptions monitored before"]] as const) : []),
              ...(graphId ? ([["Microsoft Entra ID", DIRECTORY]] as const) : []),
            ]}
          />
          <Actions
            main={
              canSync ? (
                <Button
                  type="button"
                  className="w-full"
                  disabled={sync.isPending}
                  onClick={() => sync.mutate(ids)}
                >
                  {sync.isPending ? "Requesting…" : "Start sync"}
                </Button>
              ) : null
            }
            other={
              <Button
                asChild
                variant={canSync ? "ghost" : "default"}
                className="w-full"
                aria-disabled={sync.isPending}
              >
                <Link href="/app/connections">{canSync ? "Not now" : "Go to connections"}</Link>
              </Button>
            }
            note={
              canSync
                ? "The connection is stored. The sync starts only with Start sync."
                : "The connection is stored. Nothing is synced yet."
            }
          />
        </>
      }
    >
      {children}
    </Layout>
  );
}

function Summary({
  client,
  azureId,
  graphId,
  rows,
}: {
  client: Client;
  azureId: string | null;
  graphId: string | null;
  rows: readonly (readonly [string, ReactNode])[];
}) {
  // Microsoft accepted a sign-in to these tenants a moment ago. Two applications can stand in two.
  // One that is not in the list yet leaves the other one with the name of its service.
  const azure = useConnections(client.id).data?.find((c) => c.id === azureId)?.externalTenantId;
  const graph = useGraphConnections(client.id).data?.find(
    (c) => c.id === graphId,
  )?.externalTenantId;
  const same = !azureId || !graphId || (!!azure && azure.toLowerCase() === graph?.toLowerCase());
  const tenants: (readonly [string, string])[] = same
    ? [["Confirmed tenant", azure || graph || ""]]
    : [
        ["Confirmed tenant, Azure", azure ?? ""],
        ["Confirmed tenant, Entra ID", graph ?? ""],
      ];
  const facts: (readonly [string, ReactNode])[] = [
    ["Client", client.name],
    ...tenants
      .filter(([, id]) => id)
      .map(([l, id]) => [l, <CopyId key={l} id={id} label="tenant ID" />] as const),
    ...rows,
  ];
  return (
    <div className="grid gap-3">
      <h3 className="font-semibold">Ready to sync</h3>
      <dl className="grid gap-2.5" data-testid="review-summary">
        {facts.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Actions({ main, other, note }: { main: ReactNode; other: ReactNode; note: string }) {
  return (
    <div className="grid gap-2 border-t pt-4">
      {main}
      {other}
      <p className="text-xs text-muted-foreground">{note}</p>
    </div>
  );
}

/** One result per service: a problem in one never hides or stops the other. */
function Service({
  title,
  side,
  health,
  children,
}: {
  title: "Azure" | "Microsoft Graph";
  side: NonNullable<Outcome["azure"] | Outcome["graph"]>;
  health: AccessHealth | null;
  children: ReactNode;
}) {
  const confirmed = side.connected && !!health && (health.confirmed || health.state === "ok");
  const Icon = confirmed ? CheckCircle2 : side.connected ? CircleDashed : XCircle;
  return (
    <section aria-label={title} className="grid gap-3 border-t pt-4 first:border-0 first:pt-0">
      <h3 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
        <Icon aria-hidden className={`size-4 ${confirmed ? "text-success" : "text-warning"}`} />
        {title} access
        <span className="font-normal text-muted-foreground">
          {confirmed ? "Confirmed" : side.connected ? "Connected" : "Not connected"}
        </span>
      </h3>
      {health && !confirmed ? (
        <AccessHealthView service={title} health={health} compact={side.connected} />
      ) : (
        !side.connected && <p className="text-muted-foreground">{side.error}</p>
      )}
      {!side.connected && (
        <p className="text-xs text-muted-foreground">
          The other service works on its own. Add this one later from its connection; the secret is
          not entered again.
        </p>
      )}
      {children}
    </section>
  );
}

function Expand({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details>
      <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
        {title}
      </summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}
