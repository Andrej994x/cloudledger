"use client";

import {
  Archive,
  Building2,
  Cable,
  Clock,
  ContactRound,
  Plus,
  Server,
  ShieldAlert,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CurrencyAmounts } from "@/components/shared/money";
import { FilterBar, SearchInput } from "@/components/shared/filters";
import { PageHeader } from "@/components/shared/page-header";
import { PagedResults } from "@/components/shared/pagination";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useClients, useGraphConnections } from "@/lib/data/hooks";
import { CostEmpty, CostIncompleteNote } from "@/features/shared/cost-read";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { usePagedItems } from "@/lib/use-page";
import { useNow } from "@/lib/data/use-now";
import { formatDate, pluralize, relativeTime } from "@/lib/domain/format";
import type { Client, GraphConnection } from "@/lib/domain/types";
import { connectPath } from "@/features/connections/connect-path";
import { graphStatusWord } from "@/features/identity/client-identity-card";
import { useCanConnect } from "@/features/identity/directories";
import { ClientDialog } from "./client-dialog";
import type { TileCount } from "@/features/shared/tile-count";
import { useClientStats, type ClientStats, type DataAge } from "./client-stats";

export function ClientsPage() {
  const can = useCan();
  const href = useHref();
  const router = useRouter();
  const canConnect = useCanConnect();
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const clients = useClients({ includeArchived: showArchived });
  const stats = useClientStats(clients.data);
  const graph = useGraphConnections(null);
  const list = clients.data ?? [];
  const [search, setSearch] = useState("");
  const text = search.trim().toLowerCase();
  const matching = list.filter(
    (c) =>
      !text ||
      [c.name, c.industry, c.contactName, ...c.tags].some((x) => x?.toLowerCase().includes(text)),
  );
  const { visible, pagination } = usePagedItems(matching, `${showArchived}|${text}`);

  return (
    <>
      <PageHeader
        scoped={false}
        title="Clients"
        actions={
          <>
            <div className="flex items-center gap-2">
              <Switch id="show-archived" checked={showArchived} onCheckedChange={setShowArchived} />
              <Label htmlFor="show-archived" className="text-sm font-normal">
                Show archived
              </Label>
            </div>
            {can("clients.manage") && list.length > 0 && (
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus aria-hidden /> New client
              </Button>
            )}
          </>
        }
      />
      {clients.error ? (
        <ErrorState error={clients.error} onRetry={() => void clients.refetch()} />
      ) : clients.isLoading ? (
        <LoadingBlock rows={6} />
      ) : list.length === 0 ? (
        <EmptyState
          icon={Building2}
          title="No clients yet"
          description="Add a client, then connect its Azure subscriptions or Microsoft Entra ID."
          action={
            can("clients.manage") && (
              <Button onClick={() => setCreating(true)}>
                <Plus aria-hidden /> New client
              </Button>
            )
          }
        />
      ) : (
        <>
          {(list.length > 6 || !!text) && (
            <FilterBar>
              <SearchInput
                value={search}
                onChange={setSearch}
                label="Search clients"
                placeholder="Search client, industry, tag…"
              />
            </FilterBar>
          )}
          {matching.length === 0 ? (
            <EmptyState icon={Building2} title="No clients match this search" />
          ) : (
            <PagedResults pagination={pagination} label="Clients">
              <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                {visible.map((c) => (
                  <li key={c.id}>
                    <ClientCard
                      client={c}
                      stats={stats.data?.get(c.id)}
                      graph={graph.data?.filter((g) => g.clientId === c.id)}
                      loading={stats.isLoading}
                      href={href(`/clients/${c.id}`)}
                      connect={
                        canConnect && !c.archivedAt
                          ? href(connectPath({ client: c.id }))
                          : undefined
                      }
                    />
                  </li>
                ))}
              </ul>
            </PagedResults>
          )}
        </>
      )}
      {creating && (
        <ClientDialog
          client={null}
          onClose={() => setCreating(false)}
          onConnect={
            canConnect ? (c) => router.push(href(connectPath({ client: c.id }))) : undefined
          }
        />
      )}
    </>
  );
}

function ClientCard({
  client: c,
  stats,
  graph,
  loading,
  href,
  connect,
}: {
  client: Client;
  stats?: ClientStats;
  /** Undefined while the optional Microsoft Graph connections are not known. */
  graph?: readonly GraphConnection[];
  loading: boolean;
  href: string;
  /** Where the reader connects something for this client. */
  connect?: string;
}) {
  const empty = stats?.connections === 0 && graph?.length === 0;
  return (
    <Card className="relative h-full p-4 transition-colors focus-within:border-primary/40 hover:border-primary/40">
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className="mt-1 size-3 shrink-0 rounded-full"
          style={{ background: c.color }}
        />
        <div className="min-w-0 flex-1">
          <Link
            href={href}
            className="font-semibold wrap-anywhere outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            {c.name}
          </Link>
          {c.industry && <p className="text-xs text-muted-foreground">{c.industry}</p>}
        </div>
        {c.archivedAt && (
          <Badge variant="muted">
            <Archive aria-hidden /> Archived
          </Badge>
        )}
      </div>
      {empty ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">Nothing connected</p>
          {connect && (
            // Above the link that covers the card.
            <Button asChild size="sm" variant="outline" className="relative">
              <Link href={connect} aria-label={`Add connection for ${c.name}`}>
                <Plus aria-hidden /> Add connection
              </Link>
            </Button>
          )}
        </div>
      ) : (
        <Numbers {...{ stats, graph, loading }} />
      )}
      {c.tags.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1">
          {c.tags.slice(0, 5).map((t) => (
            <Badge key={t} variant="outline">
              {t}
            </Badge>
          ))}
        </div>
      )}
    </Card>
  );
}

function Numbers({
  stats,
  graph,
  loading,
}: {
  stats?: ClientStats;
  graph?: readonly GraphConnection[];
  loading: boolean;
}) {
  const findingsStale =
    !!stats?.age?.stale.includes("Defender findings") ||
    !!stats?.incomplete.includes("Defender findings");
  return (
    <>
      {/* Spend, resources and findings come from Azure; without it there is nothing to say. */}
      {stats?.connections !== 0 && (
        <>
          <p className="mt-3 text-xs text-muted-foreground">Spend this month</p>
          <p className="text-xl font-semibold">
            {stats ? (
              Object.keys(stats.monthToDate).length === 0 ? (
                <CostEmpty read={stats.costRead} compact />
              ) : (
                <CurrencyAmounts totals={stats.monthToDate} />
              )
            ) : loading ? (
              "…"
            ) : (
              "—"
            )}
          </p>
          {stats && Object.keys(stats.monthToDate).length > 0 && (
            <CostIncompleteNote read={stats.costRead} withDetails={false} />
          )}
        </>
      )}
      <dl className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
        {stats?.connections !== 0 && (
          <div className="flex items-center gap-1.5">
            <Server aria-hidden className="size-3.5 text-muted-foreground" />
            <dt className="sr-only">Resources</dt>
            <dd>
              {stats
                ? countWords(
                    stats.shown.resources,
                    stats.resources === 1 ? "resource" : "resources",
                  )
                : "—"}
            </dd>
          </div>
        )}
        <div className="flex items-center gap-1.5">
          <Cable aria-hidden className="size-3.5 text-muted-foreground" />
          <dt className="sr-only">Connections</dt>
          <dd>
            {!stats
              ? "—"
              : stats.connections
                ? pluralize(stats.connections, "Azure connection")
                : "Azure not connected"}
            {stats && stats.attentionConnections > 0 && (
              <span className="text-warning">
                {" "}
                ({stats.attentionConnections} {stats.attentionConnections === 1 ? "needs" : "need"}{" "}
                attention)
              </span>
            )}
          </dd>
        </div>
        {graph && (
          <div className="flex items-center gap-1.5">
            <ContactRound aria-hidden className="size-3.5 text-muted-foreground" />
            <dt className="sr-only">Microsoft Entra ID</dt>
            <dd>Microsoft Graph {graphStatusWord(graph)}</dd>
          </div>
        )}
        {stats?.connections !== 0 && (
          <div className="flex items-center gap-1.5">
            <ShieldAlert
              aria-hidden
              className={
                stats && stats.severeFindings > 0 && !findingsStale
                  ? "size-3.5 text-danger"
                  : "size-3.5 text-muted-foreground"
              }
            />
            <dt className="sr-only">Open findings</dt>
            <dd>
              {stats
                ? countWords(
                    stats.shown.findings,
                    stats.openFindings === 1 ? "open Defender finding" : "open Defender findings",
                  )
                : "—"}
            </dd>
          </div>
        )}
      </dl>
      {stats && (stats.age || stats.incomplete.length > 0) && (
        <Age age={stats.age} incomplete={stats.incomplete} />
      )}
    </>
  );
}

/** How old the numbers above are, so that an old one is not taken for the present state. */
function Age({ age, incomplete }: { age: DataAge | null; incomplete: readonly string[] }) {
  const now = useNow();
  const when = age && relativeTime(age.oldest, now);
  const stale = age?.stale ?? [];
  const some = !!age && stale.length > 0 && stale.length < age.sources;
  return (
    <p
      data-testid="client-data-age"
      title={age ? `Oldest complete read ${formatDate(age.oldest, { time: true })} UTC` : undefined}
      className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 border-t pt-2 text-xs text-muted-foreground"
    >
      {stale.length > 0 ? (
        <>
          <Badge variant="warning">
            <Clock aria-hidden /> Stale
          </Badge>
          <span>
            {some
              ? `${sentence(listWords(stale))}: last read ${when}`
              : `Numbers as last read ${when}`}
          </span>
        </>
      ) : (
        when && (
          <>
            <Clock aria-hidden className="size-3.5" />
            Numbers as last read {when}
          </>
        )
      )}
      {incomplete.length > 0 && (
        <span className="basis-full text-warning">
          Not completely read: {listWords(incomplete)}
        </span>
      )}
    </p>
  );
}

/** "spend and resources" */
function listWords(words: readonly string[]): string {
  return words.length < 2
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "12 resources", or "Resources: not read yet" when there is no count to show. */
function countWords(t: TileCount, noun: string): string {
  if (t.value && /^\d/.test(t.value)) return `${t.value} ${noun}`;
  const label = noun.charAt(0).toUpperCase() + noun.slice(1);
  return `${label}: ${t.value === "—" || !t.value ? "no connection" : t.value.toLowerCase()}`;
}
