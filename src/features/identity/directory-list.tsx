"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { Inbox } from "lucide-react";
import { useState, type ReactNode } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar, SearchInput } from "@/components/shared/filters";
import { DataUnavailable, EmptyState, ErrorState } from "@/components/shared/states";
import { CopyId } from "@/components/shared/copy-id";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AboutData } from "@/features/shared/capability-read-state";
import { NotReturnedBadge } from "@/features/shared/provider-records";
import {
  Fact,
  Facts,
  RecordNotice,
  RecordPanel,
  RecordSection,
  TechnicalDetails,
} from "@/features/shared/record-panel";
import type { CsvColumn } from "@/lib/domain/csv";
import { fetchAllRows } from "@/lib/data/fetch-all";
import { usePagedQuery } from "@/lib/data/hooks";
import type { EstateRepository } from "@/lib/data/repository";
import { useNow } from "@/lib/data/use-now";
import { useRepository } from "@/lib/data/workspace-context";
import {
  CAPABILITY_OF_TYPE,
  credentialTiming,
  DIRECTORY_LABEL,
  DIRECTORY_SHORT,
  FILTERS_OF_TYPE,
  groupKindText,
  specialType,
  type DirectoryFilter,
  type DirectoryObject,
  type DirectoryObjectType,
  type DirectoryQuery,
} from "@/lib/domain/directory";
import {
  directoryEmptyText,
  directoryReadText,
  type DirectoryRead,
} from "@/lib/domain/directory-read";
import { formatDate } from "@/lib/domain/format";
import {
  CredentialsCell,
  credentialsReturned,
  DirectoryReadLine,
  endDateText,
  KIND_LABEL,
  Returned,
  TimingBadge,
  useAlertDays,
} from "./directory-view";

const SINGULAR: Record<DirectoryObjectType, string> = {
  user: "User",
  group: "Group",
  application: "App registration",
  service_principal: "Enterprise application",
};

function filterLabel(filter: DirectoryFilter, alertDays: number): string {
  return {
    returned: "All returned by Microsoft",
    not_returned: "No longer returned",
    expired: "Expired credential",
    expiring: `Credential expiring within ${alertDays} days`,
    no_end_date: "No expiry date returned",
    no_credentials: "No credentials",
    credentials_not_returned: "Credentials not returned",
    security: "Security groups",
    microsoft365: "Microsoft 365 groups",
    managed_identity: "Managed identities",
    registered_here: "Registered in this directory",
  }[filter];
}

/** One list of one tenant: search, filters, pages and details. Paging happens in the database. */
export function DirectoryList({
  type,
  read,
  disconnected,
  search: initialSearch,
  filter,
  onFilter,
  about,
}: {
  type: DirectoryObjectType;
  read: DirectoryRead;
  /** Said in the file as well: the data of a disconnected connection is no longer updated. */
  disconnected: string | null;
  search?: string;
  filter: DirectoryFilter;
  onFilter: (filter: DirectoryFilter) => void;
  /** What the list contains and what it does not say. */
  about: string;
}) {
  const repo = useRepository();
  const alertDays = useAlertDays();
  const [search, setSearch] = useState(initialSearch ?? "");
  const [selected, setSelected] = useState<DirectoryObject | null>(null);
  const query = { connectionId: read.connectionId, type, search, filter };
  const result = usePagedQuery(
    ["directory", read.connectionId, type, search, filter],
    (r, at) => r.searchDirectory({ ...query, ...at }),
    { enabled: read.hasCompleteRead },
  );

  if (!read.hasCompleteRead)
    return (
      <>
        {read.state === "not_read" ? (
          <EmptyState
            title={`${DIRECTORY_LABEL[type]} have not been read yet`}
            description={directoryReadText(read)}
          />
        ) : (
          <DataUnavailable
            title={`${DIRECTORY_LABEL[type]} unavailable`}
            reason={directoryReadText(read)}
          />
        )}
      </>
    );

  const plain = !search && filter === "returned";
  const { total } = result;
  return (
    <>
      <DirectoryReadLine read={read}>
        <AboutData title={DIRECTORY_LABEL[type]} text={<p>{about}</p>} />
      </DirectoryReadLine>
      <FilterBar>
        <SearchInput
          value={search}
          onChange={setSearch}
          label={`Search ${DIRECTORY_SHORT[type]}`}
          placeholder={
            type === "user"
              ? "Search name, user principal name, email, object ID…"
              : type === "group"
                ? "Search name, email, object ID…"
                : "Search name, application ID, object ID…"
          }
        />
        <Select value={filter} onValueChange={(v) => onFilter(v as DirectoryFilter)}>
          <SelectTrigger
            size="sm"
            aria-label={`Filter ${DIRECTORY_SHORT[type]}`}
            className="w-full sm:w-64"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FILTERS_OF_TYPE[type].map((f) => (
              <SelectItem key={f} value={f}>
                {filterLabel(f, alertDays)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {/* People are personal data: Core offers no file with them (plan 6.4). */}
        {type !== "user" && (
          <div className="ml-auto">
            <ExportCsvButton<DirectoryObject>
              name={DIRECTORY_SHORT[type].replaceAll(" ", "-")}
              disabled={!total}
              columns={csvColumns(type, disconnected ?? directoryReadText(read), read)}
              load={() => exportRows(repo, query, read)}
            />
          </div>
        )}
      </FilterBar>
      {result.error ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : result.isSuccess && !result.data ? (
        <EmptyState
          title="Connection not found"
          description="It was removed, or you have no access to its client."
        />
      ) : result.isSuccess && total === 0 && plain ? (
        <EmptyState
          icon={Inbox}
          title={`No ${DIRECTORY_SHORT[type]}`}
          description={directoryEmptyText(read)}
        />
      ) : (
        <DataTable
          caption={DIRECTORY_LABEL[type]}
          data={result.rows}
          columns={columnsOf(type, setSelected)}
          isLoading={result.isLoading}
          busy={result.busy}
          dense
          getRowId={(o) => o.id}
          empty={`No ${DIRECTORY_SHORT[type]} match this search and filter.`}
          pagination={result.pagination}
        />
      )}
      {selected && <DirectoryDetails object={selected} onClose={() => setSelected(null)} />}
    </>
  );
}

function columnsOf(
  type: DirectoryObjectType,
  open: (o: DirectoryObject) => void,
): ColumnDef<DirectoryObject>[] {
  const column = (
    id: string,
    header: string,
    cell: (o: DirectoryObject) => ReactNode,
    className?: string,
  ): ColumnDef<DirectoryObject> => ({
    id,
    header,
    enableSorting: false,
    cell: ({ row }) => cell(row.original),
    meta: { className: `align-top ${className ?? ""}` },
  });
  const id = (value: string | null, label: string) =>
    value ? (
      <CopyId id={value} label={label} />
    ) : (
      <span className="text-xs text-muted-foreground">Not returned</span>
    );
  const name = column(
    "name",
    "Name",
    (o) => (
      <div className="grid justify-items-start gap-0.5">
        <button
          type="button"
          onClick={() => open(o)}
          className="text-left font-medium wrap-anywhere hover:underline"
        >
          {o.displayName ?? "Name not returned"}
        </button>
        {specialType(o.properties) && <Badge variant="outline">{specialType(o.properties)}</Badge>}
        <NotReturnedBadge since={o.notReturnedSince} />
        {type === "group" && o.properties.description && (
          <span
            className="line-clamp-1 text-xs wrap-anywhere text-muted-foreground"
            title={o.properties.description}
          >
            {o.properties.description}
          </span>
        )}
      </div>
    ),
    "min-w-48",
  );
  const small = (node: ReactNode) => <span className="text-xs">{node}</span>;
  const appId = column("appId", "Application ID", (o) => id(o.appId, "application ID"));
  const objectId = column("objectId", "Object ID", (o) => id(o.objectId, "object ID"));
  const credentials = column(
    "credentials",
    "Credentials",
    (o) => <CredentialsCell object={o} />,
    "min-w-64",
  );
  switch (type) {
    case "user":
      return [
        name,
        column(
          "upn",
          "User principal name",
          (o) =>
            small(<Returned object={o} name="userPrincipalName" value={o.userPrincipalName} />),
          "min-w-48",
        ),
        column(
          "mail",
          "Email",
          (o) => small(<Returned object={o} name="mail" value={o.mail} />),
          "min-w-48",
        ),
        objectId,
      ];
    case "group":
      return [
        name,
        column("kind", "Type", (o) => small(groupKindText(o.properties)), "min-w-32"),
        column(
          "mail",
          "Email",
          (o) => small(<Returned object={o} name="mail" value={o.mail} />),
          "min-w-48",
        ),
        objectId,
      ];
    case "application":
      return [name, credentials, appId, objectId];
    case "service_principal":
      return [
        name,
        column(
          "subType",
          "Type",
          (o) => small(<Returned object={o} name="servicePrincipalType" value={o.subType} />),
          "min-w-32",
        ),
        credentials,
        appId,
        objectId,
      ];
  }
}

/**
 * Every row of the list for a file, which names the date of the list's read. A synchronization
 * can replace the list between two pages without changing the number of rows, so the read behind
 * the file must be the same before and after.
 */
async function exportRows(
  repo: EstateRepository,
  query: DirectoryQuery,
  read: DirectoryRead,
): Promise<readonly DirectoryObject[] | { rows: readonly DirectoryObject[]; partial: string }> {
  const readAt = async () => {
    const connection = (await repo.listGraphConnections(null)).find(
      (c) => c.id === query.connectionId,
    );
    if (!connection) throw new Error("The connection is no longer available to you.");
    return connection.capabilities[CAPABILITY_OF_TYPE[query.type]]?.lastCompleteAt ?? null;
  };
  if ((await readAt()) !== read.lastCompleteAt)
    throw new Error("The list was read again since this page was loaded. Load the page again.");
  const { rows, partial } = await fetchAllRows(
    async (at) => {
      const page = await repo.searchDirectory({ ...query, ...at });
      if (!page) throw new Error("The connection is no longer available to you.");
      return page;
    },
    { pageSize: 500 },
  );
  if (partial) return { rows, partial };
  return (await readAt()) === read.lastCompleteAt
    ? rows
    : {
        rows,
        partial:
          "The list was read again during the export, so rows can be missing or come from two reads. Load the page again and repeat the export.",
      };
}

/** `state` is why the list is old or no longer updated; null when it is complete and current. */
function csvColumns(
  type: DirectoryObjectType,
  state: string | null,
  read: DirectoryRead,
): CsvColumn<DirectoryObject>[] {
  const app = type === "application" || type === "service_principal";
  return [
    { header: "Name", value: (o) => o.displayName ?? "" },
    ...(app
      ? [{ header: "Application (client) ID", value: (o: DirectoryObject) => o.appId ?? "" }]
      : []),
    { header: "Object ID", value: (o) => o.objectId },
    ...(type === "group"
      ? [
          { header: "Type", value: (o: DirectoryObject) => groupKindText(o.properties) },
          { header: "Email", value: (o: DirectoryObject) => o.mail ?? "" },
        ]
      : []),
    ...(type === "service_principal"
      ? [{ header: "Type", value: (o: DirectoryObject) => o.subType ?? "" }]
      : []),
    ...(app
      ? [
          {
            header: "Credentials",
            value: (o: DirectoryObject) =>
              o.credentials.length
                ? o.credentials
                    .map(
                      (c) =>
                        `${KIND_LABEL[c.kind]}: ${
                          c.renewedByMicrosoft
                            ? "renewed by Microsoft"
                            : (c.endAt ?? "no expiry date returned")
                        }`,
                    )
                    .join("; ")
                : credentialsReturned(o)
                  ? "No credentials"
                  : "Not returned",
          },
        ]
      : []),
    { header: "Tenant ID", value: (o) => o.tenantId },
    { header: "Last returned by Microsoft", value: (o) => o.lastSeenAt },
    { header: "Not returned since", value: (o) => o.notReturnedSince ?? "" },
    { header: "Last complete read of the list", value: () => read.lastCompleteAt ?? "" },
    { header: "State of the list", value: () => state ?? "Complete" },
  ];
}

function DirectoryDetails({
  object: o,
  onClose,
}: {
  object: DirectoryObject;
  onClose: () => void;
}) {
  const p = o.properties;
  const app = o.type === "application" || o.type === "service_principal";
  const value = (name: string, v: string | boolean | null | undefined) => (
    <Returned object={o} name={name} value={v} />
  );
  const facts: [string, ReactNode][] = [];
  if (o.type === "user")
    facts.push(
      ["User principal name", value("userPrincipalName", o.userPrincipalName)],
      ["Email", value("mail", o.mail)],
      ["First name", value("givenName", p.givenName)],
      ["Last name", value("surname", p.surname)],
    );
  if (o.type === "group")
    facts.push(
      ["Type", groupKindText(p)],
      ["Email", value("mail", o.mail)],
      ["Description", value("description", p.description)],
    );
  if (app)
    facts.push([
      "Application (client) ID",
      o.appId ? (
        <CopyId key="app" full id={o.appId} label="application ID" />
      ) : (
        value("appId", o.appId)
      ),
    ]);
  if (o.type === "application")
    facts.push(
      ["Supported accounts", value("signInAudience", p.signInAudience)],
      [
        "Created",
        p.createdDateTime ? formatDate(p.createdDateTime) : value("createdDateTime", null),
      ],
    );
  if (o.type === "service_principal")
    facts.push(
      ["Type", value("servicePrincipalType", o.subType)],
      ["Enabled for sign-in", value("accountEnabled", p.accountEnabled)],
    );
  if (specialType(p)) facts.push(["Microsoft's object type", specialType(p)]);
  return (
    <RecordPanel
      recordId={o.id}
      onClose={onClose}
      badges={
        <>
          <Badge variant="outline">{SINGULAR[o.type]}</Badge>
          {o.notReturnedSince && <Badge variant="warning">No longer returned</Badge>}
        </>
      }
      title={o.displayName ?? "Name not returned"}
      subtitle="Microsoft Entra ID"
      workflow={null}
      more={
        <TechnicalDetails
          ids={[
            ["Object ID", o.objectId],
            ["Tenant ID", o.tenantId],
            [
              "Tenant ID of the owner organization",
              o.type === "service_principal" ? p.appOwnerOrganizationId : null,
            ],
          ]}
        >
          <Fact label="First seen by CloudLedger">{formatDate(o.firstSeenAt)}</Fact>
          <Fact label="Last returned by Microsoft">
            {formatDate(o.lastSeenAt, { time: true })} UTC
          </Fact>
        </TechnicalDetails>
      }
    >
      {o.notReturnedSince && (
        <RecordNotice tone="warning">
          Microsoft no longer returns this object since {formatDate(o.notReturnedSince)}. It may
          have been deleted; CloudLedger cannot tell. The entry is removed 30 days after that.
        </RecordNotice>
      )}
      {app && <CredentialList object={o} />}
      <Facts>
        {facts.map(([label, node]) => (
          <Fact key={label} label={label}>
            {node}
          </Fact>
        ))}
      </Facts>
      {o.type === "user" && (
        <p className="text-xs text-muted-foreground">
          Only the basic profile is read. Whether the account is enabled or a guest, and the address
          a customer of a customer directory signs in with, are not part of it.
        </p>
      )}
    </RecordPanel>
  );
}

function CredentialList({ object: o }: { object: DirectoryObject }) {
  const now = useNow();
  const alertDays = useAlertDays();
  return (
    <RecordSection title="Credentials">
      {o.credentials.length === 0 ? (
        <p className="text-muted-foreground">
          {credentialsReturned(o)
            ? "No credentials. Microsoft returned both lists empty."
            : "Not returned by Microsoft."}
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {o.credentials.map((c, i) => (
            <li key={`${c.keyId ?? "none"}-${i}`} className="px-3 py-2.5">
              <p className="flex flex-wrap items-center gap-2 font-medium">
                <span className="wrap-anywhere">{c.displayName ?? "No name returned"}</span>
                <TimingBadge timing={credentialTiming(c, now, alertDays)} />
              </p>
              <p className="text-xs text-muted-foreground">
                {KIND_LABEL[c.kind]} ·{" "}
                {c.renewedByMicrosoft
                  ? `Current certificate until ${formatDate(c.endAt)}; Microsoft renews it itself.`
                  : endDateText(c, now)}
                {c.usage && ` · Usage: ${c.usage}`}
              </p>
              {c.keyId && (
                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                  Key ID <CopyId id={c.keyId} label="key ID" />
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        Microsoft returns names and dates of credentials, never their values. CloudLedger cannot
        change them.
        {o.type === "application" &&
          " Credentials of the enterprise application with the same application ID are listed separately."}
      </p>
    </RecordSection>
  );
}
