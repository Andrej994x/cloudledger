import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { AzureApiError } from "@/lib/cloud/providers/azure/transport";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser } from "./helpers";
import {
  currentSubscription,
  ScriptedReader,
  setSubscription,
  TENANT,
  vm,
} from "./scripted-reader";

/**
 * F-14: Azure Service Health events are read through Resource Graph by the worker, recorded
 * per subscription and resolved from Azure's state or, on a complete result, by absence.
 */

const event = (id: string, p: Record<string, unknown> = {}) => ({
  id: `/subscriptions/${currentSubscription()}/providers/Microsoft.ResourceHealth/events/${id}`,
  name: id,
  subscriptionId: currentSubscription(),
  eventType: "ServiceIssue",
  status: "Active",
  title: `Issue ${id}`,
  summary: "<p>Customers may see errors.</p>",
  impact: [
    { ImpactedService: "SQL Database", ImpactedRegions: [{ ImpactedRegion: "West Europe" }] },
  ],
  impactStart: "2026-12-07T09:00:00Z",
  impactMitigation: null,
  lastUpdate: "2026-12-07T09:30:00Z",
  ...p,
});

describe("F-14: Service Health through the worker", () => {
  const db = admin();
  let orgId: string;

  beforeAll(async () => {
    orgId = await createOrg(await createTestUser("service-health"), "Service Health Org");
  });

  async function connection() {
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: `Client ${randomUUID().slice(0, 6)}` })
      .select("id")
      .single();
    const clientId = client.data!.id;
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        provider: "azure",
        display_name: "Service Health",
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "pending",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    setSubscription(randomUUID());
    const reader = new ScriptedReader();
    reader.graph = [vm("vm1")];
    const sync = async () => {
      const job = await db
        .from("sync_jobs")
        .insert({
          organization_id: orgId,
          client_id: clientId,
          connection_id: conn.data.id,
          kind: "full",
          trigger: "manual",
          status: "running",
          attempts: 1,
        })
        .select("*")
        .single();
      if (job.error) throw job.error;
      const outcome = await runSyncJob(job.data, { db, provider: new AzureProvider(reader) });
      await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", job.data.id);
      return outcome;
    };
    const events = async () =>
      (
        await db
          .from("health_events")
          .select(
            "title, health_state, resolved_at, impacted_service, impacted_region, summary, subscription_id, resource_id, started_at",
          )
          .eq("client_id", clientId)
          .eq("source", "service_health")
          .order("title")
      ).data!;
    const capability = async () =>
      (
        (await db.from("cloud_connections").select("capabilities").eq("id", conn.data.id).single())
          .data!.capabilities as Record<string, { status: string; message?: string }>
      ).service_health;
    return { clientId, reader, sync, events, capability };
  }

  it("records issues, maintenance and advisories per subscription with their state", async () => {
    const c = await connection();
    c.reader.serviceHealth = [
      event("SI-1"),
      event("PM-1", {
        eventType: "PlannedMaintenance",
        title: "Maintenance",
        impactMitigation: "2999-01-01T00:00:00Z",
      }),
      event("HA-1", {
        eventType: "HealthAdvisory",
        title: "Advisory over",
        impactStart: "2025-12-31T00:00:00Z",
        impactMitigation: "2026-01-01T00:00:00Z",
      }),
      event("SI-2", {
        status: "Resolved",
        title: "Fixed",
        impactMitigation: "2026-12-07T11:00:00Z",
      }),
    ];
    const outcome = await c.sync();
    expect(outcome.capabilityResults.service_health?.status).toBe("succeeded");
    const rows = await c.events();
    expect(rows.map((e) => [e.title, e.health_state, e.resolved_at !== null])).toEqual([
      ["Health advisory: Advisory over", "available", true],
      ["Planned maintenance: Maintenance", "unknown", false],
      ["Service issue: Fixed", "available", true],
      ["Service issue: Issue SI-1", "degraded", false],
    ]);
    const issue = rows.find((e) => e.title === "Service issue: Issue SI-1")!;
    expect(issue).toMatchObject({
      impacted_service: "SQL Database",
      impacted_region: "West Europe",
      summary: "Customers may see errors.",
      resource_id: null,
    });
    expect(issue.subscription_id).not.toBeNull();
    expect(rows.find((e) => e.title === "Service issue: Fixed")!.resolved_at).toBe(
      "2026-12-07T11:00:00+00:00",
    );
    expect((await c.capability()).status).toBe("available");
  });

  it("stores the complete region and service lists and repairs a list cut earlier (D-3)", async () => {
    const c = await connection();
    const names = Array.from(
      { length: 60 },
      (_, i) => `Azure Region ${String(i).padStart(2, "0")}`,
    );
    const services = Array.from({ length: 30 }, (_, i) => `Service ${String(i).padStart(2, "0")}`);
    c.reader.serviceHealth = [
      event("HA-9", {
        eventType: "HealthAdvisory",
        impact: services.map((ImpactedService) => ({
          ImpactedService,
          ImpactedRegions: names.map((ImpactedRegion) => ({ ImpactedRegion })),
        })),
      }),
    ];
    await c.sync();
    const full = names.join(", ");
    expect(full.length).toBeGreaterThan(300);
    expect((await c.events())[0]).toMatchObject({
      impacted_region: full,
      impacted_service: services.join(", "),
    });
    // A row stored by the earlier version, cut at 300 characters.
    const cut = await db
      .from("health_events")
      .update({ impacted_region: full.slice(0, 300) })
      .eq("client_id", c.clientId)
      .eq("source", "service_health")
      .select("id");
    expect(cut.data).toHaveLength(1);
    await c.sync();
    const rows = await c.events();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.impacted_region).toBe(full);
  });

  it("keeps Microsoft's Active status after the impact window's end date (D-2)", async () => {
    const c = await connection();
    c.reader.serviceHealth = [
      event("HA-8", {
        eventType: "HealthAdvisory",
        impactStart: "2025-12-31T00:00:00Z",
        impactMitigation: "2026-01-01T00:00:00Z",
      }),
    ];
    await c.sync();
    const { data } = await db
      .from("health_events")
      .select("provider_status, impact_end_at")
      .eq("client_id", c.clientId)
      .eq("source", "service_health")
      .single();
    expect(data).toEqual({
      provider_status: "Active",
      impact_end_at: "2026-01-01T00:00:00+00:00",
    });
  });

  it("resolves by absence only from a complete result and never invents a start time", async () => {
    const c = await connection();
    c.reader.serviceHealth = [event("SI-3"), event("SI-4")];
    await c.sync();
    expect((await c.events()).filter((e) => !e.resolved_at)).toHaveLength(2);

    // Incomplete result without SI-4: nothing is resolved, the stage is partial.
    c.reader.serviceHealth = [event("SI-3")];
    c.reader.serviceHealthReason = "result_truncated";
    const partial = await c.sync();
    expect(partial.capabilityResults.service_health?.status).toBe("partial");
    expect((await c.events()).filter((e) => !e.resolved_at)).toHaveLength(2);

    // Complete result without SI-4: SI-4 is resolved; an event without a start is reported.
    c.reader.serviceHealthReason = null;
    c.reader.serviceHealth = [event("SI-3"), event("SI-5", { impactStart: null })];
    const outcome = await c.sync();
    expect(outcome.capabilityResults.service_health?.status).toBe("partial");
    expect(outcome.capabilityResults.service_health?.message).toMatch(
      /1 Service Health event\(s\) had no readable start time/,
    );
    const rows = await c.events();
    expect(rows.map((e) => [e.title, e.health_state, e.resolved_at])).toEqual([
      ["Service issue: Issue SI-3", "degraded", null],
      ["Service issue: Issue SI-4", "available", null],
    ]);
  });

  it("reports a refused read as missing permission without affecting Resource Health", async () => {
    const c = await connection();
    c.reader.serviceHealth = new AzureApiError(403, "AuthorizationFailed");
    const outcome = await c.sync();
    expect(outcome.capabilityResults.service_health?.status).toBe("failed");
    expect(outcome.capabilityResults.resource_health?.status).toBe("succeeded");
    expect((await c.capability()).status).toBe("missing_permission");
    expect(await c.events()).toEqual([]);
  });
});
