import { describe, expect, it } from "vitest";
import { generateDemoDataset } from "@/lib/demo";
import { isSecretKey } from "@/lib/domain/config-diff";
import { costCoverage, denseDailySeries } from "@/lib/domain/costs";
import { addDays, diffDays } from "@/lib/domain/dates";
import { expectsMetrics } from "@/lib/domain/health";

const ANCHOR = new Date("2026-12-04T10:30:00Z");
const d = generateDemoDataset(ANCHOR);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const ids = <T extends { id: string }>(rows: readonly T[]) => new Set(rows.map((r) => r.id));
const resources = new Map(d.resources.map((r) => [r.id, r]));
const clientIds = ids(d.clients);
const subscriptions = new Map(d.subscriptions.map((s) => [s.id, s]));

function walkKeys(value: unknown, visit: (key: string) => void) {
  if (Array.isArray(value)) value.forEach((v) => walkKeys(v, visit));
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      visit(k);
      walkKeys(v, visit);
    }
}

describe("demo dataset — determinism and shape", () => {
  it("is deterministic for the same hour", () => {
    expect(generateDemoDataset(new Date("2026-12-04T10:59:59Z"))).toEqual(d);
  });

  it("keeps entity ids stable when the anchor date moves", () => {
    const later = generateDemoDataset(new Date("2027-01-15T08:00:00Z"));
    expect(later.resources.map((r) => r.id)).toEqual(d.resources.map((r) => r.id));
    expect(later.findings.map((f) => f.id).sort()).toEqual(d.findings.map((f) => f.id).sort());
  });

  it.each(["2026-03-01T00:00:00Z", "2028-02-29T23:00:00Z", "2026-12-31T12:00:00Z"])(
    "generates a valid dataset at %s",
    (iso) => {
      const x = generateDemoDataset(new Date(iso));
      expect(x.resources.length).toBeGreaterThan(80);
      expect(x.budgets.every((b) => b.amount > 0)).toBe(true);
    },
  );

  it("matches the specified size and coverage", () => {
    const active = d.resources.filter((r) => !r.deletedAt);
    expect(d.clients.map((c) => c.name)).toEqual([
      "Northstar Technologies",
      "Meridian Commerce",
      "Horizon Digital",
    ]);
    expect(d.subscriptions.length).toBeGreaterThanOrEqual(5);
    expect(d.subscriptions.length).toBeLessThanOrEqual(6);
    expect(active.length).toBeGreaterThanOrEqual(80);
    expect(active.length).toBeLessThanOrEqual(150);
    const days = new Set(d.costs.map((c) => c.usageDate));
    expect(days.size).toBeGreaterThanOrEqual(60);
    expect(new Set(d.projects.map((p) => p.clientId)).size).toBe(3);
    const envKinds = new Set(
      active.map((r) => d.environments.find((e) => e.id === r.environmentId)?.kind),
    );
    for (const k of ["production", "staging", "testing", "development"])
      expect(envKinds).toContain(k);
    const types = new Set(active.map((r) => r.providerType));
    for (const t of [
      "microsoft.compute/virtualmachines",
      "microsoft.web/sites",
      "microsoft.web/serverfarms",
      "microsoft.sql/servers",
      "microsoft.sql/servers/databases",
      "microsoft.storage/storageaccounts",
      "microsoft.network/virtualnetworks",
      "microsoft.network/virtualnetworks/subnets",
      "microsoft.network/networksecuritygroups",
      "microsoft.managedidentity/userassignedidentities",
      "microsoft.network/publicipaddresses",
      "microsoft.compute/disks",
      "microsoft.keyvault/vaults",
      "microsoft.network/privateendpoints",
      "microsoft.containerservice/managedclusters",
      "microsoft.insights/components",
      "microsoft.operationalinsights/workspaces",
    ])
      expect(types).toContain(t);
    for (const key of [
      "findings",
      "recommendations",
      "healthEvents",
      "changes",
      "budgets",
      "notifications",
      "auditLogs",
    ] as const)
      expect(d[key].length).toBeGreaterThan(3);
  });

  it("uses unique UUIDs", () => {
    for (const key of [
      "clients",
      "connections",
      "subscriptions",
      "resources",
      "relationships",
      "findings",
      "recommendations",
      "budgets",
      "changes",
      "notifications",
      "auditLogs",
      "syncJobs",
      "healthEvents",
      "classificationRules",
      "projects",
      "environments",
    ] as const) {
      const rows = d[key] as readonly { id: string }[];
      expect(ids(rows).size, key).toBe(rows.length);
      for (const r of rows) expect(r.id, key).toMatch(UUID);
    }
  });

  it("generates quickly enough for the browser", () => {
    const t0 = performance.now();
    generateDemoDataset(new Date("2026-06-01T00:00:00Z"));
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe("demo dataset — referential integrity and tenancy", () => {
  it("links every resource to its own client's subscription and connection", () => {
    for (const r of d.resources) {
      const s = subscriptions.get(r.subscriptionId)!;
      expect(s.clientId).toBe(r.clientId);
      expect(s.connectionId).toBe(r.connectionId);
      if (r.projectId)
        expect(d.projects.find((p) => p.id === r.projectId)!.clientId).toBe(r.clientId);
    }
  });

  it("only relates resources of the same client that still exist", () => {
    for (const rel of d.relationships) {
      const a = resources.get(rel.sourceId)!;
      const b = resources.get(rel.targetId)!;
      expect(a.clientId).toBe(b.clientId);
      expect(rel.clientId).toBe(a.clientId);
      expect(a.deletedAt ?? b.deletedAt).toBeNull();
    }
  });

  it("references valid, same-client entities everywhere", () => {
    const sameClient = (clientId: string, resourceId: string | null) => {
      if (resourceId) expect(resources.get(resourceId)?.clientId).toBe(clientId);
    };
    for (const c of d.costs) {
      expect(subscriptions.get(c.subscriptionId)?.clientId).toBe(c.clientId);
      sameClient(c.clientId, c.resourceId);
    }
    for (const f of d.findings) sameClient(f.clientId, f.resourceId);
    for (const r of d.recommendations) sameClient(r.clientId, r.resourceId);
    for (const h of d.healthEvents) sameClient(h.clientId, h.resourceId);
    for (const c of d.changes) sameClient(c.clientId, c.resourceId);
    for (const m of d.metrics) expect(resources.has(m.resourceId)).toBe(true);
    for (const n of d.notifications) {
      if (n.clientId) expect(clientIds).toContain(n.clientId);
      if (n.linkPath) expect(n.linkPath).toMatch(/^\/(?!\/)/);
    }
    for (const b of d.budgets) {
      if (b.clientId) expect(clientIds).toContain(b.clientId);
      if (b.subscriptionId) expect(subscriptions.get(b.subscriptionId)?.clientId).toBe(b.clientId);
    }
    for (const a of d.budgetAlerts) expect(d.budgets.some((b) => b.id === a.budgetId)).toBe(true);
    for (const id of Object.keys(d.findingHistory))
      expect(d.findings.some((f) => f.id === id)).toBe(true);
  });

  it("never mixes currencies within a client and budgets use the client currency", () => {
    for (const c of d.clients) {
      const currencies = new Set(d.costs.filter((x) => x.clientId === c.id).map((x) => x.currency));
      expect(currencies.size).toBe(1);
      for (const b of d.budgets.filter((x) => x.clientId === c.id))
        expect(currencies).toContain(b.currency);
    }
    expect(new Set(d.costs.map((c) => c.currency))).toEqual(new Set(["EUR", "USD"]));
  });
});

describe("demo dataset — synthetic and safe", () => {
  it("is marked as synthetic demo data", () => {
    expect(d.organization.isDemo).toBe(true);
    for (const c of d.connections) {
      expect(c.isSynthetic).toBe(true);
      expect(c.authMethod).toBe("synthetic");
    }
  });

  it("does not overstate Microsoft guidance in synthetic provider items (F-08 addendum)", () => {
    const zone = d.recommendations.find((r) => /zone redundancy/i.test(r.title))!;
    expect(zone.recommendedAction).toMatch(/at least two instances/);
    expect(zone.recommendedAction).not.toMatch(/three instances|to survive/);
    // No demo text tells users to grant Security Reader (F-25: Reader suffices).
    expect(JSON.stringify(d)).not.toMatch(/Security Reader/);
  });

  it("uses only reserved example domains and documentation IP ranges", () => {
    const json = JSON.stringify(d);
    for (const email of json.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]+/gi) ?? [])
      expect(email).toMatch(/\.example$/);
    for (const url of json.match(/https?:\/\/[^"\s]+/g) ?? [])
      expect(url).toMatch(
        /^https:\/\/([a-z0-9-]+\.example|portal\.azure\.com|[a-z0-9-]+\.(vault\.azure\.net|azurewebsites\.net|(blob|file)\.core\.windows\.net))/,
      );
    for (const ip of json.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g) ?? [])
      expect(ip).toMatch(/^(10\.|0\.0\.0\.0|255\.255\.255\.255|203\.0\.113\.)/);
  });

  it("contains no secret-like configuration keys", () => {
    walkKeys(
      d.resources.map((r) => r.properties),
      (k) => expect(isSecretKey(k), k).toBe(false),
    );
  });
});

describe("demo dataset — produced by the real engines", () => {
  it("holds only synthetic Microsoft Defender assessments, with provider state beside workflow", () => {
    // V1 product contract: no CloudLedger security checks, current or archived, in the demo.
    expect(d.findings.length).toBeGreaterThan(5);
    expect(d.findings.every((f) => f.source === "defender")).toBe(true);
    // Defender severities only, including one Microsoft did not provide (never defaulted).
    expect(new Set(d.findings.map((f) => f.severity))).toEqual(
      new Set(["high", "medium", "low", null]),
    );
    expect(d.findings.some((f) => f.description === null)).toBe(true);
    // Closed in Microsoft while the customer's workflow stays as the team left it.
    const closed = d.findings.filter((f) => f.providerStatus === "Healthy");
    expect(closed.length).toBeGreaterThan(0);
    for (const f of closed) {
      expect(f.isCurrent).toBe(false);
      expect(f.status).not.toBe("resolved");
    }
    for (const f of d.findings) {
      expect(f.retiredAt).toBeNull();
      expect(f.isCurrent).toBe(f.providerStatus === "Unhealthy");
      expect(f.providerIdentity).toMatch(/\/providers\/microsoft\.security\/assessments\//);
      expect(d.findingHistory[f.id]?.[0]?.eventType).toBe("detected");
      expect((f.resolvedAt === null) === (f.status !== "resolved")).toBe(true);
      expect(f.firstDetectedAt <= f.lastObservedAt).toBe(true);
      if (f.portalUrl) expect(f.portalUrl.startsWith("https://portal.azure.com/")).toBe(true);
    }
  });

  it("has one synthetic Secure Score per subscription, stored as returned", () => {
    expect(d.secureScores).toHaveLength(d.subscriptions.length);
    for (const s of d.secureScores) {
      expect(d.subscriptions.some((x) => x.id === s.subscriptionId)).toBe(true);
      expect(s.current).not.toBeNull();
      expect(s.controls.length).toBeGreaterThan(0);
    }
  });

  it("has only synthetic Advisor recommendations, with fixed individual savings values", () => {
    const current = d.recommendations.filter((r) => !r.retiredAt);
    for (const r of current) {
      expect(r.sources).toEqual(["advisor"]);
      expect(r.providerIdentity).toBe(r.externalId!.toLowerCase());
      expect(r.evidence.synthetic).toBe(true);
      if (r.savingsCurrency === null) {
        expect(r.advisorSavingsAmount).toBeNull();
        expect(r.advisorAnnualSavingsAmount).toBeNull();
        continue;
      }
      const currency = d.costs.find((c) => c.clientId === r.clientId)!.currency;
      expect(r.savingsCurrency).toBe(currency);
      for (const v of [r.advisorSavingsAmount, r.advisorAnnualSavingsAmount])
        if (v !== null) expect(v).toMatch(/^\d+(\.\d+)?$/);
    }
    // States, an annual-only estimate, an impact not provided and an archived earlier record.
    expect(new Set(current.map((r) => r.providerStatus))).toEqual(
      new Set(["New", "InProgress", "Postponed", "Completed"]),
    );
    expect(
      current.some((r) => r.advisorSavingsAmount === null && r.advisorAnnualSavingsAmount),
    ).toBe(true);
    expect(current.some((r) => r.impact === null)).toBe(true);
    expect(d.recommendations.filter((r) => r.retiredAt)).toHaveLength(1);
  });

  it("tells a consistent cost story: the temporary database scale-up raises its daily cost", () => {
    const db = d.resources.find((r) => r.name === "sqldb-orders")!;
    const rows = d.costs
      .filter((c) => c.resourceId === db.id)
      .map((c) => ({
        key: c.usageDate,
        label: null,
        currency: c.currency,
        amount: c.cost,
        resourceCount: 1,
      }));
    const series = denseDailySeries(
      rows,
      "EUR",
      addDays(d.today, -45),
      addDays(d.today, -1),
      costCoverage(d.subscriptions.filter((s) => s.id === db.subscriptionId)),
    );
    // Actual daily costs only (no anomaly detection, PC-1): the days of the temporary P4
    // scale-up (6–9 days ago) cost clearly more than the days well before it.
    const avg = (from: number, to: number) => {
      const days = series.filter(
        (p) => diffDays(d.today, p.date) >= from && diffDays(d.today, p.date) <= to,
      );
      return days.reduce((t, p) => t + (p.amount ?? 0), 0) / days.length;
    };
    expect(avg(6, 9)).toBeGreaterThan(2 * avg(20, 35));
    expect(d.changes.some((c) => c.resourceId === db.id && c.summary.includes("P4"))).toBe(true);
  });

  it("only has billing data up to yesterday and metrics only for running, existing resources", () => {
    expect(d.costs.every((c) => c.usageDate < d.today)).toBe(true);
    for (const m of d.metrics) {
      const r = resources.get(m.resourceId)!;
      expect(expectsMetrics(r) || !!r.deletedAt || r.providerType === "microsoft.web/sites").toBe(
        true,
      );
      if (r.deletedAt) expect(m.t < r.deletedAt).toBe(true);
    }
  });
});
