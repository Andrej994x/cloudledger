"use client";

import type { ReactNode } from "react";
import { SourceStateBadge } from "@/features/shared/capability-read-state";
import { DetailsPopover, RelationReadList } from "@/features/shared/read-details";
import { CopyId } from "@/components/shared/copy-id";
import { Badge } from "@/components/ui/badge";
import { useNow } from "@/lib/data/use-now";
import { useScope } from "@/lib/data/scope-context";
import { useWorkspace } from "@/lib/data/workspace-context";
import {
  credentialTiming,
  daysUntil,
  DEFAULT_CREDENTIAL_ALERT_DAYS,
  DIRECTORY_LABEL,
  joinNames,
  RELATION_LABEL,
  type CredentialTiming,
  type DirectoryCredential,
  type DirectoryObject,
  type DirectoryRelation,
} from "@/lib/domain/directory";
import { directoryReadText, type DirectoryRead } from "@/lib/domain/directory-read";
import {
  confirmedNone,
  linkCountText,
  objectReadText,
  type ObjectRead,
  type RelationRead,
} from "@/lib/domain/directory-relations";
import { formatDate, formatNumber, pluralize, relativeTime } from "@/lib/domain/format";
import { cn } from "@/lib/utils";
import { useDirectoryChecks } from "./identity-checks";

/** Days before the end date from which a credential is announced (organization setting, GR-06). */
export function useAlertDays(): number {
  const { organization } = useWorkspace();
  return organization.settings.credential_alert_days ?? DEFAULT_CREDENTIAL_ALERT_DAYS;
}

/** What is read for each entry of a list, in the words of its page. */
const RELATION_NAME: Record<DirectoryRelation, string> = {
  group_member: "membership",
  application_owner: "owners",
  service_principal_owner: "owners",
  granted_permission: "granted permissions",
  federated_credential: "federated credentials",
};

/**
 * State, dates and reason of one list's reads, above everything shown from it. What is read for
 * each entry has a state of its own on its own line, so that a complete list of groups never
 * passes as complete membership.
 */
export function DirectoryReadLine({
  read: r,
  relations = [],
  children,
}: {
  read: DirectoryRead;
  relations?: readonly RelationRead[];
  /** Further controls on the line, for example "About this data". */
  children?: ReactNode;
}) {
  const text = directoryReadText(r);
  const complete = relations.filter((x) => x.state === "complete");
  return (
    <div
      className="mb-3 grid gap-1 rounded-md border bg-surface-muted px-3 py-1.5 text-xs"
      data-testid={`directory-read-${r.type}`}
    >
      <div className={READ_LINE} data-testid="list-read">
        <SourceStateBadge state={r.state} />
        <span className="font-medium">{DIRECTORY_LABEL[r.type]}</span>
        {r.state === "complete" ? (
          <ReadAt at={r.lastCompleteAt} words="Read completely" />
        ) : (
          <span className="min-w-0 wrap-anywhere text-muted-foreground">{text}</span>
        )}
        {r.state !== "complete" && r.lastAttemptAt && r.lastAttemptAt !== r.lastCompleteAt && (
          <span className="text-muted-foreground">
            Last attempt {formatDate(r.lastAttemptAt, { time: true })} UTC
          </span>
        )}
        {r.message && (
          <DetailsPopover title={DIRECTORY_LABEL[r.type]}>
            <p className="mb-1 font-medium">Technical message</p>
            <p className="font-mono text-xs leading-relaxed wrap-anywhere">{r.message}</p>
          </DetailsPopover>
        )}
        {children && <span className="ml-auto">{children}</span>}
      </div>
      {complete.length > 0 && (
        <div className={READ_LINE} data-testid="relations-complete">
          <SourceStateBadge state="complete" />
          <span className="font-medium first-letter:uppercase">
            {joinNames(complete.map((x) => RELATION_NAME[x.relation]))}
          </span>
          <ReadAt
            at={complete.flatMap((x) => x.lastReadAt ?? []).sort()[0] ?? null}
            words="Read completely"
          />
        </div>
      )}
      {relations
        .filter((x) => x.state !== "complete")
        .map((x) =>
          x.relation === "group_member" ? (
            <MembershipLine key={x.relation} read={x} connectionId={r.connectionId} />
          ) : (
            <RelationLine key={x.relation} read={x} />
          ),
        )}
    </div>
  );
}

const READ_LINE = "flex flex-wrap items-center gap-x-2.5 gap-y-1";

function ReadAt({ at, words }: { at: string | null; words: string }) {
  const now = useNow();
  return (
    <span className="text-muted-foreground">
      {words} {relativeTime(at, now)} ({formatDate(at, { time: true })} UTC)
    </span>
  );
}

/** A relation that was not read completely: why in a sentence, and its dates in the details. */
function RelationLine({ read: r, children }: { read: RelationRead; children?: ReactNode }) {
  return (
    <div className={READ_LINE} data-testid={`relation-read-${r.relation}`}>
      <SourceStateBadge state={r.state} />
      <span className="font-medium first-letter:uppercase">{RELATION_NAME[r.relation]}</span>
      {r.state === "limited" && <ReadAt at={r.lastReadAt} words="Read" />}
      {children ?? <span className="min-w-0 wrap-anywhere text-muted-foreground">{r.text}</span>}
      <DetailsPopover title={RELATION_LABEL[r.relation]}>
        <RelationReadList reads={[r]} />
      </DetailsPopover>
    </div>
  );
}

/**
 * The same for the members of groups, with the number of groups whose answer was complete. Known
 * limits are then said once, in the details; without that number they stand on the line itself.
 */
function MembershipLine({ read: r, connectionId }: { read: RelationRead; connectionId: string }) {
  // The numbers of the overview, which are usually loaded already.
  const checks = useDirectoryChecks(useScope().clientId);
  const n = checks.data?.get(connectionId);
  const open = !!n && n.membersRead < n.groups;
  const limited = r.state === "limited";
  if (!open && !(limited && checks.isPending)) return <RelationLine read={r} />;
  return (
    <RelationLine read={r}>
      <span className="min-w-0 wrap-anywhere text-muted-foreground">
        {[
          limited ? null : r.text,
          open && `Complete for ${formatNumber(n.membersRead)} of ${pluralize(n.groups, "group")}.`,
        ]
          .filter(Boolean)
          .join(" ")}
      </span>
    </RelationLine>
  );
}

const TIMING_LABEL: Record<CredentialTiming, string> = {
  expired: "Expired",
  week: "Within 7 days",
  soon: "Expiring",
  later: "",
  not_yet_valid: "Not yet valid",
  no_end_date: "No expiry date returned",
  managed: "Renewed by Microsoft",
};

/** "Expires 29 Dec 2026, in 5 days": the date Microsoft returned and its distance, nothing more. */
export function endDateText(
  c: Pick<DirectoryCredential, "endAt" | "renewedByMicrosoft">,
  now: Date,
): string {
  if (!c.endAt) return "No expiry date returned";
  const days = daysUntil(c.endAt, now);
  const date = formatDate(c.endAt);
  if (Date.parse(c.endAt) <= now.getTime())
    return `Expired ${date}${days < 0 ? `, ${-days} day${days === -1 ? "" : "s"} ago` : ", today"}`;
  return `Expires ${date}, ${days === 0 ? "in less than a day" : `in ${days} day${days === 1 ? "" : "s"}`}`;
}

export function TimingBadge({ timing }: { timing: CredentialTiming }) {
  if (!TIMING_LABEL[timing]) return null;
  const due = timing === "expired" || timing === "week" || timing === "soon";
  return <Badge variant={due ? "warning" : "muted"}>{TIMING_LABEL[timing]}</Badge>;
}

export const KIND_LABEL = { secret: "Client secret", certificate: "Certificate" } as const;

/** Both credential lists were part of Microsoft's answer, so an empty result is a fact. */
export function credentialsReturned(o: Pick<DirectoryObject, "properties">): boolean {
  return o.properties.secretsReturned === true && o.properties.certificatesReturned === true;
}

const FIRST = 2;

/** An application's credentials in a list row: the ones that end first, and how many more. */
export function CredentialsCell({ object: o }: { object: DirectoryObject }) {
  const now = useNow();
  const alertDays = useAlertDays();
  if (!o.credentials.length)
    return (
      <span className="text-xs text-muted-foreground">
        {credentialsReturned(o) ? "No credentials" : "Not returned"}
      </span>
    );
  return (
    <ul className="grid gap-1 text-xs">
      {o.credentials.slice(0, FIRST).map((c, i) => (
        <li
          key={`${c.keyId ?? "none"}-${i}`}
          className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5"
        >
          <span>{KIND_LABEL[c.kind]}</span>
          <TimingBadge timing={credentialTiming(c, now, alertDays)} />
          {c.endAt && !c.renewedByMicrosoft && (
            <span className="text-muted-foreground">{endDateText(c, now)}</span>
          )}
        </li>
      ))}
      {o.credentials.length > FIRST && (
        <li className="text-muted-foreground">
          {o.credentials.length - FIRST} more in the details
        </li>
      )}
      {!credentialsReturned(o) && (
        <li className="text-muted-foreground">Not every credential list was returned</li>
      )}
    </ul>
  );
}

/** One property as Microsoft sent it: a value, an empty value, or a property it left out. */
export function Returned({
  object: o,
  name,
  value,
  mono,
}: {
  object: Pick<DirectoryObject, "properties">;
  /** Microsoft Graph's property name. */
  name: string;
  value: string | boolean | null | undefined;
  mono?: boolean;
}) {
  if (typeof value === "boolean") return <>{value ? "Yes" : "No"}</>;
  if (value)
    return <span className={mono ? "font-mono text-xs break-all" : "wrap-anywhere"}>{value}</span>;
  return o.properties.notReturned?.includes(name) ? (
    <span className="text-muted-foreground">Not returned</span>
  ) : (
    <EmptyValue />
  );
}

/** A value Microsoft returned empty. What was not returned or not read keeps its words. */
export function EmptyValue() {
  return (
    <span className="text-muted-foreground" title="Empty">
      <span aria-hidden>—</span>
      <span className="sr-only">Empty</span>
    </span>
  );
}

const GENERATED = /^([0-9a-f]{8})(?:-?[0-9a-f]{4}){3}-?[0-9a-f]{12}@(.+)$/i;

/**
 * A person's sign-in name and address, each text once: many directories repeat the address as
 * the name and as both. What is left out here stands in full in the details, and the search
 * compares all three.
 */
export function AccountCell({ object: o }: { object: DirectoryObject }) {
  const same = (a: string | null, b: string | null) =>
    !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const upn = o.userPrincipalName;
  const generated = upn ? GENERATED.exec(upn) : null;
  const mail = o.mail && !same(o.mail, upn) && !same(o.mail, o.displayName) ? o.mail : null;
  return (
    <span className="grid justify-items-start gap-0.5 text-xs">
      {upn && generated ? (
        <CopyId id={upn} text={`${generated[1]}…@${generated[2]}`} label="user principal name" />
      ) : same(upn, o.displayName) ? (
        <span className="text-muted-foreground">Same as the name</span>
      ) : (
        <Returned object={o} name="userPrincipalName" value={upn} />
      )}
      {mail ? (
        <span className="wrap-anywhere text-muted-foreground">{mail}</span>
      ) : (
        o.properties.notReturned?.includes("mail") && (
          <span className="text-muted-foreground">Email not returned</span>
        )
      )}
    </span>
  );
}

/**
 * A number only from a complete answer of this very object; otherwise why there is none. One that
 * is left from an earlier read has its date beside it.
 */
export function LinkCountCell({ read, none }: { read: ObjectRead | undefined; none?: string }) {
  const text = objectReadText(read);
  if (none && confirmedNone(read)) return <Badge variant="warning">{none}</Badge>;
  return (
    <span
      className={cn("text-xs tabular-nums", (!read?.readAt || text) && "text-muted-foreground")}
      title={text ?? undefined}
    >
      {linkCountText(read)}
      {read?.state === "not_read" && read.readAt && (
        <span className="block">as of {formatDate(read.readAt)}</span>
      )}
    </span>
  );
}
