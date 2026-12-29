"use client";

import { useRepoQuery } from "@/lib/data/hooks";
import { useWorkspace } from "@/lib/data/workspace-context";
import type { CostReadSummary } from "@/lib/domain/cost-read";
import { startOfMonth, todayISO } from "@/lib/domain/dates";
import type { CurrencyTotals } from "@/lib/domain/costs";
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
  degradedConnections: number;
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
        out.set(id, {
          shown: {
            resources: count(resourceCounts.get(id) ?? 0, "inventory", "Azure inventory"),
            findings: count(f.length, "defender", "Microsoft Defender for Cloud"),
            recommendations: count(openRecs, "advisor", "Azure Advisor"),
          },
          resources: resourceCounts.get(id) ?? 0,
          connections: conns.length,
          degradedConnections: conns.filter((c) => c.status !== "active").length,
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
