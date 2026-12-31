"use client";

import { ChevronRight, Plus } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import { CopyId } from "@/components/shared/copy-id";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConnections, useGraphConnections, useRepoQuery } from "@/lib/data/hooks";
import { connectDirectoryPath, connectPath } from "@/features/connections/connect-path";
import { DetailsPopover } from "@/features/shared/read-details";
import { readLinkedDirectories } from "@/lib/data/linked-directories";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import {
  directoryClass,
  directoryClassText,
  directoryKind,
  DIRECTORY_CLASS_LABEL,
  DIRECTORY_KIND_LABEL,
  DISCOVERY_LIMIT,
  foundSource,
  foundStatus,
  unconnectedDirectories,
  type DirectoryKind,
  type FoundDirectory,
  type KindSource,
} from "@/lib/domain/customer-directories";
import { isBillingLink } from "@/lib/domain/tenant-groups";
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
      /** Whether the inventory could say what type a directory has. */
      kindSource: (!allowed
        ? "no_access"
        : linked.isError || azure.isError
          ? "failed"
          : linked.data && azure.data
            ? "read"
            : "loading") satisfies KindSource as KindSource,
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
      <Link
        href={href(clientId ? connectDirectoryPath(clientId) : connectPath({ see: "directory" }))}
      >
        <Plus aria-hidden /> Add another directory
      </Link>
    </Button>
  );
}

/** Directories found in Azure without a connection. Nothing about their content is known. */
export function FoundDirectories({
  found,
  failed,
  clientName,
}: {
  found: readonly FoundDirectory[];
  failed: boolean;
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
  if (!found.length) return null;
  return (
    <section aria-label="Found in Azure, not connected" className="grid gap-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h3 className="font-medium">Found in Azure, not connected</h3>
        <HowDetectionWorks />
      </div>
      <ul className="divide-y rounded-md border border-dashed">
        {found.map((d) => (
          <li
            key={`${d.clientId}|${d.tenantId}`}
            className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2"
            data-testid={`found-${d.tenantId}`}
          >
            <span className="font-medium wrap-anywhere">{d.name}</span>
            <CopyId id={d.tenantId} label="tenant ID" className="text-muted-foreground" />
            <span className="text-xs text-muted-foreground">
              {clientName && `${clientName(d.clientId)} · `}
              {d.kind === "azure" ? "Tenant of the Azure connection" : DIRECTORY_KIND_LABEL[d.kind]}
            </span>
            <AboutDirectory directory={d} billing={isBillingLink(d.kind)} />
            {canConnect && (
              <Button size="sm" variant="outline" className="sm:ml-auto" asChild>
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
        Nothing was read from {found.length === 1 ? "this directory" : "these directories"}.
        {!canConnect && " An owner or administrator can connect one."}
      </p>
    </section>
  );
}

/** Any other directory can be connected too; the list is no proof that there is none. */
export function HowDetectionWorks() {
  return (
    <DetailsPopover label="How detection works" title="Detected directories">
      <p>{DISCOVERY_LIMIT}</p>
    </DetailsPopover>
  );
}

/** Where a directory was found and what its link to a subscription means. */
export function AboutDirectory({
  directory: d,
  billing,
}: {
  directory: FoundDirectory;
  billing: boolean;
}) {
  const href = useHref();
  return (
    <DetailsPopover label="About" title={`How ${d.name} was found`}>
      <div className="grid gap-2">
        <p className="wrap-anywhere">
          {foundSource(d)}. {foundStatus(d)}
        </p>
        {billing && (
          <p data-testid="billing-link">
            An Azure subscription pays for this directory. That is a billing link: it gives no
            access to the directory.
          </p>
        )}
        {d.resourceId && (
          <Link
            href={href(`/inventory/${d.resourceId}`)}
            className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
            aria-label={`Open the resource of ${d.name}`}
          >
            Open the resource <ChevronRight aria-hidden className="size-3.5" />
          </Link>
        )}
      </div>
    </DetailsPopover>
  );
}

/** Workforce, customer or not known, with the reason (H-11). Nothing while it is looked up. */
export function DirectoryTypeBadge({
  kind,
  source,
}: {
  kind: DirectoryKind | null;
  source: KindSource;
}) {
  if (!kind && source === "loading") return null;
  const type = directoryClass(kind);
  const text = directoryClassText(kind, source);
  return (
    <DetailsPopover
      label={DIRECTORY_CLASS_LABEL[type]}
      title="Type of this directory"
      trigger={
        <Badge variant={type === "unknown" ? "muted" : "outline"} data-testid="directory-type">
          {DIRECTORY_CLASS_LABEL[type]}
        </Badge>
      }
    >
      <p>{text}</p>
    </DetailsPopover>
  );
}

/** Domain or name of the tenant where one is certain, and its ID: tells two directories apart. */
export function DirectoryIdentity({
  connection: c,
  name,
}: {
  connection: GraphConnection;
  name?: string | null;
}) {
  const tenant = name ?? c.externalTenantName;
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-1.5">
      {tenant && tenant !== c.displayName && <span className="wrap-anywhere">{tenant} ·</span>}
      Tenant
      {c.externalTenantId ? (
        <CopyId id={c.externalTenantId} label="tenant ID" />
      ) : (
        <span>not known</span>
      )}
    </span>
  );
}
