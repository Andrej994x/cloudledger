import { describe, expect, it } from "vitest";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { METRIC_SPECS } from "@/lib/cloud/providers/azure/signals";
import {
  expectsMetrics,
  METRIC_COLLECTED_TYPES,
  metricAvailability,
  noMetricsReason,
} from "@/lib/domain/health";
import { toResource } from "@/lib/data/mappers";
import { resource } from "../factories";

/**
 * C1-15 (the C1 part of C1A-05): one metric collection scope for the synchronization and the
 * pages, and the per-resource collection state the synchronization records, exposed as is.
 */
const at = "2026-12-10T09:00:00Z";
const fmt = (t: string | null) => t ?? "never";

describe("metric collection scope", () => {
  it("the synchronization and the domain use the same set of resource types", () => {
    expect(Object.keys(METRIC_SPECS).sort()).toEqual([...METRIC_COLLECTED_TYPES].sort());
    const provider = new AzureProvider({} as never);
    for (const t of METRIC_COLLECTED_TYPES)
      expect(provider.metricSpecs(t).length, t).toBeGreaterThan(0);
    expect(provider.metricSpecs("microsoft.sql/servers")).toEqual([]);
    expect(provider.metricSpecs("Microsoft.Compute/virtualMachines").length).toBeGreaterThan(0);
  });
});

describe("metricAvailability", () => {
  it("outside the collection scope is not a claim about Azure", () => {
    const sqlServer = resource({ providerType: "Microsoft.Sql/servers" });
    const a = metricAvailability(sqlServer);
    expect(a).toEqual({ state: "not_in_scope" });
    expect(noMetricsReason(a, fmt)).toBe(
      "CloudLedger does not collect platform metrics for this resource type.",
    );
    expect(noMetricsReason(a, fmt)).not.toMatch(/emit/);
  });

  it("a resource in scope that was never read (pre-C1 rows: null status) is never_attempted", () => {
    const storage = resource({
      providerType: "Microsoft.Storage/storageAccounts",
      metricsStatus: null,
    });
    expect(metricAvailability(storage)).toEqual({ state: "never_attempted" });
    expect(noMetricsReason(metricAvailability(storage), fmt)).toMatch(
      /not read metrics for this resource yet/,
    );
  });

  it("reports each recorded outcome as it is, with its time", () => {
    for (const [status, text] of [
      ["no_data", `returned no data points for this resource at the last read (${at})`],
      ["rejected", `returned data points at the last read (${at}), but none could be used`],
      ["failed", `The last metric read failed (${at})`],
      ["deferred", `postponed after a temporary failure (${at})`],
      ["collected", "Metrics were last stored 2026-12-09T00:00:00Z."],
      ["partial", "some metrics could not be read at the last attempt"],
    ] as const) {
      const r = resource({
        providerType: "Microsoft.Compute/virtualMachines",
        metricsStatus: status,
        metricsAttemptedAt: at,
        metricsCollectedAt: "2026-12-09T00:00:00Z",
      });
      const a = metricAvailability(r);
      expect(a.state, status).toBe(status);
      expect(noMetricsReason(a, fmt), status).toContain(text);
    }
  });

  it("recorded evidence comes before the state-based expectation", () => {
    const stopped = resource({
      providerType: "Microsoft.Compute/virtualMachines",
      status: "VM deallocated",
      metricsStatus: "no_data",
      metricsAttemptedAt: at,
    });
    expect(metricAvailability(stopped).state).toBe("no_data");
    const neverRead = { ...stopped, metricsStatus: null };
    expect(metricAvailability(neverRead)).toEqual({ state: "not_expected", reason: "stopped" });
    expect(expectsMetrics(neverRead)).toBe(false);
    const y1 = resource({ providerType: "Microsoft.Web/serverfarms", sku: "Y1" });
    expect(metricAvailability(y1)).toEqual({ state: "not_expected", reason: "consumption_plan" });
  });

  it("the mapper exposes the stored collection state", () => {
    const r = toResource({
      id: "r1",
      provider_type: "Microsoft.Storage/storageAccounts",
      metrics_status: "failed",
      metrics_attempted_at: at,
      metrics_collected_at: null,
      missing_since: "2026-12-11T00:00:00Z",
    });
    expect(r).toMatchObject({
      metricsStatus: "failed",
      metricsAttemptedAt: at,
      metricsCollectedAt: null,
      missingSince: "2026-12-11T00:00:00Z",
    });
  });
});
