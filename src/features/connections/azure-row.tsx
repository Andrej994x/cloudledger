"use client";

import { Cloud } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { nameWithoutService } from "@/lib/domain/connection-name";
import { Button } from "@/components/ui/button";
import { SubscriptionStateBadge } from "@/features/shared/subscription-state";
import { useScope } from "@/lib/data/scope-context";
import { useNow } from "@/lib/data/use-now";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { relativeTime } from "@/lib/domain/format";
import { syncBlockedReason } from "@/lib/domain/service-status";
import { subscriptionsText } from "@/lib/domain/subscription-choice";
import {
  elsewhereText,
  readElsewhere,
  subscriptionTenant,
  type ReadElsewhere,
} from "@/lib/domain/tenant-groups";
import type { Connection, ConnectionSyncState, Subscription } from "@/lib/domain/types";
import { CredentialNotice } from "./credential-expiry";
import type { DetailTab } from "./connection-detail";
import { Notice, ServiceRow, StatusText } from "./service-row";
import { ChoiceBadge } from "./subscription-choice";
import { useServiceStatus } from "./use-service-status";

export interface RowProps {
  /** The tenant, or what stands for it. */
  of: string;
  /** Undefined while the jobs are not known. */
  state: ConnectionSyncState | undefined | null;
  syncing: boolean;
  onSync: () => void;
  onOpen: (tab?: DetailTab) => void;
  note?: ReactNode;
}

/** One Azure connection of a tenant with the subscriptions it can read. */
export function AzureRow({
  connection: c,
  subscriptions: all,
  subscriptionsFailed,
  names,
  of,
  state,
  syncing,
  onSync,
  onOpen,
  note,
}: RowProps & {
  connection: Connection;
  /** Every stored subscription in view; undefined while the list is not known. */
  subscriptions: readonly Subscription[] | undefined;
  subscriptionsFailed: boolean;
  /** Names of the connections in view, by ID. */
  names: ReadonlyMap<string, string>;
}) {
  const can = useCan();
  const { mode } = useWorkspace();
  const now = useNow();
  const mine = all?.filter((s) => s.connectionId === c.id);
  const on = c.status !== "disabled";
  const { status, reads, counts, choose } = useServiceStatus(c, state, all);
  const running = state?.active.find((j) => j.status === "running");
  const manage = mode === "live" && can("connections.manage");
  return (
    <ServiceRow
      testId={`azure-connection-${c.id}`}
      icon={Cloud}
      title="Azure Infrastructure"
      of={of}
      name={nameWithoutService(c.displayName)}
      onOpen={() => onOpen()}
      synthetic={c.isSynthetic}
      status={<StatusText status={status} />}
      progress={running?.progress}
      facts={[
        {
          label: "Subscriptions",
          value: counts
            ? counts.total === 0
              ? "None stored"
              : `${counts.monitored} of ${counts.total} monitored`
            : subscriptionsFailed
              ? "Not loaded"
              : "…",
        },
        // "Partial" says the same numbers next to it.
        ...(reads.read && status.state !== "partial"
          ? [{ label: "Data sources", value: `${reads.complete} of ${reads.total} up to date` }]
          : []),
        {
          label: "Last successful sync",
          title: "Complete or partial; each source's last complete read is in the details",
          value: c.lastSuccessfulSyncAt ? relativeTime(c.lastSuccessfulSyncAt, now) : "None yet",
        },
      ]}
      notice={
        <div className="grid gap-1 empty:hidden">
          {note}
          {!!counts?.waiting && on && (
            <Notice data-testid="waiting-subscriptions">
              {choose
                ? `${subscriptionsText(counts.waiting)} found. Choose what to monitor.`
                : `${subscriptionsText(counts.waiting, "new")} found, not monitored.`}
            </Notice>
          )}
          <CredentialNotice connection={c} />
        </div>
      }
      actions={
        !!counts?.waiting &&
        on &&
        manage && (
          <Button
            size="sm"
            variant={choose ? "default" : "outline"}
            onClick={() => onOpen("subscriptions")}
          >
            Choose subscriptions
          </Button>
        )
      }
      // Refused by the database too: there is nothing to read before the choice.
      sync={
        can("sync.trigger") && on && !choose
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
    >
      {mine && mine.length > 0 && (
        <SubscriptionTree
          connection={c}
          subscriptions={mine}
          elsewhere={readElsewhere(all ?? [], c)}
          names={names}
        />
      )}
    </ServiceRow>
  );
}

const FIRST = 5;

/**
 * The subscriptions under a connection. Those Azure named for this tenant come first; one whose
 * tenant Azure did not name, or named another, is listed apart as not confirmed.
 */
function SubscriptionTree({
  connection: c,
  subscriptions,
  elsewhere,
  names,
}: {
  connection: Connection;
  subscriptions: readonly Subscription[];
  elsewhere: ReadonlyMap<string, ReadElsewhere>;
  names: ReadonlyMap<string, string>;
}) {
  const [all, setAll] = useState(false);
  const order = (s: Subscription) => (s.choice === "waiting" ? 0 : s.isSelected ? 1 : 2);
  const sorted = [...subscriptions].sort(
    (a, b) => order(a) - order(b) || a.displayName.localeCompare(b.displayName),
  );
  const confirmed = sorted.filter((s) => subscriptionTenant(s, c) === "confirmed");
  const open = sorted.filter((s) => subscriptionTenant(s, c) !== "confirmed");
  const shown = all ? confirmed : confirmed.slice(0, FIRST);
  const shownOpen = all ? open : open.slice(0, Math.max(0, FIRST - shown.length));
  const hidden = sorted.length - shown.length - shownOpen.length;
  const row = (s: Subscription) => (
    <SubscriptionRow
      key={s.id}
      subscription={s}
      connection={c}
      elsewhere={elsewhere.get(s.externalId.toLowerCase())}
      names={names}
    />
  );
  const list = "grid gap-x-6 gap-y-1.5 sm:grid-cols-2 xl:grid-cols-3";
  return (
    <section
      aria-label={`Subscriptions of ${c.displayName}`}
      className="grid gap-2 border-t border-dashed pt-3 lg:ml-6.5"
    >
      {shown.length > 0 && <ul className={list}>{shown.map(row)}</ul>}
      {open.length > 0 && (
        <div data-testid="tenant-not-confirmed" className="grid gap-1.5">
          <p className="text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              Tenant not confirmed ({open.length})
            </span>{" "}
            Azure has not named the tenant of {open.length === 1 ? "this one" : "these"} yet. The
            next sync reads it.
          </p>
          {shownOpen.length > 0 && <ul className={list}>{shownOpen.map(row)}</ul>}
        </div>
      )}
      {(hidden > 0 || all) && sorted.length > FIRST && (
        <Button
          size="xs"
          variant="ghost"
          className="-ml-2 justify-self-start"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Show fewer" : `Show all ${sorted.length} subscriptions`}
        </Button>
      )}
    </section>
  );
}

function SubscriptionRow({
  subscription: s,
  connection: c,
  elsewhere,
  names,
}: {
  subscription: Subscription;
  connection: Connection;
  elsewhere: ReadElsewhere | undefined;
  names: ReadonlyMap<string, string>;
}) {
  const can = useCan();
  const href = useHref();
  const router = useRouter();
  const scope = useScope();
  const enabled = s.state?.trim().toLowerCase() === "enabled";
  return (
    <li
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"
      data-testid="subscription"
    >
      <span className="min-w-0 wrap-anywhere">{s.displayName}</span>
      {!enabled && <SubscriptionStateBadge state={s.state} />}
      <ChoiceBadge subscription={s} />
      {s.lastSyncAt && can("inventory.view") && (
        <button
          type="button"
          className="rounded-sm text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-8"
          aria-label={`Resource groups and resources of ${s.displayName}`}
          onClick={() => {
            scope.setClientId(s.clientId);
            scope.setRefinement({
              subscriptionId: s.id,
              projectId: null,
              environmentId: null,
            });
            router.push(href("/inventory"));
          }}
        >
          Resources
        </button>
      )}
      {subscriptionTenant(s, c) === "another" && (
        <span className="basis-full text-xs text-warning">
          Azure now names another tenant: <span className="font-mono break-all">{s.tenantId}</span>.
          It is not read through this connection.
        </span>
      )}
      {elsewhere && (
        <span className="basis-full text-xs text-muted-foreground">
          {elsewhereText(
            elsewhere,
            names.get(elsewhere.connectionId) ?? "another connection",
            s.isSelected || !!s.lastSyncAt,
          )}
        </span>
      )}
    </li>
  );
}
