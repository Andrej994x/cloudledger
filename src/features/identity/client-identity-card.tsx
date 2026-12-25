"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ConnectionStatusBadge } from "@/components/shared/badges";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useGraphConnections, useRepoQuery } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useNow } from "@/lib/data/use-now";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { DIRECTORY_LABEL } from "@/lib/domain/directory";
import { directoryReads, disconnectedText } from "@/lib/domain/directory-read";
import { formatDate, formatNumber } from "@/lib/domain/format";
import type { GraphConnection } from "@/lib/domain/types";
import { useAlertDays } from "./directory-view";

/** One or two words on a client's optional Microsoft Graph connection, for lists. */
export function graphStatusWord(connections: readonly GraphConnection[]): string {
  const open = connections.filter((c) => c.status !== "disabled");
  if (!connections.length) return "not connected";
  if (!open.length) return "disconnected";
  if (open.some((c) => c.status === "error" || c.status === "degraded")) return "needs attention";
  return open.every((c) => c.lastSuccessfulSyncAt) ? "connected" : "not read yet";
}

/** Client page: the state of Microsoft Graph for this client and a short summary (plan 6.2). */
export function ClientIdentityCard({ clientId }: { clientId: string }) {
  const can = useCan();
  const href = useHref();
  const router = useRouter();
  const { setClientId } = useScope();
  const { mode } = useWorkspace();
  const graph = useGraphConnections(clientId);
  const allowed = can("identity.view");
  return (
    <Card className="lg:col-span-3" data-testid="client-identity">
      <CardHeader>
        <div>
          <CardTitle>Microsoft Entra ID</CardTitle>
          <CardDescription>
            Optional, through Microsoft Graph. Azure works without it.
          </CardDescription>
        </div>
        {allowed && !!graph.data?.length && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setClientId(clientId);
              router.push(href("/identity"));
            }}
          >
            Open Identity
          </Button>
        )}
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        {graph.error ? (
          <ErrorState error={graph.error} onRetry={() => void graph.refetch()} />
        ) : !graph.data ? (
          <LoadingBlock rows={2} />
        ) : !graph.data.length ? (
          <p className="text-muted-foreground">
            Microsoft Graph is not connected for this client.{" "}
            {mode === "live" && can("connections.manage") && (
              <Link
                href={href("/connections/new?type=graph")}
                className="font-medium text-primary hover:underline"
              >
                Connect Microsoft Graph
              </Link>
            )}
          </p>
        ) : (
          graph.data.map((c) => <Tenant key={c.id} connection={c} allowed={allowed} />)
        )}
      </CardContent>
    </Card>
  );
}

function Tenant({ connection: c, allowed }: { connection: GraphConnection; allowed: boolean }) {
  const { organization } = useWorkspace();
  const now = useNow();
  const alertDays = useAlertDays();
  const counts = useRepoQuery(
    ["directory", "counts", c.clientId],
    (r) => r.directoryCounts(c.clientId),
    { enabled: allowed },
  );
  const alerts = useRepoQuery(
    ["directory", "alerts", c.clientId],
    (r) => r.listCredentialAlerts(c.clientId),
    { enabled: allowed },
  );
  const reads = directoryReads(c, now, organization.settings.stale_after_hours);
  const lists = counts.data?.get(c.id);
  const note = disconnectedText(c) ?? c.statusMessage;
  const appLists = reads.filter((r) => r.type === "application" || r.type === "service_principal");
  const appsRead = appLists.some((r) => r.hasCompleteRead);
  const allAppsRead = appLists.every((r) => r.hasCompleteRead);
  const due = alerts.data?.filter((a) => a.connectionId === c.id).length;
  return (
    <div className="grid gap-2">
      <p className="flex flex-wrap items-center gap-2 font-medium">
        {c.displayName} <ConnectionStatusBadge status={c.status} />
      </p>
      {note && <p className="text-xs wrap-anywhere text-muted-foreground">{note}</p>}
      {allowed ? (
        <>
          <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            {reads.map((r) => (
              <div key={r.type}>
                <dt className="text-muted-foreground">{DIRECTORY_LABEL[r.type]}</dt>
                <dd className="font-medium tabular-nums">
                  {!r.hasCompleteRead
                    ? r.state === "not_read"
                      ? "Not read yet"
                      : "Unavailable"
                    : counts.isError
                      ? "Not loaded"
                      : lists
                        ? formatNumber(lists[r.type])
                        : "…"}
                </dd>
                {r.hasCompleteRead && (
                  <dd className="text-muted-foreground">as of {formatDate(r.lastCompleteAt)}</dd>
                )}
              </div>
            ))}
          </dl>
          <p className="text-xs text-muted-foreground">
            {!appsRead
              ? "Application credentials: unknown, no complete read."
              : alerts.isError
                ? "Application credentials could not be loaded."
                : due === undefined
                  ? "Loading application credentials…"
                  : `${due} application${due === 1 ? "" : "s"} with a credential that ends within ${alertDays} days or ended in the last ${alertDays} days${allAppsRead ? "" : ", in the lists that were read completely"}.`}
          </p>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          Your role does not include users, groups and applications.
        </p>
      )}
    </div>
  );
}
