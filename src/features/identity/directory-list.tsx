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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { AboutData } from "@/features/shared/capability-read-state";
import { NotReturnedBadge } from "@/features/shared/provider-records";
import type { CsvColumn } from "@/lib/domain/csv";
import { usePagedQuery } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useRepository } from "@/lib/data/workspace-context";
import {
  credentialTiming,
  DIRECTORY_LABEL,
  DIRECTORY_SHORT,
  FILTERS_OF_TYPE,
  groupKindText,
  specialType,
  type DirectoryFilter,
  type DirectoryObject,
  type DirectoryObjectType,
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
  about,
}: {
  type: DirectoryObjectType;
  read: DirectoryRead;
  /** Said in the file as well: the data of a disconnected connection is no longer updated. */
  disconnected: string | null;
  search?: string;
  /** What the list contains and what it does not say. */
  about: string;
}) {
  const repo = useRepository();
  const alertDays = useAlertDays();
  const [search, setSearch] = useState(initialSearch ?? "");
  const [filter, setFilter] = useState<DirectoryFilter>("returned");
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
              ? "Search name, email, object ID…"
              : type === "group"
                ? "Search name, email, object ID…"
                : "Search name, application ID, object ID…"
          }
        />
        <Select value={filter} onValueChange={(v) => setFilter(v as DirectoryFilter)}>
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
              load={async () => {
                const rows: DirectoryObject[] = [];
                for (let p = 1; ; p++) {
                  const next = await repo.searchDirectory({ ...query, page: p, pageSize: 500 });
                  rows.push(...(next?.rows ?? []));
                  if (next && rows.length >= next.total) return rows;
                  if (!next?.rows.length)
                    return {
                      rows,
                      partial: next
                        ? `${rows.length} of ${next.total} rows. The list changed during the export; export it again.`
                        : `${rows.length} rows. The connection is no longer available to you.`,
                    };
                }
              }}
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
      <Sheet open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          {selected && <DirectoryDetails object={selected} />}
        </SheetContent>
      </Sheet>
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

function DirectoryDetails({ object: o }: { object: DirectoryObject }) {
  const now = useNow();
  const alertDays = useAlertDays();
  const p = o.properties;
  const app = o.type === "application" || o.type === "service_principal";
  const value = (name: string, v: string | boolean | null | undefined, mono?: boolean) => (
    <Returned object={o} name={name} value={v} mono={mono} />
  );
  const facts: [string, ReactNode][] = [
    ...(app
      ? [["Application (client) ID", value("appId", o.appId, true)] as [string, ReactNode]]
      : []),
    [
      "Object ID",
      <span key="id" className="font-mono text-xs break-all">
        {o.objectId}
      </span>,
    ],
    [
      "Tenant ID",
      <span key="tenant" className="font-mono text-xs break-all">
        {o.tenantId}
      </span>,
    ],
  ];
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
  if (o.type === "application")
    facts.push(
      ["Supported accounts (signInAudience)", value("signInAudience", p.signInAudience)],
      [
        "Created",
        p.createdDateTime ? formatDate(p.createdDateTime) : value("createdDateTime", null),
      ],
    );
  if (o.type === "service_principal")
    facts.push(
      ["Type", value("servicePrincipalType", o.subType)],
      ["Enabled for sign-in", value("accountEnabled", p.accountEnabled)],
      [
        "Owner organization (tenant) ID",
        value("appOwnerOrganizationId", p.appOwnerOrganizationId, true),
      ],
    );
  if (specialType(p)) facts.push(["Microsoft's object type", specialType(p)]);
  facts.push(
    ["First seen by CloudLedger", formatDate(o.firstSeenAt)],
    ["Last returned by Microsoft", `${formatDate(o.lastSeenAt, { time: true })} UTC`],
  );
  return (
    <>
      <SheetHeader>
        <SheetTitle>{o.displayName ?? "Name not returned"}</SheetTitle>
        <SheetDescription>{SINGULAR[o.type]} in Microsoft Entra ID</SheetDescription>
      </SheetHeader>
      <div className="grid gap-6 px-5 pt-4 pb-6 text-sm">
        {o.notReturnedSince && (
          <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
            Microsoft no longer returns this object since {formatDate(o.notReturnedSince)}. It may
            have been deleted; CloudLedger cannot tell. The entry is removed 30 days after that.
          </p>
        )}
        <dl className="grid gap-3 sm:grid-cols-2">
          {facts.map(([label, node]) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd>{node}</dd>
            </div>
          ))}
        </dl>
        {app && (
          <section>
            <h3 className="mb-2 font-medium">Credentials</h3>
            {o.credentials.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {credentialsReturned(o)
                  ? "No credentials. Microsoft returned both lists empty."
                  : "Not returned by Microsoft."}
              </p>
            ) : (
              <ul className="grid gap-3">
                {o.credentials.map((c, i) => (
                  <li key={`${c.keyId ?? "none"}-${i}`} className="rounded-md border p-3 text-xs">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {KIND_LABEL[c.kind]}
                      <TimingBadge timing={credentialTiming(c, now, alertDays)} />
                    </p>
                    <p className="wrap-anywhere">{c.displayName ?? "No name returned"}</p>
                    <p className="text-muted-foreground">
                      {c.renewedByMicrosoft
                        ? `Current certificate until ${formatDate(c.endAt)}; Microsoft renews it itself.`
                        : endDateText(c, now)}
                    </p>
                    {c.usage && <p className="text-muted-foreground">Usage: {c.usage}</p>}
                    {c.keyId && (
                      <p className="font-mono break-all text-muted-foreground">
                        <span className="font-sans">Key ID </span>
                        {c.keyId}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs text-muted-foreground">
              Microsoft returns names and dates of credentials, never their values. CloudLedger
              cannot change them.
              {o.type === "application" &&
                " Credentials of the enterprise application with the same application ID are listed separately."}
            </p>
          </section>
        )}
        {o.type === "user" && (
          <p className="text-xs text-muted-foreground">
            Only the basic profile is read. Whether the account is enabled or a guest, and the
            address a customer of a customer directory signs in with, are not part of it.
          </p>
        )}
      </div>
    </>
  );
}
