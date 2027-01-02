import { connectionLabel } from "./connection-name";
import type { Permission } from "@/lib/permissions";
import { DIRECTORY_SHORT, joinNames } from "./directory";
import { directoryRead, type DirectoryRead } from "./directory-read";
import { sourceRead, type SourceRead } from "./read-status";
import type { Capability, Connection, GraphConnection } from "./types";

/**
 * What the Action Center's list is based on. "No open items" is a statement about data: it is
 * made only for sources that were read completely, that the reader's role includes and that could
 * be loaded. Everything else is named instead of passing as "none" (DATA_INTEGRITY_CONTRACT.md).
 */
export interface ActionCoverage {
  /** Azure sources without a complete read, per connection. */
  azure: SourceRead[];
  /** Application lists without a complete read, per connected directory. */
  directories: { connection: string; read: DirectoryRead }[];
  /** Read completely once, but too long ago or not in the latest attempt: newer items can be missing. */
  older: { azure: SourceRead[]; directories: { connection: string; read: DirectoryRead }[] };
  /** Application lists that were read, but whose expired credentials could not be loaded now. */
  notLoaded: string[];
  /** Kinds of items the reader's role does not include. */
  notInRole: string[];
  azureConnected: boolean;
  /** none: never connected or already removed; disconnected: only data that is no longer updated. */
  graph: "connected" | "disconnected" | "none";
}

/** Azure sources whose records become items, with the permission that shows them. */
const AZURE_SOURCES: readonly [Capability, Permission][] = [
  ["defender", "security.view"],
  ["advisor", "recommendations.view"],
  ["monitor_alerts", "monitoring.view"],
  ["resource_health", "monitoring.view"],
  ["service_health", "monitoring.view"],
];

const ITEMS_OF_PERMISSION: readonly [Permission, string][] = [
  ["security.view", "Defender for Cloud findings"],
  ["recommendations.view", "Azure Advisor recommendations"],
  ["monitoring.view", "Azure Monitor alerts and health events"],
  ["costs.view", "budgets"],
];

export function actionCoverage(input: {
  /** Azure connections in scope. */
  connections: readonly Connection[];
  graphConnections: readonly GraphConnection[];
  /** Lists whose expired credentials could not be loaded. */
  failedLists: readonly Pick<DirectoryRead, "connectionId" | "type">[];
  can: (permission: Permission) => boolean;
  now: Date;
  staleAfterHours: number;
}): ActionCoverage {
  const { can, now, staleAfterHours } = input;
  const azure = input.connections.filter((c) => c.status !== "disabled");
  const graph = input.graphConnections.filter((c) => c.status !== "disabled");
  const identity = can("identity.view");
  const sources = azure.flatMap((c) =>
    AZURE_SOURCES.filter(([, p]) => can(p)).map(([k]) => ({
      ...sourceRead(c, k, now, staleAfterHours),
      connection: connectionLabel(c),
    })),
  );
  const lists = (identity ? graph : []).flatMap((c) =>
    (["application", "service_principal"] as const).map((t) => ({
      connection: connectionLabel(c),
      read: directoryRead(c, t, now, staleAfterHours),
    })),
  );
  const old = (r: SourceRead | DirectoryRead) => r.hasCompleteRead && r.state !== "complete";
  return {
    azure: sources.filter((r) => !r.hasCompleteRead),
    directories: lists.filter((r) => !r.read.hasCompleteRead),
    older: { azure: sources.filter(old), directories: lists.filter((r) => old(r.read)) },
    notLoaded: input.failedLists.flatMap((l) => {
      const c = input.graphConnections.find((g) => g.id === l.connectionId);
      return c ? [`${DIRECTORY_SHORT[l.type]} of ${connectionLabel(c)}`] : [];
    }),
    notInRole: [
      ...ITEMS_OF_PERMISSION.filter(([p]) => !can(p)).map(([, text]) => text),
      ...(!identity && input.graphConnections.length ? ["application credentials"] : []),
    ],
    azureConnected: azure.length > 0,
    graph: graph.length ? "connected" : input.graphConnections.length ? "disconnected" : "none",
  };
}

/** Sources that should have been read or loaded and were not. */
export const hasUnreadSources = (c: ActionCoverage): boolean =>
  c.azure.length > 0 || c.directories.length > 0 || c.notLoaded.length > 0;

/** Sources whose latest data is old. */
export const hasOlderSources = (c: ActionCoverage): boolean =>
  c.older.azure.length > 0 || c.older.directories.length > 0;

/** "Your role does not include budgets and application credentials."; null when it includes all. */
export function notInRoleText(c: ActionCoverage): string | null {
  return c.notInRole.length
    ? `Your role does not include ${joinNames(c.notInRole)}, so they are not listed here.`
    : null;
}

/** What an empty list means, in a title and a sentence. */
export function noActionsText(c: ActionCoverage): { title: string; description: string } {
  const unread = hasUnreadSources(c);
  const hiddenCredentials = c.notInRole.includes("application credentials");
  const missing = [
    c.azure.length || c.directories.length
      ? "Some Microsoft sources have no complete read yet."
      : null,
    c.notLoaded.length
      ? `Expired credentials could not be loaded for ${joinNames(c.notLoaded)}.`
      : null,
    hasOlderSources(c)
      ? "The data of some Microsoft sources is old or their latest read failed, so newer items can be missing."
      : null,
    c.azureConnected ? null : "Azure is not connected here, so nothing is read from it.",
    hiddenCredentials || c.graph === "connected"
      ? null
      : c.graph === "none"
        ? "Microsoft Graph is not connected here, so application credentials are not included."
        : "Microsoft Graph is disconnected here, so application credentials are no longer updated.",
    notInRoleText(c),
  ].filter((x): x is string => x !== null);
  if (unread || !c.azureConnected)
    return { title: "No open items in the data read so far", description: missing.join(" ") };
  if (hasOlderSources(c) || (c.graph === "disconnected" && !hiddenCredentials))
    return {
      title: "No open items in the last data that was read",
      description: missing.join(" "),
    };
  return {
    title: c.notInRole.length ? "No open items your role includes" : "No open items",
    description: [
      `No open Microsoft records${
        c.notInRole.includes("budgets") ? "" : ", crossed budget thresholds"
      }, failed syncs or expiring credentials.`,
      ...missing,
    ].join(" "),
  };
}
