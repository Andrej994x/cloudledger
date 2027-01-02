"use client";

import { Cloud, ContactRound } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { useCanConnect } from "@/features/identity/directories";
import { connectionLabel } from "@/lib/domain/connection-name";
import {
  useConnections,
  useGraphConnections,
  useSubscriptions,
  useSyncStates,
} from "@/lib/data/hooks";
import { useHref } from "@/lib/data/workspace-context";
import { isGraph } from "@/lib/domain/shared-application";
import type {
  Connection,
  ConnectionSyncState,
  GraphConnection,
  Subscription,
} from "@/lib/domain/types";
import { connectAzurePath, connectDirectoryPath } from "./connect-path";
import { knownSyncState } from "./job-state";
import { LastSyncText } from "./service-overview";
import { ServiceStatusBadge } from "./service-row";
import { useServiceStatus } from "./use-service-status";

/** The connections of one client in a line each; everything else is behind their link. */
export function ConnectionList({ clientId }: { clientId: string }) {
  const href = useHref();
  const canConnect = useCanConnect();
  const azure = useConnections(clientId);
  const graph = useGraphConnections(clientId);
  const subscriptions = useSubscriptions(clientId);
  const states = useSyncStates(clientId);
  const lists = [
    { q: azure, name: "Azure", path: connectAzurePath(clientId) },
    { q: graph, name: "Microsoft Graph", path: connectDirectoryPath(clientId) },
  ];
  return (
    <ul className="divide-y text-sm">
      {lists.map(({ q, name, path }) =>
        q.data?.length ? (
          q.data.map((c) => (
            <Line
              key={c.id}
              connection={c}
              subscriptions={subscriptions.data}
              state={knownSyncState(states, c.id)}
            />
          ))
        ) : (
          <li key={name} className="py-2.5">
            {q.data ? (
              <span className="text-muted-foreground">
                {name} is not connected.{" "}
                {canConnect && (
                  <Link href={href(path)} className="font-medium text-primary hover:underline">
                    Connect {name}
                  </Link>
                )}
              </span>
            ) : q.error ? (
              <ErrorState error={q.error} onRetry={() => void q.refetch()} />
            ) : (
              <LoadingBlock rows={1} />
            )}
          </li>
        ),
      )}
    </ul>
  );
}

function Line({
  connection: c,
  subscriptions,
  state,
}: {
  connection: Connection | GraphConnection;
  subscriptions: readonly Subscription[] | undefined;
  state: ConnectionSyncState | undefined | null;
}) {
  const href = useHref();
  const { status, last } = useServiceStatus(c, state, subscriptions);
  const Icon = isGraph(c) ? ContactRound : Cloud;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
      <span className="flex min-w-0 items-center gap-2">
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <Link
          href={href(`/connections?connection=${c.id}`)}
          className="font-medium wrap-anywhere hover:underline"
        >
          {connectionLabel(c)}
        </Link>
      </span>
      <ServiceStatusBadge status={status} />
      {c.isSynthetic && <Badge variant="muted">Synthetic</Badge>}
      <span className="text-xs text-muted-foreground sm:ml-auto">
        {last === null ? (
          "Not synced yet"
        ) : (
          <>
            Last sync: <LastSyncText last={last} />
          </>
        )}
      </span>
    </li>
  );
}
