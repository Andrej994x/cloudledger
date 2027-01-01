"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { CopyId } from "@/components/shared/copy-id";
import { SearchInput } from "@/components/shared/filters";
import { PagedResults } from "@/components/shared/pagination";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import {
  Fact,
  Facts,
  RecordNotice,
  RecordPanel,
  RecordSection,
  TechnicalDetails,
} from "@/features/shared/record-panel";
import { connectionLabel } from "@/lib/domain/connection-name";
import { fetchResourcesByKey, clientResourceKey } from "@/lib/data/fetch-all";
import { useConnections, useGraphConnections, usePagedQuery, useRepoQuery } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import {
  credentialTiming,
  groupKindText,
  servicePrincipalTypeText,
  signInAudienceText,
  specialType,
  type DirectoryObject,
  type DirectoryObjectType,
} from "@/lib/domain/directory";
import { directoryChangeText } from "@/lib/domain/directory-changes";
import { objectHref } from "@/lib/domain/directory-findings";
import { directoryRead } from "@/lib/domain/directory-read";
import {
  credentialHealth,
  HEALTH_LABEL,
  HEALTH_TEXT,
  managedIdentityKind,
  objectReadText,
  ORIGIN_LABEL,
  originText,
  relatedKind,
  relationRead,
  type ObjectRead,
  type PermissionEntry,
  type RelatedObject,
  type RelationKind,
  type RelationRows,
} from "@/lib/domain/directory-relations";
import { formatDate, pluralize } from "@/lib/domain/format";
import { permissionAllows } from "@/lib/domain/high-impact-permissions";
import { connectionsWith } from "@/lib/domain/shared-application";
import {
  credentialsReturned,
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

/** Rows of a relation in the panel before it is paged; more than this can also be searched. */
const PAGE = 10;

/**
 * One object of a directory with everything that was read about it. `known` is the row it was
 * opened from; a link brings only the id, and the object is read then.
 */
export function DirectoryObjectPanel({
  connectionId,
  type,
  objectId,
  known,
  onClose,
}: {
  connectionId: string;
  type: DirectoryObjectType;
  objectId: string;
  known: DirectoryObject | null;
  onClose: () => void;
}) {
  const query = useRepoQuery(
    ["directory", "object", connectionId, type, objectId],
    (r) => r.getDirectoryObject(connectionId, type, objectId),
    { enabled: !known },
  );
  const o = known ?? query.data;
  // One panel from the first moment: it is not opened a second time when the object arrives.
  return (
    <RecordPanel
      recordId={objectId}
      onClose={onClose}
      badges={
        <>
          <Badge variant="outline">{SINGULAR[type]}</Badge>
          {o?.notReturnedSince && <Badge variant="warning">No longer returned</Badge>}
        </>
      }
      title={
        o
          ? (o.displayName ?? "Name not returned")
          : query.isSuccess
            ? "Not found"
            : query.isError
              ? "Not loaded"
              : "Loading…"
      }
      subtitle="Microsoft Entra ID"
      workflow={null}
      more={o ? <More object={o} /> : null}
    >
      {o ? (
        <Body object={o} />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : query.isSuccess ? (
        <p className="text-sm text-muted-foreground">
          This object is not in the stored data of the directory. An entry is removed 30 days after
          Microsoft stopped returning it.
        </p>
      ) : (
        <LoadingBlock rows={4} />
      )}
    </RecordPanel>
  );
}

function More({ object: o }: { object: DirectoryObject }) {
  const p = o.properties;
  return (
    <>
      <RecentChanges object={o} />
      <TechnicalDetails
        ids={[
          ["Object ID", o.objectId],
          ["Tenant ID", o.tenantId],
          [
            "Tenant ID of the owner organization",
            o.type === "service_principal" ? p.appOwnerOrganizationId : null,
          ],
          ["Azure resource of the managed identity", p.azureResourceId],
        ]}
      >
        {(
          [
            ["signInAudience (Microsoft)", p.signInAudience],
            ["servicePrincipalType (Microsoft)", o.type === "service_principal" ? o.subType : null],
            ["groupTypes (Microsoft)", p.groupTypes?.join(", ")],
          ] as const
        ).map(
          ([label, original]) =>
            original && (
              <Fact key={label} label={label}>
                <span className="font-mono text-xs break-all">{original}</span>
              </Fact>
            ),
        )}
        <Fact label="First seen by CloudLedger">{formatDate(o.firstSeenAt)}</Fact>
        <Fact label="Last returned by Microsoft">
          {formatDate(o.lastSeenAt, { time: true })} UTC
        </Fact>
      </TechnicalDetails>
    </>
  );
}

function Body({ object: o }: { object: DirectoryObject }) {
  const application = o.type === "application" || o.type === "service_principal";
  return (
    <>
      {o.notReturnedSince && (
        <RecordNotice tone="warning">
          Microsoft no longer returns this object since {formatDate(o.notReturnedSince)}. It may
          have been deleted; CloudLedger cannot tell. The entry is removed 30 days after that.
        </RecordNotice>
      )}
      <Overview object={o} />
      {o.type === "group" && (
        <Relation
          object={o}
          relation="group_member"
          title="Direct members"
          none="Microsoft returned no direct members."
          about="Members of a nested group are listed in that group."
          render={(r) => <Related key={r.id} row={r} connectionId={o.connectionId} />}
        />
      )}
      {application && (
        <Relation
          object={o}
          relation={o.type === "application" ? "application_owner" : "service_principal_owner"}
          title={`Owners of the ${SINGULAR[o.type].toLowerCase()}`}
          none="Microsoft returned no owners."
          render={(r) => <Related key={r.id} row={r} connectionId={o.connectionId} />}
        />
      )}
      {o.type === "application" && (
        <Relation
          object={o}
          relation="requested_permission"
          title="Requested API permissions"
          none="Microsoft returned no requested permissions."
          about={`Requested by the app registration. “Granted” means granted to its enterprise application in this directory. Consent to delegated permissions is not read. ${DESCRIBED_BY}`}
          render={(r) => <Permission key={r.id} entry={r} requested />}
        />
      )}
      {o.type === "service_principal" && (
        <Relation
          object={o}
          relation="granted_permission"
          title="Granted application permissions"
          none="Microsoft returned no granted application permissions."
          about={`Granted to this enterprise application. Delegated permissions, which act for a signed-in user, are not read. ${DESCRIBED_BY}`}
          render={(r) => <Permission key={r.id} entry={r} />}
        />
      )}
      {application && <CredentialList object={o} />}
      {o.type === "application" && (
        <Relation
          object={o}
          relation="federated_credential"
          title="Federated credentials"
          none="Microsoft returned no federated credentials."
          about="Tokens of another identity provider that the application accepts instead of a secret or certificate."
          render={(f) => (
            <li key={f.id} className="grid gap-1.5 px-3 py-2.5">
              <p className="font-medium wrap-anywhere">{f.name ?? "Name not returned"}</p>
              <dl className="grid gap-1 text-xs">
                {(
                  [
                    ["Issuer", f.issuer],
                    ["Subject", f.subject],
                    ["Audience", f.audiences?.join(", ")],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="wrap-anywhere">{value ?? "Not returned"}</dd>
                  </div>
                ))}
              </dl>
            </li>
          )}
        />
      )}
      {o.type !== "application" && <MemberOf object={o} />}
      {(o.type === "user" || o.type === "service_principal") && <Owns object={o} />}
    </>
  );
}

function Overview({ object: o }: { object: DirectoryObject }) {
  const now = useNow();
  const alertDays = useAlertDays();
  const p = o.properties;
  const identityKind = managedIdentityKind(o);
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
  if (o.type === "application" || o.type === "service_principal")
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
      [
        "Supported accounts",
        value("signInAudience", p.signInAudience && signInAudienceText(p.signInAudience)),
      ],
      [
        "Created",
        p.createdDateTime ? formatDate(p.createdDateTime) : value("createdDateTime", null),
      ],
    );
  if (o.type === "service_principal")
    facts.push(
      [
        "Type",
        identityKind
          ? `Managed identity, ${identityKind}`
          : value("servicePrincipalType", o.subType && servicePrincipalTypeText(o.subType)),
      ],
      ["Registered by", o.origin ? ORIGIN_LABEL[o.origin] : "Not known"],
      ["Enabled for sign-in", value("accountEnabled", p.accountEnabled)],
    );
  if (specialType(p)) facts.push(["Microsoft's object type", specialType(p)]);
  const health = credentialHealth(o, now, alertDays);
  return (
    <div className="grid gap-3">
      <Facts>
        {facts.map(([label, node]) => (
          <Fact key={label} label={label}>
            {node}
          </Fact>
        ))}
        {(o.type === "application" || o.type === "service_principal") && (
          <Fact label={`Credentials of the ${SINGULAR[o.type].toLowerCase()}`}>
            {HEALTH_LABEL[health]}
          </Fact>
        )}
        {o.type === "service_principal" && o.subType === "ManagedIdentity" && (
          <AzureResource object={o} />
        )}
        {(o.type === "application" || o.type === "service_principal") && o.appId && (
          <Counterpart object={o} />
        )}
      </Facts>
      {(o.type === "application" || o.type === "service_principal") && <UsedHere object={o} />}
      {o.type === "application" && (
        <p className="text-xs text-muted-foreground">
          The app registration defines the application. An enterprise application of it in this
          directory is a separate entry, with its own owners, credentials and granted permissions.
        </p>
      )}
      {o.type === "service_principal" && o.subType !== "ManagedIdentity" && (
        <p className="text-xs text-muted-foreground">
          The enterprise application represents the application in this directory. If it has an app
          registration, the owners and credentials of that are separate and not shown here.
        </p>
      )}
      {o.type === "service_principal" && o.origin && o.origin !== "tenant" && (
        <p className="text-xs text-muted-foreground">
          {originText({ properties: o.properties, origin: o.origin })}
        </p>
      )}
      {o.type === "user" && (
        <p className="text-xs text-muted-foreground">
          Only the basic profile is read. Whether the account is enabled or a guest, and the address
          a customer of a customer directory signs in with, are not part of it.
        </p>
      )}
    </div>
  );
}

/** That CloudLedger itself signs in with this application (F-03), and for which connections. */
function UsedHere({ object: o }: { object: DirectoryObject }) {
  const href = useHref();
  const azure = useConnections(o.clientId);
  const graph = useGraphConnections(o.clientId);
  const own = connectionsWith(
    { clientId: o.clientId, tenantId: o.tenantId, applicationId: o.appId },
    [...(azure.data ?? []), ...(graph.data ?? [])],
  );
  if (!own.length) return null;
  const secrets = o.credentials.filter((c) => c.kind === "secret" && !c.notReturnedSince).length;
  return (
    <RecordNotice>
      CloudLedger signs in with this application:{" "}
      {own.map((c, i) => (
        <span key={c.id}>
          {i > 0 && ", "}
          <Link
            href={href(`/connections?connection=${c.id}`)}
            className="font-medium text-primary hover:underline"
          >
            {connectionLabel(c)}
          </Link>
        </span>
      ))}
      .{secrets > 1 && " Which of its secrets is stored is not known."}
    </RecordNotice>
  );
}

/** The Azure resource a managed identity belongs to (F-08), by the id Microsoft names for it. */
function AzureResource({ object: o }: { object: DirectoryObject }) {
  const href = useHref();
  const inventory = useCan()("inventory.view");
  const key = o.properties.azureResourceId ?? null;
  const resource = useRepoQuery(
    ["resources", "by-key", o.clientId, key],
    (r) => fetchResourcesByKey(r, [key], o.clientId),
    { enabled: inventory && !!key },
  ).data?.get(clientResourceKey(o.clientId, key ?? ""));
  const name = key?.split("/").at(-1);
  return (
    <Fact label="Azure resource">
      {resource ? (
        <Link
          href={href(`/inventory/${resource.id}`)}
          className="font-medium text-primary hover:underline"
        >
          {resource.name}
        </Link>
      ) : name ? (
        <span title={key!}>{name}, not in the inventory</span>
      ) : (
        <span className="text-muted-foreground">Not returned</span>
      )}
    </Fact>
  );
}

/** The other half of an application: the registration and its enterprise application here. */
function Counterpart({ object: o }: { object: DirectoryObject }) {
  const other = o.type === "application" ? "service_principal" : "application";
  const found = useRepoQuery(["directory", "counterpart", o.connectionId, other, o.appId], (r) =>
    r.searchDirectory({ connectionId: o.connectionId, type: other, search: o.appId!, pageSize: 1 }),
  );
  const connections = useGraphConnections();
  const connection = connections.data?.find((c) => c.id === o.connectionId);
  const now = useNow();
  const { organization } = useWorkspace();
  // Of a vendor's application there is no registration here, which its origin already says.
  if (o.type === "service_principal" && o.origin !== "tenant") return null;
  const row = found.data?.rows[0];
  if (o.subType === "ManagedIdentity") return null;
  const read =
    connection && directoryRead(connection, other, now, organization.settings.stale_after_hours);
  // Only a complete read of the other list can say that there is none.
  const none = !read?.lastCompleteAt
    ? "Unknown: that list was not read completely yet"
    : read.state === "complete"
      ? "None in this directory"
      : "None in the last complete read, which is not current";
  return (
    <Fact label={SINGULAR[other]}>
      {row ? (
        <ObjectLink
          connectionId={o.connectionId}
          type={other}
          objectId={row.objectId}
          name={row.displayName}
        />
      ) : (
        <span className="text-muted-foreground">
          {found.isSuccess && connections.isSuccess ? none : found.isError ? "Not loaded" : "…"}
        </span>
      )}
    </Fact>
  );
}

function ObjectLink({
  connectionId,
  type,
  objectId,
  name,
}: {
  connectionId: string;
  type: DirectoryObjectType;
  objectId: string;
  name: string | null;
}) {
  const href = useHref();
  return (
    <Link
      href={href(objectHref({ type, connectionId, objectId }))}
      className="font-medium wrap-anywhere text-primary hover:underline"
    >
      {name ?? "Name not returned"}
    </Link>
  );
}

/** Where a relation stands when its answer is not complete. */
function ReadNote({ read, about }: { read: ObjectRead | undefined; about?: string }) {
  const text = objectReadText(read);
  if (!text && !about) return null;
  return (
    <p className="mt-1.5 text-xs text-muted-foreground">
      {text}
      {text && about ? " " : ""}
      {about}
    </p>
  );
}

/** One relation of the object: how many, a search when there are many, and pages. */
function Relation<K extends RelationKind>({
  object: o,
  relation,
  title,
  none,
  about,
  render,
}: {
  object: DirectoryObject;
  relation: K;
  title: string;
  /** Said only after a complete, empty answer. */
  none: string;
  about?: string;
  render: (row: RelationRows[K]) => ReactNode;
}) {
  const read = o.reads[relation];
  const stored = read?.links ?? 0;
  return (
    <RecordSection
      title={stored ? `${title} (${stored}${read!.state === "complete" ? "" : "+"})` : title}
    >
      {stored > 0 ? (
        <Rows
          label={title}
          stored={stored}
          queryKey={["directory", "relation", o.connectionId, relation, o.objectId, read?.readAt]}
          load={(search) => ({
            connectionId: o.connectionId,
            relation,
            objectId: o.objectId,
            search,
          })}
          render={render}
        />
      ) : (
        read?.state === "complete" && <p className="text-muted-foreground">{none}</p>
      )}
      <ReadNote read={read} about={stored > 0 ? about : undefined} />
    </RecordSection>
  );
}

function Rows<K extends RelationKind>({
  label,
  stored,
  queryKey,
  load,
  render,
}: {
  label: string;
  /** How many there are without a search. */
  stored: number;
  queryKey: readonly unknown[];
  load: (search: string) => {
    connectionId: string;
    relation: K;
    objectId?: string;
    targetId?: string;
    search?: string;
  };
  render: (row: RelationRows[K]) => ReactNode;
}) {
  const [search, setSearch] = useState("");
  const result = usePagedQuery(
    [...queryKey, search],
    (r, at) => r.directoryRelations({ ...load(search), ...at }),
    { pageSize: PAGE },
  );
  if (result.error)
    return <ErrorState error={result.error} onRetry={() => void result.refetch()} />;
  return (
    <div className="grid gap-2">
      {stored > PAGE && (
        <SearchInput
          value={search}
          onChange={setSearch}
          label={`Search ${label.toLowerCase()}`}
          placeholder="Search…"
        />
      )}
      {result.isLoading ? (
        <LoadingBlock rows={Math.min(stored, 3)} />
      ) : result.rows.length ? (
        <PagedResults
          pagination={result.pagination}
          busy={result.busy}
          label={label}
          className="rounded-lg border"
          footerClassName="border-t"
        >
          <ul className="divide-y">{result.rows.map(render)}</ul>
        </PagedResults>
      ) : (
        <p className="text-muted-foreground">
          {search ? "Nothing matches this search." : "Nothing is stored any more."}
        </p>
      )}
    </div>
  );
}

function Related({ row: r, connectionId }: { row: RelatedObject; connectionId: string }) {
  const o = r.object;
  const id = o?.objectId ?? r.targetId;
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-3 py-2">
      <span className="min-w-0">
        {o ? (
          <ObjectLink
            connectionId={connectionId}
            type={o.type}
            objectId={o.objectId}
            name={o.displayName ?? o.userPrincipalName}
          />
        ) : (
          <span className="text-muted-foreground">Name not returned</span>
        )}
        {o?.userPrincipalName && o.userPrincipalName !== o.displayName && (
          <span className="block text-xs wrap-anywhere text-muted-foreground">
            {o.userPrincipalName}
          </span>
        )}
      </span>
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        {relatedKind(r)}
        {o?.notReturnedSince && <Badge variant="muted">No longer returned</Badge>}
        {!o && id && <CopyId id={id} label="object ID" />}
      </span>
    </li>
  );
}

const DESCRIBED_BY =
  "“High impact” permissions are described after Microsoft's documentation, the others by the name their API gives them.";

function Permission({ entry: p, requested }: { entry: PermissionEntry; requested?: boolean }) {
  // By the id: a delegated permission of the same name allows something else.
  const allows = (p.highImpact && permissionAllows(p.permissionId)) ?? p.permissionName;
  return (
    <li className="grid gap-0.5 px-3 py-2">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="font-medium wrap-anywhere">{p.permission ?? p.permissionId}</span>
        {p.highImpact && (
          <Badge
            variant="warning"
            title="By Microsoft's description it reaches the whole organization"
          >
            High impact
          </Badge>
        )}
        {requested && p.kind === "role" && p.granted !== null && (
          <Badge variant="muted">{p.granted ? "Granted" : "Not granted"}</Badge>
        )}
      </p>
      {allows && <p className="text-xs wrap-anywhere">{allows}</p>}
      <p className="text-xs wrap-anywhere text-muted-foreground">
        {p.api ?? (p.apiAppId ? `API ${p.apiAppId}` : "API not returned")}
        {" · "}
        {p.kind === "scope" ? "Delegated" : "Application"}
        {!p.permission && " · Name not known"}
        {p.grantedAt && ` · Granted ${formatDate(p.grantedAt)}`}
      </p>
    </li>
  );
}

function CredentialList({ object: o }: { object: DirectoryObject }) {
  const now = useNow();
  const alertDays = useAlertDays();
  const health = credentialHealth(o, now, alertDays);
  return (
    <RecordSection title={`Secrets and certificates of the ${SINGULAR[o.type].toLowerCase()}`}>
      {o.credentials.length === 0 ? (
        <p className="text-muted-foreground">
          {credentialsReturned(o) ? HEALTH_TEXT.none : HEALTH_TEXT.unknown}
        </p>
      ) : (
        <>
          <ul className="divide-y rounded-lg border">
            {o.credentials.map((c, i) => (
              <li key={`${c.keyId ?? "none"}-${i}`} className="px-3 py-2.5">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  <span className="wrap-anywhere">{c.displayName ?? "No name returned"}</span>
                  <TimingBadge timing={credentialTiming(c, now, alertDays)} />
                </p>
                <p className="flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
                  {KIND_LABEL[c.kind]} ·{" "}
                  {c.renewedByMicrosoft
                    ? `Current certificate until ${formatDate(c.endAt)}`
                    : endDateText(c, now)}
                  {c.usage && ` · Usage: ${c.usage}`}
                  {c.keyId && (
                    <>
                      {" "}
                      · Key ID <CopyId id={c.keyId} label="key ID" />
                    </>
                  )}
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {HEALTH_TEXT[health]} Microsoft never returns the values themselves.
          </p>
        </>
      )}
    </RecordSection>
  );
}

/** Direct groups, as far as the members of the directory's groups were read. */
function MemberOf({ object: o }: { object: DirectoryObject }) {
  return (
    <Reverse
      object={o}
      relation="group_member"
      title="Member of"
      render={(r) => <Related key={r.id} row={r} connectionId={o.connectionId} />}
      note="Direct membership in groups whose members were read."
    />
  );
}

function Owns({ object: o }: { object: DirectoryObject }) {
  return (
    <Reverse
      object={o}
      relation="application_owner"
      title="Owner of app registrations"
      render={(r) => <Related key={r.id} row={r} connectionId={o.connectionId} />}
    />
  );
}

/** What names this object. Nothing is shown when nothing does: that is no complete answer. */
function Reverse<K extends "group_member" | "application_owner">({
  object: o,
  relation,
  title,
  note,
  render,
}: {
  object: DirectoryObject;
  relation: K;
  title: string;
  note?: string;
  render: (row: RelationRows[K]) => ReactNode;
}) {
  const first = useRepoQuery(["directory", "reverse", o.connectionId, relation, o.objectId], (r) =>
    r.directoryRelations({
      connectionId: o.connectionId,
      relation,
      targetId: o.objectId,
      pageSize: 1,
    }),
  );
  const connection = useGraphConnections().data?.find((c) => c.id === o.connectionId);
  const now = useNow();
  const { organization } = useWorkspace();
  const total = first.data?.total ?? 0;
  if (!total) return null;
  // The number is whole only when the relation was read completely for the whole directory.
  const read =
    connection && relationRead(connection, relation, now, organization.settings.stale_after_hours);
  const whole = !!read?.lastCompleteAt && !read.limitedAt && read.state !== "partial";
  return (
    <RecordSection title={`${title} (${total}${whole ? "" : "+"})`}>
      <Rows
        label={title}
        stored={total}
        queryKey={["directory", "reverse", o.connectionId, relation, o.objectId, "rows"]}
        load={(search) => ({
          connectionId: o.connectionId,
          relation,
          targetId: o.objectId,
          search,
        })}
        render={render}
      />
      {(note || read?.text) && (
        <p className="mt-1.5 text-xs text-muted-foreground">
          {[note, read?.text].filter(Boolean).join(" ")}
        </p>
      )}
    </RecordSection>
  );
}

/** The newest differences between two reads of this object (F-01). */
function RecentChanges({ object: o }: { object: DirectoryObject }) {
  const href = useHref();
  const changes = useRepoQuery(["directory", "changes", o.connectionId, o.objectId], (r) =>
    r.listDirectoryChanges({ connectionId: o.connectionId, objectId: o.objectId, pageSize: 5 }),
  );
  if (!changes.data?.total) return null;
  return (
    <RecordSection title="Recent changes">
      <ul className="divide-y rounded-lg border">
        {changes.data.rows.map((c) => (
          <li key={c.id} className="flex flex-wrap justify-between gap-x-3 px-3 py-2">
            <span className="min-w-0 wrap-anywhere">{directoryChangeText(c)}</span>
            <span className="text-xs text-muted-foreground">{formatDate(c.detectedAt)}</span>
          </li>
        ))}
      </ul>
      {changes.data.total > changes.data.rows.length && (
        <Link
          href={href(`/changes?tab=identity&connection=${o.connectionId}&object=${o.objectId}`)}
          className="mt-1.5 inline-block text-xs font-medium text-primary hover:underline"
        >
          All {pluralize(changes.data.total, "change")}
        </Link>
      )}
    </RecordSection>
  );
}
