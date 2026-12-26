import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { ArmResource } from "@/lib/cloud/normalization/azure";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser, type Db } from "./helpers";
import {
  advice,
  assessment,
  currentSubscription,
  ScriptedReader,
  setSubscription,
  sqlDb,
  sqlServer,
  TENANT,
  vm,
} from "./scripted-reader";

/**
 * C1-14: a selected subscription that is not read in a run (Disabled in Azure, or no longer
 * returned by subscription discovery) is never treated as an empty, complete result. Every
 * capability of the run is partial and names it, its last complete time does not advance, no
 * request is sent for it, and nothing stored for it is deleted, resolved, retired or marked.
 * The real engine runs against the disposable database; Azure is a scripted reader that, like
 * Resource Graph, answers only for the subscriptions in each request.
 */

const CAPS = [
  "inventory",
  "resource_health",
  "service_health",
  "defender",
  "secure_score",
  "costs",
  "metrics",
  "activity",
  "advisor",
] as const;

/** The same document in another subscription. */
const inSub = (d: ArmResource, sub: string): ArmResource => ({
  ...d,
  id: d.id.replace(/^\/subscriptions\/[^/]+/, `/subscriptions/${sub}`),
  subscriptionId: sub,
});

describe("C1-14: subscriptions that are not read", () => {
  const db = admin();
  let orgId: string;

  beforeAll(async () => {
    orgId = await createOrg(await createTestUser("scope-owner"), "Subscription Scope Org");
  });

  async function connection() {
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: `Client ${randomUUID().slice(0, 6)}` })
      .select("id")
      .single();
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: client.data!.id,
        provider: "azure",
        display_name: "Scope",
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "pending",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    const clientId = client.data!.id;
    const connectionId = conn.data.id;
    setSubscription(randomUUID());
    const sub = currentSubscription();
    const reader = new ScriptedReader();
    reader.scopeFilter = true;
    const sync = async () => {
      const job = await db
        .from("sync_jobs")
        .insert({
          organization_id: orgId,
          client_id: clientId,
          connection_id: connectionId,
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
    const capabilities = async () =>
      (await db.from("cloud_connections").select("capabilities").eq("id", connectionId).single())
        .data!.capabilities as Record<
        string,
        { status: string; message?: string; lastCompleteAt?: string }
      >;
    /** Everything a run may change for stored provider data, for before/after comparison. */
    const snapshot = async () => {
      const [res, findings, recs] = await Promise.all([
        db
          .from("resources")
          .select("external_id, deleted_at, missing_since, health_state, last_seen_at")
          .eq("connection_id", connectionId)
          .order("external_id"),
        db
          .from("security_findings")
          .select("external_id, dedupe_key, status, evidence, resolved_at")
          .eq("client_id", clientId)
          .order("dedupe_key"),
        db
          .from("recommendations")
          .select("dedupe_key, status, evidence")
          .eq("client_id", clientId)
          .order("dedupe_key"),
      ]);
      return { resources: res.data!, findings: findings.data!, recommendations: recs.data! };
    };
    return { db: db as Db, clientId, connectionId, reader, sub, sync, capabilities, snapshot };
  }

  async function seeded() {
    const c = await connection();
    c.reader.graph = [vm("a"), sqlServer(), sqlDb()];
    c.reader.defender = [assessment(vm("a"), "d1")];
    c.reader.advisor = [advice(vm("a"), "k1")];
    const first = await c.sync();
    expect(first.capabilityResults.inventory?.status).toBe("succeeded");
    return c;
  }

  it("a Disabled subscription: every capability partial, nothing sent, nothing changed", async () => {
    const c = await seeded();
    const before = await c.snapshot();
    const capsBefore = await c.capabilities();
    expect(before.findings.length).toBeGreaterThan(0);
    expect(before.recommendations.length).toBeGreaterThan(0);

    c.reader.subscriptionStates.set(c.sub, "Disabled");
    c.reader.graphCalls = [];
    c.reader.costWindows = [];
    c.reader.activityWindows = [];
    c.reader.metricCalls.clear();
    c.reader.configCalls = [];
    const outcome = await c.sync();

    // No provider request beyond subscription discovery: nothing is read for it.
    expect(c.reader.graphCalls.filter(([, subs]) => subs.length === 0)).toEqual([]);
    expect(c.reader.graphCalls).toEqual([]);
    expect(c.reader.costWindows).toEqual([]);
    expect(c.reader.activityWindows).toEqual([]);
    expect([...c.reader.metricCalls]).toEqual([]);
    expect(c.reader.configCalls).toEqual([]);

    // Every capability is partial, names the subscription's state, and keeps its last
    // complete time; the job is partial, never succeeded with zero data.
    expect(outcome.status).toBe("partial");
    const caps = await c.capabilities();
    for (const cap of CAPS) {
      expect(outcome.capabilityResults[cap]?.status, cap).toBe("partial");
      expect(caps[cap]?.status, cap).toBe("partial");
      expect(caps[cap]?.message, cap).toMatch(/Disabled in Azure/);
      expect(caps[cap]?.lastCompleteAt, cap).toBe(capsBefore[cap]?.lastCompleteAt);
    }

    // Nothing stored was deleted, resolved, retired or marked "not returned".
    expect(await c.snapshot()).toEqual(before);

    // The subscription's state is the one Azure reported.
    const { data: subRow } = await c.db
      .from("cloud_subscriptions")
      .select("state")
      .eq("connection_id", c.connectionId)
      .single();
    expect(subRow!.state).toBe("Disabled");

    // A second run changes nothing further.
    await c.sync();
    expect(await c.snapshot()).toEqual(before);
  });

  it("a subscription discovery no longer returns is treated the same way", async () => {
    const c = await seeded();
    const before = await c.snapshot();
    const capsBefore = await c.capabilities();
    c.reader.hiddenSubscriptions.add(c.sub);
    c.reader.graphCalls = [];
    const outcome = await c.sync();
    expect(c.reader.graphCalls).toEqual([]);
    expect(outcome.status).toBe("partial");
    const caps = await c.capabilities();
    for (const cap of CAPS) {
      expect(caps[cap]?.status, cap).toBe("partial");
      expect(caps[cap]?.message, cap).toMatch(/not returned by Azure/);
      expect(caps[cap]?.lastCompleteAt, cap).toBe(capsBefore[cap]?.lastCompleteAt);
    }
    expect(await c.snapshot()).toEqual(before);
  });

  it("one of two subscriptions Disabled: the other refreshes, the Disabled one is kept", async () => {
    const c = await connection();
    const sub2 = randomUUID();
    c.reader.extraSubscriptions = [sub2];
    const b2 = inSub(vm("b2"), sub2);
    c.reader.graph = [vm("a"), vm("gone"), b2];
    c.reader.defender = [assessment(vm("a"), "d1"), assessment(b2, "d2")];
    c.reader.advisor = [advice(vm("a"), "k1"), advice(b2, "k2")];
    await c.sync();
    const capsBefore = await c.capabilities();
    const before = await c.snapshot();

    c.reader.subscriptionStates.set(sub2, "Disabled");
    c.reader.graph = [vm("a"), vm("new")]; // "gone" is no longer in the readable subscription
    c.reader.graphCalls = [];
    const outcome = await c.sync();

    // Requests name only the readable subscription.
    expect(c.reader.graphCalls.length).toBeGreaterThan(0);
    for (const [, subs] of c.reader.graphCalls) expect(subs).toEqual([c.sub]);

    const caps = await c.capabilities();
    for (const cap of CAPS) {
      expect(caps[cap]?.status, cap).toBe("partial");
      expect(caps[cap]?.message, cap).toMatch(/1 of 2 selected subscriptions/);
      expect(caps[cap]?.lastCompleteAt, cap).toBe(capsBefore[cap]?.lastCompleteAt);
    }
    expect(outcome.status).toBe("partial");

    const after = await c.snapshot();
    // The readable subscription refreshed normally: a new resource, and ARM confirmed "gone".
    expect(after.resources.map((r) => r.external_id.toLowerCase())).toContain(
      vm("new").id.toLowerCase(),
    );
    const gone = after.resources.find((r) => r.external_id === vm("gone").id)!;
    expect(gone.deleted_at).not.toBeNull();
    // Everything of the Disabled subscription is unchanged.
    const ofSub2 = <T extends Record<string, unknown>>(rows: T[], key: keyof T) =>
      rows.filter((r) => String(r[key]).toLowerCase().includes(sub2.toLowerCase()));
    expect(ofSub2(after.resources, "external_id")).toEqual(ofSub2(before.resources, "external_id"));
    expect(ofSub2(after.findings, "dedupe_key")).toEqual(ofSub2(before.findings, "dedupe_key"));
    expect(ofSub2(after.recommendations, "dedupe_key")).toEqual(
      ofSub2(before.recommendations, "dedupe_key"),
    );
  });

  // CX-R1-03 (CBD-23): items of a subscription that was not read are never reconciled, even when
  // another subscription is read and stored data about their resource would allow it.
  it("mixed scope: nothing of the unread subscription resolves, closes or is marked", async () => {
    const c = await connection();
    const sub2 = randomUUID();
    c.reader.extraSubscriptions = [sub2];
    const b2 = inSub(vm("b2"), sub2);
    const event = (sub: string, id: string) => ({
      id: `/subscriptions/${sub}/providers/Microsoft.ResourceHealth/events/${id}`,
      name: id,
      subscriptionId: sub,
      eventType: "ServiceIssue",
      status: "Active",
      title: `Issue ${id}`,
      summary: "Customers may see errors.",
      impact: [
        { ImpactedService: "SQL Database", ImpactedRegions: [{ ImpactedRegion: "West Europe" }] },
      ],
      impactStart: "2026-12-07T09:00:00Z",
      impactMitigation: null,
      lastUpdate: "2026-12-07T09:30:00Z",
    });
    c.reader.graph = [vm("a"), b2];
    c.reader.defender = [assessment(vm("a"), "d1"), assessment(b2, "d2")];
    c.reader.advisor = [advice(vm("a"), "k1"), advice(b2, "k2")];
    c.reader.serviceHealth = [event(c.sub, "SH-A"), event(sub2, "SH-B")];
    await c.sync();
    // A deletion recorded earlier for the resource in the second subscription (for example by
    // an inventory commit of a run that then stopped before its Defender stage).
    await c.db
      .from("resources")
      .update({ deleted_at: new Date().toISOString() })
      .eq("connection_id", c.connectionId)
      .ilike("external_id", b2.id);
    const events = async () =>
      (
        await c.db
          .from("health_events")
          .select("external_id, resolved_at")
          .eq("client_id", c.clientId)
          .eq("source", "service_health")
          .order("external_id")
      ).data!;
    const before = await c.snapshot();
    const eventsBefore = await events();

    c.reader.subscriptionStates.set(sub2, "Disabled");
    c.reader.defender = [];
    c.reader.advisor = [];
    c.reader.serviceHealth = [];
    await c.sync();

    const after = await c.snapshot();
    const ofSub2 = <T extends Record<string, unknown>>(rows: T[], key: keyof T) =>
      rows.filter((r) => String(r[key]).toLowerCase().includes(sub2.toLowerCase()));
    expect(ofSub2(after.findings, "dedupe_key")).toEqual(ofSub2(before.findings, "dedupe_key"));
    expect(ofSub2(after.findings, "dedupe_key")[0]?.status).toBe("open");
    expect(ofSub2(after.recommendations, "dedupe_key")).toEqual(
      ofSub2(before.recommendations, "dedupe_key"),
    );
    const sh = await events();
    expect(ofSub2(sh, "external_id")).toEqual(ofSub2(eventsBefore, "external_id"));
    expect(ofSub2(sh, "external_id")[0]?.resolved_at).toBeNull();
    // The read subscription is reconciled as usual: its Defender finding and Advisor item are
    // kept and marked, its Service Health event closes on absence as before.
    const a = after.findings.find((f) => f.dedupe_key.includes(c.sub.toLowerCase()))!;
    expect(a.status).toBe("open");
    expect(a.evidence).toHaveProperty("notReturnedSince");
    const k1 = after.recommendations.find(
      (r) =>
        !r.dedupe_key.toLowerCase().includes(sub2.toLowerCase()) &&
        r.dedupe_key.startsWith("advisor"),
    );
    expect(k1?.evidence).toHaveProperty("notReturnedSince");
  });

  // CX-R1-05: a provider wait on a capability does not hide the reduced scope of the run.
  it("a capability under a provider wait is recorded partial with both reasons", async () => {
    const c = await seeded();
    const caps0 = await c.capabilities();
    const waitUntil = new Date(Date.now() + 3 * 3_600_000).toISOString();
    await c.db
      .from("cloud_connections")
      .update({
        capabilities: {
          ...caps0,
          costs: { ...caps0.costs, status: "error", message: "Throttled", waitUntil },
        } as never,
      })
      .eq("id", c.connectionId);
    c.reader.subscriptionStates.set(c.sub, "Disabled");
    const outcome = await c.sync();
    expect(outcome.status).toBe("partial");
    const costs = (await c.capabilities()).costs as Record<string, unknown>;
    expect(costs.status).toBe("partial");
    expect(costs.message).toMatch(/Azure asked CloudLedger to wait until/);
    expect(costs.message).toMatch(/1 of 1 selected subscriptions not read/);
    expect(costs.waitUntil).toBe(waitUntil);
    expect(costs.lastCompleteAt).toBe(caps0.costs?.lastCompleteAt);
    expect(outcome.capabilityResults.costs?.status).toBe("skipped");
  });

  it("a provider wait without a scope change keeps the capability's last status", async () => {
    const c = await seeded();
    const caps0 = await c.capabilities();
    const waitUntil = new Date(Date.now() + 3 * 3_600_000).toISOString();
    const throttled = { ...caps0.costs, status: "error", message: "Throttled", waitUntil };
    await c.db
      .from("cloud_connections")
      .update({ capabilities: { ...caps0, costs: throttled } as never })
      .eq("id", c.connectionId);
    await c.sync();
    expect((await c.capabilities()).costs).toEqual(throttled);
  });

  it("re-enabled: the next run reads it again and the capabilities are complete", async () => {
    const c = await seeded();
    c.reader.subscriptionStates.set(c.sub, "Disabled");
    await c.sync();
    const disabled = await c.capabilities();
    c.reader.subscriptionStates.set(c.sub, "Enabled");
    const outcome = await c.sync();
    expect(outcome.status).toBe("succeeded");
    const caps = await c.capabilities();
    for (const cap of CAPS) {
      expect(caps[cap]?.status, cap).toBe("available");
      const now = caps[cap]?.lastCompleteAt ?? "";
      expect(now > (disabled[cap]?.lastCompleteAt ?? ""), cap).toBe(true);
    }
  });
});
