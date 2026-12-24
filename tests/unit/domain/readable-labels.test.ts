import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, auditActionLabel } from "@/lib/domain/audit-labels";
import { alertMicrosoftState, teamStatusLabel } from "@/lib/domain/record-state";
import { categorize, typeLabel } from "@/lib/domain/resource-types";

/** C7.3: readable names only where they are certain; everything else stays as stored. */
describe("audit actions", () => {
  it("have a readable name; an unknown one is shown as stored", () => {
    expect(auditActionLabel("sync.requested")).toBe("Synchronization requested");
    expect(auditActionLabel("connection.created")).toBe("Cloud connection created");
    expect(auditActionLabel("something.new")).toBe("something.new");
  });
  it("no two actions share a name, so the filter stays exact", () => {
    const names = AUDIT_ACTIONS.map(auditActionLabel);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("resource types", () => {
  it("documented types have Microsoft's name, whatever the spelling of the type", () => {
    expect(typeLabel("Microsoft.Network/dnszones")).toBe("DNS Zone");
    expect(typeLabel("microsoft.network/dnszones")).toBe("DNS Zone");
    expect(typeLabel("microsoft.alertsmanagement/smartdetectoralertrules")).toBe(
      "Smart Detector Alert Rule",
    );
  });
  it("an unknown type keeps the name made from itself", () => {
    expect(typeLabel("microsoft.example/fooBars")).toBe("Foo Bars");
    expect(typeLabel("microsoft.example/constructor")).toBe("Constructor");
  });
  it("a new name does not change a stored category", () => {
    expect(categorize("azure", "microsoft.network/dnszones")).toBe("networking");
    expect(categorize("azure", "microsoft.alertsmanagement/smartdetectoralertrules")).toBe(
      "monitoring",
    );
    expect(categorize("azure", "microsoft.visualstudio/account")).toBe("other");
  });
});

describe("Microsoft's condition and the team's status (O-2)", () => {
  const alert = (monitorCondition: string | null, notReturnedSince: string | null = null) =>
    alertMicrosoftState({
      monitorCondition,
      notReturnedSince,
      observedAt: "2026-12-22T09:00:00Z",
    } as Parameters<typeof alertMicrosoftState>[0]);
  it("Fired is active, Resolved is resolved, with the time it was read", () => {
    expect(alert("Fired")).toEqual({
      state: "active",
      label: "Active in Azure",
      readAt: "2026-12-22T09:00:00Z",
    });
    expect(alert("Resolved")).toMatchObject({ state: "resolved", label: "Resolved in Azure" });
  });
  it("a missing, unknown or no longer returned condition is never active or resolved", () => {
    expect(alert(null).state).toBe("not_reported");
    expect(alert("Other")).toMatchObject({
      state: "not_reported",
      label: "Azure condition: Other",
    });
    expect(alert("Resolved", "2026-12-20T00:00:00Z")).toMatchObject({
      state: "not_reported",
      label: "No longer returned by Azure",
    });
  });
  it("the team's words cannot be read as Microsoft's", () => {
    expect(teamStatusLabel("open")).toBe("Open for team review");
    expect(teamStatusLabel("resolved")).toBe("Closed by your team");
    expect(teamStatusLabel("toString")).toBeNull();
  });
});
