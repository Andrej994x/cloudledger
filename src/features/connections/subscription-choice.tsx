"use client";

import { ArrowLeft, ArrowRight, Search } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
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
  useSyncStates,
  useWorkspaceKey,
} from "@/lib/data/hooks";
import { CHOICE_CHANGED } from "@/lib/data/repository";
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
import { syncStateOf } from "./job-state";
import { Mono, ReviewRows } from "./wizard-parts";

const FILTER_FROM = 9;
type Later = Connection["newSubscriptions"];
const LATER: Record<Later, { title: string; text: string }> = {
  ask: {
    title: "Require approval",
    text: "A subscription found later is listed here and nothing is read from it until somebody approves it. Those who manage the connection get a notification.",
  },
  include: {
    title: "Monitor automatically",
    text: "Every subscription the application can read later is included at the next synchronization, without asking. Those who manage the connection get a notification.",
  },
};

/** What was saved, for the step that follows. */
export interface SavedChoice {
  monitored: number;
  syncQueued: boolean;
}

/** What follows from a saved choice, for the end of a wizard. */
export const savedText = (s: SavedChoice): string =>
  s.monitored === 0
    ? "No subscription is monitored, so nothing is read. You can change this on the connection."
    : `${subscriptionsText(s.monitored)} monitored. ${
        s.syncQueued
          ? "The first synchronization is queued. Large tenants can take several minutes."
          : "Select Sync now on the connection to start the first synchronization."
      }`;

/** What a wizard adds to the review before the first synchronization. */
export interface ReviewFacts {
  client: string;
  /** What happens with Microsoft Graph for this client, in a few words. */
  graph: ReactNode;
}
/** The two steps of the choice in a wizard. */
export type ChoiceStage = "scope" | "review";

/**
 * The subscriptions of one Azure connection: which are read, and what happens with those found
 * later. Used when a connection is made and, later, in its details. Reads what is stored; asking
 * Azure again is a job of its own.
 */
export function SubscriptionChoice({
  connectionId,
  clientId,
  state,
  manageable,
  onSaved,
  review,
  onStage,
}: {
  connectionId: string;
  clientId: string;
  /** Jobs of the connection; undefined while they are not known. */
  state: ConnectionSyncState | undefined;
  manageable: boolean;
  onSaved?: (saved: SavedChoice) => void;
  /** Set in a wizard: the choice is shown once more, with everything else, before it is saved. */
  review?: ReviewFacts;
  onStage?: (stage: ChoiceStage) => void;
}) {
  const [reviewing, setReviewing] = useState(false);
  const stage = (next: boolean) => {
    setReviewing(next);
    onStage?.(next ? "review" : "scope");
  };
  const connections = useConnections(clientId);
  const subscriptions = useSubscriptions(clientId);
  const connection = connections.data?.find((c) => c.id === connectionId);
  const error = connections.error ?? subscriptions.error;
  // What is already on the screen stays there when a later refresh fails.
  if (error && !(connection && subscriptions.data))
    return (
      <ErrorState
        error={error}
        onRetry={() => void Promise.all([connections.refetch(), subscriptions.refetch()])}
      />
    );
  if (!connection || !subscriptions.data) return <LoadingBlock rows={3} />;
  const mine = subscriptions.data
    .filter((s) => s.connectionId === connectionId)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  return (
    <div className="grid gap-3 text-sm">
      {mine.length === 0 ? (
        <p className="text-muted-foreground">
          No subscription is stored for this connection. Either Azure returned none, or the list was
          not read yet. The application needs the {AZURE_ROLES.reader.role} role on each
          subscription to monitor; after it is assigned, look again.
        </p>
      ) : manageable ? (
        <ChoiceForm
          connection={connection}
          subscriptions={mine}
          elsewhere={readElsewhere(subscriptions.data, connection)}
          names={new Map(connections.data?.map((c) => [c.id, c.displayName]))}
          running={!!state?.active.some((j) => j.status === "running" && j.kind !== "validate")}
          onSaved={onSaved}
          review={review}
          reviewing={reviewing}
          onReview={stage}
        />
      ) : (
        <ReadOnlyList connection={connection} subscriptions={mine} />
      )}
      {!reviewing && <LookAgain connection={connection} state={state} />}
    </div>
  );
}

/** The choice inside a wizard, which has no page around it that follows the jobs. */
export function SubscriptionChoiceStep(props: {
  connectionId: string;
  clientId: string;
  onSaved?: (saved: SavedChoice) => void;
  review: ReviewFacts;
  onStage?: (stage: ChoiceStage) => void;
}) {
  const states = useSyncStates(props.clientId);
  return (
    <SubscriptionChoice
      {...props}
      state={states.data && syncStateOf(states.data, props.connectionId)}
      manageable
    />
  );
}

function ChoiceForm({
  connection: c,
  subscriptions,
  elsewhere,
  names,
  running,
  onSaved,
  review,
  reviewing,
  onReview,
}: {
  connection: Connection;
  subscriptions: Subscription[];
  elsewhere: ReadonlyMap<string, ReadElsewhere>;
  names: ReadonlyMap<string, string>;
  /** Data is read now. The choice holds for a whole run, so it cannot change meanwhile. */
  running: boolean;
  onSaved?: (saved: SavedChoice) => void;
  review: ReviewFacts | undefined;
  reviewing: boolean;
  onReview: (reviewing: boolean) => void;
}) {
  const id = useId();
  const can = useCan();
  /** Only what the person changed; everything else follows the stored rows. */
  const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [policy, setPolicy] = useState<Later | null>(null);
  /**
   * The stored choice when the person began to change it, or went to the review. Sent along, so
   * that a choice somebody else saved since then is not overwritten, even when the list on the
   * screen was refreshed.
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
  const [filter, setFilter] = useState("");
  const later = policy ?? c.newSubscriptions;
  const on = (s: Subscription) => changed.get(s.id) ?? s.isSelected;
  /** What is monitored once this is saved, those included automatically since then too. */
  const monitored = subscriptions.filter(on);
  /**
   * What this choice decides: the list the person began with. One that was found since then is
   * decided only when they changed it themselves; otherwise it stays as it is.
   */
  const decided = subscriptions.filter((s) => !began || s.id in began.decisions);
  const foundSince = subscriptions.length - decided.length;
  const { waiting } = subscriptionCounts(subscriptions);
  const dirty =
    waiting > 0 ||
    later !== c.newSubscriptions ||
    subscriptions.some((s) => on(s) !== s.isSelected);
  /** Nothing was ever read, so the first synchronization can follow from here. */
  const first = !c.lastSuccessfulSyncAt && c.status !== "disabled" && can("sync.trigger");

  const save = useRepoMutation(
    async (r, sync: boolean): Promise<SavedChoice & { syncError?: string }> => {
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
          onReview(false);
        }
        throw e;
      }
      const saved = { monitored: monitored.length, syncQueued: false };
      if (!sync || monitored.length === 0) return saved;
      try {
        await r.requestSync(c.id);
        return { ...saved, syncQueued: true };
      } catch (e) {
        // The choice is saved either way; only the synchronization has to be asked for again.
        return { ...saved, syncError: e instanceof Error ? e.message : String(e) };
      }
    },
    {
      invalidate: ["subscriptions", "connections", "sync-jobs", "sync-states"],
      onSuccess: (r) => {
        reset();
        if (r.syncError)
          toast.warning("Choice saved, but no synchronization was queued", {
            description: r.syncError,
          });
        else
          toast.success("Choice saved", {
            description: r.syncQueued
              ? "The first synchronization is queued."
              : `${subscriptionsText(r.monitored)} monitored.`,
          });
        onSaved?.({ monitored: r.monitored, syncQueued: r.syncQueued });
      },
    },
  );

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
  const setAll = (value: boolean) => {
    const rows = visible.filter((s) => !value || s.isSelected || !twice(s));
    begin(rows);
    setChanged(new Map([...changed, ...rows.map((s) => [s.id, value] as const)]));
  };
  const busy = save.isPending || running;

  if (review && reviewing)
    return (
      <ChoiceReview
        connection={c}
        facts={review}
        monitored={monitored}
        excluded={decided.filter((s) => !on(s)).length}
        foundSince={foundSince}
        later={later}
        pending={save.isPending}
        running={running}
        canSync={first}
        onBack={() => onReview(false)}
        onSave={(sync) => save.mutate(sync)}
      />
    );

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (review) {
          begin();
          onReview(true);
        } else save.mutate(first);
      }}
    >
      {waiting > 0 && (
        <p
          role="status"
          className="rounded-md border border-warning/40 bg-warning-soft p-3"
          data-testid="subscriptions-waiting"
        >
          <span className="font-medium">
            {waiting === subscriptions.length
              ? `Azure returned ${subscriptionsText(waiting)}. Choose what to monitor.`
              : `${subscriptionsText(waiting, "new")} ${waiting === 1 ? "waits" : "wait"} for your choice.`}
          </span>{" "}
          <span className="text-muted-foreground">
            Until then only the list is stored: name, ID, state and tenant.
          </span>
        </p>
      )}
      {foundSince > 0 && (
        <p role="status" className="rounded-md border p-3" data-testid="subscriptions-found-since">
          {subscriptionsText(foundSince)} {foundSince === 1 ? "was" : "were"} found while you were
          choosing. {foundSince === 1 ? "It stays" : "They stay"} as listed unless you select{" "}
          {foundSince === 1 ? "it" : "them"}.
        </p>
      )}
      <fieldset disabled={save.isPending} className="grid min-w-0 gap-3">
        <legend className="mb-2 font-medium">Monitored subscriptions</legend>
        <p className="text-xs text-muted-foreground">
          Only the ones you select are read. Excluding one keeps the data already read and stops
          updating it.
        </p>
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p aria-live="polite" className="text-xs">
            <strong>{monitored.length}</strong> of {subscriptions.length} selected
          </p>
          {subscriptions.length > 1 && (
            <span className="flex gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setAll(true)}>
                {needle ? "Select shown" : "Select all"}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setAll(false)}>
                {needle ? "Clear shown" : "Clear"}
              </Button>
            </span>
          )}
        </div>
        <ul className="grid max-h-96 gap-1.5 overflow-y-auto">
          {visible.map((s) => (
            <Row
              key={s.id}
              subscription={s}
              checked={on(s)}
              elsewhere={twice(s)}
              names={names}
              onChange={(v) => {
                begin([s]);
                setChanged(new Map(changed).set(s.id, v));
              }}
            />
          ))}
          {visible.length === 0 && (
            <li className="text-xs text-muted-foreground">No subscription matches.</li>
          )}
        </ul>
      </fieldset>
      <fieldset disabled={save.isPending} className="grid min-w-0 gap-2">
        <legend className="mb-2 font-medium">Subscriptions found later</legend>
        {(["ask", "include"] as const).map((k) => (
          <label
            key={k}
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-md border p-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
              later === k && "border-primary bg-primary/5",
            )}
          >
            <input
              type="radio"
              name={`${id}-later`}
              className="mt-0.5 size-4 shrink-0 accent-primary outline-none"
              checked={later === k}
              onChange={() => {
                begin();
                setPolicy(k);
              }}
            />
            <span className="min-w-0">
              <span className="block font-medium">{LATER[k].title}</span>
              <span className="block text-xs text-muted-foreground">{LATER[k].text}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {monitored.length === 0 && dirty && (
        <p role="status" className="text-xs text-warning">
          Nothing is selected, so nothing will be read through this connection.
        </p>
      )}
      {running && <RunningNote />}
      <div className="flex flex-wrap items-center gap-2">
        {review ? (
          <Button type="submit">
            Continue to review <ArrowRight aria-hidden />
          </Button>
        ) : first && monitored.length > 0 ? (
          <>
            <Button type="submit" disabled={busy}>
              {save.isPending ? "Saving…" : "Save and start the first synchronization"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy || !dirty}
              onClick={() => save.mutate(false)}
            >
              Save only
            </Button>
          </>
        ) : (
          <Button type="submit" size="sm" disabled={busy || !dirty}>
            {save.isPending ? "Saving…" : "Save choice"}
          </Button>
        )}
        {!first && dirty && monitored.length > 0 && (
          <span className="text-xs text-muted-foreground">
            Applies from the next synchronization on.
          </span>
        )}
      </div>
    </form>
  );
}

interface Seen {
  decisions: Record<string, SubscriptionDecision>;
  later: Later;
}

function RunningNote() {
  return (
    <p role="status" className="text-xs text-warning">
      A synchronization of this connection is running with the earlier choice. This one can be saved
      when it has finished.
    </p>
  );
}

const REVIEW_NAMES = 10;

/** Everything that was decided, before anything of a subscription is read. */
function ChoiceReview({
  connection: c,
  facts,
  monitored,
  excluded,
  foundSince,
  later,
  pending,
  running,
  canSync,
  onBack,
  onSave,
}: {
  connection: Connection;
  facts: ReviewFacts;
  monitored: Subscription[];
  excluded: number;
  /** Found after the person began to choose: not part of this choice. */
  foundSince: number;
  later: Later;
  pending: boolean;
  running: boolean;
  canSync: boolean;
  onBack: () => void;
  onSave: (sync: boolean) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // The form that held the focus is gone; the reader continues at the review.
  useEffect(() => heading.current?.focus(), []);
  const sync = canSync && monitored.length > 0;
  const unnamed = monitored.filter((s) => subscriptionTenant(s, c) !== "confirmed").length;
  const rows: [string, ReactNode][] = [
    ["Client", facts.client],
    ["Azure connection", c.displayName],
    ["Directory (tenant) ID", <Mono key="t">{c.externalTenantId ?? "Not known"}</Mono>],
    ["Application (client) ID", <Mono key="a">{c.applicationId ?? "CloudLedger's own"}</Mono>],
    [
      `Monitored subscriptions (${monitored.length})`,
      monitored.length === 0 ? (
        "None. Nothing will be read."
      ) : (
        <ul key="m" className="grid gap-0.5">
          {monitored.slice(0, REVIEW_NAMES).map((s) => (
            <li key={s.id}>{s.displayName}</li>
          ))}
          {monitored.length > REVIEW_NAMES && (
            <li className="text-muted-foreground">and {monitored.length - REVIEW_NAMES} more</li>
          )}
        </ul>
      ),
    ],
    ["Not monitored", excluded === 0 ? "None" : `${excluded}, nothing is read from them`],
    ...(foundSince > 0
      ? ([
          ["Found meanwhile", `${foundSince}, not part of this choice. Go back to see the list.`],
        ] as [string, ReactNode][])
      : []),
    ["Subscriptions found later", LATER[later].title],
    ["Microsoft Graph", facts.graph],
  ];
  return (
    <div className="grid gap-4" data-testid="choice-review">
      <div>
        <h3 ref={heading} tabIndex={-1} className="font-medium outline-none">
          Review before the first synchronization
        </h3>
        <p className="text-xs text-muted-foreground">
          The connection, its encrypted secret and the list of subscriptions are stored. This choice
          is not saved yet, and no data of a subscription was collected.
        </p>
      </div>
      <ReviewRows rows={rows} />
      {unnamed > 0 && (
        <p className="text-xs text-muted-foreground">
          Azure did not name the tenant of {subscriptionsText(unnamed)}. It is shown as not
          confirmed until Azure does.
        </p>
      )}
      {running && <RunningNote />}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="ghost" disabled={pending} onClick={onBack}>
          <ArrowLeft aria-hidden /> Back
        </Button>
        {sync && (
          <Button type="button" disabled={pending || running} onClick={() => onSave(true)}>
            {pending ? "Saving…" : "Save and start the first synchronization"}
          </Button>
        )}
        <Button
          type="button"
          variant={sync ? "outline" : "default"}
          disabled={pending || running}
          onClick={() => onSave(false)}
        >
          {!sync && pending ? "Saving…" : sync ? "Save only" : "Save choice"}
        </Button>
      </div>
    </div>
  );
}

function Row({
  subscription: s,
  checked,
  elsewhere,
  names,
  onChange,
}: {
  subscription: Subscription;
  checked: boolean;
  elsewhere: ReadElsewhere | undefined;
  names: ReadonlyMap<string, string>;
  onChange: (checked: boolean) => void;
}) {
  const id = `sub-${s.id}`;
  return (
    <li className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 pointer-coarse:min-h-10">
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
        <SubscriptionStateBadge state={s.state} />
        <ChoiceBadge subscription={s} />
        <code className="min-w-0 text-xs break-all text-muted-foreground">{s.externalId}</code>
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
    </li>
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
            <code className="min-w-0 text-xs break-all text-muted-foreground">{s.externalId}</code>
          </li>
        ))}
      </ul>
      {!c.isSynthetic && (
        <p className="text-xs text-muted-foreground">
          Subscriptions found later: {LATER[c.newSubscriptions].title.toLowerCase()}. An owner or
          administrator can change what is monitored.
        </p>
      )}
    </>
  );
}

/** Asks Azure for the list again, and for nothing else. */
function LookAgain({
  connection: c,
  state,
}: {
  connection: Connection;
  state: ConnectionSyncState | undefined;
}) {
  const can = useCan();
  const look = useRepoMutation((r) => r.requestSync(c.id, "validate"), {
    success: "Looking for subscriptions. The list is refreshed when it is done",
    invalidate: ["sync-jobs", "sync-states"],
  });
  if (c.isSynthetic || c.status === "disabled" || !can("sync.trigger")) return null;
  const running = !!state?.active.some((j) => j.kind === "validate");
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
        {running
          ? "Asking Azure for the list. It is refreshed here when the job is done."
          : "Reads only the list, no data of a subscription."}
      </span>
    </div>
  );
}
