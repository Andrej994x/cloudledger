"use client";

import { ContactRound } from "lucide-react";
import Link from "next/link";
import { nameWithoutService } from "@/lib/domain/connection-name";
import { Button } from "@/components/ui/button";
import { useNow } from "@/lib/data/use-now";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import type { DirectoryCounts, DirectoryObjectType } from "@/lib/domain/directory";
import { directoryReads, disconnectedText, type DirectoryRead } from "@/lib/domain/directory-read";
import { formatDate, formatNumber } from "@/lib/domain/format";
import { syncBlockedReason } from "@/lib/domain/service-status";
import type { GraphConnection } from "@/lib/domain/types";
import type { RowProps } from "./azure-row";
import { CredentialNotice } from "./credential-expiry";
import { ConnectionState, DataState, LastSyncText } from "./service-overview";
import { Notice, ServiceRow } from "./service-row";
import { useServiceStatus } from "./use-service-status";

const SHORT: Record<DirectoryObjectType, string> = {
  user: "Users",
  group: "Groups",
  application: "App registrations",
  service_principal: "Enterprise apps",
};

/** The Microsoft Entra directory of a tenant, read through Microsoft Graph. */
export function GraphRow({
  connection: c,
  counts,
  of,
  state,
  syncing,
  onSync,
  onOpen,
  note,
}: RowProps & {
  connection: GraphConnection;
  /** Stored numbers per list; undefined while loading or for a reader without Identity. */
  counts?: DirectoryCounts | "failed";
}) {
  const can = useCan();
  const href = useHref();
  const now = useNow();
  const { organization } = useWorkspace();
  const hours = organization.settings.stale_after_hours;
  const lists = directoryReads(c, now, hours);
  const { status, connection, activity, last, reads } = useServiceStatus(c, state);
  // Said once for all lists, and beside a number only where they differ.
  const differ = new Set(lists.filter((r) => r.hasCompleteRead).map((r) => r.state)).size > 1;
  const running = state?.active.find((j) => j.status === "running");
  const gone = disconnectedText(c);
  return (
    <ServiceRow
      testId={`graph-connection-${c.id}`}
      icon={ContactRound}
      title="Microsoft Graph"
      of={of}
      name={nameWithoutService(c.displayName)}
      onOpen={() => onOpen()}
      synthetic={c.isSynthetic}
      status={<ConnectionState {...{ connection, activity }} />}
      progress={running?.progress}
      facts={[
        { label: "Last sync", value: <LastSyncText last={last} /> },
        ...(reads.read
          ? [
              {
                label: "Lists",
                value: <DataState reads={reads} noun="lists" of={c.displayName} />,
              },
              ...lists.map((r) => ({
                label: SHORT[r.type],
                value: <Count read={r} counts={counts} differ={differ} />,
              })),
            ]
          : []),
      ]}
      notice={
        <div className="grid gap-1 empty:hidden">
          {note}
          {gone && <Notice>{gone}</Notice>}
          <CredentialNotice connection={c} />
        </div>
      }
      actions={
        can("identity.view") &&
        reads.read && (
          <Button size="sm" variant="ghost" asChild>
            <Link href={href(`/identity?connection=${c.id}`)}>Open Identity</Link>
          </Button>
        )
      }
      sync={
        can("sync.trigger") && c.status !== "disabled"
          ? {
              blocked: syncBlockedReason({
                status: status.state,
                sync: state,
                requesting: syncing,
                provider: c.provider,
              }),
              running: running !== undefined,
              onSync,
            }
          : undefined
      }
    />
  );
}

/** A number only for a list that was read completely; otherwise what is known instead. */
function Count({
  read: r,
  counts,
  differ,
}: {
  read: DirectoryRead;
  counts: DirectoryCounts | "failed" | undefined;
  /** The lists are not all in the same state, so each number says its own. */
  differ: boolean;
}) {
  if (!r.hasCompleteRead)
    return (
      <span
        className={`font-normal ${r.state === "not_read" ? "text-muted-foreground" : "text-warning"}`}
      >
        {r.state === "not_read" ? "Not read yet" : r.denied ? "No access" : "Failed"}
      </span>
    );
  const old = r.state === "complete" ? "" : r.state === "stale" ? " stale" : " older read";
  return (
    <span
      className={old && "text-muted-foreground"}
      title={`As of ${formatDate(r.lastCompleteAt, { time: true })} UTC`}
    >
      {counts && counts !== "failed" ? formatNumber(counts[r.type]) : "Read"}
      {differ && old && <span className="text-xs font-normal text-warning">{old}</span>}
    </span>
  );
}
