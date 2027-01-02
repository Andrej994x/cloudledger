import {
  CAPABILITY_OF_RELATION,
  CAPABILITY_OF_TYPE,
  type DirectoryObjectType,
  type DirectoryRelation,
} from "./directory";
import type { ReadableConnection } from "./directory-read";
import { readWithLimits } from "./directory-relations";
import { formatDate, formatNumber, pluralize } from "./format";
import type { ImpactReason } from "./high-impact-permissions";
import { connectionRead } from "./read-coverage";

/**
 * What stands out in a directory by its own facts: an end date, an owner list Microsoft returned
 * empty, a granted permission. Each is a documented fact with a date, labelled as a check of
 * CloudLedger; there is no score, severity or verdict (docs/PRODUCT_CONTRACT.md PC-16).
 */
export const DIRECTORY_CHECKS = ["expired", "expiring", "no_owner", "high_impact"] as const;
export type DirectoryCheck = (typeof DIRECTORY_CHECKS)[number];

/** Numbers per connection, counted from complete answers only. */
export interface DirectoryChecks {
  applications: number;
  /** App registrations whose owners were read completely. */
  ownersRead: number;
  noOwner: number;
  oneOwner: number;
  federatedRead: number;
  federated: number;
  servicePrincipals: number;
  originTenant: number;
  originMicrosoft: number;
  originExternal: number;
  originUnknown: number;
  managedIdentities: number;
  /**
   * Enterprise applications whose permissions are checked: all except those registered in a
   * directory of Microsoft. One that is Microsoft's by its published ID only is checked as well,
   * because what it was granted here was the customer's decision.
   */
  grantsOf: number;
  /** Those of them whose granted permissions were read. */
  grantsRead: number;
  highImpact: number;
  highImpactMicrosoft: number;
  expired: number;
  expiring: number;
  groups: number;
  membersRead: number;
  membersPartial: number;
}

export interface DirectoryFinding {
  id: string;
  check: DirectoryCheck;
  clientId: string;
  connectionId: string;
  type: "application" | "service_principal";
  objectId: string;
  appId: string | null;
  displayName: string | null;
  /** End date of the first credential, the newest grant, or the read that returned no owner. */
  at: string | null;
  /** The read that shows it. */
  observedAt: string | null;
  credentials: {
    kind: "secret" | "certificate";
    keyId: string | null;
    displayName: string | null;
    endAt: string;
  }[];
  permissions: { permission: string; reason: ImpactReason; grantedAt: string | null }[];
  /** When a comparison of two reads showed that the last owner was gone; null when not known. */
  lastOwnerRemovedAt: string | null;
}

export interface CheckText {
  label: string;
  /** For a control beside other checks. */
  short: string;
  /** "3 applications with an expired credential" */
  count: (n: number) => string;
  /** The fact, and what it does not say. */
  about: string;
  /** What the customer can do about it, in Microsoft Entra. */
  advice: string;
  /** Microsoft's own guidance. */
  docs: string;
}

export const CHECK_TEXT: Record<DirectoryCheck, CheckText> = {
  expired: {
    label: "Expired application credentials",
    short: "Expired credentials",
    count: (n) => `${pluralize(n, "application")} with an expired credential`,
    about:
      "A client secret or certificate of the app registration or the enterprise application has passed its end date. Whether the application uses it is not known.",
    advice:
      "Check whether the application still uses the credential. Remove it, or add a new one before you do.",
    docs: "https://learn.microsoft.com/entra/identity-platform/how-to-add-credentials",
  },
  expiring: {
    label: "Application credentials that end soon",
    short: "Ending soon",
    count: (n) => `${pluralize(n, "application")} with a credential that ends soon`,
    about:
      "A client secret or certificate of the app registration or the enterprise application ends within the alert period of the organization.",
    advice:
      "Add a new credential, move the application to it, and remove the old one afterwards. A federated credential or a managed identity needs no secret.",
    docs: "https://learn.microsoft.com/entra/identity-platform/how-to-add-credentials",
  },
  no_owner: {
    label: "App registrations without an owner",
    short: "No owner",
    count: (n) => `${pluralize(n, "app registration")} without an owner`,
    about:
      "Microsoft returned an empty list of owners for the app registration. Owners of its enterprise application are separate and not counted here. Registrations that Microsoft creates itself, such as b2c-extensions-app, are listed as well.",
    advice:
      "Name at least two people as owners of the app registration, or remove it when nobody needs it. Leave one that Microsoft created, such as b2c-extensions-app, as it is.",
    docs: "https://learn.microsoft.com/entra/identity/enterprise-apps/assign-app-owners",
  },
  high_impact: {
    label: "Applications with high-impact permissions",
    short: "High-impact permissions",
    count: (n) => `${pluralize(n, "application")} with high-impact permissions`,
    about:
      "The enterprise application was granted a Microsoft Graph application permission that, by Microsoft's description, reaches the whole organization. What each one allows stands beside it, after Microsoft's documentation. Limits set elsewhere, such as in Exchange Online, are not read. Applications registered in Microsoft's own directories are not counted.",
    advice:
      "Check whether the application needs the permission. Where Microsoft offers a narrower one, grant that and remove the wide one.",
    docs: "https://learn.microsoft.com/entra/identity-platform/secure-least-privileged-access",
  },
};

/** One check of one directory: a number, or why there is none. */
export interface CheckResult {
  check: DirectoryCheck;
  /** Null: not known. A number from an incomplete read is a minimum. */
  count: number | null;
  /** Objects that could be looked at, and all of them. */
  read: number;
  of: number;
  /** Every object was looked at. */
  complete: boolean;
  /** What is missing; null when nothing is. */
  text: string | null;
}

const RELATION_OF_CHECK = {
  no_owner: "application_owner",
  high_impact: "granted_permission",
} as const;

/**
 * A check's result with what it covers. "0" stands only for a list that was read completely, and
 * for every object in it.
 */
export function checkResult(
  check: DirectoryCheck,
  c: ReadableConnection,
  n: DirectoryChecks,
): CheckResult {
  if (check === "expired" || check === "expiring") {
    const lists = (["application", "service_principal"] as const).filter(
      (t) => !c.capabilities[CAPABILITY_OF_TYPE[t]]?.lastCompleteAt,
    );
    const known = lists.length < 2;
    return {
      check,
      count: known ? n[check] : null,
      read: known ? n.applications + n.servicePrincipals : 0,
      of: n.applications + n.servicePrincipals,
      complete: !lists.length,
      text: !known
        ? "Applications have not been read completely yet."
        : lists.length
          ? `Without ${lists[0] === "application" ? "app registrations" : "enterprise applications"}: that list has no complete read.`
          : null,
    };
  }
  const list = check === "no_owner" ? "application" : "service_principal";
  const status = c.capabilities[CAPABILITY_OF_RELATION[RELATION_OF_CHECK[check]]];
  const read = check === "no_owner" ? n.ownersRead : n.grantsRead;
  const of = check === "no_owner" ? n.applications : n.grantsOf;
  const count = check === "no_owner" ? n.noOwner : n.highImpact;
  const what = check === "no_owner" ? "owners" : "granted permissions";
  if (!c.capabilities[CAPABILITY_OF_TYPE[list]]?.lastCompleteAt || (!read && of > 0))
    return {
      check,
      count: null,
      read: 0,
      of,
      complete: false,
      text: status?.message
        ? `The ${what} have not been read yet. ${status.message}.`
        : `The ${what} have not been read yet. The next synchronization reads them.`,
    };
  return {
    check,
    count,
    read,
    of,
    complete: read >= of,
    text:
      read >= of
        ? null
        : `Known for ${formatNumber(read)} of ${formatNumber(of)} ${check === "no_owner" ? "app registrations" : "enterprise applications"}.`,
  };
}

/** That a check rests on an older read, with its date; null when everything it uses is current. */
export const checkAge = (
  check: DirectoryCheck,
  c: ReadableConnection,
  now: Date,
  staleAfterHours: number,
): string | null =>
  factsAge(
    check === "no_owner"
      ? ["application"]
      : check === "high_impact"
        ? ["service_principal"]
        : ["application", "service_principal"],
    check === "no_owner" || check === "high_impact" ? RELATION_OF_CHECK[check] : null,
    c,
    now,
    staleAfterHours,
  );

/**
 * The same for any number made of these lists and this relation. A relation that was read in part
 * is not old: what it lacks is said by its coverage.
 */
export function factsAge(
  lists: readonly DirectoryObjectType[],
  relation: DirectoryRelation | null,
  c: ReadableConnection,
  now: Date,
  staleAfterHours: number,
): string | null {
  const related = relation
    ? readWithLimits(c.capabilities[CAPABILITY_OF_RELATION[relation]])
    : undefined;
  const used = [
    ...lists.map((t) => c.capabilities[CAPABILITY_OF_TYPE[t]]),
    ...(related?.status === "partial" ? [] : [related]),
  ].map((status) => connectionRead(status, now, staleAfterHours));
  // A synchronization that stopped before it read anything is recorded on the connection.
  const missed = c.status === "error" || used.some((r) => r.latestIncomplete);
  const old = used.filter((r) => r.completeAt && (r.stale || r.latestIncomplete || missed));
  if (!old.length) return null;
  const from = old.map((r) => r.completeAt!).sort()[0]!;
  const date = `${formatDate(from, { time: true })} UTC`;
  return missed
    ? `Data of ${date}: the latest synchronization did not read it again.`
    : `Data of ${date}: no newer read.`;
}

/** "3", "At least 3" or "Unknown". */
export function checkCountText(r: CheckResult): string {
  if (r.count === null) return "Unknown";
  if (r.complete) return formatNumber(r.count);
  return r.count ? `At least ${formatNumber(r.count)}` : "None found so far";
}

/** One number for several directories: "3", "3+" when some were not read, "?" when none was. */
export function checkTotal(results: readonly CheckResult[]): string {
  const known = results.filter((r) => r.count !== null);
  if (!known.length) return "?";
  const sum = known.reduce((n, r) => n + r.count!, 0);
  return `${formatNumber(sum)}${results.every((r) => r.complete) ? "" : "+"}`;
}

/** Where the applications behind a check are listed, by the same rule as its number. */
export const checkHref = (check: DirectoryCheck, connectionId?: string | null): string =>
  `/security?tab=identity&check=${check}${connectionId ? `&connection=${connectionId}` : ""}`;

/** Where one object is opened. */
export function objectHref(o: {
  type: "user" | "group" | "application" | "service_principal";
  connectionId: string;
  objectId: string;
}): string {
  const tab = o.type === "user" ? "users" : o.type === "group" ? "groups" : "applications";
  const view = o.type === "service_principal" ? "&view=enterprise" : "";
  return `/identity?tab=${tab}${view}&connection=${o.connectionId}&object=${o.objectId}`;
}
