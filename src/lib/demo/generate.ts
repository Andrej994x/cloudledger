import {
  armKey,
  extractAzureRelationships,
  normalizeAzureResource,
} from "@/lib/cloud/normalization/azure";
import { planClassification } from "@/lib/domain/classification";
import { diffConfig } from "@/lib/domain/config-diff";
import { addDays, DAY_MS, eachDay, endOfMonth, startOfMonth, toISODate } from "@/lib/domain/dates";
import {
  ADVISOR_SAVINGS_LIMITATIONS,
  advisorCategoryOf,
  advisorRuleId,
  type AdvisorProviderStatus,
} from "@/lib/domain/advisor";
import type {
  ActivityLogEntry,
  ForecastPoint,
  MonitorAlert,
  ProviderRecord,
  AppNotification,
  AuditEntry,
  Budget,
  BudgetAlert,
  Capability,
  CapabilityStatus,
  Change,
  ClassificationRule,
  Client,
  Connection,
  CostRecord,
  Environment,
  Finding,
  SecureScore,
  FindingStatus,
  GovernancePolicy,
  GraphConnection,
  HealthEvent,
  HistoryEntry,
  Invitation,
  Member,
  MetricName,
  MetricPoint,
  NotificationPreference,
  Organization,
  Priority,
  Project,
  Recommendation,
  RecommendationStatus,
  Relationship,
  ReportLogEntry,
  Resource,
  Subscription,
  SyncJob,
} from "@/lib/domain/types";
import type { DirectoryObject } from "@/lib/domain/directory";
import { NOTIFICATION_CATEGORIES } from "@/lib/domain/types";
import type { DemoResourceSpec } from "./builder";
import { generateDirectory } from "./directory";
import type { ApiPermission, DirectoryLink } from "./directory-relations";
import type { DirectoryChange } from "@/lib/domain/directory-changes";
import { demoEstate } from "./estate";
import { hash32, Rng, stableUuid } from "./prng";
import { generateExpansion } from "./expansion";

/**
 * Deterministic synthetic dataset for the public demo and authenticated demo workspaces.
 *
 * The estate is described as Azure Resource Graph documents and pushed through the same
 * normalization, relationship extraction and classification as real data. Microsoft records
 * (Defender for Cloud, Secure Score, Azure Advisor) are fixed synthetic fixtures marked
 * `synthetic`. Costs, metrics, changes and history are generated from seeded pseudo-random
 * series around realistic baselines and are consistent with the story told by the resources
 * (e.g. a database scale-up appears as a configuration change, higher daily costs, a health
 * event and a notification).
 *
 * Output depends only on the (hour-truncated) anchor time, so every visitor sees the same
 * data, shifted to look current.
 */

export const DEMO_DATASET_VERSION = 1;
const HISTORY_DAYS = 90;
const FIRST_SYNC_DAYS_AGO = 88;
const METRIC_DAYS = 30;

export interface DemoDataset {
  version: number;
  generatedAt: string;
  today: string;
  organization: Organization;
  currentUserId: string;
  members: Member[];
  invitations: Invitation[];
  clients: Client[];
  connections: Connection[];
  /** Synthetic Microsoft Entra directories (see ./directory). */
  graphConnections: GraphConnection[];
  directoryObjects: DirectoryObject[];
  directoryLinks: DirectoryLink[];
  directoryApiPermissions: ApiPermission[];
  directoryChanges: DirectoryChange[];
  subscriptions: Subscription[];
  environments: Environment[];
  projects: Project[];
  classificationRules: ClassificationRule[];
  resources: Resource[];
  relationships: Relationship[];
  costs: CostRecord[];
  budgets: Budget[];
  budgetAlerts: BudgetAlert[];
  findings: Finding[];
  secureScores: SecureScore[];
  findingHistory: Record<string, HistoryEntry[]>;
  recommendations: Recommendation[];
  recommendationHistory: Record<string, HistoryEntry[]>;
  metrics: MetricPoint[];
  healthEvents: HealthEvent[];
  changes: Change[];
  syncJobs: SyncJob[];
  policies: GovernancePolicy[];
  notifications: AppNotification[];
  notificationPreferences: NotificationPreference[];
  auditLogs: AuditEntry[];
  reports: ReportLogEntry[];
  /** C2–C6 synthetic Microsoft records (see ./expansion). */
  providerRecords: ProviderRecord[];
  forecast: ForecastPoint[];
  monitorAlerts: MonitorAlert[];
  alertHistory: Record<string, HistoryEntry[]>;
  activityLog: ActivityLogEntry[];
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

export function generateDemoDataset(anchor: Date = new Date()): DemoDataset {
  const now = new Date(Math.floor(anchor.getTime() / 3_600_000) * 3_600_000);
  const nowMs = now.getTime();
  const today = toISODate(now);
  const dataThrough = addDays(today, -1);
  /** ISO timestamp `days` (fractional allowed) before now. */
  const ago = (days: number, hours = 0) =>
    new Date(nowMs - days * DAY_MS - hours * 3_600_000).toISOString();
  const dateAgo = (days: number) => addDays(today, -days);

  const estate = demoEstate();

  // ---------------------------------------------------------------- organization & people
  const organization: Organization = {
    id: stableUuid("organization"),
    name: "Atlas Cloud Partners",
    type: "msp",
    isDemo: true,
    defaultCurrency: "EUR",
    timezone: "Europe/Berlin",
    settings: {
      sync_interval_hours: 24,
      stale_after_hours: 48,
      retention_days: { metrics: 30, changes: 180, sync_events: 30, notifications: 90 },
    },
  };
  const currentUserId = stableUuid("user:demo");
  const people = [
    {
      key: "demo",
      name: "Demo User",
      email: "you@demo.cloudledger.example",
      role: "owner",
      days: 90,
    },
    {
      key: "elena",
      name: "Elena Novak",
      email: "elena.novak@atlas-cloud.example",
      role: "admin",
      days: 89,
    },
    {
      key: "marco",
      name: "Marco Rossi",
      email: "marco.rossi@atlas-cloud.example",
      role: "cloud_engineer",
      days: 80,
    },
    {
      key: "priya",
      name: "Priya Shah",
      email: "priya.shah@atlas-cloud.example",
      role: "finance",
      days: 75,
    },
    {
      key: "tom",
      name: "Tom Becker",
      email: "tom.becker@atlas-cloud.example",
      role: "security_analyst",
      days: 60,
    },
    {
      key: "ana",
      name: "Ana Petrovska",
      email: "ana.petrovska@atlas-cloud.example",
      role: "viewer",
      days: 21,
    },
  ] as const;
  const userId = (key: string) => (key === "demo" ? currentUserId : stableUuid(`user:${key}`));
  const label = (key: (typeof people)[number]["key"]) => people.find((p) => p.key === key)!.name;

  // ---------------------------------------------------------------- environments
  const environments: Environment[] = (
    [
      ["Production", "production", "#e03131", 10],
      ["Staging", "staging", "#f08c00", 20],
      ["UAT", "uat", "#ae3ec9", 30],
      ["Testing", "testing", "#1c7ed6", 40],
      ["Development", "development", "#2f9e44", 50],
    ] as const
  ).map(([name, kind, color, sortOrder]) => ({
    id: stableUuid(`env:${kind}`),
    name,
    kind,
    color,
    sortOrder,
  }));
  const envId = (kind: Environment["kind"]) => environments.find((e) => e.kind === kind)!.id;

  // ---------------------------------------------------------------- clients, connections, subscriptions
  const clients: Client[] = [];
  const connections: Connection[] = [];
  const subscriptions: Subscription[] = [];
  const projects: Project[] = [];
  const clientByKey = new Map<string, Client>();
  const currencyByClient = new Map<string, string>();
  const tenantByClient = new Map<string, string>();
  const lastSync = (key: string) => ago(0, key === "northstar" ? 1 : 3);

  for (const c of estate) {
    const client: Client = {
      id: stableUuid(`client:${c.key}`),
      name: c.name,
      description: c.description,
      industry: c.industry,
      color: c.color,
      contactName: c.contactName,
      contactEmail: c.contactEmail,
      contactPhone: null,
      website: c.website,
      tags: c.tags,
      notes: "Synthetic demonstration client — all data is fictional.",
      archivedAt: null,
      createdAt: ago(89, 2),
    };
    clients.push(client);
    clientByKey.set(c.key, client);
    currencyByClient.set(client.id, c.currency);
    tenantByClient.set(client.id, c.tenantId);
    const caps = Object.fromEntries(
      (
        [
          "inventory",
          "costs",
          "metrics",
          "advisor",
          "security",
          "secure_score",
          "defender",
          "activity",
          "resource_health",
          "service_health",
          "change_history",
          "locks",
          "rbac",
          "cost_forecast",
          "defender_plans",
          "policy",
          "monitor_alerts",
          "backup_items",
          "backup_jobs",
          "patch_assessment",
          "impacted_resources",
          "maintenance",
        ] as Capability[]
      ).map((cap) => [
        cap,
        {
          status: "available",
          checkedAt: lastSync(c.key),
          // C1-13: freshness is judged from the last complete result.
          lastCompleteAt: lastSync(c.key),
        } satisfies CapabilityStatus,
      ]),
    ) as Partial<Record<Capability, CapabilityStatus>>;
    if (c.key === "horizon") {
      caps.defender = {
        status: "missing_permission",
        message:
          "Microsoft Defender for Cloud assessments could not be read (HTTP 403 AuthorizationFailed); confirm Reader is assigned on the subscriptions. Defender data is unavailable.",
        checkedAt: lastSync(c.key),
      };
    }
    connections.push({
      id: stableUuid(`connection:${c.key}`),
      clientId: client.id,
      provider: "azure",
      displayName: c.connectionName,
      authMethod: "synthetic",
      externalTenantId: c.tenantId,
      externalTenantName: c.tenantName,
      applicationId: null,
      status: c.key === "horizon" ? "degraded" : "active",
      statusMessage:
        c.key === "horizon"
          ? "Last synchronization completed with warnings (security data unavailable)."
          : null,
      capabilities: caps,
      newSubscriptions: "ask",
      isSynthetic: true,
      credentialExpiresAt: c.key === "horizon" ? ago(-12) : null,
      lastValidatedAt: ago(2),
      lastSyncAt: lastSync(c.key),
      lastSuccessfulSyncAt: lastSync(c.key),
      createdAt: ago(FIRST_SYNC_DAYS_AGO, 1),
    });
    for (const s of c.subscriptions) {
      subscriptions.push({
        id: stableUuid(`subscription-row:${s.key}`),
        clientId: client.id,
        connectionId: stableUuid(`connection:${c.key}`),
        provider: "azure",
        externalId: s.externalId,
        displayName: s.name,
        state: "Enabled",
        tenantId: c.tenantId,
        isSelected: true,
        choice: "person",
        lastSyncAt: lastSync(c.key),
        // The synthetic cost history covers HISTORY_DAYS up to the last sync.
        costHistoryFrom: dateAgo(HISTORY_DAYS),
        costCompleteAt: lastSync(c.key),
      });
    }
    for (const p of c.projects) {
      projects.push({
        id: stableUuid(`project:${c.key}:${p.key}`),
        clientId: client.id,
        name: p.name,
        description: p.description,
        ownerName: p.owner,
        color: p.color,
        archivedAt: null,
      });
    }
  }
  const projectId = (clientKey: string, key: string) => stableUuid(`project:${clientKey}:${key}`);
  const clientId = (key: string) => clientByKey.get(key)!.id;
  const clientKeyOf = (id: string) => estate.find((c) => clientId(c.key) === id)!.key;
  const subIdByExternal = new Map(subscriptions.map((s) => [s.externalId.toLowerCase(), s]));

  // ---------------------------------------------------------------- classification rules
  const rule = (
    key: string,
    r: Omit<ClassificationRule, "id" | "enabled" | "createdAt"> & { daysAgo?: number },
  ): ClassificationRule => ({
    id: stableUuid(`rule:${key}`),
    enabled: true,
    createdAt: ago(r.daysAgo ?? 87),
    clientId: r.clientId,
    name: r.name,
    matchType: r.matchType,
    matchKey: r.matchKey,
    matchValue: r.matchValue,
    projectId: r.projectId,
    environmentId: r.environmentId,
    priority: r.priority,
  });
  const envRules = (
    [
      ["production", "production", "prod*"],
      ["staging", "staging", "stag*"],
      ["testing", "testing", "test*"],
      ["development", "development", "dev*"],
      ["uat", "uat", "uat"],
    ] as const
  ).map(([k, kind, pattern]) =>
    rule(`env-tag-${k}`, {
      clientId: null,
      name: `Environment tag → ${kind[0]!.toUpperCase()}${kind.slice(1)}`,
      matchType: "tag",
      matchKey: "Environment",
      matchValue: pattern,
      projectId: null,
      environmentId: envId(kind),
      priority: 100,
    }),
  );
  const classificationRules: ClassificationRule[] = [
    ...envRules,
    rule("rg-prod", {
      clientId: null,
      name: "Resource groups ending in -prod → Production",
      matchType: "resource_group",
      matchKey: null,
      matchValue: "*-prod",
      projectId: null,
      environmentId: envId("production"),
      priority: 100,
    }),
    rule("horizon-internal-env", {
      clientId: clientId("horizon"),
      name: "Internal tools are production workloads",
      matchType: "resource_group",
      matchKey: null,
      matchValue: "rg-internal-*",
      projectId: null,
      environmentId: envId("production"),
      priority: 100,
      daysAgo: 40,
    }),
    ...estate.flatMap((c) =>
      c.projects.map((p) =>
        rule(`project-${c.key}-${p.key}`, {
          clientId: clientId(c.key),
          name: `Project tag "${p.key}" → ${p.name}`,
          matchType: "tag",
          matchKey: "Project",
          matchValue: p.key,
          projectId: projectId(c.key, p.key),
          environmentId: null,
          priority: 100,
        }),
      ),
    ),
  ];

  // ---------------------------------------------------------------- resources
  // Synthetic Azure Resource Health coverage: every top-level resource has a status except a few
  // networking types, which show "No Resource Health data returned" (OD-C03-13).
  const NO_HEALTH_DATA =
    /^microsoft\.network\/(networkinterfaces|networksecuritygroups|routetables|virtualnetworks)/;
  const healthData = (n: { providerType: string; derived?: boolean }) =>
    !n.derived && !NO_HEALTH_DATA.test(n.providerType.toLowerCase());
  interface Built {
    spec: DemoResourceSpec;
    clientKey: string;
    resource: Resource;
  }
  const built: Built[] = [];
  const byExternal = new Map<string, Built>();
  for (const c of estate) {
    const client = clientByKey.get(c.key)!;
    for (const s of c.subscriptions) {
      const subRow = subIdByExternal.get(s.externalId.toLowerCase())!;
      for (const group of s.groups) {
        for (const spec of group.specs) {
          for (const n of normalizeAzureResource(spec.arm)) {
            const firstSeenDays = Math.min(spec.createdDaysAgo, FIRST_SYNC_DAYS_AGO);
            const deleted = spec.deletedDaysAgo !== undefined;
            const resource: Resource = {
              id: stableUuid(`resource:${armKey(n.externalId)}`),
              clientId: client.id,
              connectionId: subRow.connectionId,
              subscriptionId: subRow.id,
              provider: "azure",
              externalId: n.externalId,
              name: n.name,
              providerType: n.providerType,
              category: n.category,
              region: n.region,
              resourceGroup: n.resourceGroup,
              sku: n.sku,
              kind: n.kind,
              status: n.status,
              healthState: healthData(n) ? spec.health : "unknown",
              healthCheckedAt: healthData(n) && !deleted ? lastSync(c.key) : null,
              tags: n.derived ? {} : n.tags,
              properties: n.properties,
              projectId: null,
              projectSource: "none",
              environmentId: null,
              environmentSource: "none",
              firstSeenAt: ago(firstSeenDays, -6),
              lastSeenAt: deleted ? ago(spec.deletedDaysAgo! + 1, -6) : lastSync(c.key),
              lastSyncedAt: deleted ? ago(spec.deletedDaysAgo! + 1, -6) : lastSync(c.key),
              deletedAt: deleted ? ago(spec.deletedDaysAgo!, -6) : null,
            };
            const b: Built = { spec, clientKey: c.key, resource };
            built.push(b);
            byExternal.set(armKey(n.externalId), b);
          }
        }
      }
    }
  }

  // Classification via the real rule engine, plus one manual assignment.
  const resources = built.map((b) => b.resource);
  const byName = (name: string) => {
    const r = resources.find((x) => x.name === name);
    if (!r) throw new Error(`Demo resource ${name} not found`);
    return r;
  };
  const jumpbox = byName("vm-dev-jumpbox");
  jumpbox.environmentId = envId("development");
  jumpbox.environmentSource = "manual";
  const changesPlan = planClassification(resources, classificationRules, subscriptions);
  const byId = new Map(resources.map((r) => [r.id, r]));
  for (const ch of changesPlan) {
    const r = byId.get(ch.id)!;
    if (r.projectId !== ch.project_id) {
      r.projectId = ch.project_id;
      r.projectSource = ch.project_id ? "rule" : "none";
    }
    if (r.environmentId !== ch.environment_id && r.environmentSource !== "manual") {
      r.environmentId = ch.environment_id;
      r.environmentSource = ch.environment_id ? "rule" : "none";
    }
  }

  // ---------------------------------------------------------------- relationships
  const relationships: Relationship[] = [];
  const relSeen = new Set<string>();
  for (const b of built) {
    if (b.resource.deletedAt) continue;
    if (b.resource.externalId !== b.spec.arm.id) continue; // derived subnet entries
    for (const ref of extractAzureRelationships(b.spec.arm)) {
      const src = byExternal.get(armKey(ref.sourceExternalId))?.resource;
      const tgt = byExternal.get(armKey(ref.targetExternalId))?.resource;
      if (!src || !tgt || src.deletedAt || tgt.deletedAt) continue;
      const key = `${src.id}|${tgt.id}|${ref.type}`;
      if (relSeen.has(key)) continue;
      relSeen.add(key);
      relationships.push({
        id: stableUuid(`relationship:${key}`),
        clientId: src.clientId,
        sourceId: src.id,
        targetId: tgt.id,
        type: ref.type,
        origin: ref.origin,
        evidence: ref.evidence,
      });
    }
  }

  // ---------------------------------------------------------------- costs
  const costs: CostRecord[] = [];
  const weekend = (date: string) => {
    const d = new Date(`${date}T00:00:00Z`).getUTCDay();
    return d === 0 || d === 6;
  };
  const costFactor = (b: Built, d: number, date: string, rng: Rng): number => {
    const name = b.resource.name;
    let f = 1;
    switch (b.spec.costPattern) {
      case "weekday":
        f = weekend(date) ? 0.84 : 1.06;
        break;
      case "growth":
        f = 0.86 + 0.26 * (1 - d / HISTORY_DAYS);
        break;
      case "usage":
        f = (weekend(date) ? 0.74 : 1.1) * (1 + 0.08 * rng.normal());
        break;
      default:
        break;
    }
    if (name === "sqldb-orders" && d >= 6 && d <= 9) f *= 4; // temporary scale-up to P4
    if (name === "aks-portal-prod" && d > 25) f *= 0.69; // node pool scaled 2 → 3 nodes
    if (name === "log-horizon" && d >= 2 && d <= 3) f *= 3.6; // debug logging left enabled
    if (name === "asp-storefront-test" && d > 4) f *= 0.5; // scaled S1 → S2 four days ago
    return Math.max(0, f * (1 + 0.035 * rng.normal()));
  };
  const subscriptionTotals = new Map<string, number>();
  for (const b of built) {
    if (b.spec.monthlyCost <= 0 || b.resource.externalId !== b.spec.arm.id) continue;
    const rng = new Rng(`cost:${b.resource.externalId}`);
    const created = b.spec.createdDaysAgo;
    const deleted = b.spec.deletedDaysAgo;
    const currency = currencyByClient.get(b.resource.clientId)!;
    for (let d = HISTORY_DAYS; d >= 1; d--) {
      const date = dateAgo(d);
      const f = costFactor(b, d, date, rng);
      if (d > created || (deleted !== undefined && d < deleted)) continue;
      const amount = round((b.spec.monthlyCost / 30.4) * f, 4);
      costs.push({
        clientId: b.resource.clientId,
        subscriptionId: b.resource.subscriptionId,
        resourceId: b.resource.id,
        usageDate: date,
        serviceName: b.spec.service,
        resourceGroup: b.resource.resourceGroup,
        region: b.resource.region,
        chargeType: "usage",
        cost: amount,
        currency,
      });
      subscriptionTotals.set(
        `${b.resource.subscriptionId}|${date}`,
        (subscriptionTotals.get(`${b.resource.subscriptionId}|${date}`) ?? 0) + amount,
      );
    }
  }
  // Unattributed data-transfer charges (no resource id), as they appear in Cost Management.
  for (const s of subscriptions) {
    const rng = new Rng(`bandwidth:${s.externalId}`);
    const region = resources.find((r) => r.subscriptionId === s.id)?.region ?? null;
    for (let d = HISTORY_DAYS; d >= 1; d--) {
      const date = dateAgo(d);
      const total = subscriptionTotals.get(`${s.id}|${date}`) ?? 0;
      if (total <= 0) continue;
      costs.push({
        clientId: s.clientId,
        subscriptionId: s.id,
        resourceId: null,
        usageDate: date,
        serviceName: "Bandwidth",
        resourceGroup: null,
        region,
        chargeType: "usage",
        cost: round(total * 0.018 * (1 + 0.1 * rng.normal()), 4),
        currency: currencyByClient.get(s.clientId)!,
      });
    }
  }

  // ---------------------------------------------------------------- metrics
  const metrics: MetricPoint[] = [];
  const push = (
    resourceId: string,
    metric: MetricName,
    granularity: "PT1H" | "P1D",
    t: string,
    value: number,
  ) => metrics.push({ resourceId, metric, granularity, t, value: round(value, 2) });
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  for (const b of built) {
    const m = b.spec.metrics;
    if (!m) continue;
    const r = b.resource;
    const power = String(r.status ?? "").toLowerCase();
    if (power.includes("deallocated") || power.includes("stopped")) continue;
    const rng = new Rng(`metrics:${r.externalId}`);
    const deleted = b.spec.deletedDaysAgo;
    for (let d = METRIC_DAYS; d >= 1; d--) {
      if (d > b.spec.createdDaysAgo || (deleted !== undefined && d < deleted)) continue;
      const date = dateAgo(d);
      const t = `${date}T00:00:00.000Z`;
      const wk = weekend(date) ? 0.78 : 1.07;
      if (m.cpu !== undefined) {
        let cpu = m.cpu * wk * (1 + 0.12 * rng.normal());
        if (r.name === "vm-web-02" && d === 1) cpu = 86;
        push(r.id, "cpu_percent", "P1D", t, clamp(cpu, 0.5, 99));
      }
      if (m.memory !== undefined)
        push(r.id, "memory_percent", "P1D", t, clamp(m.memory * (1 + 0.05 * rng.normal()), 5, 98));
      if (m.requests !== undefined) {
        const req = Math.round(m.requests * wk * (1 + 0.1 * rng.normal()));
        push(r.id, "requests", "P1D", t, req);
        const errPct = (m.errorRate ?? 0.5) * (r.name === "app-storefront-api" && d === 6 ? 9 : 1);
        push(
          r.id,
          "http_5xx",
          "P1D",
          t,
          Math.round(((req * errPct) / 100) * (1 + 0.2 * rng.normal())),
        );
        push(
          r.id,
          "response_time_ms",
          "P1D",
          t,
          clamp((m.responseMs ?? 200) * (1 + 0.08 * rng.normal()), 20, 5000),
        );
        push(
          r.id,
          "availability_percent",
          "P1D",
          t,
          r.name === "app-storefront-api" && d === 6
            ? 98.26
            : clamp(99.97 + 0.02 * rng.normal(), 99.5, 100),
        );
      }
      if (m.dtu !== undefined) {
        const scaled = r.name === "sqldb-orders" && d >= 6 && d <= 9;
        push(
          r.id,
          "dtu_percent",
          "P1D",
          t,
          clamp((scaled ? 17 : m.dtu) * wk * (1 + 0.1 * rng.normal()), 1, 99),
        );
      }
      if (m.storagePct !== undefined)
        push(
          r.id,
          "storage_percent",
          "P1D",
          t,
          clamp(m.storagePct * (0.97 + 0.03 * (1 - d / METRIC_DAYS)), 1, 99),
        );
      if (m.availability !== undefined && m.requests === undefined)
        push(
          r.id,
          "availability_percent",
          "P1D",
          t,
          clamp(99.99 + 0.005 * rng.normal(), 99.9, 100),
        );
    }
    // Hourly series for the last 48 hours (CPU and requests).
    if (deleted === undefined && (m.cpu !== undefined || m.requests !== undefined)) {
      for (let h = 48; h >= 1; h--) {
        const t = new Date(nowMs - h * 3_600_000).toISOString();
        const hour = new Date(nowMs - h * 3_600_000).getUTCHours();
        const diurnal = 0.55 + 0.9 * Math.max(0, Math.sin(((hour - 6) / 24) * 2 * Math.PI));
        if (m.cpu !== undefined) {
          let cpu = m.cpu * diurnal * (1 + 0.1 * rng.normal());
          if (r.name === "vm-web-02" && h <= 6) cpu = 82 + 6 * rng.next();
          push(r.id, "cpu_percent", "PT1H", t, clamp(cpu, 0.5, 99));
        }
        if (m.requests !== undefined)
          push(
            r.id,
            "requests",
            "PT1H",
            t,
            Math.round((m.requests / 24) * diurnal * (1 + 0.1 * rng.normal())),
          );
      }
    }
  }

  // ---------------------------------------------------------------- policies & budgets
  const policies: GovernancePolicy[] = [
    {
      id: stableUuid("policy:org"),
      clientId: null,
      requiredTags: ["Owner", "Environment", "CostCenter"],
      requireEnvironment: true,
      requireProject: false,
      requireBudget: true,
      enabled: true,
    },
    {
      id: stableUuid("policy:meridian"),
      clientId: clientId("meridian"),
      requiredTags: ["Owner", "Environment", "Project", "CostCenter"],
      requireEnvironment: true,
      requireProject: true,
      requireBudget: true,
      enabled: true,
    },
  ];

  const resourceById = new Map(resources.map((r) => [r.id, r]));
  const budgetMatches = (b: Budget, c: CostRecord) => {
    if (c.currency !== b.currency) return false;
    if (b.clientId && c.clientId !== b.clientId) return false;
    switch (b.scopeType) {
      case "subscription":
        return c.subscriptionId === b.subscriptionId;
      case "project":
        return !!c.resourceId && resourceById.get(c.resourceId)?.projectId === b.projectId;
      case "environment":
        return !!c.resourceId && resourceById.get(c.resourceId)?.environmentId === b.environmentId;
      default:
        return true;
    }
  };
  const dailySeries = (pred: (c: CostRecord) => boolean) => {
    const map = new Map<string, number>();
    for (const c of costs) if (pred(c)) map.set(c.usageDate, (map.get(c.usageDate) ?? 0) + c.cost);
    return eachDay(dateAgo(HISTORY_DAYS), today).map((date) => ({
      date,
      amount: map.get(date) ?? 0,
    }));
  };
  const budgetDraft = (
    key: string,
    b: Omit<Budget, "id" | "amount" | "active" | "createdAt" | "thresholds" | "period">,
    factor: number,
  ): Budget => {
    const draft: Budget = {
      ...b,
      id: stableUuid(`budget:${key}`),
      amount: 1,
      period: "monthly",
      thresholds: [50, 80, 90, 100],
      active: true,
      createdAt: ago(80),
    };
    const series = dailySeries((c) => budgetMatches(draft, c));
    const prevMonth = series
      .filter(
        (p) =>
          p.date >= startOfMonth(addDays(startOfMonth(today), -1)) && p.date < startOfMonth(today),
      )
      .reduce((s, p) => s + p.amount, 0);
    // Synthetic sizing from last month's actual spend (no forecast, PC-10).
    const basis = prevMonth;
    draft.amount = Math.max(100, Math.round((basis * factor) / 100) * 100);
    return draft;
  };
  const budgets: Budget[] = [
    budgetDraft(
      "northstar",
      {
        clientId: clientId("northstar"),
        scopeType: "client",
        subscriptionId: null,
        projectId: null,
        environmentId: null,
        name: "Northstar — monthly",
        currency: "EUR",
      },
      1.15,
    ),
    budgetDraft(
      "northstar-portal",
      {
        clientId: clientId("northstar"),
        scopeType: "project",
        subscriptionId: null,
        projectId: projectId("northstar", "customer-portal"),
        environmentId: null,
        name: "Customer Portal",
        currency: "EUR",
      },
      1.04,
    ),
    budgetDraft(
      "meridian",
      {
        clientId: clientId("meridian"),
        scopeType: "client",
        subscriptionId: null,
        projectId: null,
        environmentId: null,
        name: "Meridian — monthly",
        currency: "EUR",
      },
      0.96,
    ),
    budgetDraft(
      "meridian-prod",
      {
        clientId: clientId("meridian"),
        scopeType: "subscription",
        subscriptionId: stableUuid("subscription-row:meridian-prod"),
        projectId: null,
        environmentId: null,
        name: "Meridian Production subscription",
        currency: "EUR",
      },
      0.9,
    ),
  ];
  const budgetAlerts: BudgetAlert[] = [];
  for (const b of budgets) {
    const series = dailySeries((c) => budgetMatches(b, c));
    for (const monthStart of [
      startOfMonth(addDays(startOfMonth(today), -1)),
      startOfMonth(today),
    ]) {
      let cum = 0;
      const crossed = new Set<number>();
      for (const p of series.filter(
        (x) => x.date >= monthStart && x.date <= endOfMonth(monthStart),
      )) {
        cum += p.amount;
        for (const t of b.thresholds) {
          if (!crossed.has(t) && cum >= (b.amount * t) / 100) {
            crossed.add(t);
            const triggered = `${addDays(p.date, 1)}T07:00:00.000Z`;
            if (Date.parse(triggered) > nowMs) continue;
            budgetAlerts.push({
              id: stableUuid(`budget-alert:${b.id}:${monthStart}:${t}`),
              budgetId: b.id,
              periodStart: monthStart,
              threshold: t,
              actualAmount: round(cum),
              forecastAmount: null,
              currency: b.currency,
              triggeredAt: triggered,
            });
          }
        }
      }
    }
  }

  // ---------------------------------------------------------------- security findings
  // Synthetic Microsoft Defender for Cloud assessments (V1 product contract: Microsoft is the
  // source of security conclusions; CloudLedger keeps the customer's workflow beside them).
  // Severity is Microsoft's (High, Medium or Low); provider state and workflow are separate.
  const active = resources.filter((r) => !r.deletedAt);
  const findings: Finding[] = [];
  const findingHistory: Record<string, HistoryEntry[]> = {};
  const hist = (key: string, entries: Omit<HistoryEntry, "id">[]) =>
    entries.map((e, i) => ({ ...e, id: stableUuid(`history:${key}:${i}`) }));
  type Assessment = {
    key: string;
    title: string;
    resource: string | null;
    client?: string;
    sub?: string;
    severity: "high" | "medium" | "low" | null;
    days: number;
    description: string | null;
    remediation: string | null;
    /** Microsoft reports the assessment Healthy since this many days (closed in Microsoft). */
    healthyDays?: number;
    workflow?: {
      status: FindingStatus;
      actor: (typeof people)[number]["key"];
      daysAgo: number;
      note: string;
      assignee?: string;
    };
  };
  const assessments: Assessment[] = [
    {
      key: "storage-public|stmeridianassets",
      title: "Storage account public access should be disallowed",
      resource: "stmeridianassets",
      severity: "medium",
      days: 18,
      description: "Anonymous public read access to containers and blobs should be disallowed.",
      remediation: "Set 'Allow Blob public access' to Disabled on the storage account.",
      workflow: {
        status: "accepted_risk",
        actor: "tom",
        daysAgo: 17,
        note: "Product images are intentionally public. Migration to Azure Front Door with a private origin is planned for next quarter.",
      },
    },
    {
      key: "sql-firewall|sql-meridian-prod",
      title: "SQL servers should use private endpoints or restrict public network access",
      resource: "sql-meridian-prod",
      severity: "high",
      days: 16,
      description: "Public network access to the logical SQL server should be restricted.",
      remediation: "Remove broad firewall rules and use a private endpoint.",
    },
    {
      key: "mgmt-ports|nsg-web",
      title: "Management ports should be closed on your virtual machines",
      resource: "nsg-web",
      severity: "high",
      days: 14,
      description: "Open remote management ports expose virtual machines to internet attacks.",
      remediation: "Restrict the inbound rules for management ports to known sources.",
    },
    {
      key: "mgmt-ports|nsg-sandbox",
      title: "Management ports should be closed on your virtual machines",
      resource: "nsg-sandbox",
      severity: "high",
      days: 30,
      description: "Open remote management ports expose virtual machines to internet attacks.",
      remediation: "Restrict the inbound rules for management ports to known sources.",
      workflow: {
        status: "in_progress",
        actor: "marco",
        daysAgo: 4,
        note: "Replacing direct RDP with Azure Bastion for the sandbox jump box.",
        assignee: "marco",
      },
    },
    {
      key: "app-https|app-portal-dev",
      title: "App Service apps should only be accessible over HTTPS",
      resource: "app-portal-dev",
      severity: "medium",
      days: 3,
      description: null,
      remediation: "Enable HTTPS Only on the app.",
    },
    {
      key: "acr-admin|crmeridian",
      title: "Container registries should have local admin account disabled",
      resource: "crmeridian",
      // Microsoft did not provide a severity for this assessment (shown as "Not provided").
      severity: null,
      days: 22,
      description: "The local admin account should be disabled in favour of Microsoft Entra ID.",
      remediation: null,
    },
    {
      key: "kv-network|kv-horizon-hosting",
      title: "Azure Key Vaults should use private link",
      resource: "kv-horizon-hosting",
      severity: "medium",
      days: 5,
      description: "Private link restricts access to the key vault to your virtual networks.",
      remediation: "Configure a private endpoint for the key vault.",
    },
    {
      key: "aks-api|aks-portal-prod",
      title: "Authorized IP ranges should be defined on Kubernetes Services",
      resource: "aks-portal-prod",
      severity: "high",
      days: 26,
      description: "Restrict access to the Kubernetes API server to authorized IP ranges.",
      remediation: "Define authorized IP ranges for the cluster's API server.",
      workflow: {
        status: "acknowledged",
        actor: "marco",
        daysAgo: 12,
        note: "Authorized IP ranges for the CI/CD agents are being collected.",
      },
    },
    {
      key: "vm-backup|vm-build-agent-01",
      title: "Azure Backup should be enabled for virtual machines",
      resource: "vm-build-agent-01",
      severity: "low",
      days: 45,
      description: "Protect the data on your virtual machines with Azure Backup.",
      remediation: "Enable Azure Backup for the virtual machine.",
      workflow: {
        status: "accepted_risk",
        actor: "tom",
        daysAgo: 40,
        note: "Build agents are disposable and rebuilt from images.",
      },
    },
    {
      key: "vm-vulns|vm-build-agent-01",
      title: "Machines should have vulnerability findings resolved",
      resource: "vm-build-agent-01",
      severity: "medium",
      days: 11,
      description:
        "The vulnerability assessment found outdated packages with known CVEs on this machine.",
      remediation:
        "Review the findings in Defender for Cloud and update the affected packages or rebuild the agent from the latest image.",
    },
    {
      key: "aks-defender|aks-orders-prod",
      title: "Azure Kubernetes Service clusters should have Defender profile enabled",
      resource: "aks-orders-prod",
      severity: "medium",
      days: 33,
      description:
        "The Defender sensor provides runtime threat protection for the cluster's workloads.",
      remediation: "Enable the Defender profile on the cluster (Defender for Containers plan).",
    },
    {
      key: "servers-plan|northstar-prod",
      title: "Microsoft Defender for Servers should be enabled",
      resource: null,
      client: "northstar",
      sub: "northstar-prod",
      severity: "high",
      days: 60,
      description:
        "Defender for Servers provides threat detection and vulnerability assessment for Azure virtual machines.",
      remediation:
        "Enable the Defender for Servers plan on the subscription in Microsoft Defender for Cloud → Environment settings.",
    },
    {
      // Microsoft now reports it Healthy; the customer's workflow stays as they left it.
      key: "storage-tls|stnorthstarstg",
      title: "Storage accounts should have the minimum TLS version set",
      resource: "stnorthstarstg",
      severity: "low",
      days: 45,
      description: null,
      remediation: "Set the minimum TLS version of the storage account.",
      healthyDays: 6,
      workflow: {
        status: "in_progress",
        actor: "marco",
        daysAgo: 9,
        note: "Raising the minimum TLS version during the next maintenance window.",
        assignee: "marco",
      },
    },
  ];
  const findingByKey = new Map<string, Finding>();
  for (const a of assessments) {
    const r = a.resource ? byName(a.resource) : null;
    const subId = r ? r.subscriptionId : stableUuid(`subscription-row:${a.sub}`);
    const sub = subscriptions.find((x) => x.id === subId)!;
    const clientKey = r ? clientKeyOf(r.clientId) : a.client!;
    const id = stableUuid(`finding:defender:${a.key}`);
    const identity = `${sub.externalId}/providers/microsoft.security/assessments/${stableUuid(`assessment:${a.key}`)}`;
    const healthyAt = a.healthyDays !== undefined ? ago(a.healthyDays, -6) : null;
    const finding: Finding = {
      id,
      clientId: clientId(clientKey),
      subscriptionId: sub.id,
      resourceId: r?.id ?? null,
      ruleId: `defender.${stableUuid(`assessment:${a.key}`)}`,
      source: "defender",
      title: a.title,
      severity: a.severity,
      description: a.description,
      evidence: { source: "Microsoft Defender for Cloud" },
      risk: null,
      remediation: a.remediation,
      portalUrl: "https://portal.azure.com/#view/Microsoft_Azure_Security/SecurityMenuBlade/~/5",
      status: a.workflow?.status ?? "open",
      assignedTo: a.workflow?.assignee ? userId(a.workflow.assignee) : null,
      firstDetectedAt: ago(a.days, -6),
      lastObservedAt: healthyAt ? ago((a.healthyDays ?? 0) + 1, -6) : lastSync(clientKey),
      resolvedAt: null,
      providerStatus: healthyAt ? "Healthy" : "Unhealthy",
      providerStatusAt: healthyAt ?? ago(a.days, -6),
      providerIdentity: identity.toLowerCase(),
      isCurrent: !healthyAt,
      retiredAt: null,
      retiredReason: null,
    };
    findings.push(finding);
    findingByKey.set(a.key, finding);
    const entries: Omit<HistoryEntry, "id">[] = [
      {
        eventType: "detected",
        fromStatus: null,
        toStatus: "open",
        note: null,
        actorLabel: "CloudLedger",
        createdAt: finding.firstDetectedAt,
      },
    ];
    const o = a.workflow;
    if (o) {
      if (o.assignee)
        entries.push({
          eventType: "assigned",
          fromStatus: null,
          toStatus: null,
          note: `Assigned to ${label(o.assignee as (typeof people)[number]["key"])}`,
          actorLabel: label(o.actor),
          createdAt: ago(o.daysAgo, 1),
        });
      entries.push({
        eventType: "status_changed",
        fromStatus: "open",
        toStatus: o.status,
        note: o.note,
        actorLabel: label(o.actor),
        createdAt: ago(o.daysAgo),
      });
    }
    if (healthyAt)
      entries.push({
        eventType: "provider_state",
        fromStatus: null,
        toStatus: null,
        note: "Microsoft Defender for Cloud: Unhealthy → Healthy.",
        actorLabel: "CloudLedger",
        createdAt: healthyAt,
      });
    findingHistory[id] = hist(
      id,
      entries.sort((x, y) => x.createdAt.localeCompare(y.createdAt)),
    );
  }

  // Synthetic Microsoft Secure Score per subscription, as Microsoft would return it. The values
  // are fixed demo data; CloudLedger computes nothing from them.
  const secureScores: SecureScore[] = subscriptions.map((sub, i) => {
    const current = [31.2, 24.57, 38, 19.4, 27.9, 35.1][i % 6]!;
    const observedAt = lastSync(clientKeyOf(sub.clientId));
    const control = (name: string, c: number, m: number, h: number, u: number) => ({
      externalId: `${sub.externalId}/providers/Microsoft.Security/secureScores/ascScore/secureScoreControls/${stableUuid(`control:${name}`)}`,
      name: stableUuid(`control:${name}`),
      displayName: name,
      current: c,
      max: m,
      percentage: m > 0 ? Math.round((c / m) * 10_000) / 10_000 : 0,
      weight: h + u,
      healthy: h,
      unhealthy: u,
      notApplicable: 0,
      observedAt,
    });
    return {
      id: stableUuid(`secure-score:${sub.id}`),
      clientId: sub.clientId,
      subscriptionId: sub.id,
      externalId: `${sub.externalId}/providers/Microsoft.Security/secureScores/ascScore`,
      scoreName: "ascScore",
      displayName: "ASC score",
      current,
      max: 58,
      percentage: Math.round((current / 58) * 10_000) / 10_000,
      weight: 58,
      controls: [
        control("Enable MFA", 10, 10, 3, 0),
        control("Secure management ports", 3.5, 8, 4, 3),
        control("Remediate vulnerabilities", 2.1, 6, 7, 5),
        control("Encrypt data in transit", 3.6, 4, 9, 1),
      ],
      controlsComplete: true,
      observedAt,
      notReturnedSince: null,
    };
  });

  // ---------------------------------------------------------------- recommendations
  // Synthetic Azure Advisor recommendations with fixed values (V1 product contract): Advisor's
  // states, individual savings estimates (one annual-only, two on the same resource, never
  // summed), a record Advisor stopped returning, and one archived earlier CloudLedger record.
  interface AdvisorFixture {
    key: string;
    category: string | null;
    impact: "High" | "Medium" | "Low" | null;
    problem: string;
    solution: string | null;
    resource?: string;
    sub?: string;
    client: string;
    savingsAmount?: string;
    annualSavingsAmount?: string;
    status: AdvisorProviderStatus;
    days: number;
    notReturnedDays?: number;
    workflow?: {
      status: RecommendationStatus;
      actor: (typeof people)[number]["key"];
      daysAgo: number;
      note: string;
      assignee?: (typeof people)[number]["key"];
    };
  }
  const advisorFixtures: AdvisorFixture[] = [
    {
      key: "etl-rightsize",
      category: "Cost",
      impact: "High",
      problem: "Right-size or shutdown underutilized virtual machines",
      solution: "Resize vm-etl-02 to Standard_D2s_v5 or shut it down outside the ETL window.",
      resource: "vm-etl-02",
      client: "northstar",
      savingsAmount: "182.40",
      annualSavingsAmount: "2188.80",
      status: "New",
      days: 21,
      workflow: {
        status: "in_progress",
        actor: "marco",
        daysAgo: 6,
        note: "Testing the ETL job on a D2s_v5 in staging.",
        assignee: "marco",
      },
    },
    {
      key: "etl-savings-plan",
      category: "Cost",
      impact: "Medium",
      problem: "Consider a compute savings plan for consistent virtual machine usage",
      solution: "Review the savings plan recommendation in Azure Advisor.",
      resource: "vm-etl-02",
      client: "northstar",
      annualSavingsAmount: "1210.5",
      status: "New",
      days: 14,
    },
    {
      key: "northstar-reservations",
      category: "Cost",
      impact: "Medium",
      problem: "Consider virtual machine reserved instances to save over your on-demand costs",
      solution: "Review the reserved instance recommendation in Azure Advisor.",
      sub: "northstar-prod",
      client: "northstar",
      savingsAmount: "412.25",
      status: "New",
      days: 40,
      workflow: {
        status: "acknowledged",
        actor: "priya",
        daysAgo: 25,
        note: "Discussing a 1-year reservation with the client.",
      },
    },
    {
      key: "storefront-zone",
      category: "HighAvailability",
      impact: "Medium",
      problem: "Enable zone redundancy for the App Service plan",
      solution:
        "Enable zone redundancy on the plan if its pricing tier and region support it (some existing plans can be changed in place, others must be recreated). Zone redundancy needs at least two instances; size the plan so the remaining zones can carry the load during a zonal outage.",
      resource: "asp-storefront-prod",
      client: "meridian",
      status: "New",
      days: 30,
    },
    {
      key: "assets-soft-delete",
      category: "HighAvailability",
      impact: "Medium",
      problem: "Enable soft delete for blobs",
      solution: "Turn on blob soft delete so accidentally deleted blobs can be recovered.",
      resource: "stmeridianassets",
      client: "meridian",
      status: "Postponed",
      days: 45,
    },
    {
      key: "horizon-storage",
      category: "Performance",
      impact: "Low",
      problem: "Increase the storage limit before it is exhausted",
      solution: "Enable storage autogrow on psql-horizon-sites.",
      resource: "psql-horizon-sites",
      client: "horizon",
      status: "InProgress",
      days: 12,
    },
    {
      key: "assets-network",
      category: "Security",
      impact: null,
      problem: "Storage accounts should restrict network access",
      solution: null,
      resource: "stmeridianassets",
      client: "meridian",
      status: "New",
      days: 18,
    },
    {
      key: "northstar-health-alert",
      category: null,
      impact: "Low",
      problem: "Create Azure Service Health alerts",
      solution: "Create Service Health alerts for the subscriptions you use.",
      sub: "northstar-prod",
      client: "northstar",
      status: "Completed",
      days: 60,
    },
    {
      key: "etl-disk",
      category: "Cost",
      impact: "Low",
      problem: "Delete or downsize unattached managed disks",
      solution: "Review the disk in Azure Advisor.",
      resource: "vm-etl-02",
      client: "northstar",
      savingsAmount: "0.004",
      status: "New",
      days: 50,
      notReturnedDays: 3,
    },
  ];
  const recommendations: Recommendation[] = [];
  const recommendationHistory: Record<string, HistoryEntry[]> = {};
  for (const a of advisorFixtures) {
    const r = a.resource ? byName(a.resource) : null;
    const subId = r ? r.subscriptionId : stableUuid(`subscription-row:${a.sub}`);
    const sub = subscriptions.find((x) => x.id === subId)!;
    const scopeId = r ? r.externalId : sub.externalId;
    const externalId = `${scopeId}/providers/Microsoft.Advisor/recommendations/${stableUuid(`advisor:${a.key}`)}`;
    const currency = currencyByClient.get(clientId(a.client))!;
    const withSavings = !!(a.savingsAmount || a.annualSavingsAmount);
    const id = stableUuid(`recommendation:advisor:${a.key}`);
    const notReturned = a.notReturnedDays !== undefined ? ago(a.notReturnedDays, -6) : null;
    const savingsReturned = [
      ...(a.savingsAmount ? [{ field: "savingsAmount", source: a.savingsAmount, currency }] : []),
      ...(a.annualSavingsAmount
        ? [{ field: "annualSavingsAmount", source: a.annualSavingsAmount, currency }]
        : []),
    ];
    const rec: Recommendation = {
      id,
      clientId: clientId(a.client),
      subscriptionId: sub.id,
      resourceId: r?.id ?? null,
      ruleId: advisorRuleId(a.category),
      category: advisorCategoryOf(a.category),
      impact: a.impact ? (a.impact.toLowerCase() as Priority) : null,
      title: a.problem,
      explanation: a.problem,
      evidence: {
        source: "Azure Advisor",
        synthetic: true,
        impact: a.impact,
        category: a.category,
        recommendationStatus: a.status,
        ...(savingsReturned.length ? { advisorSavings: savingsReturned } : {}),
        ...(notReturned ? { notReturnedSince: notReturned } : {}),
      },
      recommendedAction: a.solution,
      advisorSavingsAmount: a.savingsAmount ?? null,
      advisorAnnualSavingsAmount: a.annualSavingsAmount ?? null,
      savingsCurrency: withSavings ? currency : null,
      limitations: withSavings ? ADVISOR_SAVINGS_LIMITATIONS : null,
      sources: ["advisor"],
      status: a.workflow?.status ?? "open",
      assignedTo: a.workflow?.assignee ? userId(a.workflow.assignee) : null,
      firstDetectedAt: ago(a.days, -6),
      lastEvaluatedAt: notReturned
        ? ago((a.notReturnedDays ?? 0) + 1, -6)
        : lastSync(clientKeyOf(clientId(a.client))),
      externalId,
      providerStatus: a.status,
      providerStatusAt: ago(a.days, -6),
      providerIdentity: externalId.toLowerCase(),
      isCurrent: !notReturned && (a.status === "New" || a.status === "InProgress"),
      retiredAt: null,
      retiredReason: null,
      notYetReread: false,
    };
    recommendations.push(rec);
    const entries: Omit<HistoryEntry, "id">[] = [
      {
        eventType: "detected",
        fromStatus: null,
        toStatus: "open",
        note: null,
        actorLabel: "CloudLedger",
        createdAt: ago(a.days, -6),
      },
    ];
    if (a.workflow)
      entries.push({
        eventType: "status_changed",
        fromStatus: "open",
        toStatus: a.workflow.status,
        note: a.workflow.note,
        actorLabel: label(a.workflow.actor),
        createdAt: ago(a.workflow.daysAgo),
      });
    recommendationHistory[id] = hist(id, entries);
  }
  {
    // An earlier CloudLedger rule result, archived by the V1 product contract with its workflow.
    const r = byName("vm-etl-02");
    const id = stableUuid("recommendation:archived:stopped-vm");
    recommendations.push({
      id,
      clientId: r.clientId,
      subscriptionId: r.subscriptionId,
      resourceId: r.id,
      ruleId: "cost.stopped_not_deallocated",
      category: "cost",
      impact: "medium",
      title: "Virtual machine is stopped but not deallocated",
      explanation: "Earlier CloudLedger rule result (retired).",
      evidence: { synthetic: true },
      recommendedAction: null,
      advisorSavingsAmount: null,
      advisorAnnualSavingsAmount: null,
      savingsCurrency: null,
      limitations: null,
      sources: ["cloudledger"],
      status: "dismissed",
      assignedTo: null,
      firstDetectedAt: ago(90, -6),
      lastEvaluatedAt: ago(30, -6),
      externalId: null,
      providerStatus: null,
      providerStatusAt: null,
      providerIdentity: null,
      isCurrent: false,
      retiredAt: ago(1, -6),
      retiredReason: "cloudledger_rule_retired",
      notYetReread: false,
    });
    recommendationHistory[id] = hist(id, [
      {
        eventType: "detected",
        fromStatus: null,
        toStatus: "open",
        note: null,
        actorLabel: "CloudLedger",
        createdAt: ago(90, -6),
      },
      {
        eventType: "status_changed",
        fromStatus: "open",
        toStatus: "dismissed",
        note: "The VM is kept stopped for quarterly runs.",
        actorLabel: label("marco"),
        createdAt: ago(60),
      },
      {
        eventType: "retired",
        fromStatus: null,
        toStatus: null,
        note: "Archived by the V1 product contract (CBD-28): CloudLedger recommendation rules are no longer evaluated.",
        actorLabel: "CloudLedger",
        createdAt: ago(1, -6),
      },
    ]);
  }

  // ---------------------------------------------------------------- health events
  const he = (
    key: string,
    e: Omit<HealthEvent, "id" | "clientId" | "subscriptionId" | "resourceId"> & {
      client: string;
      resource?: string;
      sub?: string;
    },
  ): HealthEvent => {
    const r = e.resource ? byName(e.resource) : null;
    return {
      id: stableUuid(`health:${key}`),
      clientId: clientId(e.client),
      subscriptionId: r?.subscriptionId ?? (e.sub ? stableUuid(`subscription-row:${e.sub}`) : null),
      resourceId: r?.id ?? null,
      source: e.source,
      healthState: e.healthState,
      title: e.title,
      summary: e.summary,
      impactedService: e.impactedService,
      impactedRegion: e.impactedRegion,
      startedAt: e.startedAt,
      resolvedAt: e.resolvedAt,
      ...(e.source === "service_health"
        ? {
            externalId: `/providers/microsoft.resourcehealth/events/demo-${key}`,
            eventType: e.healthState === "available" ? "PlannedMaintenance" : "ServiceIssue",
            providerStatus: e.resolvedAt ? "Resolved" : "Active",
            impactEndAt: e.resolvedAt,
            providerUpdatedAt: e.resolvedAt ?? e.startedAt,
          }
        : {}),
    };
  };
  const healthEvents: HealthEvent[] = [
    he("vm-web-02", {
      client: "horizon",
      resource: "vm-web-02",
      source: "resource_health",
      healthState: "degraded",
      title: "Degraded performance",
      summary:
        "The virtual machine is running but disk latency on the host is elevated. Azure is investigating; consider redeploying if the issue persists.",
      impactedService: "Virtual Machines",
      impactedRegion: "eastus",
      startedAt: ago(0, 5),
      resolvedAt: null,
    }),
    he("storefront-api-restart", {
      client: "meridian",
      resource: "app-storefront-api",
      source: "resource_health",
      healthState: "unavailable",
      title: "Application unavailable",
      summary:
        "The app was restarted after the platform detected repeated health-check failures (HTTP 503).",
      impactedService: "App Service",
      impactedRegion: "germanywestcentral",
      startedAt: ago(6, -14),
      resolvedAt: ago(6, -14.42),
    }),
    he("sql-orders-scale", {
      client: "meridian",
      resource: "sqldb-orders",
      source: "resource_health",
      healthState: "degraded",
      title: "Degraded during service tier change",
      summary:
        "Connections were briefly dropped while the database moved to the Premium P4 service objective.",
      impactedService: "SQL Database",
      impactedRegion: "germanywestcentral",
      startedAt: ago(9, -10),
      resolvedAt: ago(9, -10.2),
    }),
    he("gwc-sql-incident", {
      client: "meridian",
      sub: "meridian-prod",
      source: "service_health",
      healthState: "degraded",
      title: "SQL Database — connectivity failures in Germany West Central",
      summary:
        "A subset of customers experienced intermittent login failures. Mitigated by failing over a gateway cluster.",
      impactedService: "SQL Database",
      impactedRegion: "germanywestcentral",
      startedAt: ago(12, -8),
      resolvedAt: ago(12, -8.8),
    }),
    he("aks-upgrade", {
      client: "northstar",
      resource: "aks-portal-prod",
      source: "resource_health",
      healthState: "degraded",
      title: "Node pool upgrade in progress",
      summary: "Nodes were cordoned and drained during the scheduled node image upgrade.",
      impactedService: "Azure Kubernetes Service",
      impactedRegion: "westeurope",
      startedAt: ago(20, -2),
      resolvedAt: ago(20, -3.1),
    }),
    he("weu-appservice-maintenance", {
      client: "northstar",
      sub: "northstar-prod",
      source: "service_health",
      healthState: "available",
      title: "Planned maintenance completed — App Service West Europe",
      summary: "Platform maintenance completed without customer impact.",
      impactedService: "App Service",
      impactedRegion: "westeurope",
      startedAt: ago(16, -1),
      resolvedAt: ago(16, -5),
    }),
  ];

  // ---------------------------------------------------------------- changes
  const changes: Change[] = [];
  const change = (
    key: string,
    name: string,
    c: {
      type: Change["changeType"];
      days: number;
      summary: string;
      before?: unknown;
      after?: unknown;
      path?: string;
      actor: string | null;
      source?: Change["source"];
    },
  ) => {
    const r = resources.find((x) => x.name === name)!;
    const diff =
      c.before !== undefined || c.after !== undefined
        ? diffConfig(c.before ?? null, c.after ?? null, c.path ?? "properties")
        : [];
    changes.push({
      id: stableUuid(`change:${key}`),
      clientId: r.clientId,
      resourceId: r.id,
      resourceName: r.name,
      resourceType: r.providerType,
      changeType: c.type,
      summary: c.summary,
      diff,
      detectedAt: ago(c.days, -6.2),
      providerEventAt: c.source === "user" ? null : ago(c.days, -(1 + (hash32(key) % 5))),
      actor: c.actor,
      source: c.source ?? "activity_log",
    });
  };
  change("aks-scale", "aks-portal-prod", {
    type: "config_changed",
    days: 25,
    summary: "Node pool 'system' scaled from 2 to 3 nodes",
    before: { agentPoolProfiles: [{ name: "system", count: 2 }] },
    after: { agentPoolProfiles: [{ name: "system", count: 3 }] },
    actor: "github-actions-northstar (service principal)",
  });
  change("func-created", "func-order-events", {
    type: "created",
    days: 20,
    summary: "Function app func-order-events created",
    actor: "azure-devops-meridian (service principal)",
  });
  change("assets-public", "stmeridianassets", {
    type: "config_changed",
    days: 18,
    summary: "Anonymous blob access enabled",
    path: "properties.allowBlobPublicAccess",
    before: false,
    after: true,
    actor: "jana.kovac@meridian-commerce.example",
  });
  change("sql-vendor-rule", "sql-meridian-prod", {
    type: "config_changed",
    days: 16,
    summary: "Firewall rule 'temp-vendor-access' (0.0.0.0–255.255.255.255) added",
    path: "properties.firewallRules",
    before: ["AllowAllWindowsAzureIps"],
    after: ["AllowAllWindowsAzureIps", "temp-vendor-access"],
    actor: "d.weber@meridian-commerce.example",
  });
  change("nsg-ssh", "nsg-web", {
    type: "config_changed",
    days: 14,
    summary: "Inbound rule 'allow-ssh-any' (TCP 22 from any source) added",
    path: "properties.securityRules",
    before: ["allow-http", "allow-https"],
    after: ["allow-http", "allow-https", "allow-ssh-any"],
    actor: "sam.okafor@horizon-digital.example",
  });
  change("test-runner-stop", "vm-test-runner", {
    type: "status_changed",
    days: 10,
    summary: "Virtual machine stopped from the guest OS (still allocated)",
    path: "status",
    before: "PowerState/running",
    after: "PowerState/stopped",
    actor: "m.keller@northstar.example",
  });
  change("orders-scale-up", "sqldb-orders", {
    type: "config_changed",
    days: 9,
    summary: "Service objective changed from P1 to P4",
    path: "sku.name",
    before: "P1",
    after: "P4",
    actor: "jana.kovac@meridian-commerce.example",
  });
  change("orders-scale-down", "sqldb-orders", {
    type: "config_changed",
    days: 5,
    summary: "Service objective changed from P4 to P1",
    path: "sku.name",
    before: "P4",
    after: "P1",
    actor: "jana.kovac@meridian-commerce.example",
  });
  change("temp-migration-created", "vm-temp-migration", {
    type: "created",
    days: 30,
    summary: "Virtual machine vm-temp-migration created",
    actor: "sam.okafor@horizon-digital.example",
  });
  change("temp-migration-deleted", "vm-temp-migration", {
    type: "deleted",
    days: 7,
    summary: "Virtual machine vm-temp-migration deleted",
    actor: "sam.okafor@horizon-digital.example",
  });
  change("web-03-created", "vm-web-03", {
    type: "created",
    days: 34,
    summary: "Virtual machine vm-web-03 created and added to the load-balanced pool",
    actor: "sam.okafor@horizon-digital.example",
  });
  change("portal-dev-https", "app-portal-dev", {
    type: "config_changed",
    days: 3,
    summary: "HTTPS Only disabled",
    path: "properties.httpsOnly",
    before: true,
    after: false,
    actor: "m.keller@northstar.example",
  });
  change("kv-horizon-network", "kv-horizon-hosting", {
    type: "config_changed",
    days: 5,
    summary: "Network default action changed from Deny to Allow",
    path: "properties.networkAcls.defaultAction",
    before: "Deny",
    after: "Allow",
    actor: "sam.okafor@horizon-digital.example",
  });
  change("etl02-tags", "vm-etl-02", {
    type: "tags_changed",
    days: 12,
    summary: "Tag 'Owner' added",
    path: "tags",
    before: {},
    after: { Owner: "data-team@northstar.example" },
    actor: "lena.hoffmann@northstar.example",
  });
  change("redis-tags", "redis-portal-prod", {
    type: "tags_changed",
    days: 27,
    summary: "Tag 'CostCenter' changed",
    path: "tags",
    before: { CostCenter: "CC-1000" },
    after: { CostCenter: "CC-1001" },
    actor: "lena.hoffmann@northstar.example",
  });
  change("jumpbox-class", "vm-dev-jumpbox", {
    type: "classification_changed",
    days: 2,
    summary: "Environment manually set to Development",
    path: "environment",
    before: null,
    after: "Development",
    actor: label("demo"),
    source: "user",
  });
  change("storefront-runtime", "app-storefront-web", {
    type: "config_changed",
    days: 1,
    summary: "Runtime stack updated from Node 18 to Node 20",
    path: "properties.siteConfig.linuxFxVersion",
    before: "NODE|18-lts",
    after: "NODE|20-lts",
    actor: "azure-devops-meridian (service principal)",
  });
  change("test-plan-scale", "asp-storefront-test", {
    type: "config_changed",
    days: 4,
    summary: "App Service plan scaled up from S1 to S2",
    path: "sku.name",
    before: "S1",
    after: "S2",
    actor: "qa-lead@meridian-commerce.example",
  });
  change("acr-admin", "crmeridian", {
    type: "config_changed",
    days: 22,
    summary: "Admin user enabled on the container registry",
    path: "properties.adminUserEnabled",
    before: false,
    after: true,
    actor: "d.weber@meridian-commerce.example",
  });
  change("stg-tls", "stnorthstarstg", {
    type: "config_changed",
    days: 45,
    summary: "Minimum TLS version lowered to TLS 1.0 for a legacy test client",
    path: "properties.minimumTlsVersion",
    before: "TLS1_2",
    after: "TLS1_0",
    actor: "m.keller@northstar.example",
  });
  change("media-https", "sthorizonmedia", {
    type: "config_changed",
    days: 8,
    summary: "Secure transfer (HTTPS only) disabled",
    path: "properties.supportsHttpsTrafficOnly",
    before: true,
    after: false,
    actor: "sam.okafor@horizon-digital.example",
  });
  change("portal-https-fixed", "stnorthstarportal", {
    type: "config_changed",
    days: 41,
    summary: "Secure transfer (HTTPS only) enabled",
    path: "properties.supportsHttpsTrafficOnly",
    before: false,
    after: true,
    actor: "marco.rossi@atlas-cloud.example",
  });
  change("kv-purge", "kv-northstar-prod", {
    type: "config_changed",
    days: 30,
    summary: "Purge protection enabled",
    path: "properties.enablePurgeProtection",
    before: null,
    after: true,
    actor: "marco.rossi@atlas-cloud.example",
  });
  change("nsg-app-fixed", "nsg-app-prod", {
    type: "config_changed",
    days: 47,
    summary: "Inbound rule 'allow-rdp-temp' removed",
    path: "properties.securityRules",
    before: ["allow-https-inbound", "allow-lb-probe", "allow-rdp-temp"],
    after: ["allow-https-inbound", "allow-lb-probe"],
    actor: "marco.rossi@atlas-cloud.example",
  });
  change("storefront-api-restart", "app-storefront-api", {
    type: "status_changed",
    days: 6,
    summary: "App restarted by the platform after failed health checks",
    actor: null,
    source: "sync",
  });
  changes.sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));

  // ---------------------------------------------------------------- synchronization jobs
  const { directoryJobs, graphConnections, ...directory } = generateDirectory(
    now,
    (key) => ({ id: clientId(key), tenantId: tenantByClient.get(clientId(key))! }),
    (name) => active.find((r) => r.name === name)?.externalId ?? null,
  );
  const syncJobs: SyncJob[] = [...directoryJobs];
  for (const c of estate) {
    const conn = connections.find((x) => x.id === stableUuid(`connection:${c.key}`))!;
    const resCount = active.filter((r) => r.clientId === conn.clientId).length;
    const job = (
      key: string,
      trigger: SyncJob["trigger"],
      startAgo: string,
      status: SyncJob["status"],
      minutes: number,
      error: string | null = null,
    ): SyncJob => {
      const started = Date.parse(startAgo);
      const allCaps: Capability[] = [
        "inventory",
        "costs",
        "metrics",
        "advisor",
        "secure_score",
        "defender",
        "activity",
        "resource_health",
        "service_health",
        "change_history",
        "locks",
        "rbac",
        "cost_forecast",
        "defender_plans",
        "policy",
        "monitor_alerts",
        "backup_items",
        "backup_jobs",
        "patch_assessment",
        "impacted_resources",
        "maintenance",
      ];
      const results = Object.fromEntries(
        allCaps.map((cap) => {
          if (status === "failed")
            return [
              cap,
              {
                status: cap === "inventory" ? "failed" : "skipped",
                message: cap === "inventory" ? (error ?? undefined) : undefined,
              },
            ];
          if (status === "partial" && cap === "defender")
            return [
              cap,
              {
                status: "failed",
                message:
                  "HTTP 403 AuthorizationFailed reading Microsoft Defender for Cloud assessments.",
              },
            ];
          return [cap, { status: "succeeded", count: cap === "inventory" ? resCount : undefined }];
        }),
      ) as SyncJob["capabilityResults"];
      return {
        id: stableUuid(`sync:${c.key}:${key}`),
        clientId: conn.clientId,
        connectionId: conn.id,
        kind: "full",
        trigger,
        status,
        attempts: status === "failed" ? 5 : 1,
        progress: status === "failed" ? 15 : 100,
        stage: status === "failed" ? "inventory" : "completed",
        capabilityResults: results,
        stats:
          status === "failed"
            ? {}
            : {
                resources: resCount,
                costRecords: costs.filter(
                  (x) => x.clientId === conn.clientId && x.usageDate === dataThrough,
                ).length,
                defender_findings: findings.filter(
                  (f) => f.clientId === conn.clientId && f.isCurrent,
                ).length,
              },
        errorSummary: error,
        createdAt: new Date(started - 60_000).toISOString(),
        runAfter: new Date(started - 60_000).toISOString(),
        retryCapabilities: null,
        startedAt: new Date(started).toISOString(),
        finishedAt: new Date(started + minutes * 60_000).toISOString(),
      };
    };
    syncJobs.push(job("initial", "initial", ago(FIRST_SYNC_DAYS_AGO, 0.5), "succeeded", 11));
    for (let d = 13; d >= 0; d--) {
      const hoursOffset = c.key === "northstar" ? 1 : 3;
      const start = ago(d, hoursOffset + 0.1);
      if (c.key === "meridian" && d === 4) {
        syncJobs.push(
          job(
            `d${d}`,
            "scheduled",
            start,
            "failed",
            7,
            "Azure Resource Manager throttled the requests (HTTP 429) and the retry budget was exhausted.",
          ),
        );
        syncJobs.push(job(`d${d}-retry`, "retry", ago(d, hoursOffset - 0.6), "succeeded", 5));
        continue;
      }
      const status = c.key === "horizon" && d <= 3 ? "partial" : "succeeded";
      syncJobs.push(
        job(
          `d${d}`,
          c.key === "northstar" && d === 0 ? "manual" : "scheduled",
          start,
          status,
          3 + (hash32(`${c.key}${d}`) % 4),
        ),
      );
    }
    if (c.key === "horizon") {
      const latest = syncJobs.filter((j) => j.connectionId === conn.id).at(-1)!;
      latest.errorSummary =
        "Completed with warnings: Microsoft Defender for Cloud data is unavailable (HTTP 403 AuthorizationFailed).";
    }
  }

  // ---------------------------------------------------------------- members & invitations
  const members: Member[] = people.map((p) => ({
    userId: userId(p.key),
    email: p.email,
    fullName: p.name,
    role: p.role,
    clientAccess: p.key === "ana" ? "restricted" : "all",
    clientIds: p.key === "ana" ? [clientId("horizon")] : [],
    createdAt: ago(p.days),
  }));
  const invitations: Invitation[] = [
    {
      id: stableUuid("invitation:finance"),
      email: "d.kim@atlas-cloud.example",
      role: "finance",
      clientAccess: "all",
      expiresAt: ago(-5),
      acceptedAt: null,
      revokedAt: null,
      createdAt: ago(2),
    },
  ];

  // ---------------------------------------------------------------- notifications
  const f = (key: string) => findingByKey.get(key)!;
  const meridianBudget = budgets.find((b) => b.id === stableUuid("budget:meridian-prod"))!;
  const meridianAlert = budgetAlerts
    .filter((a) => a.budgetId === meridianBudget.id)
    .sort((a, b) => b.triggeredAt.localeCompare(a.triggeredAt))[0];
  const notification = (key: string, n: Omit<AppNotification, "id">): AppNotification => ({
    id: stableUuid(`notification:${key}`),
    ...n,
  });
  const notifications: AppNotification[] = [
    notification("sql-open", {
      clientId: clientId("meridian"),
      category: "security_finding",
      severity: "high",
      title: "SQL servers should use private endpoints or restrict public network access",
      body: "Microsoft Defender for Cloud reports this assessment as unhealthy (severity High).",
      linkPath: `/security?finding=${f("sql-firewall|sql-meridian-prod").id}`,
      readAt: ago(15),
      createdAt: ago(16, -6.3),
    }),
    notification("nsg-ssh", {
      clientId: clientId("horizon"),
      category: "security_finding",
      severity: "high",
      title: "Management ports should be closed on your virtual machines",
      body: "Microsoft Defender for Cloud reports this assessment as unhealthy (severity High).",
      linkPath: `/security?finding=${f("mgmt-ports|nsg-web").id}`,
      readAt: ago(13),
      createdAt: ago(14, -6.3),
    }),
    notification("vm-web-02", {
      clientId: clientId("horizon"),
      category: "resource_health",
      severity: "medium",
      title: "vm-web-02 is degraded",
      body: "Azure Resource Health reports elevated disk latency on the host.",
      linkPath: `/inventory/${byName("vm-web-02").id}?tab=monitoring`,
      readAt: null,
      createdAt: ago(0, 4.8),
    }),
    notification("horizon-partial", {
      clientId: clientId("horizon"),
      category: "sync_failed",
      severity: "medium",
      title: "Horizon Digital: synchronization completed with warnings",
      body: "Microsoft Defender for Cloud data is unavailable (access denied) — confirm the Reader role on the subscriptions.",
      linkPath: `/connections?connection=${stableUuid("connection:horizon")}`,
      readAt: null,
      createdAt: ago(0, 2.8),
    }),
    notification("meridian-throttled", {
      clientId: clientId("meridian"),
      category: "sync_failed",
      severity: "high",
      title: "Meridian Commerce: synchronization failed",
      body: "Azure Resource Manager throttled the requests (HTTP 429). An automatic retry succeeded.",
      linkPath: `/connections?connection=${stableUuid("connection:meridian")}`,
      readAt: ago(3),
      createdAt: ago(4, 2.7),
    }),
    notification("horizon-secret", {
      clientId: clientId("horizon"),
      category: "credential_expiring",
      severity: "high",
      title: "Horizon Digital: client secret expires in 12 days",
      body: "Create a new client secret in Microsoft Entra ID and replace it in CloudLedger.",
      linkPath: `/connections?connection=${stableUuid("connection:horizon")}`,
      readAt: null,
      createdAt: ago(0, 2.9),
    }),
    notification("northstar-app-credential", {
      clientId: clientId("northstar"),
      category: "app_credential_expiry",
      severity: "info",
      title: "northstar-deploy-pipeline: a credential expires within 7 days",
      body: "Directory: Northstar Entra ID. Microsoft returned the end date in the last complete read.",
      linkPath: `/identity?tab=applications&connection=${stableUuid("graph-connection:northstar")}&object=${stableUuid("app:northstar:northstar-deploy-pipeline")}`,
      readAt: null,
      createdAt: ago(0, 2),
    }),
    notification("northstar-app-owner", {
      clientId: clientId("northstar"),
      category: "identity_alert",
      severity: "info",
      title: "Reporting export: no owner any more",
      body: "Directory: Northstar Entra ID. The complete read returned no owner; the one before returned at least one.",
      linkPath: `/identity?tab=applications&view=registrations&connection=${stableUuid("graph-connection:northstar")}&object=${stableUuid("app:northstar:Reporting export")}`,
      readAt: null,
      createdAt: ago(5, 2),
    }),
    notification("northstar-subscription", {
      clientId: clientId("northstar"),
      category: "infrastructure_change",
      severity: "medium",
      title: "1 Azure subscription added to monitoring",
      body: "Northstar Azure tenant: Northstar Non-Production. It is read with every synchronization.",
      linkPath: "/connections",
      readAt: null,
      createdAt: ago(3, -6.3),
    }),
    notification("northstar-recs", {
      clientId: clientId("northstar"),
      category: "recommendation",
      severity: "low",
      title: "New Azure Advisor recommendations for Northstar Technologies",
      body: "Azure Advisor returned new cost recommendations.",
      linkPath: "/recommendations?category=cost",
      readAt: ago(8),
      createdAt: ago(9, -6.4),
    }),
  ];
  if (meridianAlert) {
    notifications.push(
      notification("meridian-budget", {
        clientId: clientId("meridian"),
        category: "budget_threshold",
        severity: meridianAlert.threshold >= 100 ? "high" : "medium",
        title: `Budget "${meridianBudget.name}" reached ${meridianAlert.threshold}%`,
        body: `Actual spend ${meridianAlert.actualAmount.toFixed(2)} ${meridianAlert.currency} of ${meridianBudget.amount.toFixed(2)} ${meridianAlert.currency}.`,
        linkPath: "/budgets",
        readAt: null,
        createdAt: meridianAlert.triggeredAt,
      }),
    );
  }
  notifications.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const notificationPreferences: NotificationPreference[] = NOTIFICATION_CATEGORIES.map(
    (category) => ({
      category,
      inApp: true,
      email: [
        "security_finding",
        "budget_threshold",
        "sync_failed",
        "credential_expiring",
      ].includes(category),
    }),
  );

  // ---------------------------------------------------------------- audit log
  const audit = (key: string, a: Omit<AuditEntry, "id">): AuditEntry => ({
    id: stableUuid(`audit:${key}`),
    ...a,
  });
  const auditLogs: AuditEntry[] = [
    audit("org", {
      actorLabel: label("demo"),
      action: "organization.created",
      targetType: "organization",
      targetId: organization.id,
      clientId: null,
      metadata: { name: organization.name },
      createdAt: ago(90),
    }),
    ...clients.map((c, i) =>
      audit(`client-${c.id}`, {
        actorLabel: label("elena"),
        action: "client.created",
        targetType: "client",
        targetId: c.id,
        clientId: c.id,
        metadata: { name: c.name },
        createdAt: ago(89, 2 - i * 0.2),
      }),
    ),
    ...connections.map((c, i) =>
      audit(`conn-${c.id}`, {
        actorLabel: label("marco"),
        action: "connection.created",
        targetType: "connection",
        targetId: c.id,
        clientId: c.clientId,
        metadata: { name: c.displayName, provider: "azure" },
        createdAt: ago(FIRST_SYNC_DAYS_AGO, 1.2 - i * 0.1),
      }),
    ),
    ...graphConnections.map((c) =>
      audit(`conn-${c.id}`, {
        actorLabel: label("marco"),
        action: "connection.created",
        targetType: "connection",
        targetId: c.id,
        clientId: c.clientId,
        metadata: { name: c.displayName, provider: c.provider },
        createdAt: c.createdAt,
      }),
    ),
    ...connections.map((c, i) =>
      audit(`validated-${c.id}`, {
        actorLabel: label("marco"),
        action: "connection.validated",
        targetType: "connection",
        targetId: c.id,
        clientId: c.clientId,
        metadata: { result: c.status === "degraded" ? "partial" : "ok" },
        createdAt: ago(2, 1 - i * 0.1),
      }),
    ),
    ...people.slice(1).map((p) =>
      audit(`member-${p.key}`, {
        actorLabel: label("demo"),
        action: "member.created",
        targetType: "member",
        targetId: userId(p.key),
        clientId: null,
        metadata: { role: p.role },
        createdAt: ago(p.days),
      }),
    ),
    audit("invite-finance", {
      actorLabel: label("elena"),
      action: "invitation.created",
      targetType: "invitation",
      targetId: invitations[0]!.id,
      clientId: null,
      metadata: { role: "finance" },
      createdAt: invitations[0]!.createdAt,
    }),
    audit("role-ana", {
      actorLabel: label("elena"),
      action: "member.updated",
      targetType: "member",
      targetId: userId("ana"),
      clientId: null,
      metadata: { changes: { client_access: { from: "all", to: "restricted" } } },
      createdAt: ago(20),
    }),
    ...budgets.map((b) =>
      audit(`budget-${b.id}`, {
        actorLabel: label("priya"),
        action: "budget.created",
        targetType: "budget",
        targetId: b.id,
        clientId: b.clientId,
        metadata: { name: b.name, amount: b.amount, currency: b.currency },
        createdAt: b.createdAt,
      }),
    ),
    ...classificationRules
      .filter((r) => r.clientId)
      .slice(0, 4)
      .map((r) =>
        audit(`rule-${r.id}`, {
          actorLabel: label("marco"),
          action: "classification_rule.created",
          targetType: "classification_rule",
          targetId: r.id,
          clientId: r.clientId,
          metadata: { name: r.name },
          createdAt: r.createdAt,
        }),
      ),
    audit("classification-applied", {
      actorLabel: label("marco"),
      action: "classification.applied",
      targetType: "organization",
      targetId: organization.id,
      clientId: null,
      metadata: { changed: resources.filter((r) => r.environmentId || r.projectId).length },
      createdAt: ago(40, 1),
    }),
    audit("policy", {
      actorLabel: label("elena"),
      action: "governance_policy.updated",
      targetType: "governance_policy",
      targetId: policies[0]!.id,
      clientId: null,
      metadata: {
        changes: {
          required_tags: {
            from: ["Owner", "Environment"],
            to: ["Owner", "Environment", "CostCenter"],
          },
        },
      },
      createdAt: ago(61),
    }),
    ...assessments.flatMap((a) => {
      const o = a.workflow;
      if (!o) return [];
      const fi = findingByKey.get(a.key);
      return audit(`finding-${a.key}`, {
        actorLabel: label(o.actor),
        action: "finding.status_changed",
        targetType: "security_finding",
        targetId: fi?.id ?? null,
        clientId: fi?.clientId ?? null,
        metadata: { from: "open", to: o.status },
        createdAt: ago(o.daysAgo),
      });
    }),
    audit("sync-manual", {
      actorLabel: label("demo"),
      action: "sync.requested",
      targetType: "connection",
      targetId: stableUuid("connection:northstar"),
      clientId: clientId("northstar"),
      metadata: { kind: "full" },
      createdAt: ago(0, 1.15),
    }),
    audit("report-exec", {
      actorLabel: label("priya"),
      action: "report.generated",
      targetType: "report",
      targetId: stableUuid("report:exec"),
      clientId: null,
      metadata: { type: "executive" },
      createdAt: ago(3, 2),
    }),
    audit("report-export", {
      actorLabel: label("priya"),
      action: "report.exported",
      targetType: "report",
      targetId: stableUuid("report:cost-meridian"),
      clientId: clientId("meridian"),
      metadata: { type: "monthly_cost", format: "csv" },
      createdAt: ago(1, 4),
    }),
    audit("settings", {
      actorLabel: label("demo"),
      action: "settings.updated",
      targetType: "organization",
      targetId: organization.id,
      clientId: null,
      metadata: { changed: ["stale_after_hours"] },
      createdAt: ago(55),
    }),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  // ---------------------------------------------------------------- reports
  const monthStart = startOfMonth(today);
  const prevMonth = startOfMonth(addDays(monthStart, -1));
  const reports: ReportLogEntry[] = [
    {
      id: stableUuid("report:exec"),
      clientId: null,
      subscriptionId: null,
      projectId: null,
      environmentId: null,
      connectionId: null,
      reportType: "executive",
      dateFrom: dateAgo(30),
      dateTo: dataThrough,
      format: "html",
      generatedAt: ago(3, 2),
      generatedBy: label("priya"),
    },
    {
      id: stableUuid("report:cost-meridian"),
      clientId: clientId("meridian"),
      subscriptionId: null,
      projectId: null,
      environmentId: null,
      connectionId: null,
      reportType: "monthly_cost",
      dateFrom: prevMonth,
      dateTo: endOfMonth(prevMonth),
      format: "csv",
      generatedAt: ago(1, 4),
      generatedBy: label("priya"),
    },
    {
      id: stableUuid("report:security-horizon"),
      clientId: clientId("horizon"),
      subscriptionId: null,
      projectId: null,
      environmentId: null,
      connectionId: null,
      reportType: "security_posture",
      dateFrom: dateAgo(30),
      dateTo: dataThrough,
      format: "pdf",
      generatedAt: ago(13, 1),
      generatedBy: label("tom"),
    },
    {
      id: stableUuid("report:changes-northstar"),
      clientId: clientId("northstar"),
      subscriptionId: null,
      projectId: null,
      environmentId: null,
      connectionId: null,
      reportType: "infrastructure_changes",
      dateFrom: dateAgo(14),
      dateTo: dataThrough,
      format: "html",
      generatedAt: ago(6, 3),
      generatedBy: label("marco"),
    },
  ];

  // ---------------------------------------------------------------- C2–C6 records
  const dailyCostBySubscription = new Map<string, number>();
  const recentFrom = addDays(today, -7);
  for (const c of costs)
    if (c.usageDate >= recentFrom)
      dailyCostBySubscription.set(
        c.subscriptionId,
        (dailyCostBySubscription.get(c.subscriptionId) ?? 0) + c.cost / 7,
      );
  const expansion = generateExpansion({
    now,
    today,
    clients,
    connections,
    subscriptions,
    resources,
    currencyByClient,
    dailyCostBySubscription,
  });
  // Service Health impacted resources: synthetic records linking the dataset's service events
  // to resources of the same region and subscription (Microsoft's list, never inferred).
  for (const ev of healthEvents.filter((h) => h.source === "service_health" && h.subscriptionId)) {
    const sub = subscriptions.find((x) => x.id === ev.subscriptionId)!;
    for (const r of resources
      .filter((x) => x.subscriptionId === sub.id && x.region === ev.impactedRegion && !x.deletedAt)
      .slice(0, 2))
      expansion.providerRecords.push({
        id: stableUuid(`record:impacted:${ev.id}:${r.id}`),
        clientId: sub.clientId,
        subscriptionId: sub.id,
        source: "impacted_resource",
        externalId: `${ev.externalId}/impactedResources/${stableUuid(`ir:${r.id}`)}`,
        resourceKey: r.externalId.toLowerCase(),
        title: r.name,
        state: null,
        providerTime: null,
        data: {
          trackingId: ev.externalId?.split("/").pop() ?? null,
          eventId: ev.externalId ?? null,
          targetResourceType: r.providerType,
          targetRegion: r.region,
          status: null,
          info: [],
        },
        firstObservedAt: ev.startedAt,
        observedAt: ev.startedAt,
        notReturnedSince: null,
      });
  }

  return {
    version: DEMO_DATASET_VERSION,
    generatedAt: now.toISOString(),
    today,
    organization,
    currentUserId,
    members,
    invitations,
    clients,
    connections,
    graphConnections,
    ...directory,
    subscriptions,
    environments,
    projects,
    classificationRules,
    resources,
    relationships,
    costs,
    budgets,
    budgetAlerts,
    findings,
    secureScores,
    findingHistory,
    recommendations,
    recommendationHistory,
    metrics,
    healthEvents,
    changes,
    syncJobs,
    policies,
    notifications,
    notificationPreferences,
    auditLogs,
    reports,
    ...expansion,
  };
}
