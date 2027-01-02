import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { AzureApiError, AzureThrottledError } from "@/lib/cloud/providers/azure/transport";
import { LiveRepository } from "@/lib/data/live-repository";
import { runSyncJob } from "@/lib/sync/engine";
import type { Json } from "@/types/database";
import { admin, addMember, createOrg, createTestUser, rawDb, type TestUser } from "./helpers";
import {
  currentSubscription,
  rg,
  ScriptedReader,
  setSubscription,
  TENANT,
  TODAY,
  vm,
} from "./scripted-reader";

/**
 * C2–C6 through the real engine against the disposable database. Azure is a scripted reader
 * whose rows follow the documented response shapes (docs/analysis/azure-api-coverage/10);
 * nothing is a recorded Azure response. Checks: Microsoft values stored unchanged, complete-
 * empty versus partial versus failed, absence is never deletion or resolution, the alert
 * workflow is the customer's own, the forecast never replaces actual cost, and waits are shared
 * between connections of one Microsoft identity only.
 */

const sub = () => currentSubscription();
const root = () => `/subscriptions/${sub()}`;

function populate(r: ScriptedReader) {
  const v = vm("vm-a");
  r.graph = [v];
  r.sources.set("changes", [
    {
      id: `${v.id}/providers/Microsoft.Resources/changes/c1`,
      subscriptionId: sub(),
      changeTime: "2026-12-19T10:00:00Z",
      targetResourceId: v.id,
      targetResourceType: "microsoft.compute/virtualmachines",
      changeType: "Update",
      changedBy: "ops@example.test",
      changedByType: "User",
      clientType: "Azure Portal",
      changes: {
        "properties.hardwareProfile.vmSize": {
          propertyChangeType: "Update",
          previousValue: "B1s",
          newValue: "B2s",
        },
      },
    },
    {
      // A deleted resource that is not in the inventory.
      id: `${rg("rg-old")}/providers/Microsoft.Storage/storageAccounts/gone/providers/Microsoft.Resources/changes/c2`,
      subscriptionId: sub(),
      changeTime: "2026-12-18T10:00:00Z",
      targetResourceId: `${rg("rg-old")}/providers/Microsoft.Storage/storageAccounts/gone`,
      changeType: "Delete",
    },
  ]);
  r.armLists.set(`${root()}/providers/microsoft.authorization/locks`.toLowerCase(), [
    {
      id: `${rg("rg-app")}/providers/Microsoft.Authorization/locks/keep`,
      name: "keep",
      properties: { level: "CanNotDelete" },
    },
  ]);
  r.armLists.set(`${root()}/providers/microsoft.authorization/roleassignments`.toLowerCase(), [
    {
      id: `${root()}/providers/Microsoft.Authorization/roleAssignments/ra1`,
      name: "ra1",
      properties: {
        roleDefinitionId: `${root()}/providers/Microsoft.Authorization/roleDefinitions/acdd72a7-3385-48ef-bd42-f606fba81ae7`,
        principalId: "11111111-0000-4000-8000-000000000001",
        principalType: "Group",
        scope: root(),
      },
    },
  ]);
  r.armLists.set(`${root()}/providers/microsoft.authorization/roledefinitions`.toLowerCase(), [
    {
      id: `${root()}/providers/Microsoft.Authorization/roleDefinitions/acdd72a7-3385-48ef-bd42-f606fba81ae7`,
      name: "acdd72a7-3385-48ef-bd42-f606fba81ae7",
      properties: { roleName: "Reader", type: "BuiltInRole" },
    },
    {
      id: `${root()}/providers/Microsoft.Authorization/roleDefinitions/other`,
      name: "other",
      properties: { roleName: "Unused", type: "CustomRole" },
    },
  ]);
  r.armLists.set(`${root()}/providers/microsoft.security/pricings`.toLowerCase(), [
    {
      id: `${root()}/providers/Microsoft.Security/pricings/VirtualMachines`,
      name: "VirtualMachines",
      properties: { pricingTier: "Standard", subPlan: "P2" },
    },
    {
      id: `${root()}/providers/Microsoft.Security/pricings/KeyVaults`,
      name: "KeyVaults",
      properties: { pricingTier: "Free" },
    },
  ]);
  const assignment = `${root()}/providers/Microsoft.Authorization/policyAssignments/tags`;
  r.sources.set("policyAssignments", [
    {
      id: assignment,
      name: "tags",
      subscriptionId: sub(),
      displayName: "Require tags",
      enforcementMode: "Default",
      scope: root(),
    },
  ]);
  r.sources.set("policySummary", [
    {
      subscriptionId: sub(),
      assignmentId: assignment.toLowerCase(),
      complianceState: "NonCompliant",
      records: 1,
    },
    {
      subscriptionId: sub(),
      assignmentId: assignment.toLowerCase(),
      complianceState: "Compliant",
      records: 4,
    },
  ]);
  r.sources.set("policyStates", [
    {
      subscriptionId: sub(),
      complianceState: "NonCompliant",
      resourceId: v.id,
      assignmentId: assignment,
      definitionId: "/providers/Microsoft.Authorization/policyDefinitions/d1",
      timestamp: "2026-12-19T00:00:00Z",
    },
  ]);
  r.sources.set("alerts", [
    {
      id: `${root()}/providers/Microsoft.AlertsManagement/alerts/a1`,
      name: "High CPU",
      subscriptionId: sub(),
      essentials: {
        severity: "Sev1",
        signalType: "Metric",
        monitorCondition: "Fired",
        alertState: "New",
        targetResource: v.id,
        startDateTime: "2026-12-19T09:00:00Z",
      },
    },
  ]);
  r.sources.set("backupItems", [
    {
      id: `${rg("rg-app")}/providers/Microsoft.RecoveryServices/vaults/v1/backupFabrics/Azure/protectionContainers/c/protectedItems/vm;vm-a`,
      type: "microsoft.recoveryservices/vaults/backupfabrics/protectioncontainers/protecteditems",
      subscriptionId: sub(),
      properties: {
        friendlyName: "vm-a",
        sourceResourceId: v.id,
        protectionState: "Protected",
        lastBackupStatus: "Completed",
      },
    },
  ]);
  r.sources.set("backupJobs", [
    {
      id: `${rg("rg-app")}/providers/Microsoft.RecoveryServices/vaults/v1/backupJobs/j1`,
      type: "microsoft.recoveryservices/vaults/backupjobs",
      subscriptionId: sub(),
      properties: { status: "Failed", operation: "Backup", startTime: "2026-12-19T01:00:00Z" },
    },
  ]);
  r.sources.set("patchAssessment", [
    {
      id: `${v.id}/patchAssessmentResults/latest`,
      type: "microsoft.compute/virtualmachines/patchassessmentresults",
      subscriptionId: sub(),
      properties: { status: "Succeeded", availablePatchCountByClassification: { security: 2 } },
    },
  ]);
  r.sources.set("impactedResources", [
    {
      id: `${root()}/providers/Microsoft.ResourceHealth/events/TRK1/impactedResources/x`,
      subscriptionId: sub(),
      properties: { targetResourceId: v.id, targetRegion: "westeurope" },
    },
  ]);
  r.sources.set("maintenance", [
    {
      id: `${root()}/providers/Microsoft.Maintenance/updates/u1`,
      subscriptionId: sub(),
      properties: {
        resourceId: v.id,
        status: "Pending",
        impactType: "Freeze",
        notBefore: "2026-12-24T00:00:00Z",
      },
    },
  ]);
  r.forecast = [
    { usageDate: TODAY, cost: 12.5, currency: "EUR", costStatus: "Forecast" },
    { usageDate: TODAY, cost: 3, currency: "USD", costStatus: "Forecast" },
  ];
  r.costs = [];
}

const C2_C6 = [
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
] as const;

describe("C2–C6 synchronization", () => {
  const db = admin();
  const sql = rawDb();
  // Cost Management waits are shared per tenant (Microsoft's QPU scope) and every connection of
  // this suite uses the same test tenant: a wait recorded by one test must not reach the next.
  afterEach(async () => {
    await sql`delete from private.provider_quota_waits`;
  });
  let owner: TestUser;
  let orgId: string;

  beforeAll(async () => {
    owner = await createTestUser("c2c6-owner");
    orgId = await createOrg(owner, "C2C6 Org");
  });
  afterAll(async () => {
    await sql.end();
  });

  async function connection(
    opts: { applicationId?: string; clientId?: string; tenantId?: string } = {},
  ) {
    const clientId =
      opts.clientId ??
      (
        await db
          .from("clients")
          .insert({ organization_id: orgId, name: `Client ${randomUUID().slice(0, 6)}` })
          .select("id")
          .single()
      ).data!.id;
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        provider: "azure",
        display_name: `C2C6 ${randomUUID().slice(0, 6)}`,
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: opts.tenantId ?? TENANT,
        application_id: opts.applicationId ?? randomUUID(),
        status: "active",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    const connectionId = conn.data.id;
    setSubscription(randomUUID());
    const reader = new ScriptedReader();
    if (opts.tenantId) reader.tenantId = opts.tenantId;
    populate(reader);
    const subscriptionExternal = sub();
    const sync = async (kind = "full") => {
      setSubscription(subscriptionExternal);
      const job = await db
        .from("sync_jobs")
        .insert({
          organization_id: orgId,
          client_id: clientId,
          connection_id: connectionId,
          kind,
          trigger: "manual",
          status: "running",
          attempts: 1,
          started_at: new Date().toISOString(),
        })
        .select("*")
        .single();
      if (job.error) throw job.error;
      const outcome = await runSyncJob(job.data, { db, provider: new AzureProvider(reader) });
      await db
        .from("sync_jobs")
        .update({
          status: outcome.status,
          finished_at: new Date().toISOString(),
          capability_results: outcome.capabilityResults as Json as NonNullable<Json>,
        })
        .eq("id", job.data.id);
      return outcome;
    };
    const records = async (source?: string) => {
      let q = db.from("provider_records").select("*").eq("client_id", clientId);
      if (source) q = q.eq("source", source);
      return (await q.order("external_key")).data!;
    };
    const capabilities = async () =>
      (await db.from("cloud_connections").select("capabilities").eq("id", connectionId).single())
        .data!.capabilities as Record<string, { status: string; message?: string }>;
    return { clientId, connectionId, reader, sync, records, capabilities, subscriptionExternal };
  }

  it("a full sync stores every C2–C6 source as Microsoft returned it", async () => {
    const c = await connection();
    const outcome = await c.sync();
    for (const cap of C2_C6) expect(outcome.capabilityResults[cap]?.status, cap).toBe("succeeded");
    const caps = await c.capabilities();
    for (const cap of C2_C6) expect(caps[cap]?.status, cap).toBe("available");

    const changes = await c.records("resource_change");
    expect(changes.map((r) => r.state).sort()).toEqual(["Delete", "Update"]);
    const deleted = changes.find((r) => r.state === "Delete")!;
    expect(deleted.resource_key).toContain("/storageaccounts/gone");
    const { count: inventoryMatch } = await db
      .from("resources")
      .select("id", { count: "exact", head: true })
      .ilike("external_id", "%storageAccounts/gone");
    expect(inventoryMatch).toBe(0);

    expect((await c.records("lock"))[0]).toMatchObject({ state: "CanNotDelete", title: "keep" });
    const rbac = [...(await c.records("role_assignment")), ...(await c.records("role_definition"))];
    expect(rbac.map((r) => r.source).sort()).toEqual(["role_assignment", "role_definition"]);
    expect(rbac.find((r) => r.source === "role_definition")!.title).toBe("Reader");
    expect((await c.records("defender_plan")).map((r) => [r.title, r.state])).toEqual(
      expect.arrayContaining([
        ["VirtualMachines", "Standard"],
        ["KeyVaults", "Free"],
      ]),
    );
    const [assignment] = await c.records("policy_assignment");
    expect((assignment!.data as { stateCounts: unknown }).stateCounts).toEqual({
      NonCompliant: 1,
      Compliant: 4,
    });
    expect(await c.records("policy_state")).toHaveLength(1);
    expect(await c.records("backup_item")).toHaveLength(1);
    expect((await c.records("backup_job"))[0]!.state).toBe("Failed");
    expect(await c.records("patch_assessment")).toHaveLength(1);
    expect(await c.records("impacted_resource")).toHaveLength(1);
    expect((await c.records("maintenance_update"))[0]!.state).toBe("Pending");

    const alerts = (await db.from("monitor_alerts").select("*").eq("client_id", c.clientId)).data!;
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      severity: "Sev1",
      monitor_condition: "Fired",
      alert_state: "New",
      status: "open",
    });

    const forecast = (
      await db
        .from("cost_forecasts")
        .select("currency, cost, cost_status")
        .eq("client_id", c.clientId)
        .order("currency")
    ).data!;
    expect(forecast).toEqual([
      { currency: "EUR", cost: 12.5, cost_status: "Forecast" },
      { currency: "USD", cost: 3, cost_status: "Forecast" },
    ]);
    // Read-only: every forecast call was a subscription-level read of today to month end.
    expect(
      c.reader.forecastWindows.every(([s, from]) => s === c.subscriptionExternal && from === TODAY),
    ).toBe(true);

    // The owner reads them through the repository (RLS).
    const repo = new LiveRepository(owner.client, orgId, owner.id);
    const visible = await repo.listProviderRecords({
      clientId: c.clientId,
      sources: ["lock", "defender_plan"],
    });
    expect(visible).toHaveLength(3);
  });

  it("a second sync is idempotent and keeps first observation times", async () => {
    const c = await connection();
    await c.sync();
    const before = await c.records();
    await c.sync();
    const after = await c.records();
    expect(after.map((r) => r.external_key)).toEqual(before.map((r) => r.external_key));
    for (const r of after) {
      const b = before.find((x) => x.external_key === r.external_key)!;
      expect(r.first_observed_at).toBe(b.first_observed_at);
      expect(r.id).toBe(b.id);
    }
    expect(
      (await db.from("monitor_alerts").select("id").eq("client_id", c.clientId)).data,
    ).toHaveLength(1);
  });

  it("complete-empty is available with nothing stored; a record not returned is kept as not returned", async () => {
    const c = await connection();
    await c.sync();
    c.reader.armLists.set(
      `/subscriptions/${c.subscriptionExternal}/providers/microsoft.authorization/locks`,
      [],
    );
    c.reader.sources.set("backupJobs", []);
    const outcome = await c.sync();
    expect(outcome.capabilityResults.locks?.status).toBe("succeeded");
    const [lock] = await c.records("lock");
    expect(lock!.not_returned_since).not.toBeNull();
    // Event sources are history: a job not returned again is not marked.
    const [job] = await c.records("backup_job");
    expect(job!.not_returned_since).toBeNull();
  });

  it("a truncated read is partial and marks nothing as not returned", async () => {
    const c = await connection();
    await c.sync();
    c.reader.sources.set("policyStates", []);
    c.reader.sourceReasons.set("policyStates", "row_limit");
    const outcome = await c.sync();
    expect(outcome.capabilityResults.policy?.status).toBe("partial");
    expect((await c.capabilities()).policy?.status).toBe("partial");
    const [state] = await c.records("policy_state");
    expect(state!.not_returned_since).toBeNull();
  });

  it("403 on one source affects that capability only and keeps its last data", async () => {
    const c = await connection();
    await c.sync();
    c.reader.armLists.set(
      `/subscriptions/${c.subscriptionExternal}/providers/microsoft.authorization/locks`,
      new AzureApiError(403, "AuthorizationFailed"),
    );
    const outcome = await c.sync();
    expect(outcome.capabilityResults.locks?.status).toBe("failed");
    expect(outcome.capabilityResults.rbac?.status).toBe("succeeded");
    const caps = await c.capabilities();
    expect(caps.locks?.status).toBe("missing_permission");
    expect(caps.defender_plans?.status).toBe("available");
    const [lock] = await c.records("lock");
    expect(lock!.not_returned_since).toBeNull();
  });

  it("an unknown enum is stored verbatim and a malformed row is skipped and reported", async () => {
    const c = await connection();
    c.reader.armLists.set(
      `/subscriptions/${c.subscriptionExternal}/providers/microsoft.authorization/locks`,
      [
        {
          id: `/subscriptions/${c.subscriptionExternal}/providers/Microsoft.Authorization/locks/x`,
          properties: { level: "FutureLevel" },
        },
        { properties: { level: "CanNotDelete" } },
      ],
    );
    const outcome = await c.sync();
    expect(["partial", "succeeded"]).toContain(outcome.capabilityResults.locks?.status);
    const locks = await c.records("lock");
    expect(locks.map((l) => l.state)).toEqual(["FutureLevel"]);
  });

  it("Microsoft alert fields change; the customer's workflow does not", async () => {
    const c = await connection();
    await c.sync();
    const [alert] = (await db.from("monitor_alerts").select("id").eq("client_id", c.clientId))
      .data!;
    const userUpdate = await owner.client
      .from("monitor_alerts")
      .update({ status: "acknowledged" })
      .eq("id", alert!.id)
      .select("status")
      .single();
    expect(userUpdate.error).toBeNull();
    // A user cannot change Microsoft's fields.
    const forged = await owner.client
      .from("monitor_alerts")
      .update({ monitor_condition: "Resolved" } as never)
      .eq("id", alert!.id);
    expect(forged.error).not.toBeNull();

    c.reader.sources.set("alerts", [
      {
        id: `/subscriptions/${c.subscriptionExternal}/providers/Microsoft.AlertsManagement/alerts/a1`,
        name: "High CPU",
        subscriptionId: c.subscriptionExternal,
        essentials: {
          severity: "Sev1",
          monitorCondition: "Resolved",
          alertState: "New",
          monitorConditionResolvedDateTime: "2026-12-19T10:00:00Z",
        },
      },
    ]);
    await c.sync();
    const row = (await db.from("monitor_alerts").select("*").eq("id", alert!.id).single()).data!;
    expect(row).toMatchObject({ monitor_condition: "Resolved", status: "acknowledged" });
    const history = (
      await db
        .from("monitor_alert_history")
        .select("event_type")
        .eq("alert_id", alert!.id)
        .order("created_at")
    ).data!;
    expect(history.map((h) => h.event_type)).toEqual([
      "detected",
      "status_changed",
      "provider_state",
    ]);

    // No longer returned: kept, never "resolved" by CloudLedger.
    c.reader.sources.set("alerts", []);
    await c.sync();
    const gone = (
      await db
        .from("monitor_alerts")
        .select("status, not_returned_since")
        .eq("id", alert!.id)
        .single()
    ).data!;
    expect(gone.status).toBe("acknowledged");
    expect(gone.not_returned_since).not.toBeNull();
  });

  it("the forecast is read once a day; a failure keeps actual costs and the last forecast; 204 is unsupported", async () => {
    const c = await connection();
    c.reader.costs = [
      {
        usageDate: TODAY,
        resourceId: vm("vm-a").id,
        serviceName: "Virtual Machines",
        chargeType: "Usage",
        cost: 7,
        currency: "EUR",
      },
    ];
    await c.sync();
    const costsBefore = (await db.from("cost_records").select("id").eq("client_id", c.clientId))
      .data!.length;
    // A later sync the same day does not read the forecast again (at most once a day, P-21).
    c.reader.forecastWindows.length = 0;
    const sameDay = await c.sync();
    expect(c.reader.forecastWindows).toHaveLength(0);
    expect(sameDay.capabilityResults.cost_forecast?.status).toBe("succeeded");
    expect(sameDay.capabilityResults.cost_forecast?.message ?? "").toMatch(/already read today/);
    // The next day (the stored forecast is from yesterday) it is read again.
    await sql`update public.cost_forecasts set retrieved_at = retrieved_at - interval '1 day'
               where client_id = ${c.clientId}`;
    await sql`update public.cloud_subscriptions set forecast_read_at = forecast_read_at - interval '1 day'
               where client_id = ${c.clientId} and forecast_read_at is not null`;
    c.reader.forecast = new AzureApiError(204, "NoContent");
    const outcome = await c.sync();
    expect(c.reader.forecastWindows).toHaveLength(1);
    expect(outcome.capabilityResults.cost_forecast?.status).toBe("failed");
    expect(outcome.capabilityResults.costs?.status).not.toBe("failed");
    expect((await c.capabilities()).cost_forecast?.status).toBe("unsupported");
    expect(
      (await db.from("cost_records").select("id").eq("client_id", c.clientId)).data!.length,
    ).toBe(costsBefore);
    expect(
      (await db.from("cost_forecasts").select("id").eq("client_id", c.clientId)).data,
    ).toHaveLength(2);

    // Recovery the same day: a failed read stored nothing today, so the next run reads again;
    // a transient failure (5xx) is retried the same way.
    c.reader.forecastWindows.length = 0;
    c.reader.forecast = new AzureApiError(503, "ServiceUnavailable");
    const failedAgain = await c.sync();
    expect(c.reader.forecastWindows).toHaveLength(1);
    expect(failedAgain.capabilityResults.cost_forecast?.status).toBe("failed");
    c.reader.forecast = [{ usageDate: TODAY, cost: 9.25, currency: "EUR", costStatus: "Forecast" }];
    const recovered = await c.sync();
    expect(c.reader.forecastWindows).toHaveLength(2);
    expect(recovered.capabilityResults.cost_forecast?.status).toBe("succeeded");
    expect((await c.capabilities()).cost_forecast?.status).toBe("available");
    const stored = (
      await db
        .from("cost_forecasts")
        .select("cost, currency, retrieved_at")
        .eq("client_id", c.clientId)
    ).data!;
    expect(stored.map((x) => [Number(x.cost), x.currency])).toEqual([[9.25, "EUR"]]);
    expect(stored[0]!.retrieved_at.slice(0, 10)).toBe(new Date().toISOString().slice(0, 10));
    // The successful read of today is reused: no further call the same day.
    const reused = await c.sync();
    expect(c.reader.forecastWindows).toHaveLength(2);
    expect(reused.capabilityResults.cost_forecast?.message ?? "").toMatch(/already read today/);
    expect(
      (await db.from("cost_records").select("id").eq("client_id", c.clientId)).data!.length,
    ).toBe(costsBefore);
  });

  // IV-04: an empty successful answer is a read too; it is not repeated the same day.
  it("an empty successful forecast read counts as today's read", async () => {
    const c = await connection();
    c.reader.forecast = [];
    c.reader.forecastWindows.length = 0;
    const first = await c.sync();
    expect(c.reader.forecastWindows).toHaveLength(1);
    expect(first.capabilityResults.cost_forecast?.status).toBe("succeeded");
    expect(first.capabilityResults.cost_forecast?.message ?? "").toMatch(/no forecast rows/);
    expect(
      (await db.from("cost_forecasts").select("id").eq("client_id", c.clientId)).data,
    ).toHaveLength(0);
    const again = await c.sync();
    expect(c.reader.forecastWindows).toHaveLength(1);
    expect(again.capabilityResults.cost_forecast?.message ?? "").toMatch(/already read today/);
    // The next UTC day it is read again.
    await sql`update public.cloud_subscriptions set forecast_read_at = forecast_read_at - interval '1 day'
               where client_id = ${c.clientId} and forecast_read_at is not null`;
    await c.sync();
    expect(c.reader.forecastWindows).toHaveLength(2);
  });

  it("Cost Management waits are shared per tenant; Resource Graph waits per principal", async () => {
    const app = randomUUID();
    const a = await connection({ applicationId: app });
    a.reader.costs = new AzureThrottledError(429, 600_000);
    const first = await a.sync("costs");
    expect(first.capabilityResults.costs?.status).toBe("failed");
    // The forecast is not requested during the wait Azure asked for in this run.
    expect(first.capabilityResults.cost_forecast?.status).toBe("skipped");
    expect(a.reader.forecastWindows).toHaveLength(0);

    // Same tenant and application.
    const b = await connection({ applicationId: app });
    const second = await b.sync("costs");
    expect(second.capabilityResults.costs?.status).toBe("skipped");
    expect(second.capabilityResults.costs?.message).toMatch(/same Microsoft Entra tenant/);
    expect(b.reader.forecastWindows).toHaveLength(0);

    // Same tenant, another application: Microsoft's QPU quota is per tenant, so it waits too.
    const sameTenant = await connection();
    const third = await sameTenant.sync("costs");
    expect(third.capabilityResults.costs?.status).toBe("skipped");
    expect(third.capabilityResults.cost_forecast?.status).toBe("skipped");

    // Another tenant is not affected.
    const otherTenant = await connection({ tenantId: randomUUID() });
    const fourth = await otherTenant.sync("costs");
    expect(fourth.capabilityResults.costs?.status).toBe("succeeded");
    expect(fourth.capabilityResults.cost_forecast?.status).toBe("succeeded");

    // A Resource Graph wait stays with its principal (tenant and application).
    await sql`delete from private.provider_quota_waits`;
    const rgApp = randomUUID();
    const g = await connection({ applicationId: rgApp });
    g.reader.graphError = new AzureThrottledError(429, 600_000);
    await g.sync("inventory");
    const sameApp = await connection({ applicationId: rgApp });
    const sameAppRun = await sameApp.sync("inventory");
    expect(sameAppRun.capabilityResults.inventory?.status).toBe("skipped");
    const otherApp = await connection();
    const otherAppRun = await otherApp.sync("inventory");
    expect(otherAppRun.capabilityResults.inventory?.status).toBe("succeeded");
  });

  // IV-01: Resource Graph throttles per principal. After a 429, the connection's other
  // Resource Graph sources wait too, in this run and the next, each keeping its own status and
  // data; ARM and Cost Management reads continue. A 5xx of one source does not stop the others.
  it("a Resource Graph 429 makes the connection's other Resource Graph sources wait; a 5xx does not", async () => {
    const c = await connection();
    const ok = await c.sync("full");
    expect(ok.capabilityResults.policy?.status).toBe("succeeded");
    const before = (await c.records()).length;
    const capsBefore = await c.capabilities();

    c.reader.graphError = new AzureThrottledError(429, 600_000);
    c.reader.graphCalls = [];
    const throttled = await c.sync("full");
    expect(throttled.capabilityResults.inventory?.status).toBe("failed");
    for (const cap of [
      "resource_health",
      "service_health",
      "change_history",
      "policy",
      "monitor_alerts",
      "backup_items",
      "backup_jobs",
      "patch_assessment",
      "impacted_resources",
      "maintenance",
    ]) {
      expect(throttled.capabilityResults[cap]?.status, cap).toBe("skipped");
      expect(throttled.capabilityResults[cap]?.message, cap).toMatch(
        /Resource Graph throttled this connection's identity/,
      );
    }
    // ARM lists and Cost Management are other quotas: still read.
    expect(throttled.capabilityResults.locks?.status).toBe("succeeded");
    expect(throttled.capabilityResults.costs?.status).toBe("succeeded");
    // Only the throttled inventory query reached Resource Graph.
    expect(c.reader.graphCalls).toHaveLength(1);
    // Each capability keeps its own last status and the stored records are unchanged.
    const capsAfter = await c.capabilities();
    expect(capsAfter.policy?.status).toBe(capsBefore.policy?.status);
    expect(capsAfter.change_history?.status).toBe(capsBefore.change_history?.status);
    expect((capsAfter.inventory as { throttled?: boolean }).throttled).toBe(true);
    expect((await c.records()).length).toBe(before);

    // The next run while the wait lasts reads no Resource Graph source either.
    c.reader.graphError = null;
    c.reader.graphCalls = [];
    const next = await c.sync("full");
    expect(next.capabilityResults.inventory?.status).toBe("skipped");
    expect(next.capabilityResults.policy?.status).toBe("skipped");
    expect(c.reader.graphCalls).toHaveLength(0);

    // A provider-side 5xx of the inventory query is not the principal's quota.
    const d = await connection();
    d.reader.graphError = new AzureApiError(503, "ServiceUnavailable", 1_000);
    const failed = await d.sync("full");
    expect(failed.capabilityResults.inventory?.status).toBe("failed");
    expect(failed.capabilityResults.policy?.status).toBe("succeeded");
    expect(failed.capabilityResults.change_history?.status).toBe("succeeded");
  });

  // CX-C2C6-01: only a Resource Graph 429 is shared with the identity's other connections. A
  // 5xx with a retry delay keeps its normal retry handling on its own capability and does not
  // hold back another connection of the same tenant and application.
  it("a Resource Graph 5xx with a retry delay is not shared with the identity's other connections", async () => {
    await sql`delete from private.provider_quota_waits`;
    const app = randomUUID();
    const first = await connection({ applicationId: app });
    first.reader.graphError = new AzureApiError(503, "ServiceUnavailable", 600_000);
    const failed = await first.sync("inventory");
    expect(failed.capabilityResults.inventory?.status).toBe("failed");
    // Its own retry handling is unchanged: the capability records the wait Azure asked for.
    const own = (await first.capabilities()).inventory as {
      waitUntil?: string;
      throttled?: boolean;
    };
    expect(own.waitUntil).toBeDefined();
    expect(own.throttled).toBeUndefined();
    const shared = await sql`select count(*)::int as n from private.provider_quota_waits`;
    expect(shared[0]!.n).toBe(0);
    // Another connection of the same principal still reads Resource Graph.
    const sameApp = await connection({ applicationId: app });
    const run = await sameApp.sync("inventory");
    expect(run.capabilityResults.inventory?.status).toBe("succeeded");
    expect(sameApp.reader.graphCalls.length).toBeGreaterThan(0);

    // A 429 of the same principal is still shared.
    first.reader.graphError = new AzureThrottledError(429, 600_000);
    await sql`update public.cloud_connections set capabilities = '{}'::jsonb
               where id = ${first.connectionId}`;
    await first.sync("inventory");
    const after = await sameApp.sync("inventory");
    expect(after.capabilityResults.inventory?.status).toBe("skipped");
  });

  it("restricted members see only their clients' records", async () => {
    const c = await connection();
    await c.sync();
    const d = await connection();
    await d.sync();
    const viewer = await createTestUser("c2c6-restricted");
    await addMember(orgId, viewer, "viewer", "restricted", [d.clientId]);
    const repo = new LiveRepository(viewer.client, orgId, viewer.id);
    const rows = await repo.listProviderRecords({
      sources: ["lock", "policy_state", "backup_item"],
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.clientId === d.clientId)).toBe(true);
    const alerts = await repo.listMonitorAlerts({});
    expect(alerts.every((r) => r.clientId === d.clientId)).toBe(true);
    const forecast = await repo.listCostForecast(null);
    expect(forecast.every((r) => r.clientId === d.clientId)).toBe(true);
    // A viewer cannot change the alert workflow (monitoring.manage).
    const update = await viewer.client
      .from("monitor_alerts")
      .update({ status: "dismissed" })
      .eq("client_id", d.clientId)
      .select("id");
    expect(update.data ?? []).toHaveLength(0);
  });
});
