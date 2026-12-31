"use client";

import type { ReactNode } from "react";
import { SourceStateBadge } from "@/features/shared/capability-read-state";
import { DetailsPopover } from "@/features/shared/read-details";
import { CopyId } from "@/components/shared/copy-id";
import { Badge } from "@/components/ui/badge";
import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import {
  credentialTiming,
  daysUntil,
  DEFAULT_CREDENTIAL_ALERT_DAYS,
  DIRECTORY_LABEL,
  type CredentialTiming,
  type DirectoryCredential,
  type DirectoryObject,
} from "@/lib/domain/directory";
import { directoryReadText, type DirectoryRead } from "@/lib/domain/directory-read";
import {
  confirmedNone,
  linkCountText,
  objectReadText,
  type ObjectRead,
} from "@/lib/domain/directory-relations";
import { formatDate, relativeTime } from "@/lib/domain/format";
import { cn } from "@/lib/utils";

/** Days before the end date from which a credential is announced (organization setting, GR-06). */
export function useAlertDays(): number {
  const { organization } = useWorkspace();
  return organization.settings.credential_alert_days ?? DEFAULT_CREDENTIAL_ALERT_DAYS;
}

/** State, dates and reason of one list's reads, above everything shown from it. */
export function DirectoryReadLine({
  read: r,
  children,
}: {
  read: DirectoryRead;
  /** Further controls on the line, for example "About this data". */
  children?: ReactNode;
}) {
  const now = useNow();
  const text = directoryReadText(r);
  return (
    <div
      className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-md border bg-surface-muted px-3 py-1.5 text-xs"
      data-testid={`directory-read-${r.type}`}
    >
      <SourceStateBadge state={r.state} />
      <span className="font-medium">{DIRECTORY_LABEL[r.type]}</span>
      {r.state === "complete" ? (
        <span className="text-muted-foreground">
          Read completely {relativeTime(r.lastCompleteAt, now)} (
          {formatDate(r.lastCompleteAt, { time: true })} UTC)
        </span>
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

/** A number only from a complete answer of this very object; otherwise why there is none. */
export function LinkCountCell({ read, none }: { read: ObjectRead | undefined; none?: string }) {
  const text = objectReadText(read);
  if (none && confirmedNone(read)) return <Badge variant="warning">{none}</Badge>;
  return (
    <span
      className={cn("text-xs tabular-nums", (!read?.readAt || text) && "text-muted-foreground")}
      title={text ?? undefined}
    >
      {linkCountText(read)}
    </span>
  );
}
