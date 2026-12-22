import { describe, expect, it, vi } from "vitest";
import { armScopeLevel } from "@/lib/domain/arm-scope";
import { AzureReadClient } from "@/lib/cloud/providers/azure/client";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import {
  MAX_PROPERTY_CHANGES,
  SOURCE_QUERIES,
  lockScope,
  parseAlertRow,
  parseBackupItemRow,
  parseBackupJobRow,
  parseChangeRow,
  parseForecastRows,
  parseImpactedResourceRow,
  parseLockRow,
  parseMaintenanceUpdateRow,
  parsePatchAssessmentRow,
  parsePolicyStateRow,
  parsePricingRow,
  parseRoleAssignmentRow,
  parseRoleDefinitionRow,
  policyAssignmentRecords,
  recordKey,
} from "@/lib/cloud/providers/azure/sources";
import {
  ArmTransport,
  AzureApiError,
  IncompleteResultError,
} from "@/lib/cloud/providers/azure/transport";

/**
 * C2–C6 provider contracts (docs/analysis/azure-api-coverage/10): documented response shapes
 * are parsed as returned, missing and unknown values stay null or verbatim, nothing is computed.
 */

const SUB = "11111111-2222-4333-8444-555555555555";
const RG = `/subscriptions/${SUB}/resourceGroups/rg-app`;
const VM = `${RG}/providers/Microsoft.Compute/virtualMachines/vm1`;

describe("change history (Resource Graph resourcechanges)", () => {
  const row = {
    id: `${VM}/providers/Microsoft.Resources/changes/08584`,
    subscriptionId: SUB.toUpperCase(),
    changeTime: "2026-12-19T10:00:00Z",
    targetResourceId: VM,
    targetResourceType: "microsoft.compute/virtualmachines",
    changeType: "Update",
    changedBy: "ops@example.test",
    changedByType: "User",
    clientType: "Azure Portal",
    operation: "Microsoft.Compute/virtualMachines/write",
    correlationId: "corr-1",
    changes: {
      "properties.hardwareProfile.vmSize": {
        propertyChangeType: "Update",
        changeCategory: "User",
        previousValue: "Standard_B1s",
        newValue: "Standard_B2s",
      },
      tags: { propertyChangeType: "Insert", newValue: { env: "prod" } },
    },
  };

  it("keeps Microsoft's ids, time, actor and property changes", () => {
    const r = parseChangeRow(row)!;
    expect(r.source).toBe("resource_change");
    expect(r.subscriptionId).toBe(SUB);
    expect(r.externalKey).toBe(row.id.toLowerCase());
    expect(r.resourceId).toBe(VM);
    expect(r.state).toBe("Update");
    expect(r.providerTime).toBe("2026-12-19T10:00:00.000Z");
    expect(r.data).toMatchObject({
      changedBy: "ops@example.test",
      changedByType: "User",
      clientType: "Azure Portal",
      correlationId: "corr-1",
      propertyChangesTotal: 2,
    });
    expect(r.data.propertyChanges).toEqual([
      {
        path: "properties.hardwareProfile.vmSize",
        propertyChangeType: "Update",
        changeCategory: "User",
        previousValue: "Standard_B1s",
        newValue: "Standard_B2s",
      },
      {
        path: "tags",
        propertyChangeType: "Insert",
        changeCategory: null,
        previousValue: null,
        newValue: '{"env":"prod"}',
      },
    ]);
  });

  it("supports a deleted resource and missing fields without inventing values", () => {
    const r = parseChangeRow({
      id: `${VM}/providers/Microsoft.Resources/changes/x`,
      changeType: "Delete",
    })!;
    expect(r.state).toBe("Delete");
    expect(r.providerTime).toBeNull();
    expect(r.data.changedBy).toBeNull();
    expect(r.data.propertyChanges).toEqual([]);
  });

  it("bounds the property changes it keeps and reports the total", () => {
    const changes = Object.fromEntries(
      Array.from({ length: 80 }, (_, i) => [`p${i}`, { propertyChangeType: "Update" }]),
    );
    const r = parseChangeRow({ ...row, changes })!;
    expect((r.data.propertyChanges as unknown[]).length).toBe(MAX_PROPERTY_CHANGES);
    expect(r.data.propertyChangesTotal).toBe(80);
  });

  it("rejects rows without an id or subscription", () => {
    expect(parseChangeRow({ changeType: "Update" })).toBeNull();
  });
});

describe("locks and RBAC (ARM)", () => {
  it("separates where a lock is defined from what it applies to", () => {
    const id = `${RG}/providers/Microsoft.Authorization/locks/keep`;
    expect(lockScope(id)).toBe(RG);
    const r = parseLockRow(
      {
        id,
        name: "keep",
        properties: { level: "CanNotDelete", notes: "n", owners: [{ applicationId: "a" }] },
      },
      SUB,
    )!;
    expect(r).toMatchObject({ state: "CanNotDelete", resourceId: RG, title: "keep" });
    expect(r.data).toMatchObject({
      scope: RG,
      scopeLevel: "resource_group",
      notes: "n",
      owners: ["a"],
    });
  });

  it("keeps an unknown lock level verbatim", () => {
    const r = parseLockRow(
      {
        id: `/subscriptions/${SUB}/providers/Microsoft.Authorization/locks/x`,
        properties: { level: "FutureLevel" },
      },
      SUB,
    )!;
    expect(r.state).toBe("FutureLevel");
    expect(r.data.scopeLevel).toBe("subscription");
  });

  it("classifies documented scopes", () => {
    expect(armScopeLevel("/")).toBe("root");
    expect(armScopeLevel("/providers/Microsoft.Management/managementGroups/mg")).toBe(
      "management_group",
    );
    expect(armScopeLevel(`/subscriptions/${SUB}`)).toBe("subscription");
    expect(armScopeLevel(RG)).toBe("resource_group");
    expect(armScopeLevel(VM)).toBe("resource");
    expect(armScopeLevel(null)).toBe("unknown");
    // D-4: a resource deployed at subscription level is a resource, not something above it.
    expect(
      armScopeLevel(`/subscriptions/${SUB}/providers/Microsoft.Authorization/policyAssignments/p`),
    ).toBe("resource");
    expect(armScopeLevel(`${VM}/extensions/x`)).toBe("resource");
    expect(armScopeLevel("/something/else")).toBe("unknown");
  });

  it("keeps principals as ids and types (no directory lookup)", () => {
    const r = parseRoleAssignmentRow(
      {
        id: `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleAssignments/ra1`,
        name: "ra1",
        properties: {
          roleDefinitionId: `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleDefinitions/ACDD72A7-3385-48EF-BD42-F606FBA81AE7`,
          principalId: "p-1",
          principalType: "AgentServicePrincipal",
          scope: "/providers/Microsoft.Management/managementGroups/root",
          createdOn: "2026-01-01T00:00:00Z",
        },
      },
      SUB,
    )!;
    expect(r.state).toBe("AgentServicePrincipal");
    expect(r.resourceId).toBeNull();
    expect(r.data).toMatchObject({
      principalId: "p-1",
      principalType: "AgentServicePrincipal",
      roleDefinitionName: "acdd72a7-3385-48ef-bd42-f606fba81ae7",
      scopeLevel: "management_group",
    });
    expect(JSON.stringify(r)).not.toMatch(/displayName|userPrincipalName|mail/);
  });

  it("summarizes a role definition's permissions as counts", () => {
    const r = parseRoleDefinitionRow(
      {
        id: `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleDefinitions/acdd`,
        name: "ACDD",
        properties: {
          roleName: "Reader",
          type: "BuiltInRole",
          permissions: [{ actions: ["*/read"], notActions: [], dataActions: [] }],
        },
      },
      SUB,
    )!;
    expect(r).toMatchObject({ title: "Reader", state: "BuiltInRole" });
    expect(r.data).toMatchObject({
      name: "acdd",
      actions: 1,
      notActions: 0,
      dataActions: 0,
      notDataActions: 0,
    });
  });
});

describe("Defender plans (Microsoft.Security/pricings)", () => {
  it("keeps tier, sub-plan, extensions and coverage as returned", () => {
    const r = parsePricingRow(
      {
        id: `/subscriptions/${SUB}/providers/Microsoft.Security/pricings/VirtualMachines`,
        name: "VirtualMachines",
        properties: {
          pricingTier: "Standard",
          subPlan: "P2",
          enablementTime: "2026-03-01T00:00:00Z",
          resourcesCoverageStatus: "PartiallyCovered",
          extensions: [{ name: "MdeDesignatedSubscription", isEnabled: "False" }],
        },
      },
      SUB,
    )!;
    expect(r).toMatchObject({ state: "Standard", title: "VirtualMachines" });
    expect(r.data).toMatchObject({
      pricingTier: "Standard",
      subPlan: "P2",
      resourcesCoverageStatus: "PartiallyCovered",
      extensions: [
        { name: "MdeDesignatedSubscription", isEnabled: "False", operationStatus: null },
      ],
    });
  });

  it("a Free tier is kept as Free; no field becomes a protection verdict", () => {
    const r = parsePricingRow(
      {
        id: `/subscriptions/${SUB}/providers/Microsoft.Security/pricings/Dns`,
        name: "Dns",
        properties: { pricingTier: "Free" },
      },
      SUB,
    )!;
    expect(r.state).toBe("Free");
    expect(Object.keys(r.data)).not.toContain("protected");
    expect(r.data.resourcesCoverageStatus).toBeNull();
  });
});

describe("Azure Policy", () => {
  const assignmentId = `/subscriptions/${SUB}/providers/Microsoft.Authorization/policyAssignments/pa1`;
  it("summarizes state counts per assignment without percentages", () => {
    const out = policyAssignmentRecords(
      [
        {
          id: assignmentId,
          name: "pa1",
          subscriptionId: SUB,
          displayName: "Tags",
          enforcementMode: "Default",
          scope: `/subscriptions/${SUB}`,
        },
      ],
      [
        {
          subscriptionId: SUB,
          assignmentId: assignmentId.toLowerCase(),
          complianceState: "NonCompliant",
          records: 3,
        },
        {
          subscriptionId: SUB,
          assignmentId: assignmentId.toLowerCase(),
          complianceState: "Compliant",
          records: 7,
        },
        {
          subscriptionId: SUB,
          assignmentId:
            "/providers/microsoft.management/managementgroups/mg/providers/microsoft.authorization/policyassignments/inh",
          complianceState: "Error",
          records: 1,
          assignmentName: "inh",
        },
      ],
    );
    expect(out).toHaveLength(2);
    const own = out.find((r) => r.title === "Tags")!;
    expect(own.data.stateCounts).toEqual({ NonCompliant: 3, Compliant: 7 });
    expect(own.data.assignmentVisible).toBe(true);
    expect(JSON.stringify(own.data)).not.toMatch(/percent/i);
    const inherited = out.find((r) => r.title === "inh")!;
    expect(inherited.data).toMatchObject({
      assignmentVisible: false,
      stateCounts: { Error: 1 },
      enforcementMode: null,
    });
  });

  it("lists an assignment without state records with counts not reported (not zero)", () => {
    const [r] = policyAssignmentRecords(
      [{ id: assignmentId, name: "pa1", subscriptionId: SUB }],
      [],
    );
    expect(r!.data.stateCounts).toBeNull();
  });

  it("keys a policy state by assignment, definition and resource", () => {
    const r = parsePolicyStateRow({
      subscriptionId: SUB,
      complianceState: "NonCompliant",
      resourceId: VM,
      assignmentId,
      definitionId: "/providers/Microsoft.Authorization/policyDefinitions/d1",
      definitionName: "d1",
      timestamp: "2026-12-18T00:00:00Z",
    })!;
    expect(r.externalKey).toBe(
      recordKey([assignmentId, "/providers/Microsoft.Authorization/policyDefinitions/d1", VM]),
    );
    expect(r).toMatchObject({
      state: "NonCompliant",
      resourceId: VM,
      providerTime: "2026-12-18T00:00:00.000Z",
    });
  });

  it("hashes keys that would not fit", () => {
    expect(recordKey(["x".repeat(2000)])).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("stores only NonCompliant, Error and Conflicting states (query contract)", () => {
    expect(SOURCE_QUERIES.policyStates).toContain("('NonCompliant', 'Error', 'Conflicting')");
  });
});

describe("Azure Monitor alerts", () => {
  it("keeps monitor condition and alert state as separate Microsoft fields", () => {
    const a = parseAlertRow({
      id: `/subscriptions/${SUB}/providers/Microsoft.AlertsManagement/alerts/a1`,
      name: "cpu",
      subscriptionId: SUB,
      essentials: {
        severity: "Sev1",
        signalType: "Metric",
        monitorCondition: "Resolved",
        alertState: "New",
        targetResource: VM,
        startDateTime: "2026-12-19T09:00:00Z",
        monitorConditionResolvedDateTime: "2026-12-19T09:30:00Z",
        lastModifiedUserName: "System",
      },
    })!;
    expect(a).toMatchObject({
      severity: "Sev1",
      monitorCondition: "Resolved",
      alertState: "New",
      targetResourceId: VM,
      conditionResolvedAt: "2026-12-19T09:30:00.000Z",
    });
  });

  it("an unknown severity or state is kept verbatim; missing ones stay null", () => {
    const a = parseAlertRow({
      id: `/subscriptions/${SUB}/providers/Microsoft.AlertsManagement/alerts/a2`,
      essentials: { severity: "Sev9" },
    })!;
    expect(a.severity).toBe("Sev9");
    expect(a.monitorCondition).toBeNull();
    expect(a.alertState).toBeNull();
  });
});

describe("Backup (both vault types)", () => {
  it("reads a Recovery Services protected item", () => {
    const r = parseBackupItemRow({
      id: `${RG}/providers/Microsoft.RecoveryServices/vaults/v1/backupFabrics/Azure/protectionContainers/c/protectedItems/vm;vm1`,
      type: "microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems",
      properties: {
        friendlyName: "vm1",
        sourceResourceId: VM,
        protectionState: "Protected",
        lastBackupStatus: "Completed",
        lastBackupTime: "2026-12-19T01:00:00Z",
      },
    })!;
    expect(r).toMatchObject({ resourceId: VM, state: "Protected" });
    expect(r.data).toMatchObject({
      vaultType: "recovery_services",
      vaultId: `${RG}/providers/Microsoft.RecoveryServices/vaults/v1`,
    });
  });

  it("reads a Backup vault instance", () => {
    const r = parseBackupItemRow({
      id: `${RG}/providers/Microsoft.DataProtection/backupVaults/bv/backupInstances/i1`,
      type: "microsoft.dataprotection/backupvaults/backupinstances",
      properties: {
        friendlyName: "disk",
        dataSourceInfo: {
          resourceID: `${RG}/providers/Microsoft.Compute/disks/d1`,
          datasourceType: "Microsoft.Compute/disks",
        },
        protectionStatus: { status: "ProtectionConfigured" },
        currentProtectionState: "ProtectionConfigured",
      },
    })!;
    expect(r.data).toMatchObject({
      vaultType: "backup_vault",
      protectionStatus: "ProtectionConfigured",
    });
  });

  it("reads jobs of both vault types; unknown types are not guessed", () => {
    expect(
      parseBackupJobRow({
        id: `${RG}/providers/Microsoft.RecoveryServices/vaults/v1/backupJobs/j1`,
        type: "microsoft.recoveryservices/vaults/backupjobs",
        properties: { status: "Failed", operation: "Backup", startTime: "2026-12-19T01:00:00Z" },
      })!.state,
    ).toBe("Failed");
    expect(
      parseBackupJobRow({
        id: `${RG}/providers/Microsoft.DataProtection/backupVaults/bv/backupJobs/j2`,
        type: "microsoft.dataprotection/backupvaults/backupjobs",
        properties: { status: "Completed", operationCategory: "Backup" },
      })!.data.operation,
    ).toBe("Backup");
    expect(
      parseBackupJobRow({ id: "x", type: "microsoft.other/thing", properties: {} }),
    ).toBeNull();
  });
});

describe("patch assessment, impacted resources, maintenance", () => {
  it("patch assessment keeps Microsoft's counts by classification", () => {
    const r = parsePatchAssessmentRow({
      id: `${VM}/patchAssessmentResults/latest`,
      type: "microsoft.compute/virtualmachines/patchassessmentresults",
      properties: {
        status: "Succeeded",
        osType: "Linux",
        rebootPending: false,
        availablePatchCountByClassification: { security: 2, critical: 0, other: "x" },
        lastModifiedDateTime: "2026-12-18T00:00:00Z",
      },
    })!;
    expect(r.resourceId).toBe(VM);
    expect(r.data.availablePatchCountByClassification).toEqual({ security: 2, critical: 0 });
  });

  it("an impacted resource keeps its event and target", () => {
    const r = parseImpactedResourceRow({
      id: `/subscriptions/${SUB}/providers/Microsoft.ResourceHealth/events/TRK1/impactedResources/abc`,
      properties: {
        targetResourceId: VM,
        targetResourceType: "Microsoft.Compute/virtualMachines",
        targetRegion: "westeurope",
        resourceName: "vm1",
      },
    })!;
    expect(r).toMatchObject({ resourceId: VM, title: "vm1" });
    expect(r.data).toMatchObject({ trackingId: "TRK1", targetRegion: "westeurope", status: null });
  });

  it("a maintenance update keeps status, impact and window start as returned", () => {
    const r = parseMaintenanceUpdateRow({
      id: `/subscriptions/${SUB}/providers/Microsoft.Maintenance/updates/u1`,
      properties: {
        resourceId: VM,
        status: "Pending",
        impactType: "Freeze",
        impactDurationInSec: 30,
        notBefore: "2026-12-24T00:00:00Z",
        maintenanceScope: "Host",
      },
    })!;
    expect(r).toMatchObject({ state: "Pending", providerTime: "2026-12-24T00:00:00.000Z" });
    expect(r.data).toMatchObject({ impactType: "Freeze", impactDurationInSec: 30 });
  });
});

describe("forecast (Cost Management Forecast - Usage)", () => {
  const cols = ["Cost", "UsageDate", "CostStatus", "Currency"].map((name) => ({ name }));

  it("keeps values, dates, currencies and CostStatus as returned", () => {
    expect(
      parseForecastRows(cols, [
        [12.5, 20261221, "Forecast", "eur"],
        ["3.25", "2026-12-22T00:00:00", "Forecast", "USD"],
      ]),
    ).toEqual([
      { usageDate: "2026-12-21", cost: 12.5, currency: "EUR", costStatus: "Forecast" },
      { usageDate: "2026-12-22", cost: 3.25, currency: "USD", costStatus: "Forecast" },
    ]);
  });

  it("an unknown CostStatus is kept; an absent column is null, never inferred", () => {
    expect(parseForecastRows(cols, [[1, 20261221, "Actual", "EUR"]])[0]!.costStatus).toBe("Actual");
    expect(
      parseForecastRows(
        cols.filter((c) => c.name !== "CostStatus"),
        [[1, 20261221, "EUR"]],
      )[0]!.costStatus,
    ).toBeNull();
  });

  it.each([
    [[[null, 20261221, "Forecast", "EUR"]]],
    [[[1, "", "Forecast", "EUR"]]],
    [[[1, 20261221, "Forecast", "euros"]]],
    [["not a row"]],
  ])("a missing amount, date or currency is malformed, never zero (%#)", (rows) => {
    expect(() => parseForecastRows(cols, rows as unknown[][])).toThrow(IncompleteResultError);
  });

  it("missing required columns are malformed", () => {
    expect(() => parseForecastRows([{ name: "Cost" }], [])).toThrow(IncompleteResultError);
  });
});

describe("reader: forecast and ARM lists through the read-only transport", () => {
  function reader(handler: (url: URL, init: RequestInit) => Response) {
    const calls: { method: string; url: URL; body: unknown }[] = [];
    const fetchMock = vi.fn((input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({
        method: init?.method ?? "GET",
        url,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return Promise.resolve(handler(url, init ?? {}));
    });
    const t = new ArmTransport(async () => "TEST_ONLY_token", {
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
      maxRetries: 0,
    });
    return { client: new AzureReadClient(t), calls };
  }
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(status === 204 ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });

  it("posts exactly the subscription forecast, actual cost excluded", async () => {
    const { client, calls } = reader(() =>
      json({
        properties: {
          columns: [
            { name: "Cost" },
            { name: "UsageDate" },
            { name: "CostStatus" },
            { name: "Currency" },
          ],
          rows: [[1, 20261221, "Forecast", "EUR"]],
          nextLink: null,
        },
      }),
    );
    const rows = await client.costForecast(SUB, "2026-12-20", "2026-12-31");
    expect(rows).toHaveLength(1);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url.pathname).toBe(
      `/subscriptions/${SUB}/providers/Microsoft.CostManagement/forecast`,
    );
    expect(calls[0]!.url.searchParams.get("api-version")).toBe("2023-11-01");
    expect(calls[0]!.body).toMatchObject({
      type: "ActualCost",
      includeActualCost: false,
      timePeriod: { from: "2026-12-20T00:00:00Z", to: "2026-12-31T23:59:59Z" },
    });
  });

  it("HTTP 204 is 'not available', never an empty forecast", async () => {
    const { client } = reader(() => json(null, 204));
    await expect(client.costForecast(SUB, "2026-12-20", "2026-12-31")).rejects.toMatchObject({
      status: 204,
      capabilityStatus: "unsupported",
    });
  });

  it.each([
    [403, "AuthorizationFailed", "missing_permission"],
    [400, "SubscriptionCostDisabled", "unsupported"],
    [404, "NotFound", "unsupported"],
  ])("%s %s is classified, not hidden", async (status, code, expected) => {
    const { client } = reader(() => json({ error: { code } }, status));
    const err = await client.costForecast(SUB, "2026-12-20", "2026-12-31").catch((e) => e);
    expect(err).toBeInstanceOf(AzureApiError);
    if (expected) expect(err.capabilityStatus).toBe(expected);
  });

  it("a throttled forecast carries Microsoft's consumption retry header", async () => {
    const { client } = reader(() =>
      json({ error: { code: "TooManyRequests" } }, 429, {
        "x-ms-ratelimit-microsoft.consumption-retry-after": "30",
      }),
    );
    const err = await client.costForecast(SUB, "2026-12-20", "2026-12-31").catch((e) => e);
    expect(err.transient).toBe(true);
    expect(err.retryAfterMs).toBe(30_000);
  });

  it("follows nextLink for ARM lists and reports a cyclic listing as incomplete", async () => {
    let n = 0;
    const { client } = reader((url) =>
      json({
        value: [{ id: `l${n++}` }],
        nextLink: `https://management.azure.com${url.pathname}?api-version=2016-09-01&page=x`,
      }),
    );
    const read = await client.armList(
      `/subscriptions/${SUB}/providers/Microsoft.Authorization/locks`,
      "2016-09-01",
      "locks",
    );
    expect(read.complete).toBe(false);
    expect(read.reason).toBe("repeated_token");
    expect(read.rows.length).toBeGreaterThan(0);
  });

  it("the provider reads RBAC per subscription and keeps only referenced role definitions", async () => {
    const { client, calls } = reader((url) =>
      url.pathname.endsWith("/roleAssignments")
        ? json({
            value: [
              {
                id: `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleAssignments/a`,
                name: "a",
                properties: {
                  roleDefinitionId: `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleDefinitions/r1`,
                  principalId: "p",
                  principalType: "Group",
                  scope: `/subscriptions/${SUB}`,
                },
              },
            ],
          })
        : json({
            value: [
              {
                id: `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleDefinitions/r1`,
                name: "r1",
                properties: { roleName: "Reader", type: "BuiltInRole" },
              },
              {
                id: `/subscriptions/${SUB}/providers/Microsoft.Authorization/roleDefinitions/r2`,
                name: "r2",
                properties: { roleName: "Owner", type: "BuiltInRole" },
              },
            ],
          }),
    );
    const read = await new AzureProvider(client).readProviderRecords("rbac", [SUB]);
    expect(read.complete).toBe(true);
    expect(read.rows.map((r) => r.source).sort()).toEqual(["role_assignment", "role_definition"]);
    expect(read.rows.find((r) => r.source === "role_definition")!.title).toBe("Reader");
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(calls.map((c) => c.url.searchParams.get("api-version"))).toEqual([
      "2022-04-01",
      "2022-04-01",
    ]);
  });
});
