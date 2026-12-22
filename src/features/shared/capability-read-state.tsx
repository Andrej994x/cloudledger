"use client";

import { CAPABILITY_STATE } from "@/features/connections/capability-status";
import { useRepoQuery } from "@/lib/data/hooks";
import { formatDate } from "@/lib/domain/format";
import type { Capability, Connection } from "@/lib/domain/types";
import {
  CONNECTIONS_FAILED,
  connectionsLookup,
  type ConnectionsLookup,
} from "./connections-lookup";

/**
 * N10, N13: the state of one capability's latest read for each connection in scope, beside the
 * records it produced. It states what the latest attempt returned and when the last complete
 * read finished; it never claims that a scope is complete beyond that.
 */
export function CapabilityReadState({
  capability,
  provider,
  clientId,
  connections: given,
}: {
  capability: Capability;
  /** Microsoft source name, for example "Azure Advisor". */
  provider: string;
  clientId: string | null;
  /** Connections already loaded by the page; read here otherwise. */
  connections?: ConnectionsLookup;
}) {
  const loaded = useRepoQuery(
    ["connections", "read-state", clientId],
    (r) => r.listConnections(clientId),
    { enabled: !given },
  );
  const lookup = given ?? connectionsLookup(loaded);
  if (lookup.state === "failed")
    return (
      <p className="mb-4 text-xs text-muted-foreground" data-testid={`read-state-${capability}`}>
        {provider} read state unknown: {CONNECTIONS_FAILED}
      </p>
    );
  const connections = lookup.connections.filter((c) => c.status !== "disabled");
  if (!connections.length) return null;
  return (
    <ul
      className="mb-4 space-y-1 text-xs text-muted-foreground"
      aria-label={`${provider} read state`}
      data-testid={`read-state-${capability}`}
    >
      {connections.map((c) => (
        <li key={c.id}>
          <span className="font-medium text-foreground">{c.displayName}</span>:{" "}
          {readStateText(c, capability, provider)}
        </li>
      ))}
    </ul>
  );
}

export function readStateText(
  c: Pick<Connection, "capabilities">,
  capability: Capability,
  provider: string,
): string {
  const cap = c.capabilities[capability];
  if (!cap || cap.status === "unknown" || cap.source === "connection_check")
    return `${provider} not read yet.`;
  const at = (iso: string | undefined) => (iso ? formatDate(iso, { time: true }) : "unknown time");
  const lastComplete = cap.lastCompleteAt
    ? `last complete read ${at(cap.lastCompleteAt)}`
    : "no complete read yet";
  if (cap.status === "available") return `latest ${provider} read complete, ${at(cap.checkedAt)}.`;
  const label = CAPABILITY_STATE[cap.status][0];
  return `latest ${provider} read ${at(cap.checkedAt)}: ${label.toLowerCase()}${
    cap.message ? ` (${cap.message})` : ""
  }; ${lastComplete}.`;
}
