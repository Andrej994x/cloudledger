"use client";

import { useRepoQuery } from "@/lib/data/hooks";
import { useWorkspace } from "@/lib/data/workspace-context";
import type { CostReadSummary } from "@/lib/domain/cost-read";
import { startOfMonth, todayISO } from "@/lib/domain/dates";
import type { CurrencyTotals } from "@/lib/domain/costs";
import { sourceReads } from "@/lib/domain/read-status";
import type { Capability, Client } from "@/lib/domain/types";
import {
  ACTIVE_FINDING_STATUSES,
  ACTIVE_RECOMMENDATION_STATUSES,
} from "@/features/shared/insights";
import { costReadForScope } from "@/features/shared/cost-read";
import { tileCount, type TileCount } from "@/features/shared/tile-count";

export interface ClientStats {
  resources: number;
  connections: number;
  /** The last read was incomplete or failed; a disconnected or new connection is not one of them. */
  attentionConnections: number;
  /** How old the numbers of the client are; null when nothing was read completely yet. */
  age: DataAge | null;
  /** Shown as a number although a connection or the latest attempt did not read it completely. */
  incomplete: string[];
  openFindings: number;
  /** Findings of the two highest severities Microsoft returned. */
  severeFindings: number;
  openRecommendations: number;
  /** Month-to-date spend per currency; empty when no cost data exists. */
  monthToDate: CurrencyTotals;
  /** The same counts as shown: a source that was not read gives a word, never 0 (C7.3). */
  shown: { resources: TileCount; findings: TileCount; recommendations: TileCount };
  /** Whether the client's costs were completely read (F-01): an empty total is not "no spend". */
  costRead: CostReadSummary;
}

export interface DataAge {
  /** The oldest of the last complete reads behind the numbers. */
  oldest: string;
  /** Sources whose last complete read is older than the organization's threshold. */
  stale: string[];
  sources: number;
}

/** The sources of the numbers on a client card, as the card calls them. */
const CARD_SOURCES: readonly (readonly [Capability, string])[] = [
  ["costs", "spend"],
  ["inventory", "resources"],
  ["defender", "Defender findings"],
];

/** The counts on a card that do not cover everything, by name; the words of the others say it. */
export function incompleteCounts(shown: Pick<ClientStats["shown"], "resources" | "findings">) {
  return (
    [
      ["resources", shown.resources],
      ["Defender findings", shown.findings],
    ] as const
  )
    .filter(
      ([, t]) =>
        /^\d/.test(t.value ?? "") &&
        t.reads?.some((r) => r.state !== "complete" && (r.state !== "stale" || !!r.reason)),
    )
    .map(([name]) => name);
}

export function dataAge(
  connections: Parameters<typeof sourceReads>[0],
  now: Date,
  staleAfterHours: number,
): DataAge | null {
  const reads = CARD_SOURCES.map(([capability, name]) => ({
    name,
    reads: sourceReads(connections, capability, now, staleAfterHours),
  }));
  const at = reads
    .flatMap((x) => x.reads.flatMap((r) => (r.lastCompleteAt ? [r.lastCompleteAt] : [])))
    .sort();
  if (!at.length) return null;
  return {
    oldest: at[0]!,
    stale: reads.filter((x) => x.reads.some((r) => r.state === "stale")).map((x) => x.name),
    sources: reads.filter((x) => x.reads.some((r) => r.hasCompleteRead)).length,
  };
}

/** Per-client rollups for the client list and client detail pages. */
export function useClientStats(clients: readonly Client[] | undefined) {
  const today = todayISO();
  const { organization } = useWorkspace();
  const staleAfterHours = organization.settings.stale_after_hours;
  const ids = (clients ?? []).map((c) => c.id);
  return useRepoQuery(
    ["clients", "stats", ids.join(","), today, staleAfterHours],
    async (r) => {
      const [costs, connections, subscriptions, findings, recs, counts] = await Promise.all([
        r.costSummary({ from: startOfMonth(today), to: today, groupBy: "client" }),
        r.listConnections(),
        r.listSubscriptions(),
        r.listFindings({ statuses: ACTIVE_FINDING_STATUSES }),
        r.listRecommendations({ statuses: ACTIVE_RECOMMENDATION_STATUSES }),
        Promise.all(
          ids.map(
            async (id) =>
              [id, (await r.listResources({ clientId: id, pageSize: 1 })).total] as const,
          ),
        ),
      ]);
      const out = new Map<string, ClientStats>();
      const resourceCounts = new Map(counts);
      for (const id of ids) {
        const conns = connections.filter((c) => c.clientId === id);
        const f = findings.filter((x) => x.clientId === id);
        const totals: CurrencyTotals = {};
        for (const row of costs.filter((c) => c.key === id))
          totals[row.currency] = (totals[row.currency] ?? 0) + row.amount;
        const openRecs = recs.filter((x) => x.clientId === id).length;
        const count = (n: number, capability: Capability, source: string) =>
          tileCount(n, capability, { state: "ready", connections: conns }, source, null, {
            now: new Date(),
            staleAfterHours,
          });
        const shown = {
          resources: count(resourceCounts.get(id) ?? 0, "inventory", "Azure inventory"),
          findings: count(f.length, "defender", "Microsoft Defender for Cloud"),
          recommendations: count(openRecs, "advisor", "Azure Advisor"),
        };
        out.set(id, {
          shown,
          incomplete: incompleteCounts(shown),
          resources: resourceCounts.get(id) ?? 0,
          connections: conns.length,
          attentionConnections: conns.filter((c) => c.status === "degraded" || c.status === "error")
            .length,
          age: dataAge(conns, new Date(), staleAfterHours),
          openFindings: f.length,
          severeFindings: f.filter((x) => x.severity === "critical" || x.severity === "high")
            .length,
          openRecommendations: openRecs,
          monthToDate: totals,
          costRead: costReadForScope(
            connections,
            subscriptions,
            null,
            new Date(),
            staleAfterHours,
            id,
          ),
        });
      }
      return out;
    },
    { enabled: clients !== undefined },
  );
}
