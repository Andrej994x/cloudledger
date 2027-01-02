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
  /** Extra network security groups (scale fixture: large estates, Resource Graph paging). */
  extra?: number;
  /** Customer directories (Azure AD B2C) that are billed to the subscription. */
  directories?: { name: string; tenantId: string }[];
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
  /**
   * Scale fixture: the Microsoft principal (tenant and app registration) when several
   * connections share one; a token of the principal may read every subscription of it.
   */
  principal?: string;
}

export interface FixtureOrganization {
  key: string;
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
export const ORGANIZATIONS: (FixtureOrganization & { key: "t1" | "t2" | "t3" })[] = [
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

/**
 * Scale fixture (C2–C6 §6): 10 organizations, 20 connections, 50 subscriptions. One large client
 * (10 subscriptions, 1,520 resources: more than one Resource Graph page), small clients, two
 * connections sharing one principal in one tenant (P1, distinct subscriptions), a principal shared
 * by connections of two organizations (P2), and two applications in one tenant (S03: Cost
 * Management's QPU quota is per tenant).
 */
const two = (n: number) => String(n).padStart(2, "0");
const scaleTenant = (o: number, c: number) =>
  `5ca1e0${two(o)}-0000-4000-8000-${two(c).padStart(12, "0")}`;
const scaleApp = (o: number, c: number) =>
  `5ca1ea${two(o)}-0000-4000-8000-${two(c).padStart(12, "0")}`;
const CURRENCIES = ["EUR", "USD", "GBP", "CHF", "CAD", "SEK", "NOK", "DKK", "PLN", "JPY"];
function scaleConn(
  o: number,
  c: number,
  subs: number,
  opts: {
    extra?: number;
    identity?: [number, number];
    principal?: string;
    tenantOf?: [number, number];
  } = {},
): FixtureConnection {
  const key = `s${two(o)}c${c}`;
  const [io, ic] = opts.identity ?? [o, c];
  const [to, tc] = opts.tenantOf ?? [io, ic];
  return {
    key,
    client: `S${two(o)} Client ${c}`,
    tenantId: scaleTenant(to, tc),
    appId: scaleApp(io, ic),
    secret: `TEST_ONLY_mock_secret_s${two(io)}c${ic}`,
    currency: CURRENCIES[(o + c) % CURRENCIES.length]!,
    ...(opts.principal ? { principal: opts.principal } : {}),
    subscriptions: Array.from({ length: subs }, (_, i) => ({
      key: `${key}s${i + 1}`,
      id: `5ca1e5${two(o)}-${two(c)}00-4000-8000-${String(i + 1).padStart(12, "0")}`,
      name: `${key.toUpperCase()}S${i + 1} subscription`,
      cost: Number(`${o}${c}.${two(i + 1)}`),
      scoreCurrent: o + c + i,
      ...(opts.extra ? { extra: opts.extra } : {}),
    })),
  };
}
export const SCALE_ORGANIZATIONS: FixtureOrganization[] = [
  {
    key: "s01",
    name: "Scale Org 01 (large MSP)",
    connections: [
      scaleConn(1, 1, 10, { extra: 150 }),
      scaleConn(1, 2, 4, { principal: "P2" }),
      scaleConn(1, 3, 3, { principal: "P1" }),
      scaleConn(1, 4, 3, { principal: "P1", identity: [1, 3] }),
    ],
  },
  {
    key: "s02",
    name: "Scale Org 02",
    connections: [
      scaleConn(2, 1, 4),
      scaleConn(2, 2, 4),
      scaleConn(2, 3, 2, { principal: "P2", identity: [1, 2] }),
    ],
  },
  {
    key: "s03",
    name: "Scale Org 03 (one tenant, two applications)",
    connections: [scaleConn(3, 1, 3), scaleConn(3, 2, 2, { tenantOf: [3, 1] })],
  },
  { key: "s04", name: "Scale Org 04", connections: [scaleConn(4, 1, 2), scaleConn(4, 2, 1)] },
  { key: "s05", name: "Scale Org 05", connections: [scaleConn(5, 1, 2)] },
  { key: "s06", name: "Scale Org 06", connections: [scaleConn(6, 1, 2), scaleConn(6, 2, 1)] },
  { key: "s07", name: "Scale Org 07", connections: [scaleConn(7, 1, 1), scaleConn(7, 2, 1)] },
  { key: "s08", name: "Scale Org 08", connections: [scaleConn(8, 1, 2)] },
  { key: "s09", name: "Scale Org 09", connections: [scaleConn(9, 1, 1), scaleConn(9, 2, 1)] },
  { key: "s10", name: "Scale Org 10", connections: [scaleConn(10, 1, 1)] },
];

export const ALL_CONNECTIONS = ORGANIZATIONS.flatMap((o) =>
  o.connections.map((c) => ({ org: o, connection: c })),
);

export const ALL_SUBSCRIPTIONS = ALL_CONNECTIONS.flatMap(({ org, connection }) =>
  connection.subscriptions.map((s) => ({ org, connection, sub: s })),
);

/**
 * Onboarding rehearsal (onboarding.spec.ts): the tenants of two clients that are connected
 * through the application itself. Nothing of them is seeded. The first one pays for two customer
 * directories; Azure names both, and only one of them is connected in the test.
 */
export const LINKED_DIRECTORIES = {
  connected: { name: "shoppers-e2.example", tenantId: "e2e2e2e2-0000-4000-8000-e2e2e2e2e2e2" },
  onlyDetected: { name: "partners-e3.example", tenantId: "e3e3e3e3-0000-4000-8000-e3e3e3e3e3e3" },
};
export const ONBOARDING_CONNECTIONS = {
  a: conn("r1c1", "Rehearsal Client A", "e1", "EUR", [
    {
      ...sub("r1s1", "e1e1e1e1-1111-4111-8111-000000000041", 41.41, 41),
      directories: Object.values(LINKED_DIRECTORIES),
    },
    sub("r1s2", "e1e1e1e1-1111-4111-8111-000000000042", 42.42, 42),
  ]),
  b: conn("r1c2", "Rehearsal Client B", "f1", "USD", [
    { ...sub("r1s3", "f1f1f1f1-1111-4111-8111-000000000051", 51.51, 51), extra: 3 },
    sub("r1s4", "f1f1f1f1-1111-4111-8111-000000000052", 52.52, 52),
  ]),
};

/** Every connection the mock knows: the acceptance organizations, the scale and the rehearsal. */
export const KNOWN_CONNECTIONS = [
  ...ORGANIZATIONS,
  ...SCALE_ORGANIZATIONS,
  { key: "r1", name: "Rehearsal", connections: Object.values(ONBOARDING_CONNECTIONS) },
].flatMap((o: FixtureOrganization) => o.connections.map((c) => ({ org: o, connection: c })));
export const KNOWN_SUBSCRIPTIONS = KNOWN_CONNECTIONS.flatMap(({ org, connection }) =>
  connection.subscriptions.map((s) => ({ org, connection, sub: s })),
);

/** The Microsoft principal a token stands for (the connection itself unless shared). */
export const principalOf = (c: FixtureConnection) => c.principal ?? c.key;

export function ownerOfSubscription(id: string) {
  return KNOWN_SUBSCRIPTIONS.find((x) => x.sub.id === id.toLowerCase());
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
    ...Array.from({ length: s.extra ?? 0 }, (_, i) => ({
      ...base,
      id: `${group(s)}/providers/Microsoft.Network/networkSecurityGroups/${s.key}-nsg${i + 1}`,
      name: `${s.key}-nsg${i + 1}`,
      type: "Microsoft.Network/networkSecurityGroups",
      tags: {},
      properties: { provisioningState: "Succeeded" },
    })),
    ...(s.directories ?? []).map((d) => ({
      ...base,
      location: "europe",
      id: `${group(s)}/providers/Microsoft.AzureActiveDirectory/b2cDirectories/${d.name}`,
      name: d.name,
      type: "Microsoft.AzureActiveDirectory/b2cDirectories",
      tags: {},
      properties: { tenantId: d.tenantId, provisioningState: "Succeeded" },
    })),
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
            // t1s1's alert is Sev1, so the Sev0/Sev1 notification producer runs (MT-E).
            severity: s.key === "t1s1" ? "Sev1" : "Sev2",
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
