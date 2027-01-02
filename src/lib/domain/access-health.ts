import {
  CONSENT_ROLES,
  DIRECTORY_CAPABILITIES,
  DIRECTORY_PERMISSION,
  joinNames,
  TYPE_OF_CAPABILITY,
  writeUncertain,
  type DirectoryCapabilities,
  type PermissionCheck,
} from "./directory";
import { CAPABILITY_SHORT, listCapabilitiesShort } from "./freshness";
import { signInReason, type SignInReason } from "./sign-in";
import { awaitsChoice, subscriptionsText, type SubscriptionCounts } from "./subscription-choice";
import {
  CAPABILITIES,
  type Capability,
  type CapabilityStatus,
  type Connection,
  type GraphConnection,
  type SourceCapability,
} from "./types";

/**
 * How one Microsoft service of one connection is doing, for Azure and for Microsoft Graph
 * separately: from a check, or from what the synchronizations stored. It restates what Microsoft
 * answered. Where Microsoft does not name the cause (a refused list, a sign-in without a known
 * code), `causes` lists possible ones and says nothing about which of them applies.
 */
export type AccessState =
  /** Everything asked for was read completely. */
  | "ok"
  | "missing_access"
  | "sign_in_failed"
  /** Expected to pass without a change: limits, timeouts, service problems. */
  | "temporary"
  /** Some of it was read, and nothing was refused. */
  | "partial"
  | "not_checked"
  /** Nothing was read, and the answer fits none of the others. */
  | "failed"
  /** Microsoft Graph: a permission that allows changes (GR-10). */
  | "refused"
  | "disconnected";

export interface AccessHealth {
  state: AccessState;
  title: string;
  summary: string;
  /** Possible causes; empty when Microsoft named it or there is nothing to explain. */
  causes: string[];
  /** What the person can look at or do. */
  checks: string[];
  /** The stored technical text, unchanged; it never holds a token or a secret. */
  detail: string | null;
  /** Every source answered the access check; no data was read yet. */
  confirmed?: true;
}

export const ACCESS_STATE_LABEL: Record<AccessState, string> = {
  ok: "Read completely",
  missing_access: "Missing permission or consent",
  sign_in_failed: "Sign-in failed",
  temporary: "Temporary problem",
  partial: "Partly read",
  not_checked: "Not checked yet",
  failed: "Could not be read",
  refused: "Refused: allows changes",
  disconnected: "Disconnected",
};

type Service = "azure" | "graph";
const NAME: Record<Service, string> = { azure: "Azure", graph: "Microsoft Graph" };

const health = (
  state: AccessState,
  summary: string,
  more: Partial<Omit<AccessHealth, "state" | "summary">> = {},
): AccessHealth => ({
  state,
  title: ACCESS_STATE_LABEL[state],
  summary,
  causes: [],
  checks: [],
  detail: null,
  ...more,
});

const REPLACE_SECRET =
  "Create a new client secret under Certificates & secrets and enter its value in CloudLedger.";
const SIGN_IN: Record<SignInReason, Partial<AccessHealth> & { summary: string }> = {
  secret_expired: {
    summary: "Microsoft Entra ID reports that the client secret has expired.",
    checks: [REPLACE_SECRET],
  },
  secret_rejected: {
    summary: "Microsoft Entra ID rejected the client secret.",
    causes: [
      "The Secret ID was entered instead of the secret's value",
      "The secret was deleted, or belongs to another application",
    ],
    checks: [REPLACE_SECRET],
  },
  application_not_found: {
    summary: "Microsoft Entra ID did not find this application in this tenant.",
    causes: [
      "The client ID and the tenant ID do not belong together, or one has a typo",
      "The application was deleted",
    ],
    checks: ["Compare both IDs with the Overview of the App Registration."],
  },
  application_disabled: {
    summary: "Microsoft Entra ID reports that the application is disabled in this tenant.",
    checks: ["Ask an administrator of the tenant whether it may be enabled again."],
  },
  tenant_not_found: {
    summary: "Microsoft Entra ID does not know this tenant ID.",
    checks: ["Compare the tenant ID with the Overview of the App Registration."],
  },
  credential_rejected: {
    summary: "Microsoft Entra ID rejected the client ID or the client secret, not saying which.",
    causes: [
      "The secret has expired, was deleted, or its ID was entered instead of its value",
      "The client ID belongs to another tenant",
    ],
    checks: ["Compare the IDs with the Overview of the App Registration.", REPLACE_SECRET],
  },
  unreachable: {
    state: "temporary",
    summary: "Microsoft Entra ID could not be reached. Nothing was refused.",
    checks: ["Wait for the next attempt, or select Sync now in a few minutes."],
  },
  unknown: {
    summary: "The sign-in failed, and the answer names no reason that CloudLedger recognizes.",
    causes: [
      "A policy of the tenant blocks sign-ins of applications",
      "A temporary problem at Microsoft",
    ],
    checks: [
      "The service principal sign-in logs in Microsoft Entra show Microsoft's own reason.",
      "Try again in a few minutes.",
    ],
  },
};

function signInHealth(reason: SignInReason, detail: string | null): AccessHealth {
  const { state = "sign_in_failed", summary, ...more } = SIGN_IN[reason];
  return health(state, summary, { ...more, title: ACCESS_STATE_LABEL[state], detail });
}

/** CloudLedger's own wording for limits, timeouts and service problems of both transports. */
const TEMPORARY =
  /limiting requests|did not respond in time|could not be reached|temporary service problem|\bHTTP (?:429|5\d\d)\b|asked CloudLedger to wait/;
const isTemporary = (s: CapabilityStatus) =>
  s.status === "error" && (!!s.waitUntil || !!s.throttled || TEMPORARY.test(s.message ?? ""));

const MISSING = {
  azure: {
    causes: [
      "The role is not assigned on the subscription, or it was assigned to another application",
      "The role was assigned a short time ago and does not apply yet",
    ],
    checks: [
      "In the Azure portal, open the subscription → Access control (IAM) → Role assignments and look for Reader and this application.",
    ],
  },
  graph: {
    causes: [
      "The permission was not added as an Application permission; a Delegated one does not count",
      "Admin consent was not granted, or not granted again after a permission was added",
      "The consent was granted a short time ago and does not apply yet",
    ],
    checks: [
      `In Microsoft Entra, open App registrations → the application → API permissions. Each permission must have the type Application and show that consent was granted by a ${CONSENT_ROLES}.`,
    ],
  },
} as const;

interface Source {
  cap: SourceCapability;
  status: CapabilityStatus;
}
const isSynced = (s: CapabilityStatus) => s.source !== "connection_check" && s.status !== "unknown";
const names = (list: readonly Source[]) => listCapabilitiesShort(list.map((s) => s.cap));
const details = (list: readonly Source[]) =>
  list
    .filter((s) => s.status.message)
    .map((s) => `${CAPABILITY_SHORT[s.cap]}: ${s.status.message}`)
    .join("\n") || null;
const sourcesOf = <K extends SourceCapability>(
  keys: readonly K[],
  capabilities: Partial<Record<K, CapabilityStatus>> | undefined,
): Source[] =>
  keys.flatMap((cap) => {
    const status = capabilities?.[cap];
    return status ? [{ cap, status }] : [];
  });

/** Names of a few sources; more than that are counted, and the page lists each of them. */
const namesOrCount = (caps: readonly SourceCapability[]) =>
  caps.length > 4 ? `${caps.length} sources` : listCapabilitiesShort([...caps]);

/** The state of a service from its sources; `needed` names what a refused source needs. */
function sourcesHealth<K extends SourceCapability>(
  service: Service,
  expected: readonly K[],
  capabilities: Partial<Record<K, CapabilityStatus>> | undefined,
  needed: (refused: readonly Source[]) => string,
): AccessHealth {
  const all = sourcesOf(expected, capabilities);
  const synced = all.filter((s) => isSynced(s.status));
  const checkedOnly = synced.length === 0;
  const sources = checkedOnly
    ? all.filter((s) => s.status.source === "connection_check" && s.status.status !== "unknown")
    : // What Microsoft does not offer for this scope is not a problem of the access.
      synced.filter((s) => s.status.status !== "unsupported");
  if (sources.length === 0)
    return health(
      "not_checked",
      synced.length > 0
        ? "Microsoft reports that none of the sources is available for this scope."
        : "Nothing is known yet: no source was confirmed and no synchronization has finished.",
      { detail: details(synced) },
    );
  // After a synchronization, a source with only a check, or with nothing, was not read (CX-Z-02).
  const unread = checkedOnly ? [] : expected.filter((cap) => !synced.some((s) => s.cap === cap));
  const notYet = unread.length > 0 ? ` Not read yet: ${namesOrCount(unread)}.` : "";
  const is = (state: CapabilityStatus["status"]) =>
    sources.filter((s) => s.status.status === state);
  const ok = is("available");
  const refused = is("missing_permission");
  const open = sources.filter((s) => s.status.status !== "available");
  const read = checkedOnly ? "answered the check" : "were read";
  if (refused.length > 0) {
    const others = sources.length - refused.length;
    return health(
      "missing_access",
      `Microsoft refused access to ${names(refused)}. ${needed(refused)}${
        others > 0 ? ` ${ok.length} of the ${others} other sources ${read}.` : ""
      }${notYet}`,
      {
        causes: [...MISSING[service].causes],
        checks: [...MISSING[service].checks],
        detail: details(open),
      },
    );
  }
  // One failed sign-in stops every source, so it is the reason of the whole service.
  const signIn = signInReason(open.find((s) => signInReason(s.status.message))?.status.message);
  if (signIn && ok.length === 0) return signInHealth(signIn, details(open));
  if (open.length === 0)
    return checkedOnly
      ? health(
          "not_checked",
          "Access was confirmed with small test requests. The first synchronization has not finished, so nothing is known about the data.",
          { title: "Access confirmed, not read yet", confirmed: true },
        )
      : unread.length > 0
        ? health(
            "partial",
            `${ok.length} of ${ok.length + unread.length} sources were read completely.${notYet}`,
            { checks: ["Select Sync now, or wait for the next full synchronization."] },
          )
        : health("ok", `${NAME[service]} answered for every source in the last synchronization.`);
  const temporary = open.filter((s) => isTemporary(s.status));
  if (temporary.length === open.length && ok.length === 0)
    return health(
      "temporary",
      `${NAME[service]} limited the requests or did not answer. Nothing was refused.`,
      {
        checks: ["Wait for the next synchronization. Earlier data stays."],
        detail: details(open),
      },
    );
  if (ok.length > 0 || is("partial").length > 0)
    return health(
      "partial",
      `${ok.length} of ${sources.length} sources ${checkedOnly ? "answered the check" : "were read completely"}. Not complete: ${names(open)}.${
        temporary.length === open.length ? " The reason is temporary." : ""
      }${notYet}`,
      {
        // The check reads no data, so nothing may be called read after it.
        ...(checkedOnly ? { title: "Access confirmed in part" } : {}),
        checks: ["The details name the answer for each source. Earlier data stays."],
        detail: details(open),
      },
    );
  return health("failed", "No source could be read, and the answers do not name one reason.", {
    causes: ["A temporary problem at Microsoft", "A setting or policy of the tenant"],
    checks: ["Look at the details, and select Sync now in a few minutes."],
    detail: details(open),
  });
}

const azureNeeds = (refused: readonly Source[]) =>
  refused.every((s) => s.cap === "costs" || s.cap === "cost_forecast")
    ? "Needed: Reader, or Cost Management Reader if costs stay unavailable, on each subscription."
    : "Needed: the Reader role on each subscription.";
const graphNeeds = (refused: readonly Source[]) => {
  const needed = DIRECTORY_CAPABILITIES.filter((k) => refused.some((s) => s.cap === k)).map(
    (k) => DIRECTORY_PERMISSION[TYPE_OF_CAPABILITY[k]],
  );
  return `Needed: ${joinNames([...new Set(needed)])}, as Application permissions with admin consent.`;
};

function noSubscription(): AccessHealth {
  return health(
    "missing_access",
    "The sign-in works, but Azure returned no subscription for this application.",
    {
      causes: [
        "The Reader role is not assigned yet, or on a subscription of another tenant",
        "The role was assigned to another application, or a short time ago",
      ],
      checks: [...MISSING.azure.checks],
    },
  );
}

/** Azure's sources. `subscriptions` is the number visible to the application, null if unknown. */
export function azureSourcesHealth(
  capabilities: Partial<Record<Capability, CapabilityStatus>> | undefined,
  subscriptions: number | null,
): AccessHealth {
  // A failed read of the list is not an empty list.
  const failed = Object.values(capabilities ?? {}).some(
    (s) => s?.status === "error" || s?.status === "missing_permission",
  );
  if (subscriptions === 0 && !failed) return noSubscription();
  return sourcesHealth("azure", CAPABILITIES, capabilities, azureNeeds);
}

/** Microsoft Graph's lists, together with the check of the application's own permissions. */
export function graphSourcesHealth(
  capabilities: DirectoryCapabilities | undefined,
  permissions: PermissionCheck | null,
): AccessHealth {
  if (permissions?.result === "write") return refusedHealth(permissions);
  return sourcesHealth("graph", DIRECTORY_CAPABILITIES, capabilities, graphNeeds);
}

function refusedHealth(check: PermissionCheck): AccessHealth {
  const holds = writeUncertain(check.write) ? "may hold" : "holds";
  const summary = `The application ${holds} a permission that allows changes or actions: ${joinNames(check.write)}. CloudLedger does not read with it.`;
  return health("refused", summary, {
    checks: [
      "In Microsoft Entra, open Enterprise apps → the application → Permissions, revoke the permission, and remove it under App registrations → API permissions.",
    ],
  });
}

type Stored = Pick<Connection, "status" | "statusMessage">;

/** States that hold for the connection as a whole, before its sources are looked at. */
function connectionHealth(c: Stored): AccessHealth | null {
  if (c.status === "disabled")
    return health("disconnected", "CloudLedger holds no secret for it and reads nothing.");
  const reason =
    c.status === "error" || c.status === "degraded" ? signInReason(c.statusMessage) : null;
  return reason && signInHealth(reason, c.statusMessage);
}

/** What the connection's own status adds to the state of its sources. */
function storedHealth(
  c: Stored,
  capabilities: Partial<Record<SourceCapability, CapabilityStatus>>,
  sources: () => AccessHealth,
): AccessHealth {
  const whole = connectionHealth(c);
  if (whole) return whole;
  if (c.status === "pending" && Object.values(capabilities).some((s) => s && isSynced(s)))
    return health("not_checked", "Not synchronized since the connection or its secret changed.");
  const result = sources();
  // A stopped connection whose sources do not explain why carries its own message.
  if (c.status !== "error" || (result.state !== "ok" && result.state !== "not_checked"))
    return result;
  const temporary = TEMPORARY.test(c.statusMessage ?? "");
  return health(
    temporary ? "temporary" : "failed",
    "The synchronization stopped before anything was read.",
    {
      checks: [
        temporary ? "Select Sync now again in a few minutes." : "The details show what stopped it.",
      ],
      detail: c.statusMessage,
    },
  );
}

/** Azure answered with subscriptions, and nobody chose which to read yet. */
export const choiceHealth = (waiting: number): AccessHealth =>
  health(
    "not_checked",
    `Azure returned ${subscriptionsText(waiting)}. No data is collected until somebody chooses which to monitor.`,
    {
      title: "Choose subscriptions",
      checks: ["Open the connection and choose under Subscriptions."],
    },
  );

/** `subscriptions` counts the stored ones, null while they are not known. */
export function azureHealth(
  c: Pick<Connection, "status" | "statusMessage" | "capabilities" | "lastSuccessfulSyncAt">,
  subscriptions: SubscriptionCounts | null,
): AccessHealth {
  if (
    subscriptions &&
    awaitsChoice(subscriptions) &&
    c.status !== "disabled" &&
    c.status !== "error"
  )
    return choiceHealth(subscriptions.waiting);
  // The stored list being empty is Azure's answer only after a synchronization read it. Before the
  // first one (CX-Z-01), and after one that stopped before the list, it says nothing (CX-Q-01).
  const read = !!c.lastSuccessfulSyncAt && (c.status === "active" || c.status === "degraded");
  return storedHealth(c, c.capabilities, () =>
    azureSourcesHealth(c.capabilities, read && subscriptions ? subscriptions.total : null),
  );
}

export function graphHealth(
  c: Pick<GraphConnection, "status" | "statusMessage" | "capabilities" | "permissionCheck">,
): AccessHealth {
  if (c.status !== "disabled" && c.permissionCheck?.result === "write")
    return refusedHealth(c.permissionCheck);
  return storedHealth(c, c.capabilities, () => graphSourcesHealth(c.capabilities, null));
}

/** A check that could not confirm the access, from CloudLedger's own message and reason. */
export function failedCheckHealth(
  service: Service,
  failure: { reason: string; message: string; permissions?: PermissionCheck },
): AccessHealth {
  if (failure.permissions?.result === "write") return refusedHealth(failure.permissions);
  const signIn = signInReason(failure.message);
  if (signIn) return signInHealth(signIn, failure.message);
  if (failure.reason === "permission" || failure.reason === "missing_permission")
    return health("missing_access", failure.message, {
      causes: [...MISSING[service].causes],
      checks: [...MISSING[service].checks],
    });
  if (TEMPORARY.test(failure.message))
    return health("temporary", failure.message, { checks: ["Try again in a few minutes."] });
  return health("failed", failure.message, {
    causes: ["A temporary problem at Microsoft", "A setting or policy of the tenant"],
    checks: ["Try again in a few minutes."],
  });
}
