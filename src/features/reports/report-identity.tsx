"use client";

import type { ReactNode } from "react";
import { endDateText, KIND_LABEL, useAlertDays } from "@/features/identity/directory-view";
import {
  countExpiredApplications,
  expiredCountText,
  type ExpiredApplications,
} from "@/lib/data/expired-applications";
import { useRepoQuery } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useCan, useWorkspace } from "@/lib/data/workspace-context";
import {
  APPLICATION_LISTS,
  CAPABILITY_OF_RELATION,
  CAPABILITY_OF_TYPE,
  DIRECTORY_LABEL,
  DIRECTORY_SHORT,
  EXPIRED_IS_NOT_AN_OUTAGE_MANY,
  joinNames,
  type CredentialAlert,
  type DirectoryCounts,
  type DirectoryObjectType,
  type DirectoryRelation,
  type IdentityCapability,
} from "@/lib/domain/directory";
import {
  directoryReads,
  directoryReadText,
  disconnectedText,
  replacedLists,
  withoutReplaced,
  type DirectoryRead,
} from "@/lib/domain/directory-read";
import { directoryTitles } from "@/lib/domain/connection-name";
import { CHECK_TEXT, factsAge, type DirectoryChecks } from "@/lib/domain/directory-findings";
import { hasLimits, relationLimitText } from "@/lib/domain/directory-relations";
import type { CsvColumn } from "@/lib/domain/csv";
import {
  DIRECTORY_KIND_LABEL,
  DISCOVERY_LIMIT,
  foundSource,
  foundStatus,
  unconnectedDirectories,
  type FoundDirectory,
} from "@/lib/domain/customer-directories";
import { readLinkedDirectories } from "@/lib/data/linked-directories";
import { objectTypeLabel } from "@/lib/domain/directory-changes";
import { formatDate, formatNumber } from "@/lib/domain/format";
import { SOURCE_READ_LABEL } from "@/lib/domain/read-status";
import type { Client, GraphConnection } from "@/lib/domain/types";
import {
  csv,
  notLoaded,
  Section,
  sectionOf,
  SimpleTable,
  type Built,
  type Extra,
} from "./report-parts";
import type { ReportParams } from "./report-types";

/**
 * Microsoft identity report (plan 6.4): counts per list and tenant, and applications whose
 * credentials ended or end soon. It contains no list of people, so no personal data leaves
 * CloudLedger in a file. Tenants are listed one by one and never added up, and a list without a
 * complete read says so instead of showing zero.
 */

interface IdentityData {
  connections: GraphConnection[];
  counts: Map<string, DirectoryCounts>;
  alerts: CredentialAlert[];
  clients: Client[];
  /** Directories Azure names without a connection; null when that could not be read. */
  found: FoundDirectory[] | null;
  /**
   * Applications with an expired credential of any age, per connection. The alerts end a fixed
   * number of days after the end date; without this count, "none" would hide earlier ones.
   */
  expired: Map<string, ExpiredApplications>;
  /** Lists of disconnected directories, `connection|list`, read again through a newer connection. */
  replaced: Set<string>;
  /** Owners, permissions and members; null when they could not be read. */
  checks: Map<string, DirectoryChecks> | null;
}

function useIdentityData(p: ReportParams, enabled: boolean) {
  return useRepoQuery(
    ["report", "identity", p.client, p.directory],
    async (r): Promise<IdentityData> => {
      const [every, clients] = await Promise.all([
        r.listGraphConnections(p.client),
        r.listClients(),
      ]);
      // One directory: nothing of another one is read or shown. Its title still tells it apart.
      const connections = every.filter((c) => !p.directory || c.id === p.directory);
      const titles = directoryTitles(every);
      const [counts, alerts] = connections.length
        ? await Promise.all([r.directoryCounts(p.client), r.listCredentialAlerts(p.client)])
        : [new Map<string, DirectoryCounts>(), []];
      // Two additions to the report: when one cannot be read, the report says so and stays.
      const [found, expired, checks] = await Promise.all([
        p.directory
          ? []
          : Promise.all([readLinkedDirectories(r, p.client), r.listConnections(p.client)]).then(
              ([linked, azure]) => unconnectedDirectories(linked, azure, connections),
              () => null,
            ),
        countExpiredApplications(r, connections, p.client),
        connections.length
          ? r.directoryChecks(p.client).catch(() => null)
          : new Map<string, DirectoryChecks>(),
      ]);
      // A directory that was disconnected and connected again is stored twice for a while. Its
      // credentials are listed once, from the newer read.
      const replaced = replacedLists(connections);
      for (const [id, totals] of expired)
        for (const type of APPLICATION_LISTS)
          if (replaced.has(`${id}|${type}`)) delete totals[type];
      return {
        connections: connections.map((c) => ({ ...c, displayName: titles.get(c.id)! })),
        counts,
        alerts: withoutReplaced(
          alerts.filter((a) => connections.some((c) => c.id === a.connectionId)),
          connections,
        ),
        clients,
        found,
        expired,
        replaced,
        checks,
      };
    },
    { enabled },
  );
}

const refined = (p: ReportParams) => !!(p.subscription || p.project || p.environment);

interface ListRow {
  connection: GraphConnection;
  client: string;
  read: DirectoryRead;
  count: string;
}

const countOf = (read: DirectoryRead, counts: DirectoryCounts | undefined) =>
  !read.hasCompleteRead
    ? read.state === "not_read"
      ? "Not read yet"
      : "Unavailable"
    : counts
      ? formatNumber(counts[read.type])
      : "Not available";

/** The lists that hold credentials, and what may be missing from an answer about them. */
function credentialNote(reads: readonly DirectoryRead[]): {
  /** Whether the lists that hold credentials were read completely: all, some or none. */
  read: "all" | "some" | "none";
  note: string | null;
} {
  const lists = reads.filter((r) => r.type === "application" || r.type === "service_principal");
  const unread = lists.filter((r) => !r.hasCompleteRead);
  const old = lists.filter((r) => r.hasCompleteRead && r.state !== "complete");
  const names = (rows: readonly DirectoryRead[]) =>
    joinNames([...new Set(rows.map((r) => DIRECTORY_SHORT[r.type]))]);
  const parts = [
    unread.length ? `Not included, because there is no complete read: ${names(unread)}.` : null,
    old.length ? `Data may be out of date: ${names(old)}.` : null,
  ].filter((x): x is string => x !== null);
  return {
    read: unread.length === 0 ? "all" : unread.length < lists.length ? "some" : "none",
    note: parts.length ? parts.join(" ") : null,
  };
}

export function useIdentityReport(p: ReportParams): Built | null {
  const { organization } = useWorkspace();
  const allowed = useCan()("identity.view");
  const now = useNow();
  const alertDays = useAlertDays();
  const q = useIdentityData(p, allowed);
  const title = "Microsoft identity";
  if (!allowed)
    return {
      csv: null,
      body: (
        <Section title={title}>
          <p className="text-sm text-muted-foreground">Your role does not include this report.</p>
        </Section>
      ),
    };
  if (!q.data) return notLoaded(q, title);
  const { connections, counts, alerts, clients, found, expired, replaced, checks } = q.data;
  const clientName = (id: string) => clients.find((c) => c.id === id)?.name ?? "Client";
  const sorted = [...connections].sort(
    (a, b) =>
      clientName(a.clientId).localeCompare(clientName(b.clientId)) ||
      a.displayName.localeCompare(b.displayName),
  );
  const rows: ListRow[] = sorted.flatMap((c) =>
    directoryReads(c, now, organization.settings.stale_after_hours).map((read) => ({
      connection: c,
      client: clientName(c.clientId),
      read,
      count: countOf(read, counts.get(c.id)),
    })),
  );
  const without = clients
    .filter(
      (c) => (!p.client || c.id === p.client) && !connections.some((g) => g.clientId === c.id),
    )
    .map((c) => c.name)
    .sort();
  if (!connections.length)
    return {
      csv: null,
      body: (
        <Section title={title}>
          <p className="text-sm text-muted-foreground">
            Microsoft Graph is not connected{p.client ? " for this client" : ""}. This report needs
            the optional Microsoft Graph connection; Azure works without it.
          </p>
          <NotConnected found={found} clientName={clientName} />
        </Section>
      ),
    };
  /** One line for each directory that has something to say, with its client and name. */
  const perDirectory = (textOf: (c: GraphConnection) => string | null) =>
    sorted.flatMap((c) => {
      const text = textOf(c);
      return text
        ? [{ id: c.id, text: `${clientName(c.clientId)}, ${c.displayName}: ${text}` }]
        : [];
    });
  // Lists behind the credentials below, without those that a newer connection has read again.
  const used = rows.filter((r) => !replaced.has(`${r.connection.id}|${r.read.type}`));
  const readsOf = (c: GraphConnection) =>
    used.filter((r) => r.connection.id === c.id).map((r) => r.read);
  const credentialsRead = credentialNote(used.map((r) => r.read)).read;
  const credentialNotes = perDirectory((c) => credentialNote(readsOf(c)).note);
  const disconnected = perDirectory(disconnectedText);
  const repeated = perDirectory((c) =>
    APPLICATION_LISTS.some((t) => replaced.has(`${c.id}|${t}`))
      ? joinNames(
          APPLICATION_LISTS.filter((t) => replaced.has(`${c.id}|${t}`)).map(
            (t) => DIRECTORY_SHORT[t],
          ),
        )
      : null,
  );
  const connectionOf = new Map(connections.map((c) => [c.id, c]));
  // The data of a disconnected directory is no longer updated; its lists above say so.
  const facts = sorted
    .filter((c) => c.status !== "disabled")
    .flatMap((c) =>
      directoryFacts(
        c,
        clientName(c.clientId),
        checks?.get(c.id),
        now,
        organization.settings.stale_after_hours,
      ),
    );
  const unknownAge = perDirectory((c) => expiredUnknown(expired.get(c.id)));
  const anyAge = perDirectory((c) => expiredText(expired.get(c.id)));
  return {
    csv: csv(
      "microsoft-identity",
      csvRows({
        rows,
        facts,
        alerts,
        found: found ?? [],
        expired,
        connectionOf,
        credentialNoteOf: (id) =>
          connectionOf.has(id) ? credentialNote(readsOf(connectionOf.get(id)!)).note : null,
        clientName,
      }),
      CSV_COLUMNS,
    ),
    body: (
      <>
        <Section
          title="Lists per directory"
          note="Stored objects Microsoft returned in the last complete read of each list. Every directory (tenant) is listed by itself; they are not added up. How far owners, permissions and members were read is in the next table."
        >
          <SimpleTable
            rows={rows}
            columns={[
              { header: "Client", cell: (r) => r.client },
              {
                header: "Directory",
                cell: (r) => (
                  <>
                    <span className="wrap-anywhere">{r.connection.displayName}</span>
                    <span className="block font-mono break-all text-muted-foreground">
                      {r.connection.externalTenantId}
                    </span>
                  </>
                ),
                className: "min-w-44 print:min-w-0",
              },
              { header: "List", cell: (r) => DIRECTORY_LABEL[r.read.type] },
              { header: "Count", cell: (r) => r.count, className: "text-right tabular-nums" },
              {
                header: "Last complete read (UTC)",
                cell: (r) =>
                  r.read.lastCompleteAt
                    ? formatDate(r.read.lastCompleteAt, { time: true })
                    : "None yet",
              },
              {
                header: "State",
                cell: (r) => directoryReadText(r.read) ?? SOURCE_READ_LABEL[r.read.state],
                className: "min-w-52 print:min-w-0",
              },
            ]}
          />
          {disconnected.map((d) => (
            <p key={d.id} className="mt-2 text-xs text-muted-foreground">
              {d.text}
            </p>
          ))}
          {without.length > 0 && (
            <p className="mt-2 text-xs text-muted-foreground">
              Microsoft Graph is not connected for {joinNames(without)}.
            </p>
          )}
          <NotConnected found={found} clientName={clientName} />
        </Section>
        <Section
          title="Applications and groups"
          note="CloudLedger's counts from what Microsoft returned: owners, granted Microsoft Graph application permissions, federated credentials and group members. They are facts with their coverage, not a security rating."
        >
          {checks ? (
            <SimpleTable
              rows={facts}
              empty="No connected directory."
              columns={[
                {
                  header: "Directory",
                  cell: (r) => (
                    <>
                      <span className="wrap-anywhere">{r.connection.displayName}</span>
                      <span className="block text-muted-foreground">{r.client}</span>
                    </>
                  ),
                },
                { header: "What", cell: (r) => r.label },
                { header: "Count", cell: (r) => r.count, className: "text-right tabular-nums" },
                {
                  header: "Last complete read (UTC)",
                  cell: (r) =>
                    r.limitedAt
                      ? `${r.readAt ? formatDate(r.readAt, { time: true }) : "None yet"} (with limits ${formatDate(r.limitedAt, { time: true })})`
                      : r.readAt
                        ? formatDate(r.readAt, { time: true })
                        : "None yet",
                },
                {
                  header: "Covers",
                  cell: (r) => [r.note ?? "Every object", r.age].filter(Boolean).join(". "),
                  className: "min-w-52 print:min-w-0",
                },
              ]}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Owners, permissions and members could not be loaded.
            </p>
          )}
        </Section>
        <Section
          title="Application credentials"
          note={`Credentials that end within ${alertDays} days or ended in the last ${alertDays} days, by the dates Microsoft returned. One row per application, with the object that holds each credential. Managed identities are not included: Microsoft renews their certificates.`}
        >
          <SimpleTable
            rows={alerts}
            empty={
              credentialsRead === "all"
                ? "None in the last complete read."
                : credentialsRead === "some"
                  ? "None in the lists that were read completely."
                  : "Unknown: no list with application credentials was read completely yet."
            }
            columns={[
              { header: "Application", cell: (a) => a.displayName ?? "Name not returned" },
              { header: "Client", cell: (a) => clientName(a.clientId) },
              {
                header: "Directory",
                cell: (a) => {
                  const c = connectionOf.get(a.connectionId);
                  return (
                    <>
                      {c?.displayName}
                      {c?.status === "disabled" && (
                        <span className="block text-muted-foreground">
                          Disconnected, no longer updated
                        </span>
                      )}
                    </>
                  );
                },
              },
              {
                header: "Application (client) ID",
                cell: (a) => (
                  <span className="font-mono break-all">{a.appId ?? "Not returned"}</span>
                ),
                className: "min-w-44 print:min-w-0",
              },
              {
                header: "Credentials",
                cell: (a) => (
                  <ul className="grid gap-0.5">
                    {a.credentials.map((c, i) => (
                      <li key={`${c.keyId ?? "none"}-${i}`}>
                        {objectTypeLabel(c.type)} · {KIND_LABEL[c.kind]}:{" "}
                        {endDateText({ endAt: c.endAt, renewedByMicrosoft: false }, now)}
                        {!c.confirmed && ` (${NOT_CONFIRMED})`}
                      </li>
                    ))}
                  </ul>
                ),
              },
              {
                header: "Last returned (UTC)",
                cell: (a) => formatDate(a.lastSeenAt, { time: true }),
              },
            ]}
          />
          <DirectoryLines lines={credentialNotes}>What may be missing or old:</DirectoryLines>
          <DirectoryLines lines={unknownAge}>
            Whether credentials expired earlier than that could not be read for:
          </DirectoryLines>
          <DirectoryLines lines={anyAge}>
            Applications with an expired credential of any age, including earlier ones that are not
            listed above. They are in Identity, Applications, with the filter “Expired credential”.{" "}
            {EXPIRED_IS_NOT_AN_OUTAGE_MANY}
          </DirectoryLines>
          <DirectoryLines lines={repeated}>
            Not repeated here, because the same directory was read again through a newer connection:
          </DirectoryLines>
        </Section>
      </>
    ),
  };
}

/** A note with one line for each directory it holds for; nothing when it holds for none. */
function DirectoryLines({
  lines,
  children,
}: {
  lines: readonly { id: string; text: string }[];
  children: ReactNode;
}) {
  if (!lines.length) return null;
  return (
    <div className="mt-2 text-xs text-muted-foreground">
      <p>{children}</p>
      <ul className="mt-1 list-disc pl-5">
        {lines.map((x) => (
          <li key={x.id}>{x.text}</li>
        ))}
      </ul>
    </div>
  );
}

/** "3 app registrations and 1 enterprise application"; null when there is none. */
function expiredText(totals: ExpiredApplications | undefined): string | null {
  const parts = APPLICATION_LISTS.flatMap((t) => {
    const count = totals?.[t];
    return count ? [expiredCountText(t, count)] : [];
  });
  return parts.length ? joinNames(parts) : null;
}

/** Lists that were read but whose number of expired credentials could not be; null when none. */
function expiredUnknown(totals: ExpiredApplications | undefined): string | null {
  const lists = APPLICATION_LISTS.filter((t) => totals?.[t] === null).map(
    (t) => DIRECTORY_SHORT[t],
  );
  return lists.length ? joinNames(lists) : null;
}

/** Directories Azure names that are not part of this report, because nothing reads them. */
function NotConnected({
  found,
  clientName,
}: {
  found: readonly FoundDirectory[] | null;
  clientName: (id: string) => string;
}) {
  if (found && !found.length) return null;
  return (
    <div className="mt-2 text-xs text-muted-foreground" data-testid="report-found-directories">
      {!found ? (
        <p>Whether Azure names further directories could not be read.</p>
      ) : (
        <>
          <p>Found in Azure, not connected, and therefore not in this report:</p>
          <ul className="mt-1 list-disc pl-5">
            {found.map((d) => (
              <li key={`${d.clientId}|${d.tenantId}`}>
                {clientName(d.clientId)}, {d.name}: {DIRECTORY_KIND_LABEL[d.kind]},{" "}
                <span className="font-mono break-all">{d.tenantId}</span>. Source: {foundSource(d)}.
                Status: {foundStatus(d)}
              </li>
            ))}
          </ul>
          <p className="mt-1">{DISCOVERY_LIMIT}</p>
        </>
      )}
    </div>
  );
}

interface Fact {
  connection: GraphConnection;
  client: string;
  label: string;
  count: string;
  /** What the number does not cover; null when every object was read. */
  note: string | null;
  /** That it rests on an older read; null when that is current. */
  age: string | null;
  /** The last complete read it rests on: of the relation, or of the list when it only counts that. */
  readAt: string | null;
  /** A later read with limits; it is never given as a complete one. */
  limitedAt: string | null;
}

/** Owners, permissions, origin and members of one directory; an unread one is never a zero. */
function directoryFacts(
  connection: GraphConnection,
  client: string,
  n: DirectoryChecks | undefined,
  now: Date,
  staleAfterHours: number,
): Fact[] {
  if (!n) return [];
  const fact = (
    label: string,
    count: number,
    read: number,
    of: number,
    list: DirectoryObjectType,
    relation: DirectoryRelation | null,
  ): Fact => {
    const completeAt = (capability: IdentityCapability) =>
      connection.capabilities[capability]?.lastCompleteAt ?? null;
    const listed = !!completeAt(CAPABILITY_OF_TYPE[list]);
    const readAt = completeAt(
      relation ? CAPABILITY_OF_RELATION[relation] : CAPABILITY_OF_TYPE[list],
    );
    const related = relation
      ? connection.capabilities[CAPABILITY_OF_RELATION[relation]]
      : undefined;
    const limits = relation && hasLimits(related) ? relationLimitText(relation) : null;
    return {
      connection,
      client,
      label,
      readAt,
      limitedAt: (hasLimits(related) && related?.limitedAt) || null,
      age: factsAge([list], relation, connection, now, staleAfterHours),
      count:
        !listed || (!read && of > 0)
          ? "Not read yet"
          : read >= of
            ? formatNumber(count)
            : count
              ? `At least ${formatNumber(count)}`
              : "None found so far",
      note: !listed
        ? "The list has no complete read"
        : read < of
          ? [`Known for ${formatNumber(read)} of ${formatNumber(of)}`, limits?.slice(0, -1)]
              .filter(Boolean)
              .join(". ")
          : null,
    };
  };
  const listed = (label: string, count: number) =>
    fact(label, count, n.servicePrincipals, n.servicePrincipals, "service_principal", null);
  const members = fact(
    "Groups whose members were read completely",
    n.membersRead,
    n.groups,
    n.groups,
    "group",
    "group_member",
  );
  const memberLimits = hasLimits(connection.capabilities.directory_group_members)
    ? relationLimitText("group_member")
    : null;
  return [
    fact(
      CHECK_TEXT.no_owner.label,
      n.noOwner,
      n.ownersRead,
      n.applications,
      "application",
      "application_owner",
    ),
    fact(
      "App registrations with one owner",
      n.oneOwner,
      n.ownersRead,
      n.applications,
      "application",
      "application_owner",
    ),
    fact(
      "App registrations with federated credentials",
      n.federated,
      n.federatedRead,
      n.applications,
      "application",
      "federated_credential",
    ),
    fact(
      CHECK_TEXT.high_impact.label,
      n.highImpact,
      n.grantsRead,
      n.grantsOf,
      "service_principal",
      "granted_permission",
    ),
    listed("Enterprise applications registered in this directory", n.originTenant),
    listed("Enterprise applications of Microsoft", n.originMicrosoft),
    listed("Enterprise applications of other organizations", n.originExternal),
    listed("Enterprise applications of unknown origin", n.originUnknown),
    listed("Managed identities", n.managedIdentities),
    n.membersRead < n.groups && !members.note
      ? {
          ...members,
          // No group was read: that is no number of groups.
          count: n.membersRead || n.membersPartial ? members.count : "Not read yet",
          note: [
            `${formatNumber(n.membersRead)} of ${formatNumber(n.groups)}`,
            memberLimits?.slice(0, -1),
          ]
            .filter(Boolean)
            .join(". "),
        }
      : members,
  ];
}

const NOT_CONFIRMED = "not in the latest answer; may no longer apply";

interface CsvRow {
  record:
    | "List"
    | "Applications and groups"
    | "Application credential"
    | "Applications with an expired credential"
    | "Directory not connected";
  client: string;
  directory: string;
  tenantId: string;
  name: string;
  appId: string;
  count: string;
  credential: string;
  endAt: string;
  readAt: string;
  note: string;
}

function csvRows({
  rows,
  facts,
  alerts,
  found,
  expired,
  connectionOf,
  credentialNoteOf,
  clientName,
}: {
  rows: readonly ListRow[];
  facts: readonly Fact[];
  alerts: readonly CredentialAlert[];
  found: readonly FoundDirectory[];
  expired: IdentityData["expired"];
  connectionOf: ReadonlyMap<string, GraphConnection>;
  /** What may be missing or old in the lists with credentials of a connection. */
  credentialNoteOf: (connectionId: string) => string | null;
  clientName: (id: string) => string;
}): CsvRow[] {
  const directoryOf = (c: GraphConnection | undefined) => ({
    directory: c?.displayName ?? "",
    tenantId: c?.externalTenantId ?? "",
  });
  /** A file is read without the notes of the page, so every row of a directory carries its state. */
  const noteOf = (c: GraphConnection | undefined, note: string) =>
    [c ? disconnectedText(c) : null, note].filter(Boolean).join(" ");
  const none = { name: "", appId: "", count: "", credential: "", endAt: "", readAt: "", note: "" };
  return [
    ...rows.map((r): CsvRow => ({
      record: "List",
      client: r.client,
      ...directoryOf(r.connection),
      name: DIRECTORY_LABEL[r.read.type],
      appId: "",
      count: r.count,
      credential: "",
      endAt: "",
      readAt: r.read.lastCompleteAt ?? "",
      note: noteOf(
        r.connection,
        directoryReadText(r.read) ??
          (r.connection.status === "disabled" ? "" : SOURCE_READ_LABEL[r.read.state]),
      ),
    })),
    ...facts.map((r): CsvRow => ({
      ...none,
      record: "Applications and groups",
      client: r.client,
      ...directoryOf(r.connection),
      name: r.label,
      count: r.count,
      readAt: r.readAt ?? "",
      note: noteOf(
        r.connection,
        [
          r.note && `${r.note}.`,
          r.limitedAt && `Read with limits ${formatDate(r.limitedAt, { time: true })} UTC.`,
          r.age,
        ]
          .filter(Boolean)
          .join(" "),
      ),
    })),
    ...alerts.flatMap((a) =>
      a.credentials.map((c): CsvRow => ({
        record: "Application credential",
        client: clientName(a.clientId),
        ...directoryOf(connectionOf.get(a.connectionId)),
        name: a.displayName ?? "",
        appId: a.appId ?? "",
        count: "",
        credential: `${objectTypeLabel(c.type)} · ${KIND_LABEL[c.kind]}`,
        endAt: c.endAt,
        readAt: a.lastSeenAt,
        note: noteOf(
          connectionOf.get(a.connectionId),
          [c.confirmed ? null : `${NOT_CONFIRMED}.`, credentialNoteOf(a.connectionId)]
            .filter(Boolean)
            .join(" "),
        ),
      })),
    ),
    ...rows.flatMap((r): CsvRow[] => {
      const type = r.read.type;
      if (type !== "application" && type !== "service_principal") return [];
      const total = expired.get(r.connection.id)?.[type];
      return total === undefined
        ? []
        : [
            {
              ...none,
              record: "Applications with an expired credential",
              client: r.client,
              ...directoryOf(r.connection),
              name: DIRECTORY_LABEL[type],
              count: total === null ? "Not available" : formatNumber(total),
              readAt: r.read.lastCompleteAt ?? "",
              note: noteOf(
                r.connection,
                [
                  total === null ? "The number could not be read." : "Expired at any time.",
                  directoryReadText(r.read),
                ]
                  .filter(Boolean)
                  .join(" "),
              ),
            },
          ];
    }),
    ...found.map((d): CsvRow => ({
      ...none,
      record: "Directory not connected",
      client: clientName(d.clientId),
      directory: d.name,
      tenantId: d.tenantId,
      name: DIRECTORY_KIND_LABEL[d.kind],
      readAt: d.lastSeenAt ?? "",
      note: `Source: ${foundSource(d)}. ${foundStatus(d)}`,
    })),
  ];
}

const CSV_COLUMNS: CsvColumn<CsvRow>[] = [
  { header: "Record", value: (r) => r.record },
  { header: "Client", value: (r) => r.client },
  { header: "Directory", value: (r) => r.directory },
  { header: "Tenant ID", value: (r) => r.tenantId },
  { header: "List, count or application", value: (r) => r.name },
  { header: "Application (client) ID", value: (r) => r.appId },
  { header: "Count", value: (r) => r.count },
  { header: "Credential", value: (r) => r.credential },
  { header: "End date", value: (r) => r.endAt },
  { header: "Last complete read", value: (r) => r.readAt },
  { header: "State", value: (r) => r.note },
];

const NOTHING: Extra = { node: null, pending: false, missing: null };

/**
 * Application credentials in the Executive summary, one line per directory, only for a reader with
 * `identity.view` and a client scope with a Graph connection. Directories are never added up, and
 * a failed or unread source is named.
 */
export function useIdentityLine(p: ReportParams): Extra {
  const { organization } = useWorkspace();
  const allowed = useCan()("identity.view") && !refined(p);
  const now = useNow();
  const alertDays = useAlertDays();
  const q = useIdentityData(p, allowed);
  if (!allowed || (q.data && !q.data.connections.length)) return NOTHING;
  return sectionOf(
    q,
    "Application credentials (Microsoft Entra ID)",
    ({ connections, alerts, clients, expired: anyAge, replaced }) => {
      // A directory whose applications were all read again through a newer connection has no line.
      const own = connections.filter((c) =>
        APPLICATION_LISTS.some((t) => !replaced.has(`${c.id}|${t}`)),
      );
      const lines = own.map((c) => {
        const reads = directoryReads(c, now, organization.settings.stale_after_hours).filter(
          (r) => !replaced.has(`${c.id}|${r.type}`),
        );
        const due = alerts.filter((a) => a.connectionId === c.id);
        return {
          id: c.id,
          name: `${clients.find((x) => x.id === c.clientId)?.name ?? "Client"}, ${c.displayName}`,
          text: credentialLine(c, reads, due, anyAge.get(c.id), alertDays, now),
          quiet:
            !due.length &&
            c.status !== "disabled" &&
            !expiredText(anyAge.get(c.id)) &&
            !expiredUnknown(anyAge.get(c.id)) &&
            credentialNote(reads).read === "all" &&
            !credentialNote(reads).note,
        };
      });
      const named = lines.length === 1 ? [] : lines.filter((l) => !l.quiet);
      const quiet = lines.length === 1 ? [] : lines.filter((l) => l.quiet);
      return (
        <Section title="Application credentials (Microsoft Entra ID)">
          {lines.length === 1 ? (
            <p className="text-sm">{lines[0]!.text}</p>
          ) : (
            <ul className="grid gap-2 text-sm">
              {named.map((l) => (
                <li key={l.id} className="break-inside-avoid">
                  <span className="font-medium wrap-anywhere">{l.name}:</span> {l.text}
                </li>
              ))}
              {quiet.length > 0 && (
                <li>
                  No expired credential and none that ends within {alertDays} days in the last
                  complete read of: {quiet.map((l) => l.name).join("; ")}.
                </li>
              )}
            </ul>
          )}
        </Section>
      );
    },
  );
}

/** What one directory's last complete reads say about its application credentials. */
function credentialLine(
  c: GraphConnection,
  reads: readonly DirectoryRead[],
  alerts: readonly CredentialAlert[],
  anyAge: ExpiredApplications | undefined,
  alertDays: number,
  now: Date,
): string {
  const read = credentialNote(reads);
  const oldest = reads
    .filter((r) => r.type === "application" || r.type === "service_principal")
    .flatMap((r) => (r.lastCompleteAt ? [r.lastCompleteAt] : []))
    .sort()[0];
  if (!oldest) return "Unknown: applications have no complete read.";
  const ended = alerts.filter((a) => Date.parse(a.firstEndAt) <= now.getTime()).length;
  const earlier = expiredText(anyAge);
  const unknown = expiredUnknown(anyAge);
  return [
    alerts.length
      ? `${alerts.length} application${alerts.length === 1 ? " has" : "s have"} a credential that ends within ${alertDays} days or ended in the last ${alertDays} days (${ended} already ended), by the dates Microsoft returned.`
      : `No application credential ends within ${alertDays} days or ended in the last ${alertDays} days${read.read === "all" ? "" : " in the lists that were read completely"}, by the dates Microsoft returned.`,
    earlier && `With an expired credential of any age: ${earlier}.`,
    unknown && `Whether credentials of ${unknown} expired earlier than that could not be read.`,
    `Oldest read used: ${formatDate(oldest, { time: true })} UTC.`,
    read.note,
    c.status === "disabled" &&
      "Stored data of a disconnected connection, which is no longer updated.",
  ]
    .filter(Boolean)
    .join(" ");
}
