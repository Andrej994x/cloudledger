import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { ArmResource } from "@/lib/cloud/normalization/azure";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser } from "./helpers";
import {
  advice,
  assessment,
  availability,
  rg,
  ScriptedReader,
  setSubscription,
  TENANT,
  vm,
} from "./scripted-reader";

/**
 * N-01: the same Azure resource connected to two clients of one organization. Findings,
 * recommendations and health events were unique per organization on keys derived from the
 * Azure id, so the second client's stages failed (23505) and its health-event upsert moved
 * the first client's event to the second client.
 */

describe("N-01: one Azure estate under two clients of one organization", () => {
  const db = admin();
  let orgId: string;

  beforeAll(async () => {
    orgId = await createOrg(await createTestUser("dedupe-scope"), "Dedupe Scope Org");
    setSubscription(randomUUID());
  });

  const storage = (): ArmResource => ({
    id: `${rg("rg-data")}/providers/Microsoft.Storage/storageAccounts/stshared`,
    name: "stshared",
    type: "Microsoft.Storage/storageAccounts",
    location: "westeurope",
    resourceGroup: "rg-data",
    subscriptionId: vm("x").subscriptionId,
    tags: {},
    properties: {
      allowBlobPublicAccess: true,
      primaryEndpoints: { blob: "https://stshared.blob.core.windows.net/" },
    },
  });

  async function client(name: string) {
    const c = await db
      .from("clients")
      .insert({ organization_id: orgId, name })
      .select("id")
      .single();
    if (c.error) throw c.error;
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: c.data.id,
        provider: "azure",
        display_name: name,
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "pending",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    return { clientId: c.data.id, connectionId: conn.data.id };
  }

  async function sync(c: { clientId: string; connectionId: string }) {
    const shared = vm("vm-shared");
    const st = storage();
    const reader = new ScriptedReader();
    reader.graph = [shared, st];
    reader.health = [availability(shared, "Unavailable")];
    reader.defender = [assessment(shared, "a1")];
    reader.advisor = [advice(shared, "r1")];
    const job = await db
      .from("sync_jobs")
      .insert({
        organization_id: orgId,
        client_id: c.clientId,
        connection_id: c.connectionId,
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
  }

  const rows = async (
    table: "security_findings" | "recommendations" | "health_events",
    clientId: string,
  ) =>
    // Ordered: without ORDER BY Postgres may return the same rows in another order once the
    // plan changes as the tables grow, which made this comparison flaky in CI (N-04).
    (await db.from(table).select("id, client_id").eq("client_id", clientId).order("id")).data!;

  it("keeps each client's findings, recommendations and health events", async () => {
    const a = await client(`Client A ${randomUUID().slice(0, 6)}`);
    const b = await client(`Client B ${randomUUID().slice(0, 6)}`);

    const first = await sync(a);
    for (const stage of ["secure_score", "defender", "advisor", "resource_health"] as const)
      expect(first.capabilityResults[stage]?.status, `A ${stage}`).toBe("succeeded");
    const aFindings = await rows("security_findings", a.clientId);
    const aRecs = await rows("recommendations", a.clientId);
    const aEvents = await rows("health_events", a.clientId);
    expect(aFindings.length).toBeGreaterThanOrEqual(1); // Defender
    expect(aRecs.length).toBeGreaterThanOrEqual(1);
    expect(aEvents).toHaveLength(1);

    // Previously: 23505 in security/defender/advisor, and A's health event moved to B.
    const second = await sync(b);
    for (const stage of ["secure_score", "defender", "advisor", "resource_health"] as const)
      expect(second.capabilityResults[stage]?.status, `B ${stage}`).toBe("succeeded");
    expect((await rows("security_findings", b.clientId)).length).toBe(aFindings.length);
    expect((await rows("recommendations", b.clientId)).length).toBe(aRecs.length);
    expect(await rows("health_events", b.clientId)).toHaveLength(1);

    // Client A's rows are untouched.
    expect(await rows("security_findings", a.clientId)).toEqual(aFindings);
    expect(await rows("recommendations", a.clientId)).toEqual(aRecs);
    expect(await rows("health_events", a.clientId)).toEqual(aEvents);

    // A re-sync of A observes its own rows instead of creating or failing.
    const again = await sync(a);
    expect(again.capabilityResults.defender?.status).toBe("succeeded");
    expect((await rows("security_findings", a.clientId)).map((f) => f.id).sort()).toEqual(
      aFindings.map((f) => f.id).sort(),
    );
  });
});
