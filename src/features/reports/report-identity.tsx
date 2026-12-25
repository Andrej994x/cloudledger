"use client";

import { endDateText, KIND_LABEL, useAlertDays } from "@/features/identity/directory-view";
import { useRepoQuery } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useCan, useWorkspace } from "@/lib/data/workspace-context";
import {
  DIRECTORY_LABEL,
  DIRECTORY_SHORT,
  joinNames,
  type CredentialAlert,
  type DirectoryCounts,
} from "@/lib/domain/directory";
import {
  directoryReads,
  directoryReadText,
  disconnectedText,
  type DirectoryRead,
} from "@/lib/domain/directory-read";
import type { CsvColumn } from "@/lib/domain/csv";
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
}

function useIdentityData(p: ReportParams, enabled: boolean) {
  return useRepoQuery(
    ["report", "identity", p.client],
    async (r): Promise<IdentityData> => {
      const [connections, clients] = await Promise.all([
        r.listGraphConnections(p.client),
        r.listClients(),
      ]);
      const [counts, alerts] = connections.length
        ? await Promise.all([r.directoryCounts(p.client), r.listCredentialAlerts(p.client)])
        : [new Map<string, DirectoryCounts>(), []];
      return { connections, counts, alerts, clients };
    },
    { enabled },
  );
}

const refined = (p: ReportParams) => !!(p.subscription || p.project || p.environment);

const NOT_IN_SCOPE =
  "Not available in this scope: a Microsoft Entra directory belongs to a tenant, not to a subscription, project or environment.";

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
  if (refined(p))
    return {
      csv: null,
      body: (
        <Section title={title}>
          <p className="text-sm text-muted-foreground">{NOT_IN_SCOPE}</p>
        </Section>
      ),
    };
  if (!q.data) return notLoaded(q, title);
  const { connections, counts, alerts, clients } = q.data;
  const clientName = (id: string) => clients.find((c) => c.id === id)?.name ?? "Client";
  const sorted = [...connections].sort((a, b) =>
    clientName(a.clientId).localeCompare(clientName(b.clientId)),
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
        </Section>
      ),
    };
  const credentials = credentialNote(rows.map((r) => r.read));
  const disconnected = sorted.flatMap((c) => {
    const text = disconnectedText(c);
    return text ? [{ id: c.id, text: `${clientName(c.clientId)}, ${c.displayName}: ${text}` }] : [];
  });
  const connectionOf = new Map(connections.map((c) => [c.id, c]));
  return {
    csv: csv("microsoft-identity", csvRows(rows, alerts, connectionOf, clientName), CSV_COLUMNS),
    body: (
      <>
        <Section
          title="Lists per tenant"
          note="Stored objects Microsoft returned in the last complete read of each list. Tenants are not added up."
        >
          <SimpleTable
            rows={rows}
            columns={[
              { header: "Client", cell: (r) => r.client },
              {
                header: "Tenant ID",
                cell: (r) => (
                  <span className="font-mono break-all">{r.connection.externalTenantId}</span>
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
        </Section>
        <Section
          title="Application credentials"
          note={`Credentials that end within ${alertDays} days or ended in the last ${alertDays} days, by the dates Microsoft returned. One row per application. Managed identities are not included: Microsoft renews their certificates.`}
        >
          <SimpleTable
            rows={alerts}
            empty={
              credentials.read === "all"
                ? "None in the last complete read."
                : credentials.read === "some"
                  ? "None in the lists that were read completely."
                  : "Unknown: no list with application credentials was read completely yet."
            }
            columns={[
              { header: "Application", cell: (a) => a.displayName ?? "Name not returned" },
              { header: "Client", cell: (a) => clientName(a.clientId) },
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
                        {KIND_LABEL[c.kind]}:{" "}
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
          {credentials.note && (
            <p className="mt-2 text-xs text-muted-foreground">{credentials.note}</p>
          )}
        </Section>
      </>
    ),
  };
}

const NOT_CONFIRMED = "not in the latest answer; may no longer apply";

interface CsvRow {
  record: "List" | "Application credential";
  client: string;
  connection: GraphConnection | undefined;
  name: string;
  appId: string;
  count: string;
  credential: string;
  endAt: string;
  readAt: string;
  note: string;
}

function csvRows(
  lists: readonly ListRow[],
  alerts: readonly CredentialAlert[],
  connectionOf: ReadonlyMap<string, GraphConnection>,
  clientName: (id: string) => string,
): CsvRow[] {
  return [
    ...lists.map((r): CsvRow => ({
      record: "List",
      client: r.client,
      connection: r.connection,
      name: DIRECTORY_LABEL[r.read.type],
      appId: "",
      count: r.count,
      credential: "",
      endAt: "",
      readAt: r.read.lastCompleteAt ?? "",
      note: directoryReadText(r.read) ?? SOURCE_READ_LABEL[r.read.state],
    })),
    ...alerts.flatMap((a) =>
      a.credentials.map((c): CsvRow => ({
        record: "Application credential",
        client: clientName(a.clientId),
        connection: connectionOf.get(a.connectionId),
        name: a.displayName ?? "",
        appId: a.appId ?? "",
        count: "",
        credential: KIND_LABEL[c.kind],
        endAt: c.endAt,
        readAt: a.lastSeenAt,
        note: c.confirmed ? "" : NOT_CONFIRMED,
      })),
    ),
  ];
}

const CSV_COLUMNS: CsvColumn<CsvRow>[] = [
  { header: "Record", value: (r) => r.record },
  { header: "Client", value: (r) => r.client },
  { header: "Connection", value: (r) => r.connection?.displayName ?? "" },
  { header: "Tenant ID", value: (r) => r.connection?.externalTenantId ?? "" },
  { header: "List or application", value: (r) => r.name },
  { header: "Application (client) ID", value: (r) => r.appId },
  { header: "Count", value: (r) => r.count },
  { header: "Credential", value: (r) => r.credential },
  { header: "End date", value: (r) => r.endAt },
  { header: "Last complete read", value: (r) => r.readAt },
  { header: "State", value: (r) => r.note },
];

const NOTHING: Extra = { node: null, pending: false, missing: null };

/**
 * One line on application credentials in the Executive summary, only for a reader with
 * `identity.view` and a client scope with a Graph connection. A failed or unread source is named.
 */
export function useIdentityLine(p: ReportParams): Extra {
  const { organization } = useWorkspace();
  const allowed = useCan()("identity.view") && !refined(p);
  const now = useNow();
  const alertDays = useAlertDays();
  const q = useIdentityData(p, allowed);
  if (!allowed || (q.data && !q.data.connections.length)) return NOTHING;
  return sectionOf(q, "Application credentials (Microsoft Entra ID)", ({ connections, alerts }) => {
    const read = credentialNote(
      connections.flatMap((c) => directoryReads(c, now, organization.settings.stale_after_hours)),
    );
    const expired = alerts.filter((a) => Date.parse(a.firstEndAt) <= now.getTime()).length;
    const oldest = connections
      .flatMap((c) => directoryReads(c, now, organization.settings.stale_after_hours))
      .filter((r) => r.type === "application" || r.type === "service_principal")
      .flatMap((r) => (r.lastCompleteAt ? [r.lastCompleteAt] : []))
      .sort()[0];
    return (
      <Section title="Application credentials (Microsoft Entra ID)">
        <p className="text-sm">
          {!oldest
            ? "Unknown: applications have no complete read."
            : alerts.length
              ? `${alerts.length} application${alerts.length === 1 ? " has" : "s have"} a credential that ends within ${alertDays} days or ended in the last ${alertDays} days (${expired} already ended), by the dates Microsoft returned.`
              : `No application credential ends within ${alertDays} days or ended in the last ${alertDays} days${read.read === "all" ? "" : " in the lists that were read completely"}, by the dates Microsoft returned.`}
          {oldest && ` Oldest read used: ${formatDate(oldest, { time: true })} UTC.`}
          {oldest && read.note && ` ${read.note}`}
          {connections.some((c) => c.status === "disabled") &&
            " Includes stored data of a disconnected connection, which is no longer updated."}
        </p>
      </Section>
    );
  });
}
