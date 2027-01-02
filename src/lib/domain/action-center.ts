import { connectionLabel } from "./connection-name";
import type { BudgetStatus } from "./budgets";
import { readableSummary } from "./connection-state";
import {
  daysUntil,
  DEFAULT_CREDENTIAL_ALERT_DAYS,
  DIRECTORY_SHORT,
  earlierExpired,
  EXPIRED_IS_NOT_AN_OUTAGE,
  EXPIRED_IS_NOT_AN_OUTAGE_MANY,
  joinNames,
  unconfirmedText,
  type CredentialAlert,
  type DirectoryObject,
} from "./directory";
import {
  directoryRead,
  disconnectedText,
  replacedLists,
  withoutReplaced,
  type DirectoryRead,
} from "./directory-read";
import type { DirectoryChange } from "./directory-changes";
import {
  checkAge,
  checkHref,
  checkResult,
  objectHref,
  type DirectoryChecks,
} from "./directory-findings";
import { directoryTitle } from "./connection-name";
import { formatDate, pluralize } from "./format";
import {
  applicationPartner,
  connectionsWith,
  isGraph,
  ownSecretsEnd,
  sameStoredSecret,
} from "./shared-application";
import {
  CAPABILITY_SHORT,
  connectionFreshness,
  formatAge,
  listCapabilities,
  listCapabilitiesShort,
  staleDirectoryLists,
  type CapabilityFreshness,
} from "./freshness";
import { alertMicrosoftState, teamStatusLabel, type MicrosoftState } from "./record-state";
import type {
  Budget,
  Connection,
  Finding,
  GraphConnection,
  HealthEvent,
  MonitorAlert,
  Recommendation,
  Resource,
  Severity,
  SourceCapability,
  ConnectionSyncState,
} from "./types";

/**
 * The Action Center lists what needs the customer's attention across clients (OD-C03-10): current
 * Microsoft records (Defender for Cloud, Azure Advisor) still open in the customer's workflow,
 * Resource Health issues, budget thresholds crossed, failed or stale synchronization and expiring
 * credentials (CloudLedger's own, and those of applications in Microsoft Entra ID by the dates
 * Microsoft returned). Items are facts with their source; CloudLedger adds no score, ranking or advice.
 * The list is ordered by date, newest first.
 */
export type ActionKind =
  | "finding"
  | "recommendation"
  | "alert"
  | "budget"
  | "sync"
  | "connection"
  | "health"
  | "credential"
  | "identity";

export interface ActionItem {
  id: string;
  kind: ActionKind;
  /** Microsoft's severity (Defender) or impact (Advisor); null for facts and when not provided. */
  severity: "critical" | "high" | "medium" | "low" | "info" | null;
  title: string;
  /** What the source reports, attributed; never a CloudLedger conclusion. */
  why: string;
  /** What Microsoft reports now, for records that have a state in Azure (O-2); else null. */
  microsoft: MicrosoftState | null;
  /** Your team's status of the record, never derived from Microsoft's; null without a workflow. */
  team: string | null;
  /** The stored technical text behind `why`, when it was reworded; else null. */
  detail: string | null;
  clientId: string | null;
  resourceId: string | null;
  /** Name of the resource the item concerns, when it is in the inventory. */
  resourceName: string | null;
  href: string;
  /** Orders the list. */
  detectedAt: string;
  /** Since when, by the source's own date; null for a state that is only known to hold now. */
  since: string | null;
}

function sev(s: Severity | null): ActionItem["severity"] {
  return s === "informational" ? "info" : s;
}

/**
 * Azure Monitor severities by Microsoft's own names (Sev0 Critical, Sev1 Error, Sev2 Warning,
 * Sev3 Informational, Sev4 Verbose), for the Action Center's severity filter. An unknown value
 * stays without a severity.
 */
export function alertSeverity(s: string | null): ActionItem["severity"] {
  switch (s) {
    case "Sev0":
      return "critical";
    case "Sev1":
      return "high";
    case "Sev2":
      return "medium";
    case "Sev3":
    case "Sev4":
      return "info";
    default:
      return null;
  }
}

/** Items without a Microsoft record of their own and without a team workflow. */
const NO_STATE = { microsoft: null, team: null, detail: null, resourceName: null } as const;

const ACTIVE = ["open", "acknowledged", "in_progress"];

/** Both objects of an application have credentials of their own, so each one is named. */
const HOLDER = {
  application: "app registration",
  service_principal: "enterprise application",
} as const;

/** Applications named in the text of one item, and in its details. */
const NAMED_APPLICATIONS = 3;
const DETAILED_APPLICATIONS = 20;
/** A newly granted permission stays listed this long after it was first seen. */
export const NEW_GRANT_DAYS = 30;

export interface ActionInputs {
  now: Date;
  findings: readonly Finding[];
  recommendations: readonly Recommendation[];
  budgets: readonly { budget: Budget; status: BudgetStatus }[];
  connections: readonly Connection[];
  /** Optional Microsoft Graph connections; independent of the Azure ones. */
  graphConnections?: readonly GraphConnection[];
  /** One entry per application with a credential near or past its end date (GR-06). */
  credentialAlerts?: readonly CredentialAlert[];
  /**
   * Applications with an expired credential of any age, per list. Those that ended before the
   * period of `credentialAlerts` stay here as one item per list until Microsoft no longer returns
   * them.
   */
  expiredApplications?: readonly {
    connectionId: string;
    type: "application" | "service_principal";
    objects: readonly DirectoryObject[] | null;
  }[];
  /** Numbers of the identity checks per connection, counted from complete answers. */
  directoryChecks?: ReadonlyMap<string, DirectoryChecks>;
  /** High-impact permissions that were newly granted, as the comparison of two reads found them. */
  newGrants?: readonly DirectoryChange[];
  /** Days before an end date from which it is listed (organization setting). */
  credentialAlertDays?: number;
  /** Per-connection synchronization state (exact per connection, CX-C1-R2-03). */
  syncStates: readonly ConnectionSyncState[];
  healthEvents: readonly HealthEvent[];
  /** Azure Monitor alerts, with the inventory id of their target when known. */
  alerts?: readonly (MonitorAlert & { resourceId: string | null })[];
  resources: ReadonlyMap<string, Pick<Resource, "name" | "clientId">>;
  staleAfterHours: number;
}

export function buildActionItems(input: ActionInputs): ActionItem[] {
  const now = input.now.getTime();
  const items: ActionItem[] = [];
  const resName = (id: string | null) => (id && input.resources.get(id)?.name) || null;

  for (const f of input.findings) {
    if (!f.isCurrent || !ACTIVE.includes(f.status)) continue;
    items.push({
      id: `finding:${f.id}`,
      kind: "finding",
      severity: sev(f.severity),
      title: f.title,
      why: f.description ?? "Microsoft Defender for Cloud reports this assessment as unhealthy.",
      microsoft: {
        state: "active",
        label: "Reported by Defender for Cloud",
        readAt: f.lastObservedAt || null,
      },
      team: teamStatusLabel(f.status),
      detail: null,
      clientId: f.clientId,
      resourceId: f.resourceId,
      resourceName: resName(f.resourceId),
      href: `/security?finding=${f.id}`,
      detectedAt: f.firstDetectedAt,
      since: f.firstDetectedAt,
    });
  }

  for (const r of input.recommendations) {
    if (!r.isCurrent || !ACTIVE.includes(r.status)) continue;
    items.push({
      id: `recommendation:${r.id}`,
      kind: "recommendation",
      // Advisor's impact, as provided; null when Microsoft provided none.
      severity: r.impact,
      title: r.title,
      why: "Azure Advisor recommendation.",
      microsoft: {
        state: "active",
        label: "Current in Azure Advisor",
        readAt: r.lastEvaluatedAt || null,
      },
      team: teamStatusLabel(r.status),
      detail: null,
      clientId: r.clientId,
      resourceId: r.resourceId,
      resourceName: resName(r.resourceId),
      href: `/recommendations?recommendation=${r.id}`,
      detectedAt: r.firstDetectedAt,
      since: r.firstDetectedAt,
    });
  }

  // Azure Monitor alerts still returned by Microsoft and open in the customer's workflow. The
  // monitor condition is Microsoft's and shown as such; a resolved condition does not close the
  // customer's item, and an alert no longer returned is not listed (kept on the Monitoring page).
  for (const a of input.alerts ?? []) {
    if (a.notReturnedSince || !ACTIVE.includes(a.status)) continue;
    const microsoft = alertMicrosoftState(a);
    items.push({
      id: `alert:${a.id}`,
      kind: "alert",
      severity: alertSeverity(a.severity),
      // The target is shown beside the title (resourceId) or named here when not in inventory.
      title: `${a.severity ? `${a.severity}: ` : ""}${a.name ?? "Azure Monitor alert"}${
        !a.resourceId && a.targetResourceName ? ` (target ${a.targetResourceName})` : ""
      }`,
      why: `${
        microsoft.state === "active"
          ? "Azure Monitor reports the alert condition as still met"
          : microsoft.state === "resolved"
            ? "Azure Monitor reports the alert condition as resolved; the item stays until your team closes it"
            : "Azure Monitor did not report whether the alert condition is still met"
      } (monitor condition ${a.monitorCondition ?? "not reported"}, alert state ${
        a.alertState ?? "not reported"
      }).`,
      microsoft,
      team: teamStatusLabel(a.status),
      detail: null,
      clientId: a.clientId,
      resourceId: a.resourceId,
      resourceName: resName(a.resourceId),
      href: `/monitoring?tab=alerts&alert=${a.id}`,
      detectedAt: a.startedAt ?? a.firstObservedAt,
      since: a.startedAt ?? a.firstObservedAt,
    });
  }

  for (const { budget, status } of input.budgets) {
    if (!budget.active) continue;
    if (status.state !== "exceeded" && status.state !== "warning") continue;
    const pct = Math.round((status.utilization ?? 0) * 100);
    items.push({
      id: `budget:${budget.id}`,
      kind: "budget",
      severity: null,
      title:
        status.state === "exceeded"
          ? `Budget "${budget.name}" exceeded (${pct}%)`
          : `Budget "${budget.name}" at ${pct}%`,
      why: `Recorded spending is ${pct}% of your ${budget.period} budget.`,
      ...NO_STATE,
      clientId: budget.clientId,
      resourceId: null,
      href: "/budgets",
      detectedAt: input.now.toISOString(),
      since: null,
    });
  }

  const lastFinished = new Map(input.syncStates.map((s) => [s.connectionId, s.lastFinished]));
  const alertDays = input.credentialAlertDays ?? DEFAULT_CREDENTIAL_ALERT_DAYS;
  /** The state of one connection itself: the same rules for Azure and for Microsoft Graph. */
  const connectionItems = (
    c: Connection | GraphConnection,
    staleReads: readonly CapabilityFreshness<SourceCapability>[],
  ) => {
    if (staleReads.length) {
      const oldest = staleReads[0]!;
      const stale = staleReads.map((f) => f.capability);
      const becameStale = new Date(
        Date.parse(oldest.lastCompleteAt!) + input.staleAfterHours * 3_600_000,
      ).toISOString();
      items.push({
        id: `freshness:${c.id}`,
        kind: "connection",
        severity: null,
        title: `Data from ${connectionLabel(c)} is stale`,
        why: `${
          stale.length <= 4
            ? `The last complete ${listCapabilities(stale)} data is older`
            : `${stale.length} data sources (${listCapabilitiesShort(stale)}) were last read completely longer ago`
        } than the ${input.staleAfterHours}-hour threshold (oldest: ${formatAge(oldest.ageHours!)}). Stored data is still shown as of its last complete read.`,
        ...NO_STATE,
        detail: staleReads
          .map(
            (f) =>
              `${CAPABILITY_SHORT[f.capability]}: last complete read ${formatDate(f.lastCompleteAt, { time: true })} UTC`,
          )
          .join("\n"),
        clientId: c.clientId,
        resourceId: null,
        href: `/connections?connection=${c.id}`,
        detectedAt: becameStale,
        since: becameStale,
      });
    }
    const job = lastFinished.get(c.id);
    if (job && (job.status === "failed" || job.status === "partial")) {
      items.push({
        id: `sync:${job.id}`,
        kind: "sync",
        severity: null,
        title: `${job.status === "failed" ? "Synchronization failed" : "Partial synchronization"} for ${connectionLabel(c)}`,
        why:
          (job.errorSummary && readableSummary(job.errorSummary)) ??
          "One or more capabilities could not be synchronized; their data is shown as of the last complete read.",
        ...NO_STATE,
        detail: job.errorSummary ?? null,
        clientId: c.clientId,
        resourceId: null,
        href: `/connections?connection=${c.id}`,
        detectedAt: job.finishedAt,
        since: job.finishedAt,
      });
    }
    // One secret of one application, stored for both services: one item, at the Azure connection.
    const all = [...input.connections, ...(input.graphConnections ?? [])];
    const partner = applicationPartner(c, all);
    const shared = sameStoredSecret(c, partner);
    if (c.credentialExpiresAt && !(shared && isGraph(c))) {
      const names = [c, ...(shared ? [partner!] : [])].map(connectionLabel).join(" and ");
      const days = (new Date(c.credentialExpiresAt).getTime() - now) / 86_400_000;
      if (days < alertDays) {
        items.push({
          id: `credential:${c.id}`,
          kind: "credential",
          severity: null,
          title:
            days < 0
              ? `Credentials for ${names} have expired`
              : `Credentials for ${names} expire in ${Math.ceil(days)} days`,
          why: `When the client secret expires, synchronization stops and data becomes stale.${
            shared ? " Azure and Microsoft Graph use the same application." : ""
          }`,
          ...NO_STATE,
          clientId: c.clientId,
          resourceId: null,
          href: `/connections?connection=${c.id}`,
          detectedAt: input.now.toISOString(),
          since: null,
        });
      }
    }
  };
  for (const c of input.connections) {
    // C1-13: stale data, from each capability's last complete result and the current time,
    // whether or not any synchronization runs. A disabled connection is the user's choice.
    const fresh =
      c.status === "disabled" ? null : connectionFreshness(c, input.now, input.staleAfterHours);
    connectionItems(c, fresh?.state === "stale" ? fresh.stale : []);
  }
  for (const c of input.graphConnections ?? [])
    if (c.status !== "disabled")
      connectionItems(c, staleDirectoryLists(c, input.now, input.staleAfterHours));

  // Application credentials (GR-06): one item per application, by Microsoft's end date only. The
  // item ends when a complete read no longer returns the credential; a list that is old, refused
  // or of a disconnected connection keeps it and says so.
  const graph = new Map((input.graphConnections ?? []).map((c) => [c.id, c]));
  /** Named only where the client has more than one directory to look for the application in. */
  const directoryName = (c: GraphConnection) =>
    [...graph.values()].filter((g) => g.clientId === c.clientId).length > 1
      ? ` Directory: ${directoryTitle(c, [...graph.values()])}.`
      : "";
  /** Why dates may no longer hold: a disconnected directory, or lists without a current read. */
  const datesNote = (
    c: GraphConnection,
    reads: readonly DirectoryRead[],
    credentials: CredentialAlert["credentials"],
  ): string | null => {
    const notCurrent = reads.filter((r) => r.state !== "complete");
    return (
      disconnectedText(c) ??
      ([
        ...notCurrent.map(
          (r) =>
            `${r.reason ? `${r.reason} ` : ""}The ${reads.length > 1 ? `dates from ${DIRECTORY_SHORT[r.type]} are` : "date is"} from the last complete read, ${formatDate(r.lastCompleteAt, { time: true })} UTC; whether ${reads.length > 1 ? "they still apply" : "it still applies"} is not known.`,
        ),
        unconfirmedText({
          credentials: credentials.filter((k) => !notCurrent.some((r) => r.type === k.type)),
        }),
      ]
        .filter(Boolean)
        .join(" ") ||
        null)
    );
  };
  const credentialLine = (k: CredentialAlert["credentials"][number]) =>
    `${k.kind === "certificate" ? "Certificate" : "Client secret"} ${k.displayName ?? k.keyId ?? "without a name"} (${HOLDER[k.type]}): ${formatDate(k.endAt, { time: true })} UTC`;
  // The same directory read through a newer connection is not listed a second time.
  const graphConnections = input.graphConnections ?? [];
  for (const a of withoutReplaced(input.credentialAlerts ?? [], graphConnections)) {
    const c = graph.get(a.connectionId);
    if (!c) continue;
    const days = daysUntil(a.firstEndAt, input.now);
    const expired = Date.parse(a.firstEndAt) <= now;
    const first = a.credentials[0];
    const kind = first?.kind === "certificate" ? "certificate" : "client secret";
    // One application can have credentials from two lists; each is judged by its own list.
    const reads = [...new Set(a.credentials.map((k) => k.type))].map((t) =>
      directoryRead(c, t, input.now, input.staleAfterHours),
    );
    const old = datesNote(c, reads, a.credentials);
    // CloudLedger's own application (F-03): which of its secrets is stored is not known, so only the
    // end of the last one is certain.
    const own = connectionsWith(
      { clientId: a.clientId, tenantId: c.externalTenantId, applicationId: a.appId },
      [...input.connections, ...graphConnections],
    );
    const lastEnd = own.length
      ? ownSecretsEnd(own[0]!, graphConnections, [a], now + alertDays * 86_400_000)
      : null;
    const ownText = own.length
      ? ` CloudLedger signs in with this application for ${joinNames(own.map((x) => x.displayName))}.${
          lastEnd
            ? Date.parse(lastEnd) <= now
              ? " Every client secret it has there has expired."
              : ` Every client secret it has there ends by ${formatDate(lastEnd)}; store a new one in Connections before that.`
            : ""
        }`
      : "";
    items.push({
      id: `app-credential:${a.connectionId}:${a.appKey}`,
      kind: "credential",
      severity: null,
      title: `${a.displayName ?? a.appKey}: ${kind} ${
        expired
          ? days < 0
            ? `expired ${-days} day${days === -1 ? "" : "s"} ago`
            : "expired today"
          : days === 0
            ? "expires in less than a day"
            : `expires in ${days} day${days === 1 ? "" : "s"}`
      }`,
      why: `Microsoft returned ${formatDate(a.firstEndAt)} as the end date, for the ${HOLDER[first?.type ?? a.type]}${
        a.credentials.length > 1
          ? `; ${a.credentials.length} credentials of this application are in this period`
          : ""
      }.${expired ? ` ${EXPIRED_IS_NOT_AN_OUTAGE}` : ""}${ownText}${directoryName(c)}${old ? ` ${old}` : ""}`,
      microsoft: {
        state: old ? "not_reported" : "active",
        label: old ? "Not confirmed by a current read" : "Returned by Microsoft Entra ID",
        readAt: a.lastSeenAt,
      },
      team: null,
      detail: a.credentials.map(credentialLine).join("\n"),
      clientId: a.clientId,
      resourceId: null,
      resourceName: null,
      href: objectHref(a),
      detectedAt: new Date(
        Math.min(now, Date.parse(a.firstEndAt) - alertDays * 86_400_000),
      ).toISOString(),
      // The title says when it ends; the day it came into the period is CloudLedger's own rule.
      since: null,
    });
  }

  // Credentials that ended before that period are still unresolved. They are one item per list,
  // so that a directory with many old applications does not hide everything else, and the item
  // stays until a complete read no longer returns any of them.
  const replaced = replacedLists(graphConnections);
  for (const list of input.expiredApplications ?? []) {
    const c = graph.get(list.connectionId);
    if (!c || !list.objects || replaced.has(`${list.connectionId}|${list.type}`)) continue;
    const apps = earlierExpired(list.objects, input.now, alertDays);
    if (!apps.length) continue;
    const credentials = apps.flatMap((a) => a.credentials);
    const latest = credentials
      .map((k) => k.endAt)
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0]!;
    const read = directoryRead(c, list.type, input.now, input.staleAfterHours);
    const old = datesNote(c, [read], credentials);
    const name = (a: (typeof apps)[number]) => a.displayName ?? a.appKey;
    const only = apps.length === 1 ? apps[0]! : null;
    items.push({
      id: `app-credential-earlier:${c.id}:${list.type}`,
      kind: "credential",
      severity: null,
      title: only
        ? `${name(only)}: ${
            only.credentials.length > 1
              ? `${only.credentials.length} credentials`
              : only.credentials[0]!.kind === "certificate"
                ? "certificate"
                : "client secret"
          } expired more than ${alertDays} days ago`
        : `${pluralize(apps.length, HOLDER[list.type])} with credentials that expired more than ${alertDays} days ago`,
      why: `Microsoft still returned ${credentials.length > 1 ? "them" : "it"} in the last complete read.${
        only
          ? ""
          : ` ${joinNames([
              ...apps.slice(0, NAMED_APPLICATIONS).map(name),
              ...(apps.length > NAMED_APPLICATIONS
                ? [`${apps.length - NAMED_APPLICATIONS} more`]
                : []),
            ])}.`
      } ${only ? EXPIRED_IS_NOT_AN_OUTAGE : EXPIRED_IS_NOT_AN_OUTAGE_MANY}${directoryName(c)}${old ? ` ${old}` : ""}`,
      microsoft: {
        state: old ? "not_reported" : "active",
        label: old ? "Not confirmed by a current read" : "Returned by Microsoft Entra ID",
        readAt: read.lastCompleteAt,
      },
      team: null,
      detail: [
        ...apps
          .slice(0, DETAILED_APPLICATIONS)
          .flatMap((a) => a.credentials.map((k) => `${name(a)}. ${credentialLine(k)}`)),
        ...(apps.length > DETAILED_APPLICATIONS
          ? [`${apps.length - DETAILED_APPLICATIONS} more applications in Identity`]
          : []),
      ].join("\n"),
      clientId: c.clientId,
      resourceId: null,
      resourceName: null,
      href: `/identity?tab=applications${list.type === "service_principal" ? "&view=enterprise" : ""}&connection=${c.id}&filter=expired`,
      detectedAt: latest,
      since: null,
    });
  }

  // One line per directory for app registrations nobody owns, and one for permissions that were
  // newly granted: the applications are listed once, in Security and in Changes.
  for (const c of graphConnections) {
    if (c.status === "disabled") continue;
    const n = input.directoryChecks?.get(c.id);
    const owners = n && checkResult("no_owner", c, n);
    if (owners?.count && !replaced.has(`${c.id}|application`)) {
      const readAt = c.capabilities.directory_application_owners?.lastCompleteAt ?? null;
      const old = checkAge("no_owner", c, input.now, input.staleAfterHours);
      items.push({
        id: `app-owner:${c.id}`,
        kind: "identity",
        severity: null,
        title: `${pluralize(owners.count, "app registration")} without an owner in ${connectionLabel(c)}`,
        why: `Microsoft returned an empty list of owners${owners.count > 1 ? " for each" : ""}.${[owners.text, old].flatMap((t) => (t ? [` ${t}`] : [])).join("")}`,
        microsoft: {
          state: old ? "not_reported" : "active",
          label: old ? "Not confirmed by a current read" : "Returned by Microsoft Entra ID",
          readAt,
        },
        team: null,
        detail: null,
        clientId: c.clientId,
        resourceId: null,
        resourceName: null,
        href: checkHref("no_owner", c.id),
        // A standing state without a date of its own: after everything that happened on a day.
        detectedAt: new Date(0).toISOString(),
        since: null,
      });
    }
    const grants = (input.newGrants ?? []).filter((g) => g.connectionId === c.id);
    if (grants.length) {
      const newest = grants
        .map((g) => g.detectedAt)
        .sort()
        .at(-1)!;
      const apps = [...new Set(grants.map((g) => g.objectName ?? "Name not returned"))];
      items.push({
        id: `app-grant:${c.id}`,
        kind: "identity",
        severity: null,
        title: `${pluralize(grants.length, "high-impact permission")} newly granted in ${connectionLabel(c)}`,
        why: `To ${joinNames([
          ...apps.slice(0, NAMED_APPLICATIONS),
          ...(apps.length > NAMED_APPLICATIONS ? [`${apps.length - NAMED_APPLICATIONS} more`] : []),
        ])}, in the last ${NEW_GRANT_DAYS} days. Who granted ${grants.length > 1 ? "them" : "it"} is not read.`,
        ...NO_STATE,
        detail: grants
          .slice(0, DETAILED_APPLICATIONS)
          .map(
            (g) =>
              `${g.objectName ?? "Name not returned"}: ${g.details.permission ?? g.details.permissionId ?? "permission"}, seen ${formatDate(g.detectedAt, { time: true })} UTC`,
          )
          .join("\n"),
        clientId: c.clientId,
        resourceId: null,
        href: `/changes?tab=identity&connection=${c.id}&area=high_impact&action=added`,
        detectedAt: newest,
        since: newest,
      });
    }
  }

  for (const h of input.healthEvents) {
    if (h.resolvedAt || h.healthState === "available") continue;
    items.push({
      id: `health:${h.id}`,
      kind: "health",
      severity: null,
      title: h.title,
      why: h.summary ?? "Azure reports a health issue affecting this scope.",
      ...NO_STATE,
      clientId: h.clientId,
      resourceId: h.resourceId,
      resourceName: resName(h.resourceId),
      href: h.resourceId ? `/inventory/${h.resourceId}?tab=monitoring` : "/monitoring",
      detectedAt: h.startedAt,
      since: h.startedAt,
    });
  }

  return items.sort((a, b) => b.detectedAt.localeCompare(a.detectedAt) || a.id.localeCompare(b.id));
}
