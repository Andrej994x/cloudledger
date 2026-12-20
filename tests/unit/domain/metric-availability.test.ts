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
    expect(metricAvailability(storage)).toEqual({ state: "never_attempted", context: null });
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

  // CX-R1-08: the synchronization reads stopped VMs and Y1 plans too, so without a recorded
  // outcome they were never read; their state is context, not the explanation.
  it("a stopped VM or Y1 plan never read is never_attempted, with its state as context", () => {
    const stopped = resource({
      providerType: "Microsoft.Compute/virtualMachines",
      status: "VM deallocated",
      metricsStatus: null,
    });
    const a = metricAvailability(stopped);
    expect(a).toEqual({ state: "never_attempted", context: "stopped" });
    expect(noMetricsReason(a, fmt)).toBe(
      "CloudLedger has not read metrics for this resource yet; they are read during synchronization. The virtual machine is stopped or deallocated; CloudLedger expects no platform metrics while it is.",
    );
    expect(expectsMetrics(stopped)).toBe(false);
    const y1 = resource({ providerType: "Microsoft.Web/serverfarms", sku: "Y1" });
    expect(metricAvailability(y1)).toEqual({
      state: "never_attempted",
      context: "consumption_plan",
    });
  });

  it("a recorded outcome is reported as it is, with the state as context", () => {
    const stopped = resource({
      providerType: "Microsoft.Compute/virtualMachines",
      status: "VM deallocated",
      metricsStatus: "no_data",
      metricsAttemptedAt: at,
    });
    const a = metricAvailability(stopped);
    expect(a).toMatchObject({ state: "no_data", context: "stopped", attemptedAt: at });
    expect(noMetricsReason(a, fmt)).toMatch(
      /^Azure Monitor returned no data points .* stopped or deallocated/,
    );
  });

  it("the synchronization reads stopped VMs and Y1 plans (the basis of never_attempted)", () => {
    const provider = new AzureProvider({} as never);
    expect(provider.metricSpecs("microsoft.compute/virtualmachines").length).toBeGreaterThan(0);
    expect(provider.metricSpecs("microsoft.web/serverfarms").length).toBeGreaterThan(0);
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

describe("SQL database metrics by purchasing model (CBD-29 Step A)", () => {
  const provider = new AzureProvider({} as never);
  const names = (properties?: Record<string, unknown> | null) =>
    provider.metricSpecs("Microsoft.Sql/servers/databases", properties).map((s) => s.providerName);

  it("does not ask a vCore database for the DTU metric (Microsoft: DTU-based databases only)", () => {
    // As Azure returned the Lab2 General Purpose serverless database (GP_S_Gen5_2).
    const serverless = {
      sku: { name: "GP_S_Gen5", tier: "GeneralPurpose", family: "Gen5", capacity: 2 },
      currentSku: { name: "GP_S_Gen5", tier: "GeneralPurpose", family: "Gen5", capacity: 2 },
      currentServiceObjectiveName: "GP_S_Gen5_2",
    };
    expect(names(serverless)).toEqual(["cpu_percent", "storage_percent"]);
    for (const tier of ["BusinessCritical", "Hyperscale", "generalpurpose"])
      expect(names({ sku: { tier } }), tier).not.toContain("dtu_consumption_percent");
  });

  it("keeps the DTU metric for DTU tiers and assumes nothing without a reported tier", () => {
    const all = ["cpu_percent", "dtu_consumption_percent", "storage_percent"];
    for (const tier of ["Basic", "Standard", "Premium"])
      expect(names({ sku: { name: "S0", tier } }), tier).toEqual(all);
    expect(names({ currentSku: { name: "Standard", tier: "Standard" } })).toEqual(all);
    // A system database or one without a SKU: no mapping is guessed (CB-11 records rejections).
    expect(names({ sku: { name: "GP_SYSTEM", tier: "System" } })).toEqual(all);
    expect(names({})).toEqual(all);
    expect(names(null)).toEqual(all);
    expect(names()).toEqual(all);
  });

  it("applies only to SQL databases", () => {
    expect(
      provider.metricSpecs("microsoft.web/serverfarms", { sku: { tier: "GeneralPurpose" } }),
    ).toEqual(provider.metricSpecs("microsoft.web/serverfarms"));
  });
});
