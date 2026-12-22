import { describe, expect, it } from "vitest";
import { alertSeverity, buildActionItems } from "@/lib/domain/action-center";
import type { MonitorAlert } from "@/lib/domain/types";
import { TYPED_VIEWS, typedViewOf } from "@/features/inventory/typed-views";

const alert = (o: Partial<MonitorAlert> = {}): MonitorAlert & { resourceId: string | null } => ({
  id: "a1",
  clientId: "c1",
  subscriptionId: "s1",
  externalId: "/subscriptions/x/providers/microsoft.alertsmanagement/alerts/1",
  name: "CPU high",
  severity: "Sev1",
  signalType: "Metric",
  monitorCondition: "Fired",
  alertState: "New",
  monitorService: "Platform",
  targetResourceKey: null,
  targetResourceName: null,
  targetResourceType: null,
  targetResourceGroup: null,
  alertRule: null,
  description: null,
  startedAt: "2026-12-10T00:00:00Z",
  lastModifiedAt: null,
  conditionResolvedAt: null,
  lastModifiedBy: null,
  firstObservedAt: "2026-12-10T00:00:00Z",
  observedAt: "2026-12-10T00:00:00Z",
  notReturnedSince: null,
  status: "open",
  assignedTo: null,
  statusChangedAt: null,
  resourceId: null,
  ...o,
});

const base = {
  now: new Date("2026-12-15T00:00:00Z"),
  findings: [],
  recommendations: [],
  budgets: [],
  connections: [],
  syncStates: [],
  healthEvents: [],
  resources: new Map(),
  staleAfterHours: 48,
};

describe("Azure Monitor alerts in the Action Center (C5/C6)", () => {
  it("maps Microsoft's severity names only; an unknown value has no severity", () => {
    expect(alertSeverity("Sev0")).toBe("critical");
    expect(alertSeverity("Sev1")).toBe("high");
    expect(alertSeverity("Sev2")).toBe("medium");
    expect(alertSeverity("Sev4")).toBe("info");
    expect(alertSeverity(null)).toBeNull();
    expect(alertSeverity("Bogus")).toBeNull();
  });

  it("lists current alerts open in the workflow; not returned or closed in the workflow are left out", () => {
    const items = buildActionItems({
      ...base,
      alerts: [
        alert({ id: "open" }),
        alert({ id: "ack", status: "acknowledged" }),
        alert({ id: "resolved-by-team", status: "resolved" }),
        alert({ id: "dismissed", status: "dismissed" }),
        alert({ id: "gone", notReturnedSince: "2026-12-12T00:00:00Z" }),
      ],
    });
    const ids = items
      .filter((i) => i.kind === "alert")
      .map((i) => i.id)
      .sort();
    expect(ids).toEqual(["alert:ack", "alert:open"]);
    const open = items.find((i) => i.id === "alert:open")!;
    expect(open.href).toBe("/monitoring?tab=alerts&alert=open");
    // Microsoft's condition is quoted; CloudLedger draws no conclusion.
    expect(open.why).toContain("monitor condition Fired");
  });

  it("a resolved Microsoft condition does not close the customer's item", () => {
    const items = buildActionItems({
      ...base,
      alerts: [alert({ monitorCondition: "Resolved", alertState: "Closed" })],
    });
    expect(items.map((i) => i.id)).toEqual(["alert:a1"]);
  });
});

describe("typed inventory views (C2)", () => {
  it("are filters over Microsoft resource types only", () => {
    for (const v of TYPED_VIEWS) for (const t of v.types) expect(t).toBe(t.toLowerCase());
    expect(typedViewOf(["microsoft.insights/actiongroups"])).toBe("action-groups");
    expect(typedViewOf([...TYPED_VIEWS[2]!.types].reverse())).toBe("vaults");
    expect(typedViewOf([])).toBe("all");
    expect(typedViewOf(["microsoft.compute/virtualmachines"])).toBe("all");
  });
});
