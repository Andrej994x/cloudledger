"use client";

import { ContactRound, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { connectDirectoryPath, connectPath } from "@/features/connections/connect-path";
import { MainStateBadge } from "@/features/connections/main-state";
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
import { AboutData, SourceStateBadge } from "@/features/shared/capability-read-state";
import { countExpiredApplications, expiredTotals } from "@/lib/data/expired-applications";
import { useClientMap, useClientName, useGraphConnections, useRepoQuery } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useNow } from "@/lib/data/use-now";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import {
  CUSTOMER_EMAIL_NOTE,
  isCustomerDirectory,
  type DirectoryKind,
} from "@/lib/domain/customer-directories";
import {
  DIRECTORY_LABEL,
  DIRECTORY_SHORT,
  EXPIRED_IS_NOT_AN_OUTAGE_MANY,
  joinNames,
  listFilter,
  unconfirmedText,
  type CredentialAlert,
  type DirectoryCounts,
  type DirectoryFilter,
  type DirectoryObjectType,
} from "@/lib/domain/directory";
import {
  directoryRead,
  directoryReads,
  directoryReadText,
  disconnectedText,
  lastReadText,
  type DirectoryRead,
} from "@/lib/domain/directory-read";
import { formatDate, formatNumber } from "@/lib/domain/format";
import type { GraphConnection } from "@/lib/domain/types";
import {
  AddDirectoryButton,
  DirectoryIdentity,
  FoundDirectories,
  useAzureDirectories,
  useCanConnect,
} from "./directories";
import { DirectoryList } from "./directory-list";
import { endDateText, KIND_LABEL, useAlertDays } from "./directory-view";

const TABS = ["overview", "users", "groups", "applications"] as const;
type Tab = (typeof TABS)[number];

type PageParam = "tab" | "view" | "connection" | "q" | "filter";

/** The selector's entry for the overview of every directory in scope. */
const ALL = "all";

const TYPE_OF_TAB: Record<Exclude<Tab, "overview" | "applications">, DirectoryObjectType> = {
  users: "user",
  groups: "group",
};

const ABOUT_LIST: Record<DirectoryObjectType, string> = {
  user: "The basic profile only. Whether an account is enabled or a guest is not read.",
  group: "Groups and their type. Members and owners are not read.",
  application:
    "The applications defined in this directory. The application (client) ID identifies the application, the object ID this entry.",
  service_principal:
    "The applications present in this directory, including Microsoft's own, vendors' and managed identities. The filter “Registered in this directory” keeps those defined here. Azure role assignments point to their object ID.",
};

/**
 * Identity: Microsoft Entra users, groups and applications of each connected directory (Microsoft
 * Graph Core). Everything is shown per connection, because each one is a tenant of its own:
 * people of two directories are never merged and counts never added. With more than one directory
 * the reader chooses; the page never opens somebody else's list instead. A number appears only
 * for a list that was read completely, with the date of that read.
 */
export function IdentityPage() {
  const { clientId, setClientId } = useScope();
  const can = useCan();
  const href = useHref();
  // Every directory the reader can see, so that a link to one outside the scope can say so.
  const graph = useGraphConnections(null);
  const { found, failed, checked, kindOf } = useAzureDirectories(clientId);
  const canConnect = useCanConnect();
  const nameOf = useClientName();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const allowed = can("identity.view");
  const selector = useRef<HTMLButtonElement>(null);

  const tabParam = params.get("tab");
  const tab: Tab = TABS.find((t) => t === tabParam) ?? "overview";
  const enterprise = params.get("view") === "enterprise";
  /** All parameters of this page in one navigation; what is not named keeps its value. */
  const go = (next: Partial<Record<PageParam, string | null>>) => {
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
      description="Users, groups and applications of Microsoft Entra ID, read-only."
      help={
        // The lists have their own explanation beside the state of their read.
        tab === "overview" && (
          <AboutData
            title="Microsoft Graph"
            href="https://learn.microsoft.com/graph/overview"
            text={
              <p>
                Basic directory data as Microsoft Graph returns it: no group members, sign-in
                activity, roles or effective access. A missing entry does not prove that an object
                was deleted.
              </p>
            }
          />
        )
      }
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
  const inScope = graph.data.filter((c) => !clientId || c.clientId === clientId);
  if (!inScope.length)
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
            canConnect && (
              <Button asChild size="sm" variant="outline">
                <Link
                  href={href(
                    clientId ? connectDirectoryPath(clientId) : connectPath({ see: "directory" }),
                  )}
                >
                  Connect Microsoft Graph
                </Link>
              </Button>
            )
          }
        />
        <div className="mt-6">
          <FoundDirectories
            found={found}
            failed={failed}
            clientName={clientId ? undefined : nameOf}
          />
        </div>
      </>
    );

  const clientName = (c: Pick<GraphConnection, "clientId">) => nameOf(c.clientId);
  const connections = [...inScope].sort(
    (a, b) =>
      Number(a.status === "disabled") - Number(b.status === "disabled") ||
      clientName(a).localeCompare(clientName(b)) ||
      a.displayName.localeCompare(b.displayName),
  );
  const wanted = params.get("connection");
  const chosen = wanted
    ? (connections.find((c) => c.id === wanted) ?? null)
    : connections.length === 1
      ? connections[0]!
      : null;
  const elsewhere =
    wanted && !chosen ? (graph.data.find((c) => c.id === wanted) ?? null) : undefined;

  return (
    <>
      {header}
      <Tabs
        value={tab}
        onValueChange={(v) =>
          go({ tab: v === "overview" ? null : v, q: null, view: null, filter: null })
        }
      >
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="users">Users</TabsTrigger>
          <TabsTrigger value="groups">Groups</TabsTrigger>
          <TabsTrigger value="applications">Applications</TabsTrigger>
        </TabsList>
        {elsewhere !== undefined && (
          <p
            role="status"
            className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-warning/40 bg-warning-soft p-3 text-sm"
          >
            {elsewhere ? (
              <>
                <span>
                  This directory belongs to {clientName(elsewhere)}, not to the selected client.
                </span>
                <Button size="sm" variant="outline" onClick={() => setClientId(elsewhere.clientId)}>
                  Switch to {clientName(elsewhere)}
                </Button>
              </>
            ) : (
              "This directory is not available. It was removed, or you have no access to its client."
            )}
          </p>
        )}
        {(connections.length > 1 || (chosen && tab !== "overview")) && (
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
            {connections.length > 1 ? (
              <>
                <span id="directory-label" className="font-medium">
                  Directory
                </span>
                <Select
                  value={chosen?.id ?? (tab === "overview" ? ALL : "")}
                  onValueChange={(v) =>
                    go({ connection: v === ALL ? null : v, q: null, filter: null })
                  }
                >
                  <SelectTrigger
                    ref={selector}
                    size="sm"
                    aria-labelledby="directory-label"
                    className="w-full sm:w-80"
                  >
                    <SelectValue placeholder="Choose a directory" />
                  </SelectTrigger>
                  <SelectContent>
                    {tab === "overview" && (
                      <SelectItem value={ALL}>All {connections.length} directories</SelectItem>
                    )}
                    {connections.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {clientId ? "" : `${clientName(c)} · `}
                        {c.displayName}
                        {c.status === "disabled" ? " (disconnected)" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>
            ) : (
              <span className="font-medium">
                {clientName(chosen!)} · {chosen!.displayName}
              </span>
            )}
            {chosen && tab !== "overview" && (
              <span className="min-w-0 text-xs text-muted-foreground">
                <DirectoryIdentity connection={chosen} kind={kindOf(chosen)} />
              </span>
            )}
            {chosen && tab !== "overview" && disconnectedText(chosen) && (
              <p className="basis-full text-xs text-warning">{disconnectedText(chosen)}</p>
            )}
          </div>
        )}
        <TabsContent value="overview">
          <Overview
            connections={connections}
            shown={chosen ? [chosen] : connections}
            clientName={clientName}
            clientId={clientId}
            kindOf={kindOf}
            onOpen={go}
          />
          <div className="mt-4 grid gap-3">
            <FoundDirectories
              found={found}
              failed={failed}
              checked={checked}
              clientName={clientId ? undefined : (id) => clientName({ clientId: id })}
            />
            <div>
              <AddDirectoryButton clientId={clientId} />
            </div>
          </div>
        </TabsContent>
        {tab !== "overview" && !chosen && (
          <TabsContent value={tab}>
            <ChooseDirectory
              connections={connections}
              clientName={clientName}
              kindOf={kindOf}
              onChoose={(id) => {
                // The buttons disappear with the choice; the selector names what was chosen.
                selector.current?.focus();
                go({ connection: id });
              }}
            />
          </TabsContent>
        )}
        {chosen &&
          (["users", "groups"] as const).map((t) => (
            <TabsContent key={t} value={t}>
              {t === "users" && isCustomerDirectory(kindOf(chosen)) && (
                <p className="mb-3 text-xs text-muted-foreground">{CUSTOMER_EMAIL_NOTE}</p>
              )}
              <ListOf
                connection={chosen}
                type={TYPE_OF_TAB[t]}
                about={ABOUT_LIST[TYPE_OF_TAB[t]]}
                filter={params.get("filter")}
                onFilter={(filter) => go({ filter })}
              />
            </TabsContent>
          ))}
        {chosen && (
          <TabsContent value="applications">
            <Segmented
              className="mb-3"
              aria-label="Kind of application"
              value={enterprise ? "enterprise" : "registrations"}
              onValueChange={(v) =>
                go({ view: v === "enterprise" ? "enterprise" : null, filter: null })
              }
            >
              <SegmentedItem value="registrations">App registrations</SegmentedItem>
              <SegmentedItem value="enterprise">Enterprise applications</SegmentedItem>
            </Segmented>
            <ListOf
              connection={chosen}
              type={enterprise ? "service_principal" : "application"}
              about={ABOUT_LIST[enterprise ? "service_principal" : "application"]}
              search={params.get("q") ?? undefined}
              filter={params.get("filter")}
              onFilter={(filter) => go({ filter })}
            />
          </TabsContent>
        )}
      </Tabs>
    </>
  );
}

/** Several directories and none chosen: which one, instead of the first one by chance. */
function ChooseDirectory({
  connections,
  clientName,
  kindOf,
  onChoose,
}: {
  connections: readonly GraphConnection[];
  clientName: (c: GraphConnection) => string;
  kindOf: (c: GraphConnection) => DirectoryKind | null;
  onChoose: (connectionId: string) => void;
}) {
  const { organization } = useWorkspace();
  const now = useNow();
  return (
    <section aria-labelledby="choose-directory" className="grid gap-3">
      <div>
        <h2 id="choose-directory" className="font-medium">
          Choose a directory
        </h2>
        <p className="text-sm text-muted-foreground">
          Each directory has its own users, groups and applications.
        </p>
      </div>
      <ul className="grid gap-3 md:grid-cols-2">
        {connections.map((c) => (
          <li key={c.id}>
            <button
              type="button"
              onClick={() => onChoose(c.id)}
              className="grid h-full w-full content-start gap-1 rounded-lg border bg-card p-4 text-left text-sm outline-none hover:border-primary/40 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex flex-wrap items-center gap-2 font-medium">
                <span className="wrap-anywhere">{c.displayName}</span>
                <MainStateBadge connection={c} />
              </span>
              <span className="text-xs text-muted-foreground">{clientName(c)}</span>
              <span className="text-xs text-muted-foreground">
                <DirectoryIdentity connection={c} kind={kindOf(c)} />
              </span>
              <span className="text-xs text-muted-foreground">
                {lastReadText(directoryReads(c, now, organization.settings.stale_after_hours))}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ListOf({
  connection,
  type,
  about,
  search,
  filter,
  onFilter,
}: {
  connection: GraphConnection;
  type: DirectoryObjectType;
  about: string;
  search?: string;
  /** From the address, so that a link can open the list it speaks about. */
  filter: string | null;
  onFilter: (filter: DirectoryFilter | null) => void;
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
      about={about}
      search={search}
      filter={listFilter(type, filter)}
      onFilter={(f) => onFilter(f === "returned" ? null : f)}
    />
  );
}

type Open = (next: {
  tab?: string;
  view?: string | null;
  connection?: string;
  q?: string;
  filter?: DirectoryFilter;
}) => void;

const TAB_OF_TYPE: Record<DirectoryObjectType, { tab: string; view: string | null }> = {
  user: { tab: "users", view: null },
  group: { tab: "groups", view: null },
  application: { tab: "applications", view: null },
  service_principal: { tab: "applications", view: "enterprise" },
};

function Overview({
  connections,
  shown,
  clientName,
  clientId,
  kindOf,
  onOpen,
}: {
  connections: GraphConnection[];
  /** The chosen directory, or all of them. */
  shown: GraphConnection[];
  clientName: (c: GraphConnection) => string;
  clientId: string | null;
  kindOf: (c: GraphConnection) => DirectoryKind | null;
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
      {shown.map((c) => (
        <TenantCard
          key={c.id}
          connection={c}
          client={clientName(c)}
          kind={kindOf(c)}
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
  kind,
  reads,
  counts,
  alerts,
  onOpen,
}: {
  connection: GraphConnection;
  client: string;
  kind: DirectoryKind | null;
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
            <MainStateBadge connection={c} />
            {c.isSynthetic && <Badge variant="muted">Synthetic</Badge>}
          </CardTitle>
          <CardDescription>
            <DirectoryIdentity connection={c} kind={kind} /> · {lastReadText(reads)}
          </CardDescription>
          {disconnected && <p className="mt-1 text-xs text-warning">{disconnected}</p>}
          {c.status === "error" && c.statusMessage && (
            <p className="mt-1 text-xs wrap-anywhere text-warning">{c.statusMessage}</p>
          )}
        </div>
      </CardHeader>
      <CardContent className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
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
            {reads.map((r) => (
              <tbody key={r.type} className="border-t" data-testid={`list-${r.type}`}>
                <tr className="align-top">
                  <td className="py-1.5 pr-4">
                    <button
                      type="button"
                      className="text-left font-medium hover:underline"
                      onClick={() => onOpen({ ...TAB_OF_TYPE[r.type], connection: c.id })}
                    >
                      {DIRECTORY_LABEL[r.type]}
                    </button>
                  </td>
                  <td className="py-1.5 pr-4 text-right tabular-nums">
                    <Count read={r} counts={counts} />
                  </td>
                  <td className="py-1.5 pr-4">
                    <SourceStateBadge state={r.state} />
                  </td>
                  <td className="py-1.5 pr-4 text-xs whitespace-nowrap">
                    {r.lastCompleteAt ? formatDate(r.lastCompleteAt, { time: true }) : "None yet"}
                  </td>
                  <td className="py-1.5 text-xs whitespace-nowrap">
                    {r.lastAttemptAt ? formatDate(r.lastAttemptAt, { time: true }) : "None yet"}
                  </td>
                </tr>
                {r.reason && (
                  <tr>
                    <td colSpan={5} className="pb-1.5 text-xs text-muted-foreground">
                      {directoryReadText(r)}
                    </td>
                  </tr>
                )}
              </tbody>
            ))}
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
/** Applications added each time more of them are asked for. */
const MORE = 20;

/**
 * Applications whose credentials ended or end soon, by the dates Microsoft returned, and how many
 * have an expired credential of any age: time alone never makes an expired credential disappear.
 */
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
  const expired = useRepoQuery(
    ["directory", "expired", c.id, ...lists.map((r) => r.lastCompleteAt)],
    (r) => countExpiredApplications(r, c),
    { enabled: unread.length < lists.length },
  );
  const totals = expiredTotals(expired.isError ? "failed" : expired.data, c);
  const [shown, setShown] = useState(FIRST);
  const list = useRef<HTMLUListElement>(null);
  const rest = alerts && alerts !== "failed" ? alerts.length - shown : 0;
  return (
    <section aria-label={`Application credentials of ${c.displayName}`}>
      <h3 className="mb-1 text-sm font-medium">Application credentials</h3>
      <p className="mb-2 text-xs text-muted-foreground">
        Expiring within {alertDays} days, or expired in the last {alertDays} days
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
            <ul ref={list} className="grid gap-2 text-sm">
              {alerts.slice(0, shown).map((a) => (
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
          {rest > 0 && (
            <button
              type="button"
              className="mt-2 min-h-6 text-xs font-medium text-primary hover:underline pointer-coarse:min-h-8"
              onClick={() => {
                // The button can disappear: the reader continues at the first entry it added.
                flushSync(() => setShown(shown + MORE));
                list.current?.children[shown]?.querySelector("button")?.focus();
              }}
            >
              {rest > MORE ? `Show ${MORE} more of ${rest}` : `Show ${rest} more`}
            </button>
          )}
          {totals.some((t) => t.count !== 0) && (
            <div className="mt-3 border-t pt-2 text-xs" data-testid="expired-any-age">
              <p className="text-muted-foreground">With an expired credential of any age:</p>
              <ul className="my-1 grid gap-0.5">
                {totals.map((t) =>
                  t.count === 0 ? null : (
                    <li key={t.type}>
                      {t.count === null ? (
                        <span className="text-muted-foreground">
                          {DIRECTORY_LABEL[t.type]}: could not be loaded
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="min-h-6 text-left font-medium text-primary hover:underline pointer-coarse:min-h-8"
                          onClick={() =>
                            onOpen({
                              ...TAB_OF_TYPE[t.type],
                              connection: c.id,
                              filter: "expired",
                            })
                          }
                        >
                          {t.text}
                        </button>
                      )}
                    </li>
                  ),
                )}
              </ul>
              {totals.some((t) => t.count) && (
                <p className="text-muted-foreground">{EXPIRED_IS_NOT_AN_OUTAGE_MANY}</p>
              )}
            </div>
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
