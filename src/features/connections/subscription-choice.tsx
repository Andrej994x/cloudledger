"use client";

import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Search, ShieldQuestion } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { SubscriptionStateBadge } from "@/features/shared/subscription-state";
import {
  useConnections,
  useRepoMutation,
  useSubscriptions,
  useWorkspaceKey,
} from "@/lib/data/hooks";
import { CHOICE_CHANGED, type EstateRepository } from "@/lib/data/repository";
import { useCan } from "@/lib/data/workspace-context";
import { AZURE_ROLES } from "@/lib/domain/azure-roles";
import {
  decisionOf,
  monitoredText,
  subscriptionCounts,
  subscriptionsText,
  type SubscriptionDecision,
} from "@/lib/domain/subscription-choice";
import {
  elsewhereText,
  readElsewhere,
  subscriptionTenant,
  type ReadElsewhere,
} from "@/lib/domain/tenant-groups";
import type { Connection, ConnectionSyncState, Subscription } from "@/lib/domain/types";
import { cn } from "@/lib/utils";
import { useOpenResources } from "./azure-row";
import { OptionCard } from "./wizard-parts";

const FILTER_FROM = 9;
type Later = Connection["newSubscriptions"];
export const LATER: Record<Later, { title: string; text: string }> = {
  ask: {
    title: "Require approval",
    text: "Nothing is read from a new subscription until somebody approves it.",
  },
  include: {
    title: "Monitor automatically",
    text: "Every subscription the application can read is included at the next sync.",
  },
};

/**
 * The subscriptions of one Azure connection in its details: which are read, and what happens
 * with those found later. Reads what is stored; asking Azure again is a job of its own.
 */
export function SubscriptionChoice({
  connectionId,
  clientId,
  state,
  manageable,
}: {
  connectionId: string;
  clientId: string;
  /** Jobs of the connection; undefined while they are not known, null when they could not be loaded. */
  state: ConnectionSyncState | undefined | null;
  manageable: boolean;
}) {
  const rows = useConnectionSubscriptions(connectionId, clientId);
  if ("pending" in rows) return rows.pending;
  const { connection, subscriptions, all, names } = rows;
  return (
    <div className="grid gap-4 text-sm">
      {subscriptions.length === 0 ? (
        <NoSubscriptions />
      ) : manageable ? (
        <ChoiceForm
          connection={connection}
          subscriptions={subscriptions}
          elsewhere={readElsewhere(all, connection)}
          names={names}
          running={isReading(state)}
        />
      ) : (
        <ReadOnlyList connection={connection} subscriptions={subscriptions} />
      )}
      <LookAgain connection={connection} state={state} />
    </div>
  );
}

/** Data is read now. The choice holds for a whole run, so it cannot change meanwhile. */
export const isReading = (state: ConnectionSyncState | undefined | null): boolean =>
  !!state?.active.some((j) => j.status === "running" && j.kind !== "validate");

export function NoSubscriptions() {
  return (
    <p className="text-sm text-muted-foreground" data-testid="no-subscriptions">
      No subscriptions stored yet: Azure returned none, or the list was not read. The application
      needs the {AZURE_ROLES.reader.role} role on each subscription.
    </p>
  );
}

/** One connection with its stored subscriptions, or what to show while they are not known. */
export function useConnectionSubscriptions(connectionId: string, clientId: string) {
  const connections = useConnections(clientId);
  const subscriptions = useSubscriptions(clientId);
  const connection = connections.data?.find((c) => c.id === connectionId);
  const error = connections.error ?? subscriptions.error;
  // What is already on the screen stays there when a later refresh fails.
  if (error && !(connection && subscriptions.data))
    return {
      pending: (
        <ErrorState
          error={error}
          onRetry={() => void Promise.all([connections.refetch(), subscriptions.refetch()])}
        />
      ),
    };
  if (!connection || !subscriptions.data) return { pending: <LoadingBlock rows={3} /> };
  return {
    connection,
    subscriptions: subscriptions.data
      .filter((s) => s.connectionId === connectionId)
      .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    all: subscriptions.data,
    names: new Map(connections.data?.map((c) => [c.id, c.displayName])),
  };
}

/** What was saved and which synchronizations could not be queued. */
export interface SavedChoice {
  monitored: number;
  queued: string[];
  /** Per connection that was asked for: why no synchronization was queued. */
  failed: { connectionId: string; error: string }[];
}

/**
 * The choice while somebody makes it. Everything they did not change follows the stored rows,
 * and what somebody else saved meanwhile is never overwritten.
 */
export function useChoice(
  c: Connection,
  subscriptions: readonly Subscription[],
  onSaved?: (saved: SavedChoice) => void,
) {
  /** Only what the person changed; everything else follows the stored rows. */
  const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [policy, setPolicy] = useState<Later | null>(null);
  /**
   * The stored choice when the person began to change it. Sent along, so that a choice somebody
   * else saved since then is not overwritten, even when the list on the screen was refreshed.
   */
  const [began, setBegan] = useState<Seen | null>(null);
  const qc = useQueryClient();
  const ns = useWorkspaceKey();
  const current = (): Seen => ({
    decisions: Object.fromEntries(subscriptions.map((s) => [s.id, decisionOf(s)])),
    later: c.newSubscriptions,
  });
  /** `rows` were found since then and are decided now: with what the person sees of them now. */
  const begin = (rows: readonly Subscription[] = []) => {
    const from = began ?? current();
    setBegan({
      ...from,
      decisions: {
        ...Object.fromEntries(rows.map((s) => [s.id, decisionOf(s)])),
        ...from.decisions,
      },
    });
  };
  const reset = () => {
    setChanged(new Map());
    setPolicy(null);
    setBegan(null);
  };
  const later = policy ?? c.newSubscriptions;
  const on = (s: Subscription) => changed.get(s.id) ?? s.isSelected;
  /** What is monitored once this is saved, those included automatically since then too. */
  const monitored = subscriptions.filter(on);
  /**
   * What this choice decides: the list the person began with. One that was found since then is
   * decided only when they changed it themselves; otherwise it stays as it is.
   */
  const decided = subscriptions.filter((s) => !began || s.id in began.decisions);
  const { waiting } = subscriptionCounts(subscriptions);

  const save = useRepoMutation(
    /** `sync`: the connections to synchronize once the choice is saved. */
    async (r, sync: readonly string[]): Promise<SavedChoice> => {
      const seen = began ?? current();
      try {
        await r.chooseSubscriptions({
          connectionId: c.id,
          seen: Object.fromEntries(decided.map((s) => [s.id, seen.decisions[s.id]!])),
          seenNewSubscriptions: seen.later,
          monitored: decided.filter(on).map((s) => s.id),
          newSubscriptions: later,
        });
      } catch (e) {
        if (e instanceof Error && "code" in e && e.code === CHOICE_CHANGED) {
          // The person decides again, on the choice that is stored now.
          await Promise.all(
            ["subscriptions", "connections"].map((k) =>
              qc.invalidateQueries({ queryKey: [...ns, k] }),
            ),
          );
          reset();
        }
        throw e;
      }
      // The choice is saved either way; only the synchronization has to be asked for again.
      return {
        monitored: monitored.length,
        ...(await requestSyncs(
          r,
          sync.filter((id) => id !== c.id || monitored.length > 0),
        )),
      };
    },
    {
      invalidate: ["subscriptions", "connections", "graph-connections", "sync-jobs", "sync-states"],
      onSuccess: (r) => {
        reset();
        sayQueued(`${subscriptionsText(r.monitored)} monitored`, r);
        onSaved?.(r);
      },
    },
  );
  return {
    later,
    setPolicy: (k: Later) => {
      begin();
      setPolicy(k);
    },
    on,
    set: (rows: readonly Subscription[], value: boolean) => {
      begin(rows);
      setChanged(new Map([...changed, ...rows.map((s) => [s.id, value] as const)]));
    },
    monitored,
    excluded: decided.filter((s) => !on(s)).length,
    foundSince: subscriptions.length - decided.length,
    waiting,
    dirty:
      waiting > 0 ||
      later !== c.newSubscriptions ||
      subscriptions.some((s) => on(s) !== s.isSelected),
    save: (sync: readonly string[]) => save.mutate(sync),
    saving: save.isPending,
  };
}
export type Choice = ReturnType<typeof useChoice>;

/** Each connection is asked for on its own, so that one refusal does not stop the other. */
export async function requestSyncs(
  r: Pick<EstateRepository, "requestSync">,
  ids: readonly string[],
): Promise<Pick<SavedChoice, "queued" | "failed">> {
  const queued: string[] = [];
  const failed: SavedChoice["failed"] = [];
  for (const connectionId of ids)
    try {
      await r.requestSync(connectionId);
      queued.push(connectionId);
    } catch (e) {
      failed.push({ connectionId, error: e instanceof Error ? e.message : String(e) });
    }
  return { queued, failed };
}

/** Never "synced": the job is only queued. */
export function sayQueued(what: string, r: Pick<SavedChoice, "queued" | "failed">) {
  if (r.failed.length)
    toast.warning(`${what}, but not every sync was queued`, {
      description: r.failed.map((f) => f.error).join(" "),
    });
  else toast.success(what, { description: r.queued.length ? "The sync is queued." : undefined });
}

function ChoiceForm({
  connection: c,
  subscriptions,
  elsewhere,
  names,
  running,
}: {
  connection: Connection;
  subscriptions: Subscription[];
  elsewhere: ReadonlyMap<string, ReadElsewhere>;
  names: ReadonlyMap<string, string>;
  running: boolean;
}) {
  const can = useCan();
  const choice = useChoice(c, subscriptions);
  const { monitored, dirty, saving } = choice;
  /** Nothing was ever read, so the first synchronization can follow from here. */
  const first = !c.lastSuccessfulSyncAt && c.status !== "disabled" && can("sync.trigger");
  const busy = saving || running;
  return (
    <form
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        choice.save(first ? [c.id] : []);
      }}
    >
      <ChoiceFields connection={c} {...{ choice, subscriptions, elsewhere, names }} />
      {running && <RunningNote />}
      <div className="flex flex-wrap items-center gap-2">
        {first && monitored.length > 0 ? (
          <>
            <Button type="submit" disabled={busy}>
              {saving ? "Saving…" : "Save & Sync"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy || !dirty}
              onClick={() => choice.save([])}
            >
              Save only
            </Button>
          </>
        ) : (
          <Button type="submit" size="sm" disabled={busy || !dirty}>
            {saving ? "Saving…" : "Save choice"}
          </Button>
        )}
        {!first && dirty && monitored.length > 0 && (
          <span className="text-xs text-muted-foreground">Applies from the next sync on.</span>
        )}
      </div>
    </form>
  );
}

/** Which subscriptions are read, and what happens with those found later. */
export function ChoiceFields({
  connection: c,
  choice,
  subscriptions,
  elsewhere,
  names,
}: {
  connection: Connection;
  choice: Choice;
  subscriptions: readonly Subscription[];
  elsewhere: ReadonlyMap<string, ReadElsewhere>;
  names: ReadonlyMap<string, string>;
}) {
  const id = useId();
  const [filter, setFilter] = useState("");
  const { monitored, waiting, foundSince, later, saving } = choice;
  const needle = filter.trim().toLowerCase();
  const visible = needle
    ? subscriptions.filter(
        (s) =>
          s.displayName.toLowerCase().includes(needle) ||
          s.externalId.toLowerCase().includes(needle),
      )
    : subscriptions;
  /** Read through another connection of the client; the database refuses to read it twice. */
  const twice = (s: Subscription) => elsewhere.get(s.externalId.toLowerCase());
  const setAll = (value: boolean) =>
    choice.set(
      visible.filter((s) => !value || s.isSelected || !twice(s)),
      value,
    );
  return (
    <>
      <fieldset disabled={saving} className="grid min-w-0 gap-3">
        <legend className="sr-only">Monitored subscriptions</legend>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 aria-hidden className="text-sm font-semibold">
            Subscriptions{" "}
            <span className="font-normal text-muted-foreground">
              {monitored.length} of {subscriptions.length} selected
            </span>
          </h3>
          <p aria-live="polite" className="sr-only">
            {monitored.length} of {subscriptions.length} selected
          </p>
          {subscriptions.length > 1 && (
            <span className="flex gap-1">
              <Button type="button" size="xs" variant="ghost" onClick={() => setAll(true)}>
                {needle ? "Select shown" : "Select all"}
              </Button>
              <Button type="button" size="xs" variant="ghost" onClick={() => setAll(false)}>
                {needle ? "Clear shown" : "Clear"}
              </Button>
            </span>
          )}
        </div>
        {waiting > 0 && (
          <p role="status" className="text-xs text-warning" data-testid="subscriptions-waiting">
            {waiting === subscriptions.length
              ? `${subscriptionsText(waiting)} found. Nothing is read before you choose.`
              : `${subscriptionsText(waiting, "new")} ${waiting === 1 ? "waits" : "wait"} for your choice.`}
          </p>
        )}
        {foundSince > 0 && (
          <p role="status" className="text-xs text-warning" data-testid="subscriptions-found-since">
            {subscriptionsText(foundSince)} {foundSince === 1 ? "was" : "were"} found while you were
            choosing. {foundSince === 1 ? "It stays" : "They stay"} as listed unless you select{" "}
            {foundSince === 1 ? "it" : "them"}.
          </p>
        )}
        {subscriptions.length >= FILTER_FROM && (
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              aria-label="Filter by name or subscription ID"
              placeholder="Filter by name or subscription ID"
              className="pl-8"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              // Enter in the filter must not save the choice.
              onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
            />
          </div>
        )}
        <ul className="max-h-96 divide-y overflow-y-auto rounded-md border">
          {visible.map((s) => (
            <Row
              key={s.id}
              subscription={s}
              connection={c}
              checked={choice.on(s)}
              elsewhere={twice(s)}
              names={names}
              // While all of them wait, the line above says it once.
              isNew={s.choice === "waiting" && waiting < subscriptions.length}
              onChange={(v) => choice.set([s], v)}
            />
          ))}
          {visible.length === 0 && (
            <li className="p-3 text-xs text-muted-foreground">No subscription matches.</li>
          )}
        </ul>
        <TenantNotNamed connection={c} subscriptions={subscriptions} />
        {monitored.length === 0 && (
          <p role="status" className="text-xs text-warning">
            Nothing is selected, so nothing is read through this connection.
          </p>
        )}
      </fieldset>
      <fieldset disabled={saving} className="@container min-w-0">
        <legend className="sr-only">New subscriptions</legend>
        <h3 aria-hidden className="mb-2 text-sm font-semibold">
          New subscriptions
        </h3>
        <div className="grid gap-3 @lg:grid-cols-2">
          {(["ask", "include"] as const).map((k) => (
            <OptionCard
              key={k}
              name={`${id}-later`}
              checked={later === k}
              onSelect={() => choice.setPolicy(k)}
              icon={k === "ask" ? ShieldQuestion : RefreshCw}
              title={LATER[k].title}
              description={LATER[k].text}
            />
          ))}
        </div>
      </fieldset>
    </>
  );
}

interface Seen {
  decisions: Record<string, SubscriptionDecision>;
  later: Later;
}

export function RunningNote() {
  return (
    <p role="status" className="text-xs text-warning">
      A sync with the earlier choice is running. This one can be saved when it has finished.
    </p>
  );
}

function Row({
  subscription: s,
  connection,
  checked,
  elsewhere,
  names,
  isNew,
  onChange,
}: {
  subscription: Subscription;
  connection: Connection;
  checked: boolean;
  isNew: boolean;
  elsewhere: ReadElsewhere | undefined;
  names: ReadonlyMap<string, string>;
  onChange: (checked: boolean) => void;
}) {
  const id = `sub-${s.id}`;
  return (
    <li className="flex min-h-10 min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2">
      <Checkbox
        id={id}
        checked={checked}
        disabled={!!elsewhere && !checked}
        onCheckedChange={(v) => onChange(v === true)}
        aria-describedby={`${id}-more`}
      />
      <label htmlFor={id} className="min-w-0 font-medium wrap-anywhere max-sm:flex-1">
        {s.displayName}
      </label>
      <span id={`${id}-more`} className="contents">
        {s.state?.trim().toLowerCase() !== "enabled" && <SubscriptionStateBadge state={s.state} />}
        {isNew && <Badge variant="warning">New</Badge>}
        {s.isSelected && s.choice === "automatic" && (
          <Badge variant="muted">Added automatically</Badge>
        )}
        {/* On a phone the ID has a line of its own, so the name keeps the room next to the box. */}
        <code className="min-w-0 text-xs break-all text-muted-foreground max-sm:basis-full max-sm:pl-6">
          {s.externalId}
        </code>
        {elsewhere && (
          <span className="basis-full pl-6 text-xs text-warning">
            {elsewhereText(
              elsewhere,
              names.get(elsewhere.connectionId) ?? "another connection",
              checked,
            )}
          </span>
        )}
      </span>
      <SubscriptionMore subscription={s} connection={connection} className="max-sm:pl-6" />
    </li>
  );
}

/** The way to what was read of a subscription, and whether Azure named its tenant. */
function SubscriptionMore({
  subscription: s,
  connection: c,
  className,
}: {
  subscription: Subscription;
  connection: Connection;
  className?: string;
}) {
  const can = useCan();
  const open = useOpenResources();
  return (
    <>
      {s.lastSyncAt && can("inventory.view") && (
        <button
          type="button"
          className={cn(
            "rounded-sm text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-8",
            className,
          )}
          aria-label={`Resource groups and resources of ${s.displayName}`}
          onClick={() => open(s.clientId, s.id)}
        >
          Resources
        </button>
      )}
      {subscriptionTenant(s, c) === "another" && (
        <span className="basis-full text-xs text-warning" data-testid="another-tenant">
          Azure now names another tenant: <span className="font-mono break-all">{s.tenantId}</span>.
          It is not read through this connection.
        </span>
      )}
    </>
  );
}

/** Said once for all of them; what Azure did not name is not assumed. */
function TenantNotNamed({
  connection: c,
  subscriptions,
}: {
  connection: Connection;
  subscriptions: readonly Subscription[];
}) {
  const n = subscriptions.filter((s) => subscriptionTenant(s, c) === "not_named").length;
  if (!n || c.isSynthetic) return null;
  return (
    <p className="text-xs text-muted-foreground" data-testid="tenant-not-confirmed">
      Tenant not confirmed: Azure has not named it for {subscriptionsText(n)} yet. The next sync
      reads it.
    </p>
  );
}

export function ChoiceBadge({ subscription: s }: { subscription: Subscription }) {
  if (s.choice === "waiting") return <Badge variant="warning">{monitoredText(s)}</Badge>;
  if (!s.isSelected) return <Badge variant="muted">{monitoredText(s)}</Badge>;
  return s.choice === "automatic" ? <Badge variant="muted">Added automatically</Badge> : null;
}

function ReadOnlyList({
  connection: c,
  subscriptions,
}: {
  connection: Connection;
  subscriptions: Subscription[];
}) {
  return (
    <>
      <ul className="grid gap-1.5">
        {subscriptions.map((s) => (
          <li key={s.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-medium wrap-anywhere">{s.displayName}</span>
            <ChoiceBadge subscription={s} />
            {s.state?.trim().toLowerCase() !== "enabled" && (
              <SubscriptionStateBadge state={s.state} />
            )}
            <code className="min-w-0 text-xs break-all text-muted-foreground">{s.externalId}</code>
            <SubscriptionMore subscription={s} connection={c} />
          </li>
        ))}
      </ul>
      <TenantNotNamed connection={c} subscriptions={subscriptions} />
      {!c.isSynthetic && (
        <p className="text-xs text-muted-foreground">
          New subscriptions: {LATER[c.newSubscriptions].title.toLowerCase()}. An owner or
          administrator can change this.
        </p>
      )}
    </>
  );
}

/** Asks Azure for the list again, and for nothing else. */
export function LookAgain({
  connection: c,
  state,
}: {
  connection: Connection;
  state: ConnectionSyncState | undefined | null;
}) {
  const can = useCan();
  const look = useRepoMutation((r) => r.requestSync(c.id, "validate"), {
    success: "Queued. The list is refreshed when it is done",
    invalidate: ["sync-jobs", "sync-states"],
  });
  if (c.isSynthetic || c.status === "disabled" || !can("sync.trigger")) return null;
  const job = state?.active.find((j) => j.kind === "validate");
  const running = !!job;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={look.isPending || !state || running}
        onClick={() => look.mutate(undefined)}
      >
        Look for subscriptions
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {state === null
          ? "Current syncs could not be loaded. Reload the page."
          : !job
            ? "Reads only the list."
            : job.status === "running"
              ? "Asking Azure for the list…"
              : "Queued. Azure is asked when the job starts."}
      </span>
    </div>
  );
}
