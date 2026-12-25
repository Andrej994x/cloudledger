"use client";

import { ContactRound, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ConnectionStatusBadge } from "@/components/shared/badges";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TableScroll } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SourceStateBadge } from "@/features/shared/capability-read-state";
import { MicrosoftSource } from "@/features/shared/provider-records";
import { useClientMap, useGraphConnections, useRepoQuery } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useNow } from "@/lib/data/use-now";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import {
  DIRECTORY_LABEL,
  DIRECTORY_SHORT,
  joinNames,
  unconfirmedText,
  type CredentialAlert,
  type DirectoryCounts,
  type DirectoryObjectType,
} from "@/lib/domain/directory";
import {
  directoryRead,
  directoryReads,
  directoryReadText,
  disconnectedText,
  type DirectoryRead,
} from "@/lib/domain/directory-read";
import { formatDate, formatNumber } from "@/lib/domain/format";
import type { GraphConnection } from "@/lib/domain/types";
import { DirectoryList } from "./directory-list";
import { endDateText, KIND_LABEL, useAlertDays } from "./directory-view";

const TABS = ["overview", "users", "groups", "applications"] as const;
type Tab = (typeof TABS)[number];

const TYPE_OF_TAB: Record<Exclude<Tab, "overview" | "applications">, DirectoryObjectType> = {
  users: "user",
  groups: "group",
};

/**
 * Identity: Microsoft Entra users, groups and applications of each connected tenant (Microsoft
 * Graph Core). Everything is shown per connection, because each one is a tenant of its own:
 * counts of two tenants are never added. A number appears only for a list that was read
 * completely, with the date of that read.
 */
export function IdentityPage() {
  const { clientId } = useScope();
  const can = useCan();
  const href = useHref();
  const { mode } = useWorkspace();
  const graph = useGraphConnections(clientId);
  const clients = useClientMap();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const allowed = can("identity.view");

  const tabParam = params.get("tab");
  const tab: Tab = TABS.find((t) => t === tabParam) ?? "overview";
  const enterprise = params.get("view") === "enterprise";
  /** All parameters of this page in one navigation; what is not named keeps its value. */
  const go = (next: Partial<Record<"tab" | "view" | "connection" | "q", string | null>>) => {
    const p = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    const qs = p.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const header = (
    <PageHeader
      scoped="client"
      title="Identity"
      description="Users, groups and applications of Microsoft Entra ID as Microsoft Graph returns them. Read-only and optional: Azure works without it."
    />
  );
  if (!allowed)
    return (
      <>
        {header}
        <EmptyState
          icon={ShieldCheck}
          title="Your role does not include Identity"
          description="Names and email addresses are personal data. Owners, Administrators, Cloud Engineers and Security Analysts can see them; ask an owner to change your role."
        />
      </>
    );
  if (graph.error)
    return (
      <>
        {header}
        <ErrorState error={graph.error} onRetry={() => void graph.refetch()} />
      </>
    );
  if (!graph.data)
    return (
      <>
        {header}
        <LoadingBlock rows={6} />
      </>
    );
  if (!graph.data.length)
    return (
      <>
        {header}
        <EmptyState
          icon={ContactRound}
          title="Microsoft Graph is not connected"
          description={
            clientId
              ? "Microsoft Graph is not connected for this client. Azure works without it."
              : "Microsoft Graph is not connected for any client you can see. Azure works without it."
          }
          action={
            mode === "live" &&
            can("connections.manage") && (
              <Button asChild size="sm" variant="outline">
                <Link href={href("/connections/new?type=graph")}>Connect Microsoft Graph</Link>
              </Button>
            )
          }
        />
      </>
    );

  const connections = [...graph.data].sort(
    (a, b) =>
      Number(a.status === "disabled") - Number(b.status === "disabled") ||
      (clients.get(a.clientId)?.name ?? "").localeCompare(clients.get(b.clientId)?.name ?? ""),
  );
  const current = connections.find((c) => c.id === params.get("connection")) ?? connections[0]!;
  const clientName = (c: GraphConnection) => clients.get(c.clientId)?.name ?? "Client";

  return (
    <>
      {header}
      <MicrosoftSource href="https://learn.microsoft.com/graph/overview">
        Basic directory data only: no group members, no sign-in activity, no roles and no effective
        access. A missing entry does not prove that an object was deleted.
      </MicrosoftSource>
      <Tabs
        value={tab}
        onValueChange={(v) => go({ tab: v === "overview" ? null : v, q: null, view: null })}
      >
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="users">Users</TabsTrigger>
          <TabsTrigger value="groups">Groups</TabsTrigger>
          <TabsTrigger value="applications">Applications</TabsTrigger>
        </TabsList>
        {tab !== "overview" && (
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
            {connections.length > 1 ? (
              <Select value={current.id} onValueChange={(v) => go({ connection: v, q: null })}>
                <SelectTrigger size="sm" aria-label="Tenant" className="w-full sm:w-80">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {connections.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {clientName(c)} · {c.displayName}
                      {c.status === "disabled" ? " (disconnected)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <span className="font-medium">
                {clientName(current)} · {current.displayName}
              </span>
            )}
            <span className="min-w-0 text-xs text-muted-foreground">
              Tenant <span className="font-mono break-all">{current.externalTenantId}</span>
            </span>
            {disconnectedText(current) && (
              <p className="basis-full text-xs text-warning">{disconnectedText(current)}</p>
            )}
          </div>
        )}
        <TabsContent value="overview">
          <Overview
            connections={connections}
            clientName={clientName}
            clientId={clientId}
            onOpen={go}
          />
        </TabsContent>
        {(["users", "groups"] as const).map((t) => (
          <TabsContent key={t} value={t}>
            <ListOf connection={current} type={TYPE_OF_TAB[t]} />
          </TabsContent>
        ))}
        <TabsContent value="applications">
          <Segmented
            className="mb-4"
            aria-label="Kind of application"
            value={enterprise ? "enterprise" : "registrations"}
            onValueChange={(v) => go({ view: v === "enterprise" ? "enterprise" : null })}
          >
            <SegmentedItem value="registrations">App registrations</SegmentedItem>
            <SegmentedItem value="enterprise">Enterprise applications</SegmentedItem>
          </Segmented>
          <p className="mb-4 text-xs text-muted-foreground">
            {enterprise
              ? "Enterprise applications are the applications present in this tenant, including Microsoft's own, vendors' and managed identities. Azure role assignments point to their object ID."
              : "App registrations are the applications defined in this tenant. The application (client) ID identifies the application; the object ID identifies this entry."}
          </p>
          <ListOf
            connection={current}
            type={enterprise ? "service_principal" : "application"}
            search={params.get("q") ?? undefined}
          />
        </TabsContent>
      </Tabs>
    </>
  );
}

function ListOf({
  connection,
  type,
  search,
}: {
  connection: GraphConnection;
  type: DirectoryObjectType;
  search?: string;
}) {
  const { organization } = useWorkspace();
  const now = useNow();
  const read = directoryRead(connection, type, now, organization.settings.stale_after_hours);
  return (
    <DirectoryList
      key={`${connection.id}|${type}|${search ?? ""}`}
      type={type}
      read={read}
      disconnected={disconnectedText(connection)}
      search={search}
    />
  );
}

type Open = (next: { tab?: string; view?: string | null; connection?: string; q?: string }) => void;

const TAB_OF_TYPE: Record<DirectoryObjectType, { tab: string; view: string | null }> = {
  user: { tab: "users", view: null },
  group: { tab: "groups", view: null },
  application: { tab: "applications", view: null },
  service_principal: { tab: "applications", view: "enterprise" },
};

function Overview({
  connections,
  clientName,
  clientId,
  onOpen,
}: {
  connections: GraphConnection[];
  clientName: (c: GraphConnection) => string;
  clientId: string | null;
  onOpen: Open;
}) {
  const { organization } = useWorkspace();
  const now = useNow();
  const clients = useClientMap();
  const counts = useRepoQuery(["directory", "counts", clientId], (r) =>
    r.directoryCounts(clientId),
  );
  const alerts = useRepoQuery(["directory", "alerts", clientId], (r) =>
    r.listCredentialAlerts(clientId),
  );
  const without = clientId
    ? []
    : [...clients.values()]
        .filter((c) => !c.archivedAt && !connections.some((g) => g.clientId === c.id))
        .map((c) => c.name)
        .sort();
  return (
    <div className="grid gap-4">
      {connections.map((c) => (
        <TenantCard
          key={c.id}
          connection={c}
          client={clientName(c)}
          reads={directoryReads(c, now, organization.settings.stale_after_hours)}
          counts={counts.isError ? "failed" : counts.data?.get(c.id)}
          alerts={alerts.isError ? "failed" : alerts.data?.filter((a) => a.connectionId === c.id)}
          onOpen={onOpen}
        />
      ))}
      {without.length > 0 && (
        <p className="text-sm text-muted-foreground">
          Microsoft Graph is not connected for {joinNames(without)}. Azure works without it.
        </p>
      )}
    </div>
  );
}

function TenantCard({
  connection: c,
  client,
  reads,
  counts,
  alerts,
  onOpen,
}: {
  connection: GraphConnection;
  client: string;
  reads: DirectoryRead[];
  counts: DirectoryCounts | "failed" | undefined;
  alerts: CredentialAlert[] | "failed" | undefined;
  onOpen: Open;
}) {
  const disconnected = disconnectedText(c);
  return (
    <Card data-testid={`tenant-${c.id}`}>
      <CardHeader>
        <div className="min-w-0">
          <CardTitle className="flex flex-wrap items-center gap-2">
            {client} <span className="font-normal text-muted-foreground">· {c.displayName}</span>
            <ConnectionStatusBadge status={c.status} />
            {c.isSynthetic && <Badge variant="muted">Synthetic</Badge>}
          </CardTitle>
          <CardDescription>
            Tenant <span className="font-mono text-xs break-all">{c.externalTenantId}</span>
          </CardDescription>
          {disconnected && <p className="mt-1 text-xs text-warning">{disconnected}</p>}
          {c.status === "error" && c.statusMessage && (
            <p className="mt-1 text-xs wrap-anywhere text-warning">{c.statusMessage}</p>
          )}
        </div>
      </CardHeader>
      <CardContent className="grid gap-5">
        <TableScroll>
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Microsoft Entra lists of {client}</caption>
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="py-1 pr-4 font-medium">List</th>
                <th className="py-1 pr-4 text-right font-medium">Count</th>
                <th className="py-1 pr-4 font-medium">State</th>
                <th className="py-1 pr-4 font-medium">Last complete read (UTC)</th>
                <th className="py-1 font-medium">Last attempt (UTC)</th>
              </tr>
            </thead>
            <tbody>
              {reads.map((r) => (
                <tr key={r.type} className="border-t align-top" data-testid={`list-${r.type}`}>
                  <td className="py-2 pr-4">
                    <button
                      type="button"
                      className="text-left font-medium hover:underline"
                      onClick={() => onOpen({ ...TAB_OF_TYPE[r.type], connection: c.id })}
                    >
                      {DIRECTORY_LABEL[r.type]}
                    </button>
                  </td>
                  <td className="py-2 pr-4 text-right tabular-nums">
                    <Count read={r} counts={counts} />
                  </td>
                  <td className="min-w-52 py-2 pr-4">
                    <SourceStateBadge state={r.state} />
                    {r.state !== "complete" && (
                      <p className="mt-1 max-w-md text-xs text-muted-foreground">
                        {directoryReadText(r)}
                      </p>
                    )}
                  </td>
                  <td className="py-2 pr-4 text-xs whitespace-nowrap">
                    {r.lastCompleteAt ? formatDate(r.lastCompleteAt, { time: true }) : "None yet"}
                  </td>
                  <td className="py-2 text-xs whitespace-nowrap">
                    {r.lastAttemptAt ? formatDate(r.lastAttemptAt, { time: true }) : "None yet"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        <CredentialSection connection={c} reads={reads} alerts={alerts} onOpen={onOpen} />
      </CardContent>
    </Card>
  );
}

/** A number only for a complete read; otherwise a word, never zero. */
function Count({
  read: r,
  counts,
}: {
  read: DirectoryRead;
  counts: DirectoryCounts | "failed" | undefined;
}) {
  const word = (text: string) => <span className="text-xs text-muted-foreground">{text}</span>;
  if (!r.hasCompleteRead) return word(r.state === "not_read" ? "Not read yet" : "Unavailable");
  if (counts === "failed") return word("Not loaded");
  if (!counts) return word("Loading…");
  return (
    <span
      className="font-medium"
      title={`As of ${formatDate(r.lastCompleteAt, { time: true })} UTC`}
    >
      {formatNumber(counts[r.type])}
    </span>
  );
}

const FIRST = 5;

/** Applications whose credentials ended or end soon, by the dates Microsoft returned. */
function CredentialSection({
  connection: c,
  reads,
  alerts,
  onOpen,
}: {
  connection: GraphConnection;
  reads: DirectoryRead[];
  alerts: CredentialAlert[] | "failed" | undefined;
  onOpen: Open;
}) {
  const now = useNow();
  const alertDays = useAlertDays();
  const lists = reads.filter((r) => r.type === "application" || r.type === "service_principal");
  const unread = lists.filter((r) => !r.hasCompleteRead);
  const old = lists.filter((r) => r.hasCompleteRead && r.state !== "complete");
  return (
    <section aria-label={`Application credentials of ${c.displayName}`}>
      <h3 className="mb-1 text-sm font-medium">Application credentials</h3>
      <p className="mb-2 text-xs text-muted-foreground">
        Expiring within {alertDays} days or expired in the last {alertDays} days, by the dates
        Microsoft returned. Older ones are in Applications.
      </p>
      {unread.length === lists.length ? (
        <p className="text-sm text-muted-foreground">
          Unknown: {joinNames(lists.map((r) => DIRECTORY_SHORT[r.type]))} have no complete read.
        </p>
      ) : alerts === "failed" ? (
        <p className="text-sm text-muted-foreground">Could not be loaded.</p>
      ) : !alerts ? (
        <LoadingBlock rows={2} />
      ) : (
        <>
          {alerts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              None in the last complete read
              {unread.length > 0 &&
                ` of ${joinNames(lists.filter((r) => r.hasCompleteRead).map((r) => DIRECTORY_SHORT[r.type]))}`}
              .
            </p>
          ) : (
            <ul className="grid gap-2 text-sm">
              {alerts.slice(0, FIRST).map((a) => (
                <li key={a.appKey} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <button
                    type="button"
                    className="text-left font-medium wrap-anywhere hover:underline"
                    onClick={() =>
                      onOpen({ ...TAB_OF_TYPE[a.type], connection: c.id, q: a.appKey })
                    }
                  >
                    {a.displayName ?? a.appKey}
                  </button>
                  <span className="text-xs text-muted-foreground">
                    {KIND_LABEL[a.credentials[0]!.kind]}:{" "}
                    {endDateText({ endAt: a.firstEndAt, renewedByMicrosoft: false }, now)}
                    {a.credentials.length > 1 &&
                      ` · ${a.credentials.length} credentials in this period`}
                  </span>
                  {unconfirmedText(a) && (
                    <span className="basis-full text-xs text-muted-foreground">
                      {unconfirmedText(a)}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {alerts.length > FIRST && (
            <button
              type="button"
              className="mt-2 text-xs font-medium text-primary hover:underline"
              onClick={() => onOpen({ tab: "applications", view: null, connection: c.id })}
            >
              {alerts.length - FIRST} more in Applications
            </button>
          )}
          {(unread.length > 0 || old.length > 0) && (
            <p className="mt-2 text-xs text-muted-foreground">
              {unread.length > 0 &&
                `Not included, no complete read: ${joinNames(unread.map((r) => DIRECTORY_SHORT[r.type]))}. `}
              {old.length > 0 &&
                `Data may be out of date: ${joinNames(old.map((r) => `${DIRECTORY_SHORT[r.type]} as of ${formatDate(r.lastCompleteAt)}`))}.`}
            </p>
          )}
        </>
      )}
    </section>
  );
}
