"use client";

import { ContactRound, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { PageHeader } from "@/components/shared/page-header";
import { shortId } from "@/components/shared/copy-id";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AboutData } from "@/features/shared/capability-read-state";
import {
  useClientMap,
  useClientName,
  useGraphConnections,
  useRepoQuery,
  useDirectoryTitle,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useNow } from "@/lib/data/use-now";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import {
  CUSTOMER_EMAIL_NOTE,
  DIRECTORY_CLASS_LABEL,
  directoryClass,
  isCustomerDirectory,
  type DirectoryKind,
  type KindSource,
} from "@/lib/domain/customer-directories";
import {
  DIRECTORY_LABEL,
  DIRECTORY_SHORT,
  joinNames,
  listFilter,
  unconfirmedText,
  type CredentialAlert,
  type DirectoryCounts,
  type DirectoryFilter,
  type DirectoryObject,
  type DirectoryObjectType,
} from "@/lib/domain/directory";
import {
  directoryRead,
  directoryReads,
  disconnectedText,
  lastReadText,
  type DirectoryRead,
} from "@/lib/domain/directory-read";
import { formatDate, formatNumber } from "@/lib/domain/format";
import type { GraphConnection } from "@/lib/domain/types";
import {
  AddDirectoryButton,
  DirectoryIdentity,
  DirectoryTypeBadge,
  FoundDirectories,
  useAzureDirectories,
  useCanConnect,
} from "./directories";
import { DirectoryList } from "./directory-list";
import { endDateText, KIND_LABEL, useAlertDays } from "./directory-view";
import { ChecksList, useDirectoryChecks } from "./identity-checks";
import { DirectoryObjectPanel } from "./object-panel";
import { ReadSummary, useDirectoryReads } from "./read-summary";

const TABS = ["overview", "users", "groups", "applications"] as const;
type Tab = (typeof TABS)[number];

type PageParam = "tab" | "view" | "connection" | "q" | "filter" | "object";

/** The selector's entry for the overview of every directory in scope. */
const ALL = "all";

const TYPE_OF_TAB: Record<Exclude<Tab, "overview" | "applications">, DirectoryObjectType> = {
  users: "user",
  groups: "group",
};

const ABOUT_LIST: Record<DirectoryObjectType, string> = {
  user: "The basic profile only. Whether an account is enabled or a guest is not read.",
  group:
    "Groups, their type and their direct members. Microsoft does not list hidden members and, in larger groups, service principals. Owners of groups are not read.",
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
  const title = useDirectoryTitle();
  const { clientId, setClientId } = useScope();
  const can = useCan();
  const href = useHref();
  // Every directory the reader can see, so that a link to one outside the scope can say so.
  const graph = useGraphConnections(null);
  const { found, failed, kindOf, kindSource } = useAzureDirectories(clientId);
  const canConnect = useCanConnect();
  const nameOf = useClientName();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const allowed = can("identity.view");
  const selector = useRef<HTMLButtonElement>(null);
  // The object of a link, or the row that was opened. A new address replaces what is open.
  const linked = params.get("object");
  const [opened, setOpened] = useState<Opened>({ link: linked, id: linked, row: null });
  if (opened.link !== linked) setOpened({ link: linked, id: linked, row: null });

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
                Directory data as Microsoft Graph returns it: no sign-in activity, directory roles
                or effective access. A missing entry does not prove that an object was deleted. The
                checks compare dates and lists of a complete read; they are no verdict.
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
      title(a).localeCompare(title(b)),
  );
  const wanted = params.get("connection");
  const chosen = wanted
    ? (connections.find((c) => c.id === wanted) ?? null)
    : connections.length === 1
      ? connections[0]!
      : null;
  const type =
    tab === "users"
      ? "user"
      : tab === "groups"
        ? "group"
        : enterprise
          ? "service_principal"
          : "application";
  const elsewhere =
    wanted && !chosen ? (graph.data.find((c) => c.id === wanted) ?? null) : undefined;

  const open = (row: DirectoryObject) => setOpened({ link: linked, id: row.objectId, row });

  return (
    <>
      {header}
      <Tabs
        value={tab}
        onValueChange={(v) =>
          go({ tab: v === "overview" ? null : v, q: null, view: null, filter: null, object: null })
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
                    // Search, filter and rows per page stay: they fit every directory (C-17).
                    go({ connection: v === ALL ? null : v, q: null, object: null })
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
                        {title(c)}
                        {kindOf(c) && ` · ${DIRECTORY_CLASS_LABEL[directoryClass(kindOf(c))]}`}
                        {c.status === "disabled" ? " (disconnected)" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>
            ) : (
              <span className="font-medium">
                {clientName(chosen!)} · {title(chosen!)}
              </span>
            )}
            {chosen && tab !== "overview" && (
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <DirectoryTypeBadge kind={kindOf(chosen)} source={kindSource} />
                <DirectoryIdentity connection={chosen} />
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
            kindSource={kindSource}
            onOpen={go}
          />
          <div className="mt-4 grid gap-3">
            <FoundDirectories
              found={found}
              failed={failed}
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
              kindSource={kindSource}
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
                onOpen={open}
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
                go({ view: v === "enterprise" ? "enterprise" : null, filter: null, object: null })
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
              onOpen={open}
            />
          </TabsContent>
        )}
      </Tabs>
      {opened.id && chosen && tab !== "overview" && (
        <DirectoryObjectPanel
          key={`${chosen.id}|${type}|${opened.id}`}
          connectionId={chosen.id}
          type={type}
          objectId={opened.id}
          known={opened.row}
          onClose={() => {
            setOpened({ link: linked, id: null, row: null });
            if (linked) go({ object: null });
          }}
        />
      )}
    </>
  );
}

/** Several directories and none chosen: which one, instead of the first one by chance. */
function ChooseDirectory({
  connections,
  clientName,
  kindOf,
  kindSource,
  onChoose,
}: {
  connections: readonly GraphConnection[];
  clientName: (c: GraphConnection) => string;
  kindOf: (c: GraphConnection) => DirectoryKind | null;
  kindSource: KindSource;
  onChoose: (connectionId: string) => void;
}) {
  const title = useDirectoryTitle();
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
                <span className="wrap-anywhere">{title(c)}</span>
                {(kindOf(c) || kindSource !== "loading") && (
                  <Badge variant={kindOf(c) ? "outline" : "muted"}>
                    {DIRECTORY_CLASS_LABEL[directoryClass(kindOf(c))]}
                  </Badge>
                )}
                <MainStateBadge connection={c} />
              </span>
              <span className="text-xs text-muted-foreground">
                {clientName(c)}
                {c.externalTenantId && (
                  <>
                    {" "}
                    · Tenant <span className="font-mono">{shortId(c.externalTenantId)}</span>
                  </>
                )}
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
  onOpen,
}: {
  connection: GraphConnection;
  type: DirectoryObjectType;
  about: string;
  search?: string;
  /** From the address, so that a link can open the list it speaks about. */
  filter: string | null;
  onFilter: (filter: DirectoryFilter | null) => void;
  onOpen: (object: DirectoryObject) => void;
}) {
  const { organization } = useWorkspace();
  const now = useNow();
  const read = directoryRead(connection, type, now, organization.settings.stale_after_hours);
  return (
    <DirectoryList
      key={`${type}|${search ?? ""}`}
      type={type}
      read={read}
      disconnected={disconnectedText(connection)}
      about={about}
      search={search}
      filter={listFilter(type, filter)}
      onFilter={(f) => onFilter(f === "returned" ? null : f)}
      onOpen={onOpen}
    />
  );
}

type Open = (next: {
  tab?: string;
  view?: string | null;
  connection?: string;
  object?: string;
  filter?: DirectoryFilter;
}) => void;

interface Opened {
  /** The `object` of the address this belongs to. */
  link: string | null;
  id: string | null;
  row: DirectoryObject | null;
}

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
  kindSource,
  onOpen,
}: {
  connections: GraphConnection[];
  /** The chosen directory, or all of them. */
  shown: GraphConnection[];
  clientName: (c: GraphConnection) => string;
  clientId: string | null;
  kindOf: (c: GraphConnection) => DirectoryKind | null;
  kindSource: KindSource;
  onOpen: Open;
}) {
  const clients = useClientMap();
  const counts = useRepoQuery(["directory", "counts", clientId], (r) =>
    r.directoryCounts(clientId),
  );
  const checks = useDirectoryChecks(clientId);
  // One directory shows its applications by name; several show numbers that lead to them.
  const alone = shown.length === 1;
  const alerts = useRepoQuery(
    ["directory", "alerts", clientId],
    (r) => r.listCredentialAlerts(clientId),
    { enabled: alone },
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
          kindSource={kindSource}
          counts={counts.isError ? "failed" : counts.data?.get(c.id)}
          checks={checks}
          alerts={
            !alone
              ? "not_shown"
              : alerts.isError
                ? "failed"
                : alerts.data?.filter((a) => a.connectionId === c.id)
          }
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
  kindSource,
  counts,
  checks,
  alerts,
  onOpen,
}: {
  connection: GraphConnection;
  client: string;
  kind: DirectoryKind | null;
  kindSource: KindSource;
  counts: DirectoryCounts | "failed" | undefined;
  checks: ReturnType<typeof useDirectoryChecks>;
  /** Given for a directory that is shown alone. */
  alerts: CredentialAlert[] | "failed" | "not_shown" | undefined;
  onOpen: Open;
}) {
  const title = useDirectoryTitle();
  const { lists } = useDirectoryReads(c);
  const disconnected = disconnectedText(c);
  return (
    <Card data-testid={`tenant-${c.id}`}>
      <CardHeader>
        <div className="min-w-0">
          <CardTitle className="flex flex-wrap items-center gap-2">
            {client} <span className="font-normal text-muted-foreground">· {title(c)}</span>
            <DirectoryTypeBadge kind={kind} source={kindSource} />
            <MainStateBadge connection={c} />
            {c.isSynthetic && <Badge variant="muted">Synthetic</Badge>}
          </CardTitle>
          <CardDescription>
            <DirectoryIdentity connection={c} />
          </CardDescription>
          {disconnected && <p className="mt-1 text-xs text-warning">{disconnected}</p>}
          {c.status === "error" && c.statusMessage && (
            <p className="mt-1 text-xs wrap-anywhere text-warning">{c.statusMessage}</p>
          )}
        </div>
      </CardHeader>
      <CardContent className="grid gap-x-8 gap-y-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid content-start gap-3">
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
            {lists.map((r) => (
              <li key={r.type} data-testid={`list-${r.type}`}>
                <button
                  type="button"
                  className="grid h-full w-full content-start gap-0.5 rounded-md border px-3 py-2 text-left outline-none hover:border-primary/40 focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => onOpen({ ...TAB_OF_TYPE[r.type], connection: c.id })}
                >
                  <span className="text-xs text-muted-foreground">{DIRECTORY_LABEL[r.type]}</span>
                  <Count read={r} counts={counts} />
                </button>
              </li>
            ))}
          </ul>
          <ReadSummary connection={c} />
        </div>
        <section aria-label={`Checks of ${title(c)}`}>
          <h3 className="mb-1.5 text-sm font-medium">Checks</h3>
          <ChecksList connection={c} checks={checks} />
        </section>
        {alerts !== "not_shown" && (
          <CredentialSection connection={c} reads={lists} alerts={alerts} onOpen={onOpen} />
        )}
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
  const word = (text: string) => <span className="text-sm text-muted-foreground">{text}</span>;
  if (!r.hasCompleteRead) return word(r.state === "not_read" ? "Not read yet" : "Unavailable");
  if (counts === "failed") return word("Not loaded");
  if (!counts) return word("Loading…");
  return (
    <span
      className="text-lg leading-6 font-semibold tabular-nums"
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
 * Applications whose credentials ended or end soon, by the dates Microsoft returned. Expired ones
 * of any age are counted by the check beside it, which time alone never empties.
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
  const title = useDirectoryTitle();
  const now = useNow();
  const alertDays = useAlertDays();
  const lists = reads.filter((r) => r.type === "application" || r.type === "service_principal");
  const unread = lists.filter((r) => !r.hasCompleteRead);
  const old = lists.filter((r) => r.hasCompleteRead && r.state !== "complete");
  const [shown, setShown] = useState(FIRST);
  const list = useRef<HTMLUListElement>(null);
  const rest = alerts && alerts !== "failed" ? alerts.length - shown : 0;
  return (
    <section
      aria-label={`Application credentials of ${title(c)}`}
      className="border-t pt-4 lg:col-span-2"
    >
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
            <ul ref={list} className="grid gap-x-8 gap-y-2 text-sm lg:grid-cols-2">
              {alerts.slice(0, shown).map((a) => (
                <li key={a.appKey} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <button
                    type="button"
                    className="text-left font-medium wrap-anywhere hover:underline"
                    onClick={() =>
                      onOpen({ ...TAB_OF_TYPE[a.type], connection: c.id, object: a.objectId })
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
