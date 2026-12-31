"use client";

import { Cloud } from "lucide-react";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { nameWithoutService } from "@/lib/domain/connection-name";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { subscriptionsText } from "@/lib/domain/subscription-choice";
import { readElsewhere, subscriptionTenant } from "@/lib/domain/tenant-groups";
import type { Connection, ConnectionSyncState, Subscription } from "@/lib/domain/types";
import type { DetailTab } from "./connection-detail";
import { rowFacts, RowNotices, rowStatus, rowSync, type RowCredential } from "./row-parts";
import { Notice, ServiceRow } from "./service-row";
import { useServiceStatus } from "./use-service-status";

export interface RowProps {
  /** The tenant, or what stands for it. */
  of: string;
  /** Undefined while the jobs are not known. */
  state: ConnectionSyncState | undefined | null;
  syncing: boolean;
  onSync: () => void;
  onOpen: (tab?: DetailTab) => void;
  credential?: RowCredential;
  note?: ReactNode;
}

/** One Azure connection of a tenant. Its subscriptions are in the details. */
export function AzureRow({
  connection: c,
  subscriptions: all,
  of,
  state,
  syncing,
  onSync,
  onOpen,
  credential,
  note,
}: RowProps & {
  connection: Connection;
  /** Every stored subscription in view; undefined while the list is not known. */
  subscriptions: readonly Subscription[] | undefined;
}) {
  const can = useCan();
  const { mode, organization } = useWorkspace();
  const mine = all?.filter((s) => s.connectionId === c.id) ?? [];
  const on = c.status !== "disabled";
  const service = useServiceStatus(c, state, all);
  const { counts, choose } = service;
  const manage = mode === "live" && can("connections.manage");
  const elsewhere = readElsewhere(all ?? [], c);
  const subscriptions = { label: "Subscriptions", onClick: () => onOpen("subscriptions") };
  /** What the subscriptions need somebody for; their list is behind each line. */
  const about =
    !counts || !on
      ? []
      : [
          counts.waiting
            ? choose
              ? `${subscriptionsText(counts.waiting)} found. Choose what to monitor.`
              : `${subscriptionsText(counts.waiting, "new")} found, not monitored.`
            : null,
          service.reads.read && !counts.total ? "Azure returned no subscription." : null,
          counts.total && !counts.monitored && !counts.waiting
            ? "No subscription is monitored."
            : null,
          counted(
            mine.filter((s) => subscriptionTenant(s, c) === "another").length,
            "belongs to another tenant now",
            "belong to another tenant now",
          ),
          counted(
            mine.filter(
              (s) => (s.isSelected || s.lastSyncAt) && elsewhere.has(s.externalId.toLowerCase()),
            ).length,
            "is also read through another connection",
            "are also read through another connection",
          ),
        ].filter((x): x is string => !!x);
  return (
    <ServiceRow
      testId={`azure-connection-${c.id}`}
      icon={Cloud}
      title="Azure Infrastructure"
      of={of}
      name={nameWithoutService(c.displayName)}
      onOpen={() => onOpen()}
      synthetic={c.isSynthetic && mode === "live" && !organization.isDemo}
      status={rowStatus(service)}
      facts={rowFacts(service, state)}
      notice={
        <RowNotices {...{ connection: c, service, onOpen, credential }}>
          {note}
          {about.map((text, i) => (
            <Notice
              key={text}
              action={i === 0 && !(counts?.waiting && manage) ? subscriptions : undefined}
              data-testid="subscription-notice"
            >
              {text}
            </Notice>
          ))}
        </RowNotices>
      }
      actions={
        <>
          {!!counts?.waiting && on && manage && (
            <Button
              size="sm"
              variant={choose ? "default" : "outline"}
              onClick={() => onOpen("subscriptions")}
            >
              Choose subscriptions
            </Button>
          )}
          {mine.some((s) => s.lastSyncAt) && (
            <ResourcesButton connection={c} subscriptions={mine} />
          )}
        </>
      }
      // Refused by the database too: there is nothing to read before the choice.
      sync={
        can("sync.trigger") && on && !choose
          ? rowSync(c, service, state, syncing, onSync)
          : undefined
      }
    />
  );
}

const counted = (n: number, one: string, many: string): string | null =>
  n ? `${subscriptionsText(n)} ${n === 1 ? one : many}.` : null;

/** The inventory of the client, narrowed where the connection reads a single subscription. */
function ResourcesButton({
  connection: c,
  subscriptions,
}: {
  connection: Connection;
  subscriptions: readonly Subscription[];
}) {
  const can = useCan();
  const open = useOpenResources();
  if (!can("inventory.view")) return null;
  const read = subscriptions.filter((s) => s.lastSyncAt);
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label={`Resources of ${nameWithoutService(c.displayName)}`}
      onClick={() => open(c.clientId, read.length === 1 ? read[0]!.id : null)}
    >
      Resources
    </Button>
  );
}

/** Opens the inventory with exactly this client, and subscription, chosen at the top. */
export function useOpenResources() {
  const router = useRouter();
  const href = useHref();
  const scope = useScope();
  return (clientId: string, subscriptionId: string | null) => {
    scope.setClientId(clientId);
    scope.setRefinement({ subscriptionId, projectId: null, environmentId: null });
    router.push(href("/inventory"));
  };
}
