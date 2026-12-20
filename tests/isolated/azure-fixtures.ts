/**
 * Synthetic Microsoft estates for the network-isolated fixture. Every value is distinguishable
 * per tenant and subscription (names, amounts, currencies, scores, titles), so a row that
 * appears in the wrong organization, client or connection, or two values added together,
 * are visible. Nothing here is a recorded Azure response; shapes follow the documented APIs
 * the reader parses (see src/lib/cloud/providers/azure/client.ts).
 */

export interface FixtureSubscription {
  key: string;
  id: string;
  name: string;
  /** Daily cost Cost Management reports for the subscription's virtual machine. */
  cost: number;
  scoreCurrent: number;
}

/** One Azure connection: its own Entra tenant, app registration, mock secret and currency. */
export interface FixtureConnection {
  key: string;
  client: string;
  tenantId: string;
  appId: string;
  /** Mock client secret; only the loopback mock Entra endpoint accepts it. */
  secret: string;
  currency: string;
  subscriptions: FixtureSubscription[];
}

export interface FixtureOrganization {
  key: "t1" | "t2" | "t3";
  name: string;
  connections: FixtureConnection[];
}

const sub = (key: string, id: string, cost: number, scoreCurrent: number): FixtureSubscription => ({
  key,
  id,
  name: `${key.toUpperCase()} subscription`,
  cost,
  scoreCurrent,
});

const conn = (
  key: string,
  client: string,
  n: string,
  currency: string,
  subscriptions: FixtureSubscription[],
): FixtureConnection => ({
  key,
  client,
  tenantId: `${n.repeat(4)}-0000-4000-8000-${n.repeat(6)}`,
  appId: `${n.repeat(4)}-0000-4000-8000-${n}${"a".repeat(10)}`,
  secret: `TEST_ONLY_mock_secret_${key}`,
  currency,
  subscriptions,
});

/** Three organizations: an MSP with two client tenants, a second MSP, a single-client company. */
export const ORGANIZATIONS: FixtureOrganization[] = [
  {
    key: "t1",
    name: "Isolated Org One",
    connections: [
      conn("t1c1", "T1 Client Alpha", "a1", "EUR", [
        sub("t1s1", "a1a1a1a1-1111-4111-8111-000000000011", 111.11, 11),
        sub("t1s2", "a1a1a1a1-1111-4111-8111-000000000012", 112.12, 12),
      ]),
      conn("t1c2", "T1 Client Beta", "a2", "CHF", [
        sub("t1s3", "a2a2a2a2-1111-4111-8111-000000000013", 113.13, 13),
      ]),
    ],
  },
  {
    key: "t2",
    name: "Isolated Org Two",
    connections: [
      conn("t2c1", "T2 Client Gamma", "b1", "USD", [
        sub("t2s1", "b1b1b1b1-2222-4222-8222-000000000021", 221.21, 21),
      ]),
      conn("t2c2", "T2 Client Delta", "b2", "CAD", [
        sub("t2s2", "b2b2b2b2-2222-4222-8222-000000000022", 222.22, 22),
      ]),
    ],
  },
  {
    key: "t3",
    name: "Isolated Org Three",
    connections: [
      conn("t3c1", "T3 Client Epsilon", "c1", "GBP", [
        sub("t3s1", "c1c1c1c1-3333-4333-8333-000000000031", 331.31, 31),
      ]),
    ],
  },
];

export const ALL_CONNECTIONS = ORGANIZATIONS.flatMap((o) =>
  o.connections.map((c) => ({ org: o, connection: c })),
);

export const ALL_SUBSCRIPTIONS = ALL_CONNECTIONS.flatMap(({ org, connection }) =>
  connection.subscriptions.map((s) => ({ org, connection, sub: s })),
);

export function ownerOfSubscription(id: string) {
  return ALL_SUBSCRIPTIONS.find((x) => x.sub.id === id.toLowerCase());
}

const root = (s: FixtureSubscription) => `/subscriptions/${s.id}`;
const group = (s: FixtureSubscription) => `${root(s)}/resourceGroups/rg-${s.key}`;

/** Two resources per subscription, named after it. */
export function resources(s: FixtureSubscription) {
  const base = { location: "westeurope", resourceGroup: `rg-${s.key}`, subscriptionId: s.id };
  return [
    {
      ...base,
      id: `${group(s)}/providers/Microsoft.Compute/virtualMachines/${s.key}-vm`,
      name: `${s.key}-vm`,
      type: "Microsoft.Compute/virtualMachines",
      tags: { owner: `${s.key}-owner` },
      properties: { provisioningState: "Succeeded" },
    },
    {
      ...base,
      id: `${group(s)}/providers/Microsoft.Storage/storageAccounts/${s.key}st`,
      name: `${s.key}st`,
      type: "Microsoft.Storage/storageAccounts",
      tags: {},
      properties: { provisioningState: "Succeeded" },
    },
  ];
}

export function healthRows(s: FixtureSubscription) {
  return resources(s)
    .filter((r) => r.type === "Microsoft.Compute/virtualMachines")
    .map((r) => ({
      id: `${r.id}/providers/Microsoft.ResourceHealth/availabilityStatuses/current`,
      properties: { availabilityState: "Available" },
    }));
}

export function advisorRows(s: FixtureSubscription) {
  const vm = resources(s)[0]!;
  return [
    {
      id: `${vm.id}/providers/Microsoft.Advisor/recommendations/${s.key}-rec`,
      properties: {
        category: "HighAvailability",
        impact: "High",
        shortDescription: {
          problem: `${s.key.toUpperCase()} Advisor recommendation`,
          solution: "Fixture",
        },
        resourceMetadata: { resourceId: vm.id },
      },
    },
  ];
}

export function defenderRows(s: FixtureSubscription) {
  const vm = resources(s)[0]!;
  return [
    {
      id: `${vm.id}/providers/Microsoft.Security/assessments/${s.key}-assess`,
      properties: {
        displayName: `${s.key.toUpperCase()} Defender assessment`,
        metadata: { severity: "High" },
        resourceDetails: { Id: vm.id },
      },
    },
  ];
}

export function secureScoreRows(s: FixtureSubscription) {
  const id = `${root(s)}/providers/Microsoft.Security/secureScores/ascScore`;
  return [
    {
      id,
      type: "Microsoft.Security/secureScores",
      name: "ascScore",
      subscriptionId: s.id,
      properties: {
        displayName: `${s.key} score`,
        score: { current: s.scoreCurrent, max: 100, percentage: s.scoreCurrent / 100 },
        weight: 4,
      },
    },
  ];
}

export function serviceHealthRows(s: FixtureSubscription) {
  return [
    {
      id: `${root(s)}/providers/Microsoft.ResourceHealth/events/${s.key.toUpperCase()}EV`,
      name: `${s.key.toUpperCase()}EV`,
      subscriptionId: s.id,
      eventType: "ServiceIssue",
      status: "Active",
      title: `${s.key.toUpperCase()} service issue`,
      summary: `Fixture event of ${s.key}`,
      impactStart: new Date(Date.now() - 3_600_000).toISOString(),
      impact: [],
    },
  ];
}

export function activityRows(s: FixtureSubscription) {
  return [
    {
      eventDataId: `${s.key}-evt`,
      correlationId: `${s.key}-corr`,
      operationName: { value: `Fixture/${s.key}/write` },
      status: { value: "Succeeded" },
      category: { value: "Administrative" },
      eventTimestamp: new Date(Date.now() - 60_000).toISOString(),
      resourceId: resources(s)[0]!.id,
    },
  ];
}

export function costResponse(
  s: FixtureSubscription,
  currency: string,
  groupName: string,
  toDate: string,
  amount = s.cost,
) {
  return {
    properties: {
      columns: ["Cost", "UsageDate", "ResourceId", groupName, "Currency"].map((name) => ({ name })),
      rows: [
        [
          amount,
          Number(toDate.slice(0, 10).replaceAll("-", "")),
          resources(s)[0]!.id,
          groupName === "ServiceName" ? "Virtual Machines" : "Usage",
          currency,
        ],
      ],
    },
  };
}

// ---------------------------------------------------------------- C2–C6 sources
// Documented shapes (docs/analysis/azure-api-coverage/10), synthetic and per-subscription
// distinguishable. Keys are SOURCE_QUERIES names (Resource Graph) or ARM list names.

export type C2C6GraphSource =
  | "changes"
  | "policyAssignments"
  | "policySummary"
  | "policyStates"
  | "alerts"
  | "backupItems"
  | "backupJobs"
  | "patchAssessment"
  | "impactedResources"
  | "maintenance";

export function c2c6GraphRows(s: FixtureSubscription, source: C2C6GraphSource): unknown[] {
  const vm = resources(s)[0]!;
  const st = resources(s)[1]!;
  const assignment = `${root(s)}/providers/Microsoft.Authorization/policyAssignments/${s.key}-tags`;
  const now = Date.now();
  const ago = (h: number) => new Date(now - h * 3_600_000).toISOString();
  switch (source) {
    case "changes":
      return [
        {
          id: `${vm.id}/providers/Microsoft.Resources/changes/${s.key}-chg1`,
          subscriptionId: s.id,
          changeTime: ago(5),
          targetResourceId: vm.id,
          targetResourceType: "microsoft.compute/virtualmachines",
          changeType: "Update",
          changedBy: `${s.key}-operator@example.test`,
          changedByType: "User",
          clientType: "Azure Portal",
          changes: {
            "tags.owner": {
              propertyChangeType: "Update",
              previousValue: "none",
              newValue: `${s.key}-owner`,
            },
          },
        },
        {
          // A deleted resource that never was in the inventory.
          id: `${group(s)}/providers/Microsoft.Storage/storageAccounts/${s.key}gone/providers/Microsoft.Resources/changes/${s.key}-chg2`,
          subscriptionId: s.id,
          changeTime: ago(30),
          targetResourceId: `${group(s)}/providers/Microsoft.Storage/storageAccounts/${s.key}gone`,
          changeType: "Delete",
        },
      ];
    case "policyAssignments":
      return [
        {
          id: assignment,
          name: `${s.key}-tags`,
          subscriptionId: s.id,
          displayName: `${s.key.toUpperCase()} require tags`,
          enforcementMode: "Default",
          scope: root(s),
        },
      ];
    case "policySummary":
      return [
        {
          subscriptionId: s.id,
          assignmentId: assignment.toLowerCase(),
          complianceState: "NonCompliant",
          records: 1,
        },
        {
          subscriptionId: s.id,
          assignmentId: assignment.toLowerCase(),
          complianceState: "Compliant",
          records: 1,
        },
      ];
    case "policyStates":
      return [
        {
          subscriptionId: s.id,
          complianceState: "NonCompliant",
          resourceId: st.id,
          assignmentId: assignment,
          definitionId: "/providers/Microsoft.Authorization/policyDefinitions/require-tag",
          timestamp: ago(6),
        },
      ];
    case "alerts":
      return [
        {
          id: `${root(s)}/providers/Microsoft.AlertsManagement/alerts/${s.key}-alert`,
          name: `${s.key.toUpperCase()} CPU alert`,
          subscriptionId: s.id,
          essentials: {
            severity: "Sev2",
            signalType: "Metric",
            monitorCondition: "Fired",
            alertState: "New",
            targetResource: vm.id,
            startDateTime: ago(2),
          },
        },
      ];
    case "backupItems":
      return [
        {
          id: `${group(s)}/providers/Microsoft.RecoveryServices/vaults/${s.key}-rsv/backupFabrics/Azure/protectionContainers/c/protectedItems/vm;${s.key}`,
          type: "microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems",
          subscriptionId: s.id,
          properties: {
            friendlyName: `${s.key}-vm`,
            sourceResourceId: vm.id,
            protectionState: "Protected",
            lastBackupStatus: "Completed",
            lastBackupTime: ago(10),
          },
        },
      ];
    case "backupJobs":
      return [
        {
          id: `${group(s)}/providers/Microsoft.RecoveryServices/vaults/${s.key}-rsv/backupJobs/${s.key}-job`,
          type: "microsoft.recoveryservices/vaults/backupjobs",
          subscriptionId: s.id,
          properties: {
            status: "Failed",
            operation: "Backup",
            startTime: ago(12),
            entityFriendlyName: `${s.key}-vm`,
          },
        },
      ];
    case "patchAssessment":
      return [
        {
          id: `${vm.id}/patchAssessmentResults/latest`,
          type: "microsoft.compute/virtualmachines/patchassessmentresults",
          subscriptionId: s.id,
          properties: { status: "Succeeded", availablePatchCountByClassification: { security: 1 } },
        },
      ];
    case "impactedResources":
      return [
        {
          id: `${root(s)}/providers/Microsoft.ResourceHealth/events/${s.key.toUpperCase()}EV/impactedResources/${s.key}-ir`,
          subscriptionId: s.id,
          properties: { targetResourceId: vm.id, targetRegion: "westeurope" },
        },
      ];
    case "maintenance":
      return [
        {
          id: `${root(s)}/providers/Microsoft.Maintenance/updates/${s.key}-upd`,
          subscriptionId: s.id,
          properties: {
            resourceId: vm.id,
            status: "Pending",
            impactType: "Freeze",
            notBefore: new Date(now + 3 * 86_400_000).toISOString(),
          },
        },
      ];
  }
}

export type C2C6ArmList = "locks" | "roleAssignments" | "roleDefinitions" | "pricings";

const READER_ROLE = "acdd72a7-3385-48ef-bd42-f606fba81ae7";

export function c2c6ArmRows(s: FixtureSubscription, list: C2C6ArmList): unknown[] {
  switch (list) {
    case "locks":
      return [
        {
          id: `${group(s)}/providers/Microsoft.Authorization/locks/${s.key}-keep`,
          name: `${s.key}-keep`,
          properties: { level: "CanNotDelete", notes: `${s.key} lock` },
        },
      ];
    case "roleAssignments":
      return [
        {
          id: `${root(s)}/providers/Microsoft.Authorization/roleAssignments/${s.key}-ra`,
          name: `${s.key}-ra`,
          properties: {
            roleDefinitionId: `${root(s)}/providers/Microsoft.Authorization/roleDefinitions/${READER_ROLE}`,
            principalId: `${s.id.slice(0, 8)}-0000-4000-8000-000000000001`,
            principalType: "ServicePrincipal",
            scope: root(s),
          },
        },
      ];
    case "roleDefinitions":
      return [
        {
          id: `${root(s)}/providers/Microsoft.Authorization/roleDefinitions/${READER_ROLE}`,
          name: READER_ROLE,
          properties: {
            roleName: "Reader",
            type: "BuiltInRole",
            permissions: [{ actions: ["*/read"] }],
          },
        },
      ];
    case "pricings":
      return [
        {
          id: `${root(s)}/providers/Microsoft.Security/pricings/VirtualMachines`,
          name: "VirtualMachines",
          properties: {
            pricingTier: s.scoreCurrent % 2 ? "Standard" : "Free",
            subPlan: s.scoreCurrent % 2 ? "P2" : null,
          },
        },
      ];
  }
}

/** Microsoft's forecast for the rest of the month: one row per remaining day, in the connection currency. */
export function forecastResponse(
  s: FixtureSubscription,
  currency: string,
  from: string,
  to: string,
) {
  const rows: unknown[][] = [];
  for (
    let d = new Date(`${from.slice(0, 10)}T00:00:00Z`);
    d <= new Date(`${to.slice(0, 10)}T00:00:00Z`);
    d = new Date(d.getTime() + 86_400_000)
  )
    rows.push([
      s.cost + 0.5,
      Number(d.toISOString().slice(0, 10).replaceAll("-", "")),
      "Forecast",
      currency,
    ]);
  return {
    properties: {
      columns: ["Cost", "UsageDate", "CostStatus", "Currency"].map((name) => ({ name })),
      rows,
    },
  };
}
