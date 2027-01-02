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
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AboutData } from "@/features/shared/capability-read-state";
import { NotReturnedBadge } from "@/features/shared/provider-records";
import type { CsvColumn } from "@/lib/domain/csv";
import { fetchAllRows } from "@/lib/data/fetch-all";
import { usePagedQuery } from "@/lib/data/hooks";
import type { EstateRepository } from "@/lib/data/repository";
import { useRepository } from "@/lib/data/workspace-context";
import {
  CAPABILITY_OF_TYPE,
  DIRECTORY_LABEL,
  DIRECTORY_SHORT,
  FILTER_GROUPS,
  FILTERS_OF_TYPE,
  groupKindText,
  servicePrincipalTypeText,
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
import {
  linkCountText,
  objectReadText,
  ORIGIN_LABEL,
  type RelationKind,
  type RelationRead,
} from "@/lib/domain/directory-relations";
import {
  AccountCell,
  CredentialsCell,
  credentialsReturned,
  DirectoryReadLine,
  KIND_LABEL,
  LinkCountCell,
  Returned,
  useAlertDays,
} from "./directory-view";

function filterLabel(filter: DirectoryFilter, alertDays: number): string {
  return {
    returned: "All returned by Microsoft",
    not_returned: "No longer returned",
    missing: "Missing from the last read",
    expired: "Expired credential",
    expiring: `Credential expiring within ${alertDays} days`,
    not_yet_valid: "Credential not yet valid",
    no_valid_credential: "No valid secret or certificate",
    no_end_date: "No expiry date returned",
    no_credentials: "No credentials",
    credentials_not_returned: "Credentials not returned",
    federated: "Federated credentials",
    no_owner: "No owner",
    one_owner: "One owner",
    several_owners: "Several owners",
    owners_unknown: "Owners not known",
    high_impact: "High-impact permissions",
    other_organizations: "Accounts of other organizations",
    sign_in_disabled: "Sign-in disabled",
    security: "Security groups",
    microsoft365: "Microsoft 365 groups",
    mail_enabled: "Mail-enabled groups",
    dynamic: "Dynamic membership",
    no_members: "No direct members",
    members_incomplete: "Members not fully known",
    managed_identity: "Managed identities",
    registered_here: "Registered in this directory",
    origin_microsoft: "Registered by Microsoft",
    origin_external: "Registered by another organization",
    origin_unknown: "Origin not known",
  }[filter];
}

/** One list of one tenant: search, filters, pages and details. Paging happens in the database. */
export function DirectoryList({
  type,
  read,
  relations,
  disconnected,
  search: initialSearch,
  filter,
  onFilter,
  onOpen,
  about,
}: {
  type: DirectoryObjectType;
  read: DirectoryRead;
  /** What is read for each entry of this list: owners, permissions or members. */
  relations: readonly RelationRead[];
  /** Said in the file as well: the data of a disconnected connection is no longer updated. */
  disconnected: string | null;
  search?: string;
  filter: DirectoryFilter;
  onFilter: (filter: DirectoryFilter) => void;
  onOpen: (object: DirectoryObject) => void;
  /** What the list contains and what it does not say. */
  about: string;
}) {
  const repo = useRepository();
  const alertDays = useAlertDays();
  const [search, setSearch] = useState(initialSearch ?? "");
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
      <DirectoryReadLine read={read} relations={relations}>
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
            {FILTER_GROUPS.map((g) => {
              const filters = g.filters.filter((f) => FILTERS_OF_TYPE[type].includes(f));
              if (!filters.length) return null;
              return (
                <SelectGroup key={g.label}>
                  {g.label && <SelectLabel>{g.label}</SelectLabel>}
                  {filters.map((f) => (
                    <SelectItem key={f} value={f}>
                      {filterLabel(f, alertDays)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              );
            })}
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
          columns={columnsOf(type, onOpen)}
          isLoading={result.isLoading}
          busy={result.busy}
          dense
          getRowId={(o) => o.id}
          empty={`No ${DIRECTORY_SHORT[type]} match this search and filter.`}
          pagination={result.pagination}
        />
      )}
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
    // An enterprise application without one can have credentials in its app registration.
    type === "service_principal" ? "Own credentials" : "Credentials",
    (o) => <CredentialsCell object={o} />,
    "min-w-64",
  );
  switch (type) {
    case "user":
      return [
        name,
        column(
          "account",
          "User principal name and email",
          (o) => <AccountCell object={o} />,
          "min-w-56",
        ),
        objectId,
      ];
    case "group":
      return [
        name,
        column("kind", "Type", (o) => small(groupKindText(o.properties)), "min-w-32"),
        column("members", "Direct members", (o) => <LinkCountCell read={o.reads.group_member} />),
        column(
          "mail",
          "Email",
          (o) => small(<Returned object={o} name="mail" value={o.mail} />),
          "min-w-48",
        ),
        objectId,
      ];
    case "application":
      return [
        name,
        column("owners", "Owners", (o) => (
          <LinkCountCell read={o.reads.application_owner} none="No owner" />
        )),
        credentials,
        appId,
        objectId,
      ];
    case "service_principal":
      return [
        name,
        column(
          "subType",
          "Type",
          (o) =>
            small(
              <Returned
                object={o}
                name="servicePrincipalType"
                value={o.subType && servicePrincipalTypeText(o.subType)}
              />,
            ),
          "min-w-28",
        ),
        column("origin", "Registered by", (o) => small(o.origin && ORIGIN_LABEL[o.origin])),
        column("access", "Granted permissions", (o) => (
          <span className="grid justify-items-start gap-0.5">
            <LinkCountCell read={o.reads.granted_permission} />
            {o.highImpact.length > 0 && (
              <Badge variant="warning" title={o.highImpact.join(", ")}>
                {o.highImpact.length} high impact
              </Badge>
            )}
          </span>
        )),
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

/**
 * A number of owners, permissions or members and, beside it, whether it is the whole number: a
 * file is read without the explanations of the page.
 */
const linkColumns = (
  header: string,
  relationOf: (o: DirectoryObject) => RelationKind,
): CsvColumn<DirectoryObject>[] => [
  { header, value: (o) => linkCountText(o.reads[relationOf(o)]) },
  {
    header: `${header}: state`,
    value: (o) => objectReadText(o.reads[relationOf(o)]) ?? "Complete",
  },
];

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
      ? [
          {
            header: "Type",
            value: (o: DirectoryObject) => (o.subType ? servicePrincipalTypeText(o.subType) : ""),
          },
          {
            header: "servicePrincipalType (Microsoft)",
            value: (o: DirectoryObject) => o.subType ?? "",
          },
          {
            header: "Registered by",
            value: (o: DirectoryObject) => (o.origin ? ORIGIN_LABEL[o.origin] : ""),
          },
          ...linkColumns("Granted application permissions", () => "granted_permission"),
          {
            header: "High-impact permissions",
            value: (o: DirectoryObject) => o.highImpact.join("; "),
          },
        ]
      : []),
    ...(app
      ? linkColumns("Owners", (o) =>
          o.type === "application" ? "application_owner" : "service_principal_owner",
        )
      : []),
    ...(type === "group" ? linkColumns("Direct members", () => "group_member") : []),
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
