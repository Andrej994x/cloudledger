"use client";

import { DataUnavailable, LoadingBlock } from "@/components/shared/states";
import {
  CONNECTIONS_FAILED,
  useConnectionsLookup,
  type ConnectionsLookup,
} from "@/features/shared/connections-lookup";
import { ReadDetails } from "@/features/shared/read-details";
import { useSourceReads } from "@/features/shared/source-reads";
import { sourceReadsText } from "@/lib/domain/read-status";
import type { Capability, Resource } from "@/lib/domain/types";

/** The connection that reads this resource: only its reads say anything about it. */
export function useOwnConnection(r: Pick<Resource, "clientId" | "connectionId">) {
  const all = useConnectionsLookup(r.clientId);
  return {
    ...all,
    connections: all.connections.filter((c) => c.id === r.connectionId),
  } satisfies ConnectionsLookup;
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
