"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConnections, useGraphConnections, useRepoQuery } from "@/lib/data/hooks";
import { connectDirectoryPath, connectPath } from "@/features/connections/connect-path";
import { readLinkedDirectories } from "@/lib/data/linked-directories";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import {
  directoryKind,
  DIRECTORY_KIND_LABEL,
  DISCOVERY_LIMIT,
  foundSource,
  foundStatus,
  unconnectedDirectories,
  type DirectoryKind,
  type FoundDirectory,
} from "@/lib/domain/customer-directories";
import type { GraphConnection } from "@/lib/domain/types";

/**
 * What Azure says about the directories of one client, or of every client the reader sees. Only
 * stored inventory is read, with the reader's own access; nothing is asked of Microsoft. Members
 * without `identity.view` cause no request and see no directory that is not connected.
 */
export function useAzureDirectories(clientId: string | null) {
  const allowed = useCan()("identity.view");
  const graph = useGraphConnections(clientId);
  const azure = useConnections(clientId);
  const linked = useRepoQuery(
    ["directory", "linked", clientId],
    (r) => readLinkedDirectories(r, clientId),
    { enabled: allowed },
  );
  return useMemo(() => {
    // `allowed` again: data loaded before a role was changed is not shown after it.
    const unconnected = (first: boolean) =>
      allowed && linked.data && azure.data && graph.data
        ? unconnectedDirectories(linked.data, azure.data, graph.data, first)
        : [];
    return {
      /** Empty while something is not known; `failed` says when it could not be found out. */
      found: unconnected(false),
      /** The same, with the tenant of Azure also when the client has no directory yet. */
      nameable: unconnected(true),
      failed: allowed && (linked.isError || azure.isError),
      /** Azure was looked at; only then "none found" may be said. */
      checked: allowed && !!linked.data && !!azure.data && !!graph.data,
      kindOf: (c: GraphConnection): DirectoryKind | null =>
        directoryKind(c, azure.data ?? [], linked.data ?? []),
      /** What Azure's inventory names for a tenant of a client, connected or not. */
      linkOf: (client: string, tenantId: string): FoundDirectory | null =>
        (allowed && linked.data?.find((d) => d.clientId === client && d.tenantId === tenantId)) ||
        null,
    };
  }, [allowed, linked.data, linked.isError, azure.data, azure.isError, graph.data]);
}

/** Only for those who may connect, and never in a demo, which has no real connections. */
export function useCanConnect(): boolean {
  const can = useCan();
  const { mode, organization } = useWorkspace();
  return mode === "live" && !organization.isDemo && can("connections.manage");
}

export function AddDirectoryButton({ clientId }: { clientId: string | null }) {
  const href = useHref();
  if (!useCanConnect()) return null;
  return (
    <Button size="sm" variant="outline" asChild>
      <Link href={href(connectPath({ client: clientId, see: "directory" }))}>
        <Plus aria-hidden /> Add another directory
      </Link>
    </Button>
  );
}

/** Directories found in Azure without a connection. Nothing about their content is known. */
export function FoundDirectories({
  found,
  failed,
  checked = false,
  clientName,
}: {
  found: readonly FoundDirectory[];
  failed: boolean;
  /** Set where "none found" is said as well. */
  checked?: boolean;
  /** Given where directories of several clients can be listed together. */
  clientName?: (clientId: string) => string;
}) {
  const href = useHref();
  const canConnect = useCanConnect();
  if (failed)
    return (
      <p className="text-xs text-muted-foreground">
        Whether Azure names further directories could not be checked.
      </p>
    );
  if (!found.length)
    return checked ? (
      <p className="text-xs text-muted-foreground" data-testid="found-none">
        No further directory was found in the Azure inventory. {DISCOVERY_LIMIT}
      </p>
    ) : null;
  return (
    <section aria-label="Found in Azure, not connected" className="grid gap-2 text-sm">
      <h3 className="font-medium">Found in Azure, not connected</h3>
      <ul className="grid gap-2">
        {found.map((d) => (
          <li
            key={`${d.clientId}|${d.tenantId}`}
            className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-dashed p-3"
            data-testid={`found-${d.tenantId}`}
          >
            <div className="grid min-w-0 gap-0.5">
              <p className="flex flex-wrap items-center gap-2 font-medium">
                <span className="wrap-anywhere">{d.name}</span>
                <Badge variant="muted">Not connected</Badge>
              </p>
              <p className="text-xs text-muted-foreground">
                {clientName && `${clientName(d.clientId)} · `}
                {d.kind === "azure"
                  ? "Tenant of the Azure connection"
                  : DIRECTORY_KIND_LABEL[d.kind]}
              </p>
              <p className="text-xs text-muted-foreground">
                Tenant <span className="font-mono break-all">{d.tenantId}</span>
              </p>
              <p className="text-xs wrap-anywhere text-muted-foreground">
                Source: {foundSource(d)}
                {d.resourceId && (
                  <>
                    {" "}
                    (
                    <Link
                      href={href(`/inventory/${d.resourceId}`)}
                      className="font-medium text-primary hover:underline"
                      aria-label={`open the resource of ${d.name}`}
                    >
                      open the resource
                    </Link>
                    )
                  </>
                )}
              </p>
              <p className="text-xs text-muted-foreground">Status: {foundStatus(d)}</p>
            </div>
            {canConnect && (
              <Button size="sm" variant="outline" asChild>
                <Link
                  href={href(connectDirectoryPath(d.clientId, d.tenantId))}
                  aria-label={`Connect ${d.name}`}
                >
                  Connect
                </Link>
              </Button>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        {DISCOVERY_LIMIT} Nothing was read from the directories listed here.
        {!canConnect && " An owner or administrator can connect one."}
      </p>
    </section>
  );
}

/** Kind and tenant ID of a connected directory: enough to tell two of them apart. */
export function DirectoryIdentity({
  connection: c,
  kind,
}: {
  connection: GraphConnection;
  kind: DirectoryKind | null;
}) {
  return (
    <>
      {kind && `${DIRECTORY_KIND_LABEL[kind]} · `}
      Tenant <span className="font-mono text-xs break-all">{c.externalTenantId}</span>
    </>
  );
}
