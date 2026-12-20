import {
  CAPABILITIES,
  type Capability,
  type CapabilityState,
  type CapabilityStatus,
} from "@/lib/domain/types";
import { API_VERSIONS, RG_QUERIES, type AzureReader } from "./client";
import { AzureApiError, IncompleteResultError } from "./transport";

/** At most this many subscriptions are probed per capability (cost and rate limits). */
export const PROBE_SUBSCRIPTION_LIMIT = 3;
const ACTIVITY_PROBE_MS = 60 * 60 * 1000;

export type ConnectionCheck = Record<Capability, CapabilityStatus>;

type Outcome =
  | { ok: true }
  | { ok: false; status: CapabilityState; message: string; authenticationFailed?: boolean };

const ROLE_HINT: Partial<Record<Capability, string>> = {
  costs: "Assign the Cost Management Reader role on the subscription.",
};
const READER_HINT = "Assign the Reader role on the subscription.";
const AVAILABLE_TEXT: Partial<Record<Capability, string>> = {};

/** Resource Graph tables read by the synchronization, one per capability (same queries). */
const GRAPH_PROBES: [Capability, string][] = [
  ["inventory", RG_QUERIES.resources],
  ["resource_health", RG_QUERIES.health],
  ["service_health", RG_QUERIES.serviceHealth],
  ["defender", RG_QUERIES.defender],
  ["advisor", RG_QUERIES.advisor],
  ["secure_score", RG_QUERIES.secureScores],
];

function outcomeOf(e: unknown): Outcome {
  // An incomplete result still proves the read is permitted.
  if (e instanceof IncompleteResultError) return { ok: true };
  if (e instanceof AzureApiError)
    return {
      ok: false,
      status: e.capabilityStatus,
      message: e.message,
      authenticationFailed: e.status === 401,
    };
  return { ok: false, status: "error", message: "The check could not be completed" };
}

async function attempt(fn: () => Promise<unknown>): Promise<Outcome> {
  try {
    await fn();
    return { ok: true };
  } catch (e) {
    return outcomeOf(e);
  }
}

function hint(cap: Capability, status: CapabilityState) {
  return status === "missing_permission" ? ` ${ROLE_HINT[cap] ?? READER_HINT}` : "";
}

/** Combines the outcomes of one capability on several subscriptions; never guesses. */
function combine(cap: Capability, outcomes: Outcome[], checkedAt: string): CapabilityStatus {
  const failed = outcomes.filter((o): o is Extract<Outcome, { ok: false }> => !o.ok);
  const base = { checkedAt, source: "connection_check" as const };
  if (failed.length === 0)
    return {
      ...base,
      status: "available",
      message: AVAILABLE_TEXT[cap] ?? "Read-only check succeeded.",
    };
  const first = failed[0]!;
  if (failed.length < outcomes.length)
    return {
      ...base,
      status: "partial",
      message: `Available on ${outcomes.length - failed.length} of ${outcomes.length} checked subscriptions; ${first.message}.${hint(cap, first.status)}`,
    };
  return { ...base, status: first.status, message: `${first.message}.${hint(cap, first.status)}` };
}

/**
 * Connect-time capability check (G-02, R10.2, R11.3): one cheap read-only request per
 * capability, using the same endpoints and permissions as the synchronization — Resource
 * Graph (POST query endpoint), Cost Management Query (POST query endpoint), the Activity Log
 * and metric definitions (GET). Nothing is written to Azure. A capability that cannot be
 * checked yet (no subscription or no resource visible) is reported as unknown, never as
 * available. Resource Graph only returns what the application may read, so "available" means
 * the read is permitted, not that every resource is visible.
 */
export async function probeCapabilities(
  reader: AzureReader,
  subscriptionIds: readonly string[],
  now: Date = new Date(),
): Promise<ConnectionCheck> {
  const checkedAt = now.toISOString();
  const unknown = (message: string): CapabilityStatus => ({
    status: "unknown",
    message,
    checkedAt,
    source: "connection_check",
  });
  if (subscriptionIds.length === 0) {
    const none = unknown("No enabled subscription is visible yet, so this could not be checked.");
    return Object.fromEntries(CAPABILITIES.map((c) => [c, none])) as ConnectionCheck;
  }
  const subs = subscriptionIds.slice(0, PROBE_SUBSCRIPTION_LIMIT);
  const sampled =
    subscriptionIds.length > subs.length
      ? ` Checked on ${subs.length} of ${subscriptionIds.length} subscriptions.`
      : "";
  const day = checkedAt.slice(0, 10);
  const hourAgo = new Date(now.getTime() - ACTIVITY_PROBE_MS).toISOString();

  let sampleResource: string | null = null;
  const graph = Promise.all(
    GRAPH_PROBES.map(async ([cap, query]) => {
      const outcome = await attempt(async () => {
        const read = await reader.resourceGraph<{ id?: unknown }>(`${query}\n| take 1`, subs, 1);
        if (cap === "inventory" && typeof read.rows[0]?.id === "string")
          sampleResource = read.rows[0].id;
      });
      return [cap, combine(cap, [outcome], checkedAt)] as const;
    }),
  );
  const perSubscription = async (cap: Capability, fn: (sub: string) => Promise<unknown>) => {
    const outcomes: Outcome[] = [];
    for (const sub of subs) outcomes.push(await attempt(() => fn(sub)));
    return [cap, combine(cap, outcomes, checkedAt)] as const;
  };
  const [graphResults, costs, activity] = await Promise.all([
    graph,
    perSubscription("costs", (sub) => reader.dailyCosts(sub, day, day)),
    perSubscription("activity", (sub) => reader.activityLog(sub, hourAgo, checkedAt)),
  ]);

  // Metrics are read per resource; the probe needs one visible resource (from inventory).
  // Only a permission refusal is conclusive: the sampled resource type may not emit metrics.
  const resource = sampleResource as string | null;
  const metricOutcome = resource
    ? await attempt(() =>
        reader.armGet(
          `${resource}/providers/Microsoft.Insights/metricDefinitions`,
          API_VERSIONS.metrics,
        ),
      )
    : null;
  const metrics: CapabilityStatus = !metricOutcome
    ? unknown("No resource is visible yet; metric access is checked during synchronization.")
    : metricOutcome.ok ||
        metricOutcome.authenticationFailed ||
        metricOutcome.status === "missing_permission"
      ? combine("metrics", [metricOutcome], checkedAt)
      : unknown(
          "Metric access could not be confirmed on a sample resource; it is checked during synchronization.",
        );

  const out = Object.fromEntries([...graphResults, costs, activity]) as Partial<ConnectionCheck>;
  out.metrics = metrics;
  // C2–C6 capabilities are not probed (no extra requests at connect time; Reader sufficiency is
  // confirmed by the first synchronization, D-09).
  for (const cap of CAPABILITIES) out[cap] ??= unknown("Checked during the first synchronization.");
  for (const cap of CAPABILITIES) {
    const entry = out[cap]!;
    if (sampled && entry.status !== "unknown") entry.message = `${entry.message}${sampled}`;
  }
  return out as ConnectionCheck;
}
