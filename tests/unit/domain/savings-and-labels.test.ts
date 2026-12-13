import { describe, expect, it } from "vitest";
import { METRIC_META, metricLabel } from "@/lib/domain/metrics";
import { overlapNote, savingsSummary } from "@/lib/domain/recommendations";

const rec = (
  resourceId: string | null,
  amount: number | null,
  currency: string | null = "EUR",
  subscriptionId: string | null = "sub",
) => ({
  resourceId,
  subscriptionId,
  clientId: "client",
  estimatedMonthlySavings: amount,
  savingsCurrency: currency,
});

describe("savingsSummary (F-06)", () => {
  it("adds one estimate per resource and currency: alternatives are not summed", () => {
    const s = savingsSummary([
      rec("vm1", 70), // deallocate
      rec("vm1", 90), // Advisor resize, same VM
      rec("vm2", 10),
      rec("vm2", 5, "USD"),
      rec("vm3", null),
    ]);
    expect(s.totals).toEqual({ EUR: 100, USD: 5 });
    expect(s.overlapping).toBe(1);
    expect(overlapNote(s.overlapping)).toBe(
      "1 overlapping estimate is not added: alternatives for the same resource, or a subscription-wide estimate and the resource estimates it may cover, count once (the larger).",
    );
  });

  it("never adds a subscription reservation to the rightsizing of VMs it may cover (CX-VREM3-02)", () => {
    // Order does not matter: the larger alternative counts.
    for (const recs of [
      [rec("vm1", 90), rec(null, 300)],
      [rec(null, 300), rec("vm1", 90)],
    ]) {
      const s = savingsSummary(recs);
      expect(s.totals).toEqual({ EUR: 300 });
      expect(s.overlapping).toBe(1);
    }
    // The resource estimates together are larger: they count, the reservation does not.
    const s = savingsSummary([rec("vm1", 200), rec("vm2", 150), rec(null, 300)]);
    expect(s.totals).toEqual({ EUR: 350 });
    expect(s.overlapping).toBe(1);
  });

  it("keeps subscriptions, clients and currencies apart", () => {
    const s = savingsSummary([
      rec("vm1", 90, "EUR", "sub-a"),
      rec(null, 300, "EUR", "sub-b"), // another subscription: no overlap
      rec(null, 40, "USD", "sub-a"), // another currency: never combined
      { ...rec("vm9", 25), clientId: "other-client" },
    ]);
    expect(s.totals).toEqual({ EUR: 415, USD: 40 });
    expect(s.overlapping).toBe(0);
  });

  it("weighs a client-wide estimate against everything under the client", () => {
    const s = savingsSummary([
      rec("vm1", 90, "EUR", "sub-a"),
      rec(null, 300, "EUR", "sub-b"),
      rec(null, 500, "EUR", null), // client level
    ]);
    expect(s.totals).toEqual({ EUR: 500 });
    expect(s.overlapping).toBe(2);
  });

  it("never adds a resource without a recorded subscription to a subscription estimate (CX-VREM-R-04)", () => {
    for (const recs of [
      [rec("vm1", 90, "EUR", null), rec(null, 300, "EUR", "sub-a")],
      [rec(null, 300, "EUR", "sub-a"), rec("vm1", 90, "EUR", null)],
    ]) {
      const s = savingsSummary(recs);
      expect(s.totals).toEqual({ EUR: 300 });
      expect(s.overlapping).toBe(1);
    }
    // Unplaced resources are different resources from each other: they add up, and together
    // they are one alternative to the subscriptions.
    const s = savingsSummary([
      rec("vm1", 200, "EUR", null),
      rec("vm2", 150, "EUR", null),
      rec(null, 300, "EUR", "sub-a"),
    ]);
    expect(s.totals).toEqual({ EUR: 350 });
    expect(s.overlapping).toBe(1);
    // Alone, an unplaced estimate counts.
    expect(savingsSummary([rec("vm1", 90, "EUR", null)]).totals).toEqual({ EUR: 90 });
  });

  it("is empty without estimates and adds no note", () => {
    expect(savingsSummary([rec("vm1", null)])).toEqual({ totals: {}, overlapping: 0 });
    expect(overlapNote(0)).toBeNull();
  });
});

describe("metricLabel (F-187)", () => {
  it("qualifies request counts by what each resource type reports", () => {
    expect(metricLabel("requests", "Microsoft.Network/applicationGateways")).toBe(
      "Successful requests served",
    );
    expect(metricLabel("requests", "microsoft.web/sites")).toBe("Requests (all status codes)");
    expect(metricLabel("requests", "microsoft.storage/storageaccounts")).toBe(
      "Transactions (incl. failed)",
    );
  });

  it("keeps the generic label and unit elsewhere", () => {
    expect(metricLabel("cpu_percent", "microsoft.network/applicationgateways")).toBe("CPU");
    expect(metricLabel("requests")).toBe(METRIC_META.requests.label);
    expect(METRIC_META.requests.unit).toBe("count");
  });
});
