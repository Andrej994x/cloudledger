import type {
  Budget,
  ClassificationRule,
  Client,
  Connection,
  Finding,
  GovernancePolicy,
  MetricPoint,
  Recommendation,
  Relationship,
  Resource,
} from "@/lib/domain/types";

export const SUB = "00000000-0000-0000-0000-0000000000a1";

let seq = 0;
const nextId = (prefix: string) => `${prefix}-${++seq}`;

export function resource(overrides: Partial<Resource> = {}): Resource {
  const name = overrides.name ?? nextId("res");
  const providerType = overrides.providerType ?? "microsoft.storage/storageaccounts";
  return {
    id: overrides.id ?? nextId("r"),
    clientId: "client-1",
    connectionId: "conn-1",
    subscriptionId: "sub-1",
    provider: "azure",
    externalId: `/subscriptions/${SUB}/resourceGroups/rg-app/providers/${providerType}/${name}`,
    name,
    providerType,
    category: "storage",
    region: "westeurope",
    resourceGroup: "rg-app",
    sku: null,
    kind: null,
    status: null,
    healthState: "healthy",
    tags: {},
    properties: {},
    projectId: null,
    projectSource: "none",
    environmentId: null,
    environmentSource: "none",
    firstSeenAt: "2026-11-01T00:00:00Z",
    lastSeenAt: "2026-12-04T00:00:00Z",
    lastSyncedAt: "2026-12-04T00:00:00Z",
    deletedAt: null,
    ...overrides,
  };
}

export function rel(
  sourceId: string,
  targetId: string,
  type: Relationship["type"] = "attached_to",
): Relationship {
  return {
    id: nextId("rel"),
    clientId: "client-1",
    sourceId,
    targetId,
    type,
    origin: "verified",
    evidence: null,
  };
}

export function rule(overrides: Partial<ClassificationRule> = {}): ClassificationRule {
  return {
    id: overrides.id ?? nextId("rule"),
    clientId: null,
    name: "rule",
    matchType: "tag",
    matchKey: "env",
    matchValue: "prod",
    projectId: null,
    environmentId: null,
    priority: 100,
    enabled: true,
    createdAt: "2026-11-01T00:00:00Z",
    ...overrides,
  };
}

export function client(overrides: Partial<Client> = {}): Client {
  return {
    id: "client-1",
    name: "Client One",
    description: null,
    industry: null,
    color: "#257de0",
    contactName: null,
    contactEmail: null,
    contactPhone: null,
    website: null,
    tags: [],
    notes: null,
    archivedAt: null,
    createdAt: "2026-11-01T00:00:00Z",
    ...overrides,
  };
}

export function connection(overrides: Partial<Connection> = {}): Connection {
  return {
    id: "conn-1",
    clientId: "client-1",
    provider: "azure",
    displayName: "Client One Azure",
    authMethod: "service_principal",
    externalTenantId: null,
    externalTenantName: null,
    applicationId: null,
    status: "active",
    statusMessage: null,
    capabilities: {},
    newSubscriptions: "ask",
    isSynthetic: false,
    credentialExpiresAt: null,
    lastValidatedAt: null,
    lastSyncAt: "2026-12-04T06:00:00Z",
    lastSuccessfulSyncAt: "2026-12-04T06:00:00Z",
    createdAt: "2026-11-01T00:00:00Z",
    ...overrides,
  };
}

export function budget(overrides: Partial<Budget> = {}): Budget {
  return {
    id: nextId("budget"),
    clientId: "client-1",
    scopeType: "client",
    subscriptionId: null,
    projectId: null,
    environmentId: null,
    name: "Monthly",
    amount: 1000,
    currency: "EUR",
    period: "monthly",
    thresholds: [50, 80, 90, 100],
    active: true,
    createdAt: "2026-11-01T00:00:00Z",
    ...overrides,
  };
}

export function policy(overrides: Partial<GovernancePolicy> = {}): GovernancePolicy {
  return {
    id: nextId("policy"),
    clientId: null,
    requiredTags: ["owner", "environment"],
    requireEnvironment: true,
    requireProject: false,
    requireBudget: true,
    enabled: true,
    ...overrides,
  };
}

export function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: nextId("finding"),
    clientId: "client-1",
    subscriptionId: "sub-1",
    resourceId: null,
    ruleId: "defender.assessment-1",
    source: "defender",
    title: "Finding",
    severity: "high",
    description: "d",
    evidence: {},
    risk: null,
    remediation: "fix",
    portalUrl: null,
    status: "open",
    assignedTo: null,
    firstDetectedAt: "2026-12-03T00:00:00Z",
    lastObservedAt: "2026-12-04T00:00:00Z",
    resolvedAt: null,
    providerStatus: "Unhealthy",
    providerStatusAt: "2026-12-03T00:00:00Z",
    providerIdentity: "/subscriptions/sub-1/providers/microsoft.security/assessments/assessment-1",
    isCurrent: true,
    retiredAt: null,
    retiredReason: null,
    ...overrides,
  };
}

export function recommendation(overrides: Partial<Recommendation> = {}): Recommendation {
  return {
    id: nextId("rec"),
    clientId: "client-1",
    subscriptionId: null,
    resourceId: null,
    ruleId: "advisor.cost",
    category: "cost",
    impact: "medium",
    title: "Recommendation",
    explanation: "e",
    evidence: {},
    recommendedAction: "a",
    advisorSavingsAmount: null,
    advisorAnnualSavingsAmount: null,
    savingsCurrency: null,
    limitations: null,
    sources: ["advisor"],
    status: "open",
    assignedTo: null,
    firstDetectedAt: "2026-12-03T00:00:00Z",
    lastEvaluatedAt: "2026-12-04T00:00:00Z",
    externalId: "/subscriptions/s1/providers/Microsoft.Advisor/recommendations/r1",
    providerStatus: "New",
    providerStatusAt: "2026-12-03T00:00:00Z",
    providerIdentity: "/subscriptions/s1/providers/microsoft.advisor/recommendations/r1",
    isCurrent: true,
    retiredAt: null,
    retiredReason: null,
    notYetReread: false,
    ...overrides,
  };
}

export function dailyCpu(resourceId: string, values: number[], end = "2026-12-03"): MetricPoint[] {
  const endMs = Date.parse(`${end}T00:00:00Z`);
  return values.map((value, i) => ({
    resourceId,
    metric: "cpu_percent",
    granularity: "P1D",
    t: new Date(endMs - (values.length - 1 - i) * 86_400_000).toISOString(),
    value,
  }));
}
