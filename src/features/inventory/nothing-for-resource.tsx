"use client";

import { DataUnavailable, LoadingBlock } from "@/components/shared/states";
import {
  CONNECTIONS_FAILED,
  useConnectionsLookup,
  type ConnectionsLookup,
} from "@/features/shared/connections-lookup";
import { ReadDetails } from "@/features/shared/read-details";
import { useSourceReads } from "@/features/shared/source-reads";
import { formatDate } from "@/lib/domain/format";
import { sourceReadsText, type SourceRead } from "@/lib/domain/read-status";
import type { Capability, Resource } from "@/lib/domain/types";

/** The connection that reads this resource: only its reads say anything about it. */
export function useOwnConnection(r: Pick<Resource, "clientId" | "connectionId">) {
  const all = useConnectionsLookup(r.clientId);
  return {
    ...all,
    connections: all.connections.filter((c) => c.id === r.connectionId),
  } satisfies ConnectionsLookup;
}

/**
 * Why a resource has no Resource Health state: only a complete read says that Azure returned
 * none, and an old one, or one followed by a failed attempt, says so only for its own date.
 */
export function noHealthReason(
  connections: ConnectionsLookup["state"],
  reads: readonly SourceRead[],
): string | null {
  if (connections === "loading") return null;
  if (connections === "failed") return CONNECTIONS_FAILED;
  if (!reads.length) return "Its cloud connection is not active";
  if (!reads.every((x) => x.hasCompleteRead))
    return "Azure Resource Health was not read completely";
  if (reads.every((x) => x.state === "complete"))
    return "Azure Resource Health returned nothing for it";
  const last = reads.flatMap((x) => (x.lastCompleteAt ? [x.lastCompleteAt] : [])).sort()[0];
  return `Nothing for it at the last complete read${last ? `, ${formatDate(last, { time: true })}` : ""}.${
    reads.some((x) => x.reason) ? " A later attempt did not complete." : ""
  }`;
}

/** "None" for this resource only after a complete read of the source; otherwise why not (C7.3). */
export function NothingForResource({
  resource: r,
  capability,
  none,
}: {
  resource: Pick<Resource, "clientId" | "connectionId">;
  capability: Capability;
  none: string;
}) {
  const own = useOwnConnection(r);
  const reads = useSourceReads(own.connections, capability);
  if (own.state === "loading") return <LoadingBlock rows={1} />;
  if (own.state === "ready" && reads.length > 0 && reads.every((x) => x.hasCompleteRead))
    return <p className="text-sm text-muted-foreground">{none}</p>;
  return (
    <DataUnavailable
      title="Unknown for this resource"
      reason={
        own.state === "failed"
          ? CONNECTIONS_FAILED
          : (sourceReadsText(reads) ?? "Its cloud connection is not active.")
      }
      details={<ReadDetails reads={reads} title="Unknown for this resource" />}
    />
  );
}
