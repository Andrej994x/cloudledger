"use client";

import { Building2, Cloud, ContactRound, FolderTree, Plus } from "lucide-react";
import Link from "next/link";
import { useId, type ReactNode } from "react";
import { LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AddDirectoryButton, useCanConnect } from "@/features/identity/directories";
import { FITS } from "@/features/shared/state-pair";
import { useHref } from "@/lib/data/workspace-context";
import {
  DIRECTORY_KIND_LABEL,
  foundSource,
  foundStatus,
  isCustomerDirectory,
  type DirectoryKind,
  type FoundDirectory,
} from "@/lib/domain/customer-directories";
import { isBillingLink, tenantName, type TenantGroup } from "@/lib/domain/tenant-groups";
import type { Client, Connection, GraphConnection } from "@/lib/domain/types";
import { cn } from "@/lib/utils";
import { connectDirectoryPath, connectPath } from "./connect-path";

/** Whether one of the two lists of connections is known. */
export type ListState = "ready" | "loading" | "failed";

/** One client with its tenants. */
export function ClientSection({
  client,
  clientId,
  children,
}: {
  client: Client | undefined;
  clientId: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-testid={`client-${clientId}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 id={id} className="flex min-w-0 items-center gap-2 text-base font-semibold">
          <Building2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="font-normal text-muted-foreground">Client</span>
          <span className="min-w-0 wrap-anywhere">{client?.name ?? "Client"}</span>
        </h2>
        <AddDirectoryButton clientId={clientId} />
      </div>
      <div className="grid gap-4">{children}</div>
    </section>
  );
}

/**
 * One Microsoft Entra tenant of a client: Azure and Microsoft Graph side by side, each with its
 * own state. A service that is not configured, not known, or found but not authorized says which
 * of these it is; none of them stands for another.
 */
export function TenantSection({
  group: t,
  link,
  kind,
  azure,
  graph,
  azureCard,
  graphCard,
}: {
  group: TenantGroup;
  /** What Azure's inventory names for this tenant ID, whether or not it is connected. */
  link: FoundDirectory | null;
  kind: DirectoryKind | null;
  azure: ListState;
  graph: ListState;
  azureCard: (c: Connection) => ReactNode;
  graphCard: (c: GraphConnection) => ReactNode;
}) {
  const id = useId();
  const href = useHref();
  const canConnect = useCanConnect();
  const name = tenantName(t, link);
  const connected = t.azure.length + t.graph.length > 0;
  const linked = isBillingLink(link?.kind ?? null);
  return (
    <section
      aria-labelledby={id}
      data-testid={`tenant-${t.tenantId}`}
      className="min-w-0 rounded-xl border bg-muted/30 p-3 sm:p-4"
    >
      <div className="mb-3 grid gap-1">
        <h3 id={id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-semibold">
          <FolderTree aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="font-normal text-muted-foreground">Tenant</span>
          {name && <span className="min-w-0 wrap-anywhere">{name}</span>}
          <span
            className={cn(
              "min-w-0 font-mono break-all",
              name ? "text-xs font-normal text-muted-foreground" : "text-sm",
            )}
          >
            {t.tenantId}
          </span>
          {kind && isCustomerDirectory(kind) && (
            <Badge variant="outline" className={FITS}>
              {DIRECTORY_KIND_LABEL[kind]}
            </Badge>
          )}
          {!connected && (
            <Badge variant="muted" className={FITS}>
              Detected, not connected
            </Badge>
          )}
        </h3>
        {t.detected && (
          <p className="text-xs wrap-anywhere text-muted-foreground">
            Source: {foundSource(t.detected)}
            {t.detected.resourceId && (
              <>
                {" "}
                (
                <Link
                  href={href(`/inventory/${t.detected.resourceId}`)}
                  className="font-medium text-primary hover:underline"
                  aria-label={`open the resource of ${t.detected.name}`}
                >
                  open the resource
                </Link>
                )
              </>
            )}
            . {foundStatus(t.detected)}
          </p>
        )}
        {linked && (
          <p className="text-xs text-muted-foreground" data-testid="billing-link">
            An Azure subscription pays for this directory. That is a billing link: the subscription
            stays in its own tenant, and gives no access to this one.
          </p>
        )}
      </div>
      <div className="grid min-w-0 gap-3 lg:grid-cols-2">
        <Service icon={Cloud} title="Azure infrastructure" of={name ?? t.tenantId}>
          {azure === "failed" ? (
            <Missing label="Unknown" tone="warning">
              The Azure connections could not be loaded, so whether Azure is configured is not
              known.
            </Missing>
          ) : azure === "loading" ? (
            <LoadingBlock rows={2} />
          ) : t.azure.length ? (
            t.azure.map((c) => azureCard(c))
          ) : (
            <Missing label="Not configured">
              No Azure connection of this client signs in to this tenant.
              {canConnect && !linked && (
                <>
                  {" "}
                  <Link
                    href={href(connectPath({ client: t.clientId, see: "azure" }))}
                    className="font-medium text-primary hover:underline"
                  >
                    Connect Azure
                  </Link>
                </>
              )}
            </Missing>
          )}
        </Service>
        <Service icon={ContactRound} title="Microsoft Graph" of={name ?? t.tenantId}>
          {graph === "failed" ? (
            <Missing label="Unknown" tone="warning">
              The Microsoft Graph connections could not be loaded, so whether this directory is
              connected is not known.
            </Missing>
          ) : graph === "loading" ? (
            <LoadingBlock rows={2} />
          ) : t.graph.length ? (
            t.graph.map((c) => graphCard(c))
          ) : (
            <Missing
              label={t.detected ? "Detected, authorization required" : "Not configured"}
              tone={t.detected ? "warning" : "muted"}
              action={
                canConnect && (
                  <Button size="sm" variant={t.detected ? "default" : "outline"} asChild>
                    <Link
                      href={href(connectDirectoryPath(t.clientId, t.tenantId))}
                      aria-label={`Connect Microsoft Graph for ${name ?? t.tenantId}`}
                    >
                      <Plus aria-hidden /> Connect Microsoft Graph
                    </Link>
                  </Button>
                )
              }
            >
              {t.detected
                ? "Nothing was read from this directory. It needs an App Registration of its own and admin consent in this tenant."
                : "Optional. Azure access does not include it: users, groups and applications need Microsoft Graph permissions with admin consent."}
              {!canConnect && " An owner or administrator can connect it."}
            </Missing>
          )}
        </Service>
      </div>
    </section>
  );
}

function Service({
  icon: Icon,
  title,
  of,
  children,
}: {
  icon: typeof Cloud;
  title: string;
  /** The tenant, so that the regions of several tenants have different names. */
  of: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={`${title} of ${of}`} className="grid min-w-0 content-start gap-3">
      <h4 className="flex items-center gap-1.5 text-sm font-medium">
        <Icon aria-hidden className="size-4 text-muted-foreground" /> {title}
      </h4>
      {children}
    </section>
  );
}

function Missing({
  label,
  tone = "muted",
  action,
  children,
}: {
  label: string;
  tone?: "muted" | "warning";
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid justify-items-start gap-2 rounded-lg border border-dashed bg-card p-4 text-sm">
      <Badge variant={tone} className={FITS} data-testid="service-state">
        {label}
      </Badge>
      <p className="text-xs text-muted-foreground">{children}</p>
      {action}
    </div>
  );
}

/** Connections whose tenant is not confirmed. They are shown, and placed under no tenant. */
export function UnconfirmedSection({
  azure,
  graph,
  azureCard,
  graphCard,
}: {
  azure: readonly Connection[];
  graph: readonly GraphConnection[];
  azureCard: (c: Connection, note: ReactNode) => ReactNode;
  graphCard: (c: GraphConnection, note: ReactNode) => ReactNode;
}) {
  const id = useId();
  if (!azure.length && !graph.length) return null;
  const note = (c: Connection | GraphConnection) => (
    <p className="text-xs text-muted-foreground">
      {c.externalTenantId ? (
        <>
          Tenant ID entered: <span className="font-mono break-all">{c.externalTenantId}</span>
        </>
      ) : (
        "No tenant ID yet: an administrator has not given consent."
      )}
    </p>
  );
  return (
    <section
      aria-labelledby={id}
      data-testid="tenant-unconfirmed"
      className="min-w-0 rounded-xl border border-dashed p-3 sm:p-4"
    >
      <h3 id={id} className="flex items-center gap-2 font-semibold">
        <FolderTree aria-hidden className="size-4 shrink-0 text-muted-foreground" /> Tenant not
        confirmed
      </h3>
      <p className="mt-1 mb-3 text-xs text-muted-foreground">
        No accepted sign-in to a tenant is recorded for these connections yet, so they are not
        placed under one. A successful synchronization confirms the tenant.
      </p>
      <div className="grid min-w-0 gap-3 lg:grid-cols-2">
        {azure.map((c) => azureCard(c, note(c)))}
        {graph.map((c) => graphCard(c, note(c)))}
      </div>
    </section>
  );
}
