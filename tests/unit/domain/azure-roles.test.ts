import { describe, expect, it } from "vitest";
import { AZURE_ROLES, nonReadDisclosure } from "@/lib/domain/azure-roles";
import { evaluateRecommendations } from "@/lib/domain/recommendations";

/**
 * F-25: role guidance never suggests a role with non-read actions without saying so, and the
 * missing-metrics advice points at the read permission that is actually needed. Role actions
 * are pinned to the Microsoft Learn built-in role definitions (verified 2026-12-07); a change
 * here must be re-verified against those pages.
 */

describe("documented Azure role facts (F-25)", () => {
  it("Reader is read-only; the other roles disclose their non-read actions", () => {
    expect(AZURE_ROLES.reader.nonReadActions).toEqual([]);
    expect(nonReadDisclosure(AZURE_ROLES.reader)).toBe("");
    expect(AZURE_ROLES.costManagementReader.nonReadActions).toEqual(["Microsoft.Support/*"]);
    expect(AZURE_ROLES.monitoringReader.nonReadActions).toEqual([
      "Microsoft.OperationalInsights/workspaces/search/action",
      "Microsoft.Support/*",
    ]);
    expect(AZURE_ROLES.securityReader.nonReadActions).toHaveLength(5);
    for (const a of AZURE_ROLES.securityReader.nonReadActions) expect(a).toMatch(/\/action$/);
    expect(nonReadDisclosure(AZURE_ROLES.monitoringReader)).toMatch(
      /Monitoring Reader also grants .*Microsoft\.Support\/\* \(.*support tickets\)/,
    );
  });

  it("every role cites its Microsoft Learn definition", () => {
    for (const r of Object.values(AZURE_ROLES)) {
      expect(r.source).toMatch(
        /^https:\/\/learn\.microsoft\.com\/en-us\/azure\/role-based-access-control\/built-in-roles\//,
      );
      expect(r.roleId).toMatch(/^[0-9a-f-]{36}$/);
    }
  });
});

describe("missing monitoring data advice (F-25)", () => {
  it("names the read permission and does not recommend Monitoring Reader", () => {
    const out = evaluateRecommendations({
      today: "2026-12-07",
      clients: [{ id: "c1", name: "C" }],
      resources: [
        {
          id: "r1",
          organizationId: "o",
          clientId: "c1",
          connectionId: "k",
          provider: "azure",
          externalId:
            "/subscriptions/s/resourceGroups/g/providers/Microsoft.Storage/storageAccounts/a",
          name: "a",
          providerType: "microsoft.storage/storageaccounts",
          category: "storage",
          location: "westeurope",
          subscriptionId: null,
          resourceGroup: "g",
          sku: null,
          tags: { owner: "x" },
          properties: {},
          environmentId: "env",
          projectId: null,
          deletedAt: null,
          firstSeenAt: "2026-11-01T00:00:00Z",
          lastSeenAt: "2026-12-07T00:00:00Z",
        },
      ],
      relationships: [],
      metrics: [],
      resourceMonthlyCost: new Map(),
      policies: [],
      budgets: [],
      connections: [],
    } as unknown as Parameters<typeof evaluateRecommendations>[0]).find(
      (d) => d.ruleId === "operational.no_monitoring_data",
    );
    expect(out).toBeDefined();
    expect(out!.recommendedAction).toMatch(/Microsoft\.Insights\/metrics\/read/);
    expect(out!.recommendedAction).toMatch(/Reader role \(\*\/read\) already grants/);
    expect(out!.recommendedAction).not.toMatch(/has the Monitoring Reader role/);
    expect(out!.recommendedAction).toMatch(/Monitoring Reader also grants/);
    expect(out!.explanation).toMatch(/stopped or deallocated/);
  });
});
