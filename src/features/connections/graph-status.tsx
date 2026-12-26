"use client";

import { RefreshCw } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { ConnectionStatusBadge } from "@/components/shared/badges";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { SourceStateBadge } from "@/features/shared/capability-read-state";
import { DetailsPopover } from "@/features/shared/read-details";
import { useNow } from "@/lib/data/use-now";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { graphHealth } from "@/lib/domain/access-health";
import {
  CAPABILITY_OF_TYPE,
  DIRECTORY_LABEL,
  DIRECTORY_OBJECT_TYPES,
  DIRECTORY_SHORT,
  joinNames,
  PERMISSION_CHECK_LIMIT,
  writePermissionMessage,
  writeUncertain,
  type DirectoryCapabilities,
  type DirectoryCounts,
  type PermissionCheck,
} from "@/lib/domain/directory";
import {
  directoryReads,
  directoryReadText,
  disconnectedText,
  type DirectoryRead,
} from "@/lib/domain/directory-read";
import { formatDate, formatNumber, relativeTime } from "@/lib/domain/format";
import { serviceFacts } from "@/lib/domain/service-state";
import type { Connection, ConnectionSyncState, GraphConnection } from "@/lib/domain/types";
import { AccessHealthLine, AccessHealthView } from "./access-health";
import { ApplicationSection } from "./application-section";
import { CAPABILITY_STATE, CONNECTION_CHECK_NOTE } from "./capability-status";
import { ConnectionManagement } from "./connection-management";
import { CredentialExpiry, credentialExpiryText } from "./credential-expiry";
import { activeJobOf } from "./job-state";
import { ServiceFactsList } from "./service-facts";

/** Result of the connect-time check, one row per list. */
export function GraphCheckList({ capabilities }: { capabilities: DirectoryCapabilities }) {
  return (
    <ul className="grid gap-2" aria-label="Access per list">
      {DIRECTORY_OBJECT_TYPES.map((t) => {
        const cap = capabilities[CAPABILITY_OF_TYPE[t]];
        const [label, Icon, color] = CAPABILITY_STATE[cap?.status ?? "unknown"];
        return (
          <li key={t} className="flex items-start gap-2" data-testid={`check-${t}`}>
            <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${color}`} />
            <div className="min-w-0">
              <p>
                {DIRECTORY_LABEL[t]} <span className="text-muted-foreground">· {label}</span>
              </p>
              {cap?.message && <p className="text-xs text-muted-foreground">{cap.message}</p>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const RESULT_TITLE = {
  read_only: "Only read permissions found",
  unclear: "Some permissions could not be classified",
  write: "Permissions that allow changes",
  not_checked: "Not checked",
} as const;

/** What the check of the application's own permissions established, and what it cannot see. */
export function PermissionCheckView({ check }: { check: PermissionCheck | null }) {
  return (
    <section aria-label="Permissions of the application" className="grid gap-1.5 text-sm">
      <h3 className="font-medium">Permissions of the application</h3>
      {!check ? (
        <p className="text-xs text-muted-foreground">Not checked yet.</p>
      ) : (
        <>
          <p className="flex flex-wrap items-center gap-2">
            <Badge
              variant={
                check.result === "read_only"
                  ? "success"
                  : check.result === "write"
                    ? "danger"
                    : check.result === "unclear"
                      ? "warning"
                      : "muted"
              }
              data-testid="permission-check"
            >
              {check.result === "write" && writeUncertain(check.write)
                ? "Possibly permissions that allow changes"
                : RESULT_TITLE[check.result]}
            </Badge>
            <span className="text-xs text-muted-foreground">
              {formatDate(check.checkedAt, { time: true })} UTC
            </span>
          </p>
          <ul className="grid gap-1 text-xs text-muted-foreground [&_li]:wrap-anywhere">
            {check.result === "write" && <li>{writePermissionMessage(check.write)}</li>}
            {check.result === "not_checked" && (
              <li>
                Microsoft did not return the application&apos;s permissions. This needs
                Application.Read.All. Whether it can change anything is unknown.
              </li>
            )}
            {check.unclear.length > 0 && (
              <li>
                Not certain that these only read: {joinNames(check.unclear)}. Microsoft&apos;s
                published name does not settle it. Remove them if they are not needed.
              </li>
            )}
            {check.extraRead.length > 0 && (
              <li>
                Read permissions CloudLedger does not use: {joinNames(check.extraRead)}. You can
                remove them.
              </li>
            )}
            {check.missing.length > 0 && <li>Missing: {joinNames(check.missing)}.</li>}
            <li>{PERMISSION_CHECK_LIMIT}</li>
          </ul>
        </>
      )}
    </section>
  );
}

export function GraphConnectionCard({
  connection: c,
  counts,
  state,
  statesLoaded,
  syncing,
  onSync,
  onOpen,
  note: extra,
}: {
  connection: GraphConnection;
  /** Stored numbers per list; undefined while loading or for a reader without Identity. */
  counts?: DirectoryCounts | "failed";
  state: ConnectionSyncState;
  statesLoaded: boolean;
  syncing: boolean;
  onSync: () => void;
  onOpen: () => void;
  note?: ReactNode;
}) {
  const can = useCan();
  const href = useHref();
  const now = useNow();
  const { organization } = useWorkspace();
  const job = activeJobOf(state);
  const reads = directoryReads(c, now, organization.settings.stale_after_hours);
  const oldest = reads.flatMap((r) => (r.lastCompleteAt ? [r.lastCompleteAt] : [])).sort()[0];
  const open = reads.filter((r) => r.state !== "complete" && r.state !== "not_read");
  const note = disconnectedText(c);
  const health = graphHealth(c);
  return (
    <Card className="p-4" data-testid={`graph-connection-${c.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <button
            type="button"
            onClick={onOpen}
            className="text-left font-semibold wrap-anywhere hover:underline"
          >
            {c.displayName}
          </button>
          <p className="text-xs text-muted-foreground">Microsoft Graph · optional · read-only</p>
          {extra}
        </div>
        <div className="flex items-center gap-1.5">
          {c.isSynthetic && <Badge variant="muted">Synthetic</Badge>}
          <ConnectionStatusBadge status={c.status} />
        </div>
      </div>
      <div className="mt-2 grid gap-1 text-xs text-muted-foreground">
        <AccessHealthLine service="Microsoft Graph" health={health} />
        {note && <p className="text-warning">{note}</p>}
        {!note && c.statusMessage && <p className="wrap-anywhere">{c.statusMessage}</p>}
        {!note && !c.statusMessage && open.map((r) => <p key={r.type}>{directoryReadText(r)}</p>)}
      </div>
      <ServiceFactsList
        facts={serviceFacts(c, health, { state: statesLoaded ? state : undefined, job }, now)}
        more={[
          { label: "Oldest complete read", value: oldest ? relativeTime(oldest, now) : "None yet" },
          { label: "Credential expires", value: credentialExpiryText(c) },
        ]}
      />
      {job && (
        <div className="mt-3">
          <p className="mb-1 text-xs text-muted-foreground">
            {job.status === "queued" ? "Queued" : `Reading${job.stage ? `: ${job.stage}` : ""}`}
          </p>
          <Progress value={job.progress} aria-label="Sync progress" className="h-1.5" />
        </div>
      )}
      <section aria-label={`Lists of ${c.displayName}`} className="mt-4 border-t pt-3 text-sm">
        <h5 className="text-xs font-medium text-muted-foreground">
          Directory of the whole tenant. A subscription does not narrow it.
        </h5>
        <ul className="mt-1.5 grid gap-x-4 gap-y-1 sm:grid-cols-2">
          {reads.map((r) => (
            <li key={r.type} className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 wrap-anywhere">{DIRECTORY_LABEL[r.type]}</span>
              <ListState read={r} counts={counts} />
            </li>
          ))}
        </ul>
      </section>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onOpen}>
          Details
        </Button>
        {can("sync.trigger") && (
          <Button
            size="sm"
            variant="outline"
            disabled={
              !statesLoaded || state.active.length > 0 || syncing || c.status === "disabled"
            }
            onClick={onSync}
          >
            <RefreshCw
              aria-hidden
              className={job?.status === "running" ? "animate-spin" : undefined}
            />{" "}
            Sync now
          </Button>
        )}
        {can("identity.view") && (
          <Button size="sm" variant="outline" asChild>
            <Link href={href(`/identity?connection=${c.id}`)}>Open Identity</Link>
          </Button>
        )}
      </div>
    </Card>
  );
}

/** A number only for a list that was read completely; otherwise what is known instead. */
function ListState({
  read: r,
  counts,
}: {
  read: DirectoryRead;
  counts: DirectoryCounts | "failed" | undefined;
}) {
  if (!r.hasCompleteRead)
    return (
      <span
        className={`shrink-0 text-xs ${r.state === "not_read" ? "text-muted-foreground" : "text-warning"}`}
      >
        {r.state === "not_read" ? "Not read yet" : r.denied ? "No access" : "Failed"}
      </span>
    );
  const old = r.state === "complete" ? "" : r.state === "stale" ? ", stale" : ", older read";
  return (
    <span
      className="shrink-0 text-xs font-medium"
      title={`As of ${formatDate(r.lastCompleteAt, { time: true })} UTC`}
    >
      {counts && counts !== "failed" ? formatNumber(counts[r.type]) : "Read"}
      {old && <span className="font-normal text-warning">{old}</span>}
    </span>
  );
}

export function GraphConnectionDetail({
  connection: c,
  partner,
  separate,
  state,
  manageable,
  onRemoved,
}: {
  connection: GraphConnection;
  partner: Connection | GraphConnection | null | undefined;
  separate: boolean;
  state: ConnectionSyncState;
  manageable: boolean;
  onRemoved: () => void;
}) {
  const now = useNow();
  const { organization } = useWorkspace();
  const staleAfterHours = organization.settings.stale_after_hours;
  const reads = directoryReads(c, now, staleAfterHours);
  const note = disconnectedText(c);
  const facts: [string, ReactNode][] = [
    ["Status", <ConnectionStatusBadge key="s" status={c.status} />],
    ["Tenant ID", <Mono key="t">{c.externalTenantId ?? "—"}</Mono>],
    ["Application (client) ID", <Mono key="a">{c.applicationId ?? "—"}</Mono>],
    [
      "Last sync finished",
      state.lastFinished
        ? `${formatDate(state.lastFinished.finishedAt, { time: true })} · ${state.lastFinished.status}`
        : formatDate(c.lastSyncAt, { time: true }),
    ],
    ["Connected", formatDate(c.createdAt)],
  ];
  return (
    <>
      <SheetHeader>
        <SheetTitle>{c.displayName}</SheetTitle>
        <SheetDescription>Microsoft Graph · optional · read-only access</SheetDescription>
      </SheetHeader>
      <div className="grid gap-6 px-5 pt-4 pb-6 text-sm">
        {note && (
          <p className="rounded-md border border-warning/40 bg-warning-soft p-3 text-xs">{note}</p>
        )}
        {!note && c.statusMessage && (
          <p className="text-xs wrap-anywhere text-muted-foreground">{c.statusMessage}</p>
        )}
        <dl className="grid grid-cols-2 gap-3">
          {facts.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
          <div className="col-span-2 min-w-0">
            <dt className="text-xs text-muted-foreground">Credential expires</dt>
            <dd>
              <CredentialExpiry connection={c} partner={partner} />
            </dd>
          </div>
        </dl>
        <AccessHealthView service="Microsoft Graph" health={graphHealth(c)} />
        <section>
          <h3 className="mb-2 font-medium">Lists</h3>
          <p className="mb-3 text-xs text-muted-foreground">
            A list is stale when its last complete read is older than {staleAfterHours} hours
            (organization setting). A failed read keeps the data of the last complete one.
          </p>
          <ul className="grid gap-3">
            {reads.map((r) => (
              <ListRow key={r.type} read={r} connection={c} state={state} />
            ))}
          </ul>
        </section>
        <PermissionCheckView check={c.permissionCheck} />
        <ApplicationSection connection={c} {...{ partner, separate, manageable }} />
        {manageable && (
          <ConnectionManagement connection={c} partner={partner} onRemoved={onRemoved} />
        )}
        <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
          Its permissions are separate from the Azure roles, and disconnecting it does not affect
          Azure. The credential is encrypted at rest (AES-256-GCM) and never shown again.
        </p>
      </div>
    </>
  );
}

const Mono = ({ children }: { children: ReactNode }) => (
  <span className="font-mono text-xs break-all">{children}</span>
);

function ListRow({
  read: r,
  connection: c,
  state,
}: {
  read: DirectoryRead;
  connection: GraphConnection;
  state: ConnectionSyncState;
}) {
  const k = CAPABILITY_OF_TYPE[r.type];
  const cap = c.capabilities[k];
  const own = state.capabilities[k];
  const text = directoryReadText(r);
  return (
    <li className="grid gap-0.5 text-xs text-muted-foreground" data-testid={`source-${k}`}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-foreground">
        {DIRECTORY_LABEL[r.type]}
        <SourceStateBadge state={r.state} />
      </p>
      {text && <p>{text}</p>}
      {cap?.source === "connection_check" && (
        <>
          <p>{CONNECTION_CHECK_NOTE}</p>
          {cap.message && <p>{cap.message}</p>}
        </>
      )}
      {r.lastCompleteAt && (
        <p>Last complete read {formatDate(r.lastCompleteAt, { time: true })} UTC</p>
      )}
      {r.lastAttemptAt && r.lastAttemptAt !== r.lastCompleteAt && (
        <p>Last attempt {formatDate(r.lastAttemptAt, { time: true })} UTC</p>
      )}
      {own?.lastRead?.result.count != null && (
        <p>
          Last read returned {own.lastRead.result.count} {DIRECTORY_SHORT[r.type]}
        </p>
      )}
      {own?.retry && (
        <p>Automatic retry queued, not before {formatDate(own.retry.runAfter, { time: true })}</p>
      )}
      {r.message && (
        <DetailsPopover title={DIRECTORY_LABEL[r.type]}>
          <p className="mb-1 font-medium">Technical message</p>
          <p className="font-mono text-xs leading-relaxed wrap-anywhere">{r.message}</p>
        </DetailsPopover>
      )}
    </li>
  );
}
