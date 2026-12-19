import { describe, expect, it } from "vitest";
import { METRIC_META, metricLabel } from "@/lib/domain/metrics";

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
