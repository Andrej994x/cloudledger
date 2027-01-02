"use client";

import { Cloud, ContactRound, FolderTree, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useId, type ReactNode } from "react";
import { CopyId } from "@/components/shared/copy-id";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AboutDirectory,
  AddDirectoryButton,
  DirectoryTypeBadge,
  useCanConnect,
} from "@/features/identity/directories";
import { FITS } from "@/features/shared/state-pair";
import { useHref } from "@/lib/data/workspace-context";
import type { DirectoryKind, FoundDirectory, KindSource } from "@/lib/domain/customer-directories";
import { isBillingLink, tenantName, type TenantGroup } from "@/lib/domain/tenant-groups";
import type { Client, Connection, GraphConnection } from "@/lib/domain/types";
import { connectAzurePath, connectDirectoryPath } from "./connect-path";
import { ServiceRow } from "./service-row";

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
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 id={id} className="flex min-w-0 items-center gap-2 font-semibold">
          <span
            aria-hidden
            className="size-2.5 shrink-0 rounded-full bg-muted-foreground"
            style={client && { background: client.color }}
          />
          <span className="min-w-0 wrap-anywhere">{client?.name ?? "Client"}</span>
        </h2>
        <AddDirectoryButton clientId={clientId} />
      </div>
      <div className="grid gap-3">{children}</div>
    </section>
  );
}

const CARD = "min-w-0 rounded-lg border bg-card shadow-[0_1px_2px_rgba(15,23,42,0.04)]";
const HEAD = "flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-b px-4 py-2.5";

/**
 * One Microsoft Entra tenant of a client with a row for Azure and one for Microsoft Graph, each
 * with its own state. A service that is not connected, not known, or found but not authorized
 * says which of these it is; none of them stands for another.
 */
export function TenantSection({
  group: t,
  link,
  kind,
  kindSource,
  azure,
  graph,
  azureRow,
  graphRow,
}: {
  group: TenantGroup;
  /** What Azure's inventory names for this tenant ID, whether or not it is connected. */
  link: FoundDirectory | null;
  kind: DirectoryKind | null;
  kindSource: KindSource;
  azure: ListState;
  graph: ListState;
  azureRow: (c: Connection, of: string) => ReactNode;
  graphRow: (c: GraphConnection, of: string) => ReactNode;
}) {
  const id = useId();
  const canConnect = useCanConnect();
  const name = tenantName(t, link);
  const of = name ?? t.tenantId;
  const linked = isBillingLink(link?.kind ?? null);
  const missing = (service: Omit<MissingProps, "of">) => <Missing of={of} {...service} />;
  return (
    <section aria-labelledby={id} data-testid={`tenant-${t.tenantId}`} className={CARD}>
      <div className={HEAD}>
        <h3 id={id} className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <FolderTree aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          {name ? (
            <span className="min-w-0 wrap-anywhere">{name}</span>
          ) : (
            <>
              Tenant <span className="sr-only">{t.tenantId}</span>
            </>
          )}
        </h3>
        <CopyId id={t.tenantId} label="tenant ID" className="text-muted-foreground" />
        {(t.graph.length > 0 || t.detected) && (
          <DirectoryTypeBadge kind={kind} source={kindSource} />
        )}
        {t.detected && link && <AboutDirectory directory={link} billing={linked} />}
      </div>
      <div className="divide-y">
        {azure === "failed"
          ? missing({ icon: Cloud, title: "Azure Infrastructure", unknown: true })
          : azure === "loading"
            ? missing({ icon: Cloud, title: "Azure Infrastructure", loading: true })
            : t.azure.length
              ? t.azure.map((c) => azureRow(c, of))
              : // The subscription that pays for a customer directory stays in its own tenant.
                !linked &&
                missing({
                  icon: Cloud,
                  title: "Azure Infrastructure",
                  // Not offered as if it were known to have subscriptions (C-15).
                  text:
                    kind || !t.graph.length
                      ? undefined
                      : "Only where this directory has Azure subscriptions. A customer directory has none of its own.",
                  connect: canConnect
                    ? { label: "Connect Azure", href: connectAzurePath(t.clientId, t.tenantId) }
                    : undefined,
                })}
        {graph === "failed"
          ? missing({ icon: ContactRound, title: "Microsoft Graph", unknown: true })
          : graph === "loading"
            ? missing({ icon: ContactRound, title: "Microsoft Graph", loading: true })
            : t.graph.length
              ? t.graph.map((c) => graphRow(c, of))
              : missing({
                  icon: ContactRound,
                  title: "Microsoft Graph",
                  text: t.detected
                    ? "Found in Azure. Nothing was read from it."
                    : "Optional: users, groups and applications.",
                  connect: canConnect
                    ? {
                        label: "Connect Microsoft Graph",
                        href: connectDirectoryPath(t.clientId, t.tenantId),
                      }
                    : undefined,
                })}
      </div>
    </section>
  );
}

interface MissingProps {
  icon: LucideIcon;
  title: string;
  of: string;
  /** The list could not be loaded: not known is not the same as not connected. */
  unknown?: boolean;
  loading?: boolean;
  text?: string;
  connect?: { label: string; href: string };
}

/** A service without a connection, in one line. */
function Missing({ icon, title, of, unknown, loading, text, connect }: MissingProps) {
  const href = useHref();
  return (
    <ServiceRow
      icon={icon}
      title={title}
      of={of}
      status={
        loading ? (
          <span role="status">
            <span className="sr-only">Loading…</span>
            <Skeleton className="h-5 w-24" />
          </span>
        ) : (
          <Badge
            variant={unknown ? "warning" : "muted"}
            className={FITS}
            data-testid="service-state"
          >
            {unknown ? "Unknown" : "Not connected"}
          </Badge>
        )
      }
      notice={
        !loading &&
        (unknown || text) && (
          <p className="text-xs text-muted-foreground">
            {unknown ? "The connections could not be loaded." : text}
          </p>
        )
      }
      actions={
        connect && (
          <Button size="sm" variant="outline" asChild>
            <Link href={href(connect.href)} aria-label={`${connect.label} for ${of}`}>
              Connect
            </Link>
          </Button>
        )
      }
    />
  );
}

/** Connections whose tenant is not confirmed. They are shown, and placed under no tenant. */
export function UnconfirmedSection({
  azure,
  graph,
  azureRow,
  graphRow,
}: {
  azure: readonly Connection[];
  graph: readonly GraphConnection[];
  azureRow: (c: Connection, of: string, note: ReactNode) => ReactNode;
  graphRow: (c: GraphConnection, of: string, note: ReactNode) => ReactNode;
}) {
  const id = useId();
  if (!azure.length && !graph.length) return null;
  const note = (c: Connection | GraphConnection) => (
    <p className="text-xs text-muted-foreground">
      {c.externalTenantId ? (
        <>
          Tenant ID entered: <CopyId id={c.externalTenantId} label="tenant ID" />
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
      className={`${CARD} border-dashed`}
    >
      <div className={HEAD}>
        <h3 id={id} className="flex items-center gap-2 text-sm font-semibold">
          <FolderTree aria-hidden className="size-4 shrink-0 text-muted-foreground" /> Tenant not
          confirmed
        </h3>
        <p className="text-xs text-muted-foreground">
          No accepted sign-in yet. A successful sync confirms the tenant.
        </p>
      </div>
      <div className="divide-y">
        {azure.map((c) => azureRow(c, c.displayName, note(c)))}
        {graph.map((c) => graphRow(c, c.displayName, note(c)))}
      </div>
    </section>
  );
}
