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
  "security",
  "defender",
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
