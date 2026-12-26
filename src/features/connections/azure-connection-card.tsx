"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { ConnectionStatusBadge } from "@/components/shared/badges";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { SubscriptionStateBadge } from "@/features/shared/subscription-state";
import { useScope } from "@/lib/data/scope-context";
import { useNow } from "@/lib/data/use-now";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { azureHealth } from "@/lib/domain/access-health";
import { connectionStatusMessage } from "@/lib/domain/connection-state";
import { relativeTime } from "@/lib/domain/format";
import { serviceFacts } from "@/lib/domain/service-state";
import {
  awaitsChoice,
  subscriptionCounts,
  subscriptionsText,
} from "@/lib/domain/subscription-choice";
import {
  elsewhereText,
  readElsewhere,
  subscriptionTenant,
  type ReadElsewhere,
} from "@/lib/domain/tenant-groups";
import {
  CAPABILITIES,
  type Connection,
  type ConnectionSyncState,
  type Subscription,
} from "@/lib/domain/types";
import { AccessHealthLine } from "./access-health";
import { credentialExpiryText } from "./credential-expiry";
import { ConnectionReadNotes } from "./freshness";
import { activeJobOf, fullSyncBlocked } from "./job-state";
import { ServiceFactsList } from "./service-facts";
import { ChoiceBadge } from "./subscription-choice";

export const AUTH_LABEL: Record<Connection["authMethod"], string> = {
  service_principal: "Service principal",
  multi_tenant_consent: "Multi-tenant app consent",
  synthetic: "Synthetic demo data",
};

/** One Azure connection of a tenant with the subscriptions it can read. */
export function AzureConnectionCard({
  connection: c,
  subscriptions: all,
  subscriptionsFailed,
  names,
  state,
  statesLoaded,
  syncing,
  onSync,
  onOpen,
  note,
}: {
  connection: Connection;
  /** Every stored subscription in view; undefined while the list is not known. */
  subscriptions: readonly Subscription[] | undefined;
  subscriptionsFailed: boolean;
  /** Names of the connections in view, by ID. */
  names: ReadonlyMap<string, string>;
  state: ConnectionSyncState;
  statesLoaded: boolean;
  syncing: boolean;
  onSync: () => void;
  onOpen: () => void;
  note?: ReactNode;
}) {
  const can = useCan();
  const { mode, organization } = useWorkspace();
  const now = useNow();
  const job = activeJobOf(state);
  const mine = all?.filter((s) => s.connectionId === c.id);
  const counts = mine ? subscriptionCounts(mine) : null;
  const choose = !!counts && awaitsChoice(counts) && c.status !== "disabled";
  const health = azureHealth(c, counts);
  const caps = CAPABILITIES.map((k) => c.capabilities[k]?.status ?? "unknown");
  const ok = caps.filter((s) => s === "available").length;
  const incomplete = caps.filter((s) => s === "partial").length;
  return (
    <Card className="p-4" data-testid={`azure-connection-${c.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <button
            type="button"
            onClick={onOpen}
            className="text-left font-semibold wrap-anywhere hover:underline"
          >
            {c.displayName}
          </button>
          <p className="text-xs text-muted-foreground">{AUTH_LABEL[c.authMethod]} · read-only</p>
          {note}
        </div>
        <div className="flex items-center gap-1.5">
          {c.isSynthetic && <Badge variant="muted">Synthetic</Badge>}
          <ConnectionStatusBadge status={c.status} />
        </div>
      </div>
      <div className="mt-2 grid gap-1.5">
        <AccessHealthLine service="Azure" health={health} />
        {!!counts?.waiting && c.status !== "disabled" && (
          <p className="text-xs text-warning" data-testid="waiting-subscriptions">
            {choose
              ? `${subscriptionsText(counts.waiting)} found. No data is collected before the choice.`
              : `${subscriptionsText(counts.waiting, "new")} found and not monitored.`}
          </p>
        )}
        <ConnectionReadNotes
          connection={c}
          staleAfterHours={organization.settings.stale_after_hours}
          // S-3: the state of all capabilities, not only the latest job's message.
          message={connectionStatusMessage(c)}
        />
      </div>
      <ServiceFactsList
        facts={serviceFacts(
          c,
          health,
          { state: statesLoaded ? state : undefined, job, waitsForChoice: choose },
          now,
        )}
        more={[
          {
            label: "Last successful sync",
            title: "Complete or partial; each source's last complete read is in the details",
            value: c.lastSuccessfulSyncAt ? relativeTime(c.lastSuccessfulSyncAt, now) : "None yet",
          },
          {
            label: "Data sources",
            value: `${ok} of ${CAPABILITIES.length} read completely${incomplete > 0 ? `, ${incomplete} in part` : ""}`,
          },
          { label: "Credential expires", value: credentialExpiryText(c) },
        ]}
      />
      {job && (
        <div className="mt-3">
          <p className="mb-1 text-xs text-muted-foreground">
            {job.status === "queued" ? "Queued" : `Syncing${job.stage ? `: ${job.stage}` : ""}`}
          </p>
          <Progress value={job.progress} aria-label="Sync progress" className="h-1.5" />
        </div>
      )}
      <SubscriptionTree
        connection={c}
        subscriptions={mine}
        elsewhere={readElsewhere(all ?? [], c)}
        names={names}
        failed={subscriptionsFailed}
      />
      <div className="mt-4 flex flex-wrap gap-2">
        {!!counts?.waiting &&
          c.status !== "disabled" &&
          mode === "live" &&
          can("connections.manage") && (
            <Button size="sm" onClick={onOpen}>
              Choose subscriptions
            </Button>
          )}
        <Button size="sm" variant="outline" onClick={onOpen}>
          Details
        </Button>
        {/* Refused by the database too: there is nothing to read before the choice. */}
        {can("sync.trigger") && !choose && (
          <Button
            size="sm"
            variant="outline"
            disabled={!statesLoaded || fullSyncBlocked(state) || syncing || c.status === "disabled"}
            onClick={onSync}
          >
            <RefreshCw
              aria-hidden
              className={job?.status === "running" ? "animate-spin" : undefined}
            />{" "}
            Sync now
          </Button>
        )}
      </div>
    </Card>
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
  failed,
}: {
  connection: Connection;
  subscriptions: readonly Subscription[] | undefined;
  elsewhere: ReadonlyMap<string, ReadElsewhere>;
  names: ReadonlyMap<string, string>;
  failed: boolean;
}) {
  const [all, setAll] = useState(false);
  const order = (s: Subscription) => (s.choice === "waiting" ? 0 : s.isSelected ? 1 : 2);
  const sorted = [...(subscriptions ?? [])].sort(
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
  return (
    <section
      aria-label={`Subscriptions of ${c.displayName}`}
      className="mt-4 border-t pt-3 text-sm"
    >
      <p className="text-xs font-medium text-muted-foreground">
        Subscriptions{subscriptions && ` (${subscriptions.length})`}
      </p>
      {!subscriptions ? (
        <p className="mt-1 text-xs text-muted-foreground">
          {failed ? "Unknown: the list could not be loaded." : "Loading…"}
        </p>
      ) : sorted.length === 0 ? (
        <p className="mt-1 text-xs text-muted-foreground">
          None is stored: Azure returned none, or the list was not read yet. Look for subscriptions
          in the details reads it again.
        </p>
      ) : (
        <>
          {shown.length > 0 && <ul className="mt-1.5 grid gap-1.5">{shown.map(row)}</ul>}
          {open.length > 0 && (
            <div
              className="mt-2 rounded-md border border-dashed p-2.5"
              data-testid="tenant-not-confirmed"
            >
              <p className="text-xs">
                <span className="font-medium">Tenant not confirmed ({open.length})</span>{" "}
                <span className="text-muted-foreground">
                  This connection returned {open.length === 1 ? "it" : "them"}, but Azure&apos;s
                  answer that names the tenant is not stored. The next synchronization, or Look for
                  subscriptions in the details, reads it.
                </span>
              </p>
              {shownOpen.length > 0 && (
                <ul className="mt-1.5 grid gap-1.5">{shownOpen.map(row)}</ul>
              )}
            </div>
          )}
          {(hidden > 0 || all) && sorted.length > FIRST && (
            <Button
              size="sm"
              variant="ghost"
              className="mt-1.5 -ml-2"
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all ? "Show fewer" : `Show all ${sorted.length} subscriptions`}
            </Button>
          )}
        </>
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
      <span className="min-w-0 font-medium wrap-anywhere">{s.displayName}</span>
      {!enabled && <SubscriptionStateBadge state={s.state} />}
      <ChoiceBadge subscription={s} />
      {s.lastSyncAt && can("inventory.view") && (
        <button
          type="button"
          className="text-xs font-medium text-primary hover:underline pointer-coarse:min-h-8"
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
          Resource groups and resources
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
