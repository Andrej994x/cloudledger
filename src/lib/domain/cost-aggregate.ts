import type {
  Client,
  CostGroupBy,
  CostRecord,
  CostRow,
  Environment,
  Project,
  Resource,
  Subscription,
} from "./types";

/**
 * In-memory equivalent of the `public.cost_summary` SQL function (same keys, labels,
 * filters, ordering and per-currency grouping). Used by the browser-local demo; an
 * integration test checks both implementations agree on the same data.
 */
export interface CostSummaryQuery {
  from: string;
  to: string;
  groupBy: CostGroupBy;
  clientId?: string | null;
  subscriptionId?: string | null;
  projectId?: string | null;
  environmentId?: string | null;
}

export interface CostContext {
  clients: ReadonlyMap<string, Pick<Client, "name">>;
  subscriptions: ReadonlyMap<string, Pick<Subscription, "displayName">>;
  resources: ReadonlyMap<string, CostResource>;
  projects: ReadonlyMap<string, Pick<Project, "name">>;
  environments: ReadonlyMap<string, Pick<Environment, "name">>;
}

type CostResource = Pick<Resource, "name" | "projectId" | "environmentId" | "category">;

function keyOf(c: CostRecord, r: CostResource | undefined, g: CostGroupBy): string {
  switch (g) {
    case "day":
      return c.usageDate;
    case "month":
      return c.usageDate.slice(0, 7);
    case "client":
      return c.clientId;
    case "subscription":
      return c.subscriptionId;
    case "resource_group":
      return c.resourceGroup ? c.resourceGroup.toLowerCase() : "(none)";
    case "resource":
      return c.resourceId ?? "(unattributed)";
    case "service":
      return c.serviceName;
    case "region":
      return c.region ?? "(none)";
    case "project":
      return r?.projectId ?? "(unassigned)";
    case "environment":
      return r?.environmentId ?? "(unassigned)";
    case "category":
      return r?.category ?? "(unattributed)";
    case "charge_type":
      return c.chargeType;
    default:
      return "total";
  }
}

function labelOf(c: CostRecord, key: string, ctx: CostContext, g: CostGroupBy): string | null {
  switch (g) {
    case "client":
      return ctx.clients.get(c.clientId)?.name ?? null;
    case "subscription":
      return ctx.subscriptions.get(c.subscriptionId)?.displayName ?? null;
    case "resource":
      return c.resourceId ? (ctx.resources.get(c.resourceId)?.name ?? null) : null;
    case "project":
      return ctx.projects.get(key)?.name ?? null;
    case "environment":
      return ctx.environments.get(key)?.name ?? null;
    case "resource_group":
      return c.resourceGroup;
    default:
      return null;
  }
}

/**
 * Exact integer micro-units of a decimal amount with at most six decimals (numeric(18, 6)).
 * Parsed from the decimal string, so no intermediate double rounding is involved.
 */
export function toMicros(amount: number): bigint {
  const [whole, frac = ""] = amount.toFixed(6).split(".");
  const negative = whole!.startsWith("-");
  const digits = BigInt(whole!.replace("-", "")) * 1_000_000n + BigInt(frac.padEnd(6, "0"));
  return negative ? -digits : digits;
}

/** The amount of `micros` micro-units, rounded once to the nearest double. */
export function fromMicros(micros: bigint): number {
  const negative = micros < 0n;
  const abs = negative ? -micros : micros;
  const text = `${abs / 1_000_000n}.${(abs % 1_000_000n).toString().padStart(6, "0")}`;
  return (negative ? -1 : 1) * Number(text);
}

export function summarizeCosts(
  records: readonly CostRecord[],
  ctx: CostContext,
  q: CostSummaryQuery,
): CostRow[] {
  // Amounts are accumulated in exact integer micro-units (BigInt), matching the numeric(18, 6)
  // arithmetic of the database: floating-point sums drift at the cent boundary, and a
  // Number of micro-units loses precision above 2^53 (F-511), so the order of records could
  // change the result.
  const groups = new Map<string, { row: CostRow; micros: bigint; resources: Set<string> }>();
  for (const c of records) {
    if (c.usageDate < q.from || c.usageDate > q.to) continue;
    if (q.clientId && c.clientId !== q.clientId) continue;
    if (q.subscriptionId && c.subscriptionId !== q.subscriptionId) continue;
    const r = c.resourceId ? ctx.resources.get(c.resourceId) : undefined;
    if (q.projectId && r?.projectId !== q.projectId) continue;
    if (q.environmentId && r?.environmentId !== q.environmentId) continue;
    const key = keyOf(c, r, q.groupBy);
    const id = `${key}\u0000${c.currency}`;
    let g = groups.get(id);
    if (!g) {
      g = {
        row: { key, label: null, currency: c.currency, amount: 0, resourceCount: 0 },
        micros: 0n,
        resources: new Set(),
      };
      groups.set(id, g);
    }
    g.micros += toMicros(c.cost);
    // SQL uses max(label): keep the lexicographically largest non-null label.
    const label = labelOf(c, key, ctx, q.groupBy);
    if (label !== null && (g.row.label === null || label > g.row.label)) g.row.label = label;
    if (c.resourceId) g.resources.add(c.resourceId);
  }
  return (
    [...groups.values()]
      .map(({ row, micros, resources }) => ({
        ...row,
        amount: fromMicros(micros),
        resourceCount: resources.size,
      }))
      // Same total order as the database function: key, then currency.
      .sort((a, b) =>
        a.key < b.key
          ? -1
          : a.key > b.key
            ? 1
            : a.currency < b.currency
              ? -1
              : a.currency > b.currency
                ? 1
                : 0,
      )
  );
}
