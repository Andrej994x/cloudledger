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
      rec(null, 300), // subscription-level reservation
      rec("vm3", null),
    ]);
    expect(s.totals).toEqual({ EUR: 400, USD: 5 });
    expect(s.overlapping).toBe(1);
    expect(overlapNote(s.overlapping)).toBe(
      "1 overlapping estimate for the same resource is not added (the largest per resource counts).",
    );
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
