"use client";

import { Cable, Plus } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { useCanConnect } from "@/features/identity/directories";
import { useClientMap, useConnections, useGraphConnections } from "@/lib/data/hooks";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { connectPath } from "./connect-path";

/**
 * Whether the client, or every client in view, has no connection at all. Null while that is not
 * known; a list that could not be read is not an empty one, so then it is false. `isFetched`
 * stays true while a failed list is asked for again: the page must not go back to waiting, or
 * the parts it mounts would ask once more, without end.
 */
export function useNothingConnected(clientId: string | null): boolean | null {
  const azure = useConnections(clientId);
  const graph = useGraphConnections(clientId);
  if (azure.data?.length || graph.data?.length) return false;
  if (azure.data && graph.data) return true;
  return (azure.isFetched && !azure.data) || (graph.isFetched && !graph.data) ? false : null;
}

/** Stands in for empty numbers, charts and tables until something is connected. */
export function ConnectFirst({
  clientId,
  className,
}: {
  clientId: string | null;
  className?: string;
}) {
  const can = useCan();
  const href = useHref();
  const canConnect = useCanConnect();
  const clients = useClientMap();
  const name = clientId ? clients.get(clientId)?.name : null;
  return (
    <EmptyState
      icon={Cable}
      className={className}
      title={name ? `Nothing connected for ${name}` : "No connections yet"}
      description={
        can("connections.manage")
          ? "Connect Azure, Microsoft Entra ID, or both. Access is read-only."
          : "An owner or administrator can connect Azure or Microsoft Entra ID."
      }
      action={
        canConnect && (
          <Button asChild>
            <Link href={href(connectPath({ client: clientId }))}>
              <Plus aria-hidden /> Add connection
            </Link>
          </Button>
        )
      }
    />
  );
}
