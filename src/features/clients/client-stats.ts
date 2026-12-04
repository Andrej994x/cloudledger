"use client";

import { useRepoQuery } from "@/lib/data/hooks";
import { startOfMonth, todayISO } from "@/lib/domain/dates";
import type { CurrencyTotals } from "@/lib/domain/costs";
import type { Client } from "@/lib/domain/types";
import {
  ACTIVE_FINDING_STATUSES,
  ACTIVE_RECOMMENDATION_STATUSES,
} from "@/features/shared/insights";

export interface ClientStats {
  resources: number;
  connections: number;
  degradedConnections: number;
  openFindings: number;
  criticalFindings: number;
  openRecommendations: number;
  /** Month-to-date spend per currency; empty when no cost data exists. */
  monthToDate: CurrencyTotals;
}

/** Per-client rollups for the client list and client detail pages. */
export function useClientStats(clients: readonly Client[] | undefined) {
  const today = todayISO();
  const ids = (clients ?? []).map((c) => c.id);
  return useRepoQuery(
    ["clients", "stats", ids.join(","), today],
    async (r) => {
      const [costs, connections, findings, recs, counts] = await Promise.all([
        r.costSummary({ from: startOfMonth(today), to: today, groupBy: "client" }),
        r.listConnections(),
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
        out.set(id, {
          resources: resourceCounts.get(id) ?? 0,
          connections: conns.length,
          degradedConnections: conns.filter((c) => c.status !== "active").length,
          openFindings: f.length,
          criticalFindings: f.filter((x) => x.severity === "critical" || x.severity === "high")
            .length,
          openRecommendations: recs.filter((x) => x.clientId === id).length,
          monthToDate: totals,
        });
      }
      return out;
    },
    { enabled: clients !== undefined },
  );
}
