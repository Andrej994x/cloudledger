import { createClient } from "@supabase/supabase-js";
import { generateDemoDataset } from "../../../src/lib/demo";
import type { DemoDataset } from "../../../src/lib/demo/generate";
import { stableUuid } from "../../../src/lib/demo/prng";
import { buildDemoSeedRows, insertDemoSeed } from "../../../src/lib/demo/seed";
import type { Capability, CapabilityStatus } from "../../../src/lib/domain/types";
import "./env";
import { createOrganizationMember, createUserWithOrganization } from "./users";

/**
 * Synthetic estates with a chosen shape (disposable stack only): long lists for pagination, and
 * one with old reads and costs Microsoft does not provide. No connection has a credential, no
 * synchronization is requested and nothing is sent to Microsoft.
 */

const DAY = 86_400_000;

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost")
    throw new Error(`Refusing to seed non-local Supabase (${host}).`);
  return createClient(url, process.env.SUPABASE_SECRET_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** Copies of synthetic rows until there are `total`; `change` keeps their natural keys apart. */
function grow<T extends { id: string }>(
  rows: T[],
  total: number,
  change: (copy: T, n: number) => Partial<T>,
): T[] {
  if (!rows.length) return rows;
  const out = rows.slice(0, total);
  for (let n = out.length; n < total; n++) {
    const from = rows[n % rows.length]!;
    out.push({ ...from, id: stableUuid(`${from.id}:copy:${n}`), ...change(from, n) });
  }
  return out;
}

const label = (n: number) => String(n).padStart(4, "0");

/** A relation belongs to an object: without the object the database refuses it. */
function linksOfObjects(d: DemoDataset) {
  const objects = new Set(d.directoryObjects.map((o) => `${o.connectionId}|${o.objectId}`));
  d.directoryLinks = d.directoryLinks.filter((l) => objects.has(`${l.connectionId}|${l.objectId}`));
}

/** The first client alone, with its Azure connection and its first directory. */
function firstClientOnly(d: DemoDataset) {
  const client = d.clients[0]!;
  const connection = d.connections.find((c) => c.clientId === client.id)!;
  const graph = d.graphConnections.find((c) => c.clientId === client.id)!;
  const mine = <T extends { clientId: string | null }>(rows: T[]) =>
    rows.filter((r) => r.clientId === client.id);
  d.clients = [client];
  d.connections = [connection];
  d.graphConnections = [graph];
  d.directoryObjects = d.directoryObjects.filter((o) => o.connectionId === graph.id);
  d.directoryApiPermissions = d.directoryApiPermissions.filter((p) => p.connectionId === graph.id);
  d.directoryChanges = d.directoryChanges.filter((c) => c.connectionId === graph.id);
  linksOfObjects(d);
  d.subscriptions = d.subscriptions.filter((s) => s.connectionId === connection.id);
  const subs = new Set(d.subscriptions.map((s) => s.id));
  d.projects = mine(d.projects);
  d.classificationRules = mine(d.classificationRules);
  d.resources = mine(d.resources);
  const resources = new Set(d.resources.map((r) => r.id));
  d.relationships = mine(d.relationships);
  d.costs = mine(d.costs);
  d.budgets = mine(d.budgets);
  const budgets = new Set(d.budgets.map((b) => b.id));
  d.budgetAlerts = d.budgetAlerts.filter((a) => budgets.has(a.budgetId));
  d.findings = mine(d.findings);
  d.secureScores = mine(d.secureScores);
  d.recommendations = mine(d.recommendations);
  d.metrics = d.metrics.filter((m) => resources.has(m.resourceId));
  d.healthEvents = mine(d.healthEvents);
  d.changes = mine(d.changes);
  d.syncJobs = d.syncJobs.filter(
    (j) => j.connectionId === connection.id || j.connectionId === graph.id,
  );
  d.policies = d.policies.filter((p) => p.clientId === null || p.clientId === client.id);
  d.notifications = mine(d.notifications);
  d.auditLogs = d.auditLogs.filter((a) => a.clientId === null || a.clientId === client.id);
  d.reports = mine(d.reports);
  d.providerRecords = d.providerRecords.filter((r) => subs.has(r.subscriptionId));
  d.forecast = d.forecast.filter((f) => subs.has(f.subscriptionId));
  d.monitorAlerts = d.monitorAlerts.filter((a) => subs.has(a.subscriptionId));
  d.activityLog = d.activityLog.filter((a) => subs.has(a.subscriptionId));
  return { client, connection, graph };
}

function growDirectory(d: DemoDataset, connectionId: string, people: number, principals: number) {
  const here = d.directoryObjects.filter((o) => o.connectionId === connectionId);
  const rest = d.directoryObjects.filter((o) => o.connectionId !== connectionId);
  const users = here.filter((o) => o.type === "user" && !o.notReturnedSince);
  const enterprise = here.filter((o) => o.type === "service_principal");
  d.directoryObjects = [
    ...rest,
    ...here.filter((o) => o.type !== "user" && o.type !== "service_principal"),
    ...grow(users, people, (u, n) => ({
      objectId: stableUuid(`user:${n}`),
      displayName: `Sample Person ${label(n)}`,
      userPrincipalName: `person.${label(n)}@example.com`,
      mail: `person.${label(n)}@example.com`,
      credentials: [],
    })),
    ...grow(enterprise, principals, (p, n) => ({
      objectId: stableUuid(`principal:${n}`),
      appId: stableUuid(`principal-app:${n}`),
      displayName: `Sample Enterprise App ${label(n)}`,
      credentials: [],
    })),
  ];
  linksOfObjects(d);
}

/** Old complete reads everywhere, and costs that Microsoft does not provide. */
export function limitedShape(d: DemoDataset, now = new Date()) {
  const { connection, graph } = firstClientOnly(d);
  const old = new Date(now.getTime() - 4 * DAY).toISOString();
  const read: CapabilityStatus = { status: "available", checkedAt: old, lastCompleteAt: old };
  const disabled: CapabilityStatus = {
    status: "unsupported",
    checkedAt: old,
    message:
      "Azure Cost Management returned HTTP 400 (SubscriptionCostDisabled): Cost is disabled for the subscription.",
  };
  connection.displayName = "Contoso Production";
  graph.displayName = "Contoso Production (Microsoft Graph)";
  connection.capabilities = Object.fromEntries(
    Object.keys(connection.capabilities).map((k) => [
      k,
      k === "costs" || k === "cost_forecast" ? disabled : read,
    ]),
  ) as Record<Capability, CapabilityStatus>;
  connection.status = "degraded";
  connection.statusMessage = "2 sources unavailable: costs, cost_forecast";
  for (const c of [connection, graph]) {
    c.lastSyncAt = old;
    c.lastSuccessfulSyncAt = old;
  }
  for (const s of d.subscriptions) {
    s.costCompleteAt = null;
    s.costHistoryFrom = null;
    s.lastSyncAt = old;
  }
  graph.status = "active";
  graph.statusMessage = null;
  for (const k of Object.keys(graph.capabilities) as (keyof typeof graph.capabilities)[])
    graph.capabilities[k] = read;
  d.costs = [];
  d.forecast = [];
  d.budgetAlerts = [];
  d.syncJobs = d.syncJobs
    .filter((j) => j.connectionId === connection.id && j.kind === "full")
    .slice(0, 1)
    .map((j) => ({
      ...j,
      status: "partial" as const,
      finishedAt: old,
      errorSummary: "2 capabilities unavailable: costs, cost_forecast",
    }));
  d.recommendations = grow(
    d.recommendations.filter((r) => r.isCurrent),
    45,
    (r, n) => ({ title: `${r.title} (${label(n)})`, providerIdentity: `copy-${n}` }),
  );
  growDirectory(d, graph.id, 52, 636);
}

/** Lists far beyond one page: over 1,000 resources, users, changes and audit events. */
export function largeShape(d: DemoDataset, now = new Date()) {
  const client = d.clients[0]!;
  const graph = d.graphConnections.find((c) => c.clientId === client.id)!;
  const at = (n: number) => new Date(now.getTime() - n * 1_800_000).toISOString();
  const mine = d.resources.filter((r) => r.clientId === client.id && !r.deletedAt);
  d.resources = [
    ...d.resources.filter((r) => r.clientId !== client.id || r.deletedAt),
    ...grow(mine, 1_240, (r, n) => ({
      name: `${r.name}-${label(n)}`,
      externalId: `${r.externalId}-${label(n)}`,
    })),
  ];
  d.changes = grow(d.changes, 1_105, (c, n) => ({ detectedAt: at(n) }));
  d.auditLogs = grow(d.auditLogs, 1_130, (a, n) => ({ createdAt: at(n) }));
  d.notifications = grow(d.notifications, 260, (x, n) => ({ createdAt: at(n), readAt: at(n) }));
  d.recommendations = grow(d.recommendations, 1_060, (r, n) => ({
    title: `${r.title} (${label(n)})`,
    providerIdentity: `copy-${n}`,
  }));
  const assignments = d.providerRecords.filter((r) => r.source === "role_assignment");
  d.providerRecords = [
    ...d.providerRecords.filter((r) => r.source !== "role_assignment"),
    ...grow(assignments, 636, (r, n) => ({
      externalId: `${r.externalId}-${label(n)}`,
      data: { ...r.data, principalId: stableUuid(`assigned:${n}`) },
    })),
  ];
  growDirectory(d, graph.id, 1_100, 636);
}

/** An owner of a demo organization whose synthetic estate has this shape, and a viewer of it. */
export async function createEstate(
  name: string,
  organization: string,
  shape: (d: DemoDataset) => void = () => undefined,
) {
  const user = await createUserWithOrganization(name, organization, { demo: true });
  const db = admin();
  const { data: environments, error } = await db
    .from("environments")
    .select("id, name")
    .eq("organization_id", user.organizationId);
  if (error) throw error;
  const data = structuredClone(generateDemoDataset(new Date()));
  shape(data);
  const rows = buildDemoSeedRows(data, {
    organizationId: user.organizationId,
    ownerId: user.id,
    environments,
  });
  await insertDemoSeed(db as never, rows, user.organizationId, user.id);
  const viewer = await createOrganizationMember(user.organizationId, `${name}-viewer`, "viewer", [
    rows.clients[0]!.id!,
  ]);
  return { ...user, viewer, clientId: rows.clients[0]!.id! };
}
