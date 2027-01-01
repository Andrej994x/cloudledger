import { describe, expect, it } from "vitest";
import { syncStatesOf } from "@/lib/data/sync-states";
import type { SyncJob } from "@/lib/domain/types";
import { buildActionItems } from "@/lib/domain/action-center";
import { evaluateBudget } from "@/lib/domain/budgets";
import {
  effectivePolicy,
  missingTagsEmptyLabel,
  summarizeGovernance,
  tagCoverageEmptyLabel,
} from "@/lib/domain/governance";
import {
  healthLabel,
  latestMetricTimes,
  mapAvailabilityState,
  summarizeHealth,
} from "@/lib/domain/health";
import {
  budget,
  client,
  connection,
  dailyCpu,
  finding,
  policy,
  recommendation,
  resource,
} from "../factories";

describe("governance", () => {
  it("prefers an enabled client policy over the organization default", () => {
    const org = policy({ id: "org" });
    const own = policy({ id: "own", clientId: "client-1" });
    const disabled = policy({ id: "off", clientId: "client-2", enabled: false });
    expect(effectivePolicy([org, own], "client-1")?.id).toBe("own");
    expect(effectivePolicy([org, disabled], "client-2")?.id).toBe("org");
    expect(effectivePolicy([], "client-1")).toBeNull();
  });

  it("summarizes tag coverage, ownership and budget coverage", () => {
    const s = summarizeGovernance({
      resources: [
        resource({ tags: { Owner: "ana", environment: "prod" }, environmentId: "e" }),
        resource({ tags: { owner: " " } }),
        resource({ tags: {}, deletedAt: "2026-12-01T00:00:00Z" }),
      ],
      policies: [policy({ requiredTags: ["owner", "environment"] })],
      clients: [client(), client({ id: "client-2" })],
      budgets: [budget()],
    });
    expect(s.totalResources).toBe(2);
    expect(s.fullyTagged).toBe(1);
    expect(s.tagCoverage).toEqual([
      { tag: "owner", covered: 1, total: 2, ratio: 0.5 },
      { tag: "environment", covered: 1, total: 2, ratio: 0.5 },
    ]);
    expect(s.unowned).toBe(1);
    expect(s.owners).toEqual([{ owner: "ana", count: 1 }]);
    expect(s.clientsWithBudget).toBe(1);
    // Factual shares only; no composite score (PC-1).
    expect(s).not.toHaveProperty("score");
  });
});

describe("governance empty states (UI-3)", () => {
  const empty = (policies: ReturnType<typeof policy>[]) =>
    summarizeGovernance({ resources: [], policies, clients: [client()], budgets: [] });

  it("does not say no tags are required when tags are required but nothing is discovered", () => {
    const s = empty([policy({ requiredTags: ["Owner", "Environment", "CostCenter"] })]);
    expect(s.tagCoverage).toEqual([]);
    expect(s.requiredTagsConfigured).toBe(true);
    expect(tagCoverageEmptyLabel(s)).toBe(
      "Required tags are configured; no taggable resources have been discovered yet.",
    );
    expect(missingTagsEmptyLabel(s)).toBe("No taggable resources have been discovered yet.");
  });

  it("says no tags are required only when no enabled policy requires one", () => {
    for (const policies of [[], [policy({ requiredTags: [] })], [policy({ enabled: false })]]) {
      const s = empty(policies);
      expect(s.requiredTagsConfigured).toBe(false);
      expect(tagCoverageEmptyLabel(s)).toBe("No required tags configured.");
    }
  });

  it("keeps the compliant message when resources exist and none misses a tag", () => {
    const s = summarizeGovernance({
      resources: [resource({ tags: { Owner: "ana" } })],
      policies: [policy({ requiredTags: ["Owner"] })],
      clients: [client()],
      budgets: [],
    });
    expect(missingTagsEmptyLabel(s)).toBe("Every taggable resource has its required tags.");
  });
});

describe("health", () => {
  it("counts missing and stale metrics only for metric-capable types", () => {
    const vm = resource({
      id: "vm",
      providerType: "microsoft.compute/virtualmachines",
      healthState: "warning",
      healthCheckedAt: "2026-12-03T00:00:00Z",
    });
    const stale = resource({ id: "app", providerType: "microsoft.web/sites" });
    const nic = resource({
      id: "nic",
      providerType: "microsoft.network/networkinterfaces",
      healthState: "unknown",
    });
    const latest = latestMetricTimes([
      ...dailyCpu("app", [1], "2026-11-01"),
      ...dailyCpu("app", [1], "2026-10-01"),
    ]);
    expect(latest.get("app")).toBe("2026-11-01T00:00:00.000Z");
    const s = summarizeHealth([vm, stale, nic], latest, new Date("2026-12-04T00:00:00Z"), 48);
    // A state is counted only where Azure Resource Health returned a status, for any type
    // (OD-C03-13); resources it returned none for have no Resource Health data and are never
    // counted with a state (B2-W1, F-12 addendum).
    expect(s).toMatchObject({
      total: 3,
      warning: 1,
      healthy: 0,
      unknown: 0,
      notReported: 2,
      withoutMetrics: 1,
      staleMetrics: 1,
    });
  });

  it("labels a state with Microsoft's label, and no returned status as no data (CX-V1-02)", () => {
    const at = "2026-12-03T00:00:00Z";
    expect(healthLabel(resource({ healthState: "healthy", healthCheckedAt: at }))).toBe(
      "Available",
    );
    expect(healthLabel(resource({ healthState: "warning", healthCheckedAt: at }))).toBe("Degraded");
    expect(healthLabel(resource({ healthState: "unhealthy", healthCheckedAt: at }))).toBe(
      "Unavailable",
    );
    expect(healthLabel(resource({ healthState: "unknown", healthCheckedAt: at }))).toBe("Unknown");
    // Never observed: not Microsoft's "Unknown", and never an internal key.
    expect(healthLabel(resource({ healthState: "unknown", healthCheckedAt: null }))).toBe(
      "No Resource Health data returned",
    );
    expect(healthLabel(resource({ healthState: "healthy", healthCheckedAt: null }))).toBe(
      "No Resource Health data returned",
    );
  });

  it("counts the Microsoft state of any resource type with Resource Health data", () => {
    const app = resource({
      providerType: "microsoft.web/sites",
      healthState: "healthy",
      healthCheckedAt: "2026-12-03T00:00:00Z",
    });
    const sql = resource({
      providerType: "microsoft.sql/servers/databases",
      healthState: "unhealthy",
      healthCheckedAt: "2026-12-03T00:00:00Z",
    });
    const neverReturned = resource({ providerType: "microsoft.web/sites", healthState: "healthy" });
    const s = summarizeHealth([app, sql, neverReturned], new Map(), new Date("2026-12-04"), 48);
    expect(s).toMatchObject({ healthy: 1, unhealthy: 1, notReported: 1 });
  });

  it("does not expect metrics from stopped VMs or consumption plans", () => {
    const vm = resource({
      providerType: "microsoft.compute/virtualmachines",
      status: "PowerState/deallocated",
    });
    const y1 = resource({ providerType: "microsoft.web/serverfarms", sku: "Y1" });
    const s = summarizeHealth([vm, y1], new Map(), new Date("2026-12-04T00:00:00Z"), 48);
    expect(s.withoutMetrics).toBe(0);
  });

  it("maps Azure availability states", () => {
    expect(mapAvailabilityState("Available")).toBe("healthy");
    expect(mapAvailabilityState("Degraded")).toBe("warning");
    expect(mapAvailabilityState("Unavailable")).toBe("unhealthy");
    expect(mapAvailabilityState(undefined)).toBe("unknown");
  });
});

describe("action center", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const base = {
    now,
    findings: [],
    recommendations: [],
    budgets: [],
    connections: [],
    syncStates: [],
    healthEvents: [],
    resources: new Map(),
    staleAfterHours: 48,
  };

  it("lists current Microsoft records open in the workflow, newest first, with no score", () => {
    const items = buildActionItems({
      ...base,
      findings: [
        finding({ id: "high", severity: "high", firstDetectedAt: "2026-12-02T00:00:00Z" }),
        finding({ id: "old", severity: "high", firstDetectedAt: "2026-10-01T00:00:00Z" }),
        finding({ id: "none", severity: null, firstDetectedAt: "2026-12-03T00:00:00Z" }),
        finding({ id: "resolved", status: "resolved" }),
        // Closed in Microsoft or archived: not current, so not in the queue.
        finding({ id: "healthy", providerStatus: "Healthy", isCurrent: false }),
        finding({ id: "archived", retiredAt: "2026-12-01T00:00:00Z", isCurrent: false }),
      ],
      recommendations: [
        // Closed in Advisor or archived: not current, so not in the queue.
        recommendation({ id: "postponed", providerStatus: "Postponed", isCurrent: false }),
        recommendation({ id: "old-rule", retiredAt: "2026-12-01T00:00:00Z", isCurrent: false }),
        recommendation({
          id: "rec",
          impact: "high",
          firstDetectedAt: "2026-12-01T00:00:00Z",
        }),
      ],
    });
    expect(items.map((i) => i.id)).toEqual([
      "finding:none",
      "finding:high",
      "recommendation:rec",
      "finding:old",
    ]);
    // Microsoft's severity as provided; none when Microsoft provided none (never defaulted).
    expect(items.map((i) => i.severity)).toEqual([null, "high", "high", "high"]);
    expect(items[1]!.href).toBe("/security?finding=high");
    for (const i of items) {
      expect(i.href.startsWith("/")).toBe(true);
      expect(i).not.toHaveProperty("score");
      expect(i).not.toHaveProperty("nextStep");
    }
  });

  const failedJob: SyncJob = {
    id: "j1",
    clientId: "client-1",
    connectionId: "conn-1",
    kind: "full",
    trigger: "scheduled",
    status: "failed",
    attempts: 3,
    progress: 0,
    stage: null,
    capabilityResults: {},
    stats: {},
    errorSummary: "AuthorizationFailed",
    createdAt: "2026-12-04T01:00:00Z",
    runAfter: "2026-12-04T01:00:00Z",
    retryCapabilities: null,
    startedAt: null,
    finishedAt: "2026-12-04T01:05:00Z",
  };

  it("includes exceeded budgets, failed syncs and expiring credentials", () => {
    const b = budget({ id: "b1", name: "Prod" });
    const items = buildActionItems({
      ...base,
      budgets: [{ budget: b, status: evaluateBudget(b, 1200) }],
      connections: [connection({ credentialExpiresAt: "2026-12-08T00:00:00Z" })],
      syncStates: syncStatesOf(["conn-1"], [failedJob]).connections,
    });
    const kinds = items.map((i) => i.kind).sort();
    expect(kinds).toEqual(["budget", "credential", "sync"]);
    expect(items.find((i) => i.kind === "budget")!.title).toContain("exceeded (120%)");
    // Facts carry no CloudLedger severity.
    for (const i of items) expect(i.severity).toBeNull();
  });

  it("judges a connection by its last finished job, never by a newer queued job (CX-C1-R2-03)", () => {
    const queuedRetry: SyncJob = {
      ...failedJob,
      id: "j2",
      trigger: "retry",
      status: "queued",
      createdAt: "2026-12-04T02:00:00Z",
      finishedAt: null,
    };
    const conn = [connection({})];
    const pending = buildActionItems({
      ...base,
      connections: conn,
      syncStates: syncStatesOf(["conn-1"], [failedJob, queuedRetry]).connections,
    });
    expect(pending.filter((i) => i.kind === "sync")).toHaveLength(1);
    expect(pending.find((i) => i.kind === "sync")!.why).toBe("AuthorizationFailed");
    const recovered = buildActionItems({
      ...base,
      connections: conn,
      syncStates: syncStatesOf(
        ["conn-1"],
        [failedJob, { ...queuedRetry, status: "succeeded", finishedAt: "2026-12-04T02:10:00Z" }],
      ).connections,
    });
    expect(recovered.filter((i) => i.kind === "sync")).toHaveLength(0);
    const partial = buildActionItems({
      ...base,
      connections: conn,
      syncStates: syncStatesOf(
        ["conn-1"],
        [failedJob, { ...queuedRetry, status: "partial", finishedAt: "2026-12-04T02:10:00Z" }],
      ).connections,
    });
    expect(partial.filter((i) => i.kind === "sync").map((i) => [i.title, i.severity])).toEqual([
      ["Partial synchronization for Client One Azure (Azure)", null],
    ]);
  });
});
