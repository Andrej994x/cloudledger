import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { ArmResource } from "@/lib/cloud/normalization/azure";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser, rawDb, type TestUser } from "./helpers";
import {
  advice,
  assessment,
  closedAssessment,
  ScriptedReader,
  setSubscription,
  TENANT,
  vm,
} from "./scripted-reader";

/**
 * B2-W4/B2-W5 regression tests through the real engine and database: Activity Log action
 * operations are kept (F-152), Azure Advisor lifecycle states are respected (F-185), and the
 * F-07 data migration removes injected defaults without emitting change events.
 */

const advisorRow = (d: ArmResource, n: string, status?: string, category = "HighAvailability") => {
  const row = advice(d, n) as { id: string; properties: Record<string, unknown> };
  return {
    ...row,
    properties: {
      ...row.properties,
      category,
      ...(status === undefined ? {} : { recommendationStatus: status }),
    },
  };
};

describe("B2-W4/W5: provider signal semantics", () => {
  const db = admin();
  let orgId: string;
  let owner: TestUser;

  beforeAll(async () => {
    owner = await createTestUser("signals-owner");
    orgId = await createOrg(owner, "Signals Org");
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
        display_name: "Signals",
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
    const reader = new ScriptedReader();
    reader.graph = [vm("a")];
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
    const recommendation = async (externalId: string) =>
      (
        await db
          .from("recommendations")
          .select("id, status, provider_status, evidence")
          .eq("client_id", clientId)
          .eq("external_id", externalId)
          .maybeSingle()
      ).data;
    const history = async (id: string) =>
      (
        await db
          .from("recommendation_history")
          .select("event_type, from_status, to_status, note")
          .eq("recommendation_id", id)
          .order("created_at")
      ).data!;
    return { clientId, connectionId, reader, sync, recommendation, history };
  }

  it("keeps state-changing Activity Log action operations (F-152)", async () => {
    const c = await connection();
    const ops = [
      "Microsoft.Compute/virtualMachines/start/action",
      "Microsoft.Compute/virtualMachines/deallocate/action",
      "Microsoft.Compute/virtualMachines/restart/action",
      "Microsoft.Storage/storageAccounts/listKeys/action",
      "Microsoft.Compute/virtualMachines/write",
      "Microsoft.Compute/virtualMachines/delete",
      "Microsoft.Contoso/futureThing/rotate/action",
      "Microsoft.Compute/virtualMachines/read",
    ];
    c.reader.activity = {
      complete: true,
      rows: ops.map((operationName, i) => ({
        eventDataId: randomUUID(),
        operationName,
        status: "Succeeded",
        caller: "ops@contoso.test",
        level: "Informational",
        category: "Administrative",
        correlationId: null,
        resourceId: vm("a").id,
        eventTimestamp: new Date(Date.now() - (i + 1) * 60_000).toISOString(),
      })),
    };
    await c.sync();
    const { data } = await db
      .from("provider_activity_events")
      .select("operation_name")
      .eq("connection_id", c.connectionId);
    expect(new Set(data!.map((e) => e.operation_name))).toEqual(new Set(ops.slice(0, 7)));
  });

  describe("Azure Advisor lifecycle (F-185)", () => {
    it("closes on Dismissed/Postponed/Completed in Advisor and reopens when Advisor reactivates", async () => {
      const c = await connection();
      const row = (status?: string) => advisorRow(vm("a"), "r1", status);
      const id = row().id;
      c.reader.advisor = [row("New")];
      await c.sync();
      const opened = (await c.recommendation(id))!;
      expect(opened).toMatchObject({ status: "open", provider_status: null });
      expect(opened.evidence).toMatchObject({ advisorStatus: "New" });

      c.reader.advisor = [row("Dismissed")];
      await c.sync();
      expect(await c.recommendation(id)).toMatchObject({
        status: "dismissed",
        provider_status: "Dismissed",
      });

      c.reader.advisor = [row("InProgress")];
      await c.sync();
      expect(await c.recommendation(id)).toMatchObject({ status: "open", provider_status: null });

      c.reader.advisor = [row("Postponed")];
      await c.sync();
      expect(await c.recommendation(id)).toMatchObject({
        status: "dismissed",
        provider_status: "Postponed",
      });

      c.reader.advisor = [row("New")];
      await c.sync();
      c.reader.advisor = [row("Completed")];
      await c.sync();
      expect(await c.recommendation(id)).toMatchObject({
        status: "completed",
        provider_status: "Completed",
      });
      expect((await c.history(opened.id)).map((h) => [h.event_type, h.to_status, h.note])).toEqual([
        ["detected", "open", null],
        ["status_changed", "dismissed", "Dismissed in Azure Advisor."],
        ["reopened", "open", "Active again in Azure Advisor."],
        ["status_changed", "dismissed", "Postponed in Azure Advisor."],
        ["reopened", "open", "Active again in Azure Advisor."],
        ["auto_resolved", "completed", "Completed in Azure Advisor."],
      ]);
    });

    it("never creates an item from an inactive Advisor state", async () => {
      const c = await connection();
      c.reader.advisor = ["Completed", "Postponed", "Dismissed"].map((s, i) =>
        advisorRow(vm("a"), `x${i}`, s, ["HighAvailability", "Cost", "Performance"][i]),
      );
      await c.sync();
      for (const r of c.reader.advisor as { id: string }[])
        expect(await c.recommendation(r.id)).toBeNull();
    });

    it("treats security recommendations as active whatever their state (Microsoft caveat)", async () => {
      const c = await connection();
      const row = advisorRow(vm("a"), "sec", "Completed", "Security");
      c.reader.advisor = [row];
      await c.sync();
      expect(await c.recommendation(row.id)).toMatchObject({ status: "open" });
    });

    it("treats a missing or undocumented state as active and says so", async () => {
      const c = await connection();
      const missing = advisorRow(vm("a"), "m1");
      const future = advisorRow(vm("a"), "m2", "Snoozed", "Cost");
      c.reader.advisor = [missing, future];
      await c.sync();
      for (const r of [missing, future]) {
        const rec = (await c.recommendation(r.id))!;
        expect(rec.status).toBe("open");
        expect(rec.evidence).toMatchObject({ advisorStatus: "not reported" });
      }
    });

    it("keeps a dismissal made in CloudLedger even while Advisor lists it as new", async () => {
      const c = await connection();
      const row = advisorRow(vm("a"), "local", "New");
      c.reader.advisor = [row];
      await c.sync();
      const rec = (await c.recommendation(row.id))!;
      await db.from("recommendations").update({ status: "dismissed" }).eq("id", rec.id);
      await c.sync();
      expect(await c.recommendation(row.id)).toMatchObject({
        status: "dismissed",
        provider_status: null,
      });
    });
  });

  it("records each finding transition exactly once, with its note, atomically (N-02)", async () => {
    const c = await connection();
    c.reader.defender = [assessment(vm("a"), "d1")];
    await c.sync();
    const { data: f } = await db
      .from("security_findings")
      .select("id, status")
      .eq("client_id", c.clientId)
      .neq("source", "cloudledger")
      .single();
    // F-12 (CBD-22): closed in Microsoft on Defender's own Healthy status, not on absence; the
    // workflow is never changed by synchronization (V1 product contract, OD-C03-18).
    c.reader.defender = [];
    c.reader.defenderClosed = [closedAssessment(vm("a"), "d1")];
    await c.sync();
    c.reader.defender = [assessment(vm("a"), "d1")];
    c.reader.defenderClosed = [];
    await c.sync();
    const { data: events } = await db
      .from("security_finding_history")
      .select("event_type, to_status, note")
      .eq("finding_id", f!.id)
      .order("created_at");
    expect(events!.map((e) => [e.event_type, e.to_status, e.note])).toEqual([
      ["detected", "open", null],
      ["provider_state", null, "Microsoft Defender for Cloud: Unhealthy → Healthy."],
      ["provider_state", null, "Microsoft Defender for Cloud: Healthy → Unhealthy."],
    ]);
    const { data: after } = await db
      .from("security_findings")
      .select("status, provider_status")
      .eq("id", f!.id)
      .single();
    expect(after).toEqual({ status: "open", provider_status: "Unhealthy" });
  });

  it("rolls a recommendation back with its failed history event, and records it once on retry (F-508)", async () => {
    const c = await connection();
    const row = advisorRow(vm("a"), "atomic", "New");
    c.reader.advisor = [row];
    const sql = rawDb();
    const fn = `test_fail_history_${randomUUID().replaceAll("-", "")}`;
    try {
      await sql.unsafe(`create function public.${fn}() returns trigger language plpgsql as $$
        begin
          if new.client_id = '${c.clientId}' then raise exception 'injected history failure'; end if;
          return new;
        end $$`);
      await sql.unsafe(`create trigger ${fn} before insert on public.recommendation_history
        for each row execute function public.${fn}()`);
      const failed = await c.sync();
      expect(failed.capabilityResults.advisor?.status).toBe("failed");
      // The state was not saved without its event.
      expect(await c.recommendation(row.id)).toBeNull();
    } finally {
      await sql.unsafe(`drop trigger if exists ${fn} on public.recommendation_history`);
      await sql.unsafe(`drop function if exists public.${fn}()`);
      await sql.end();
    }
    await c.sync();
    await c.sync();
    const rec = (await c.recommendation(row.id))!;
    expect((await c.history(rec.id)).map((h) => [h.event_type, h.to_status])).toEqual([
      ["detected", "open"],
    ]);
  });

  it("records a user's transition once, with the user as actor (F-509)", async () => {
    const c = await connection();
    const row = advisorRow(vm("a"), "user", "New");
    c.reader.advisor = [row];
    await c.sync();
    const rec = (await c.recommendation(row.id))!;
    const { error } = await owner.client
      .from("recommendations")
      .update({ status: "dismissed" })
      .eq("id", rec.id);
    expect(error).toBeNull();
    await c.sync(); // Advisor still lists it as New: the user's dismissal is kept, no event.
    const { data } = await db
      .from("recommendation_history")
      .select("event_type, from_status, to_status, actor_id, note")
      .eq("recommendation_id", rec.id)
      .order("created_at");
    expect(data).toEqual([
      { event_type: "detected", from_status: null, to_status: "open", actor_id: null, note: null },
      {
        event_type: "status_changed",
        from_status: "open",
        to_status: "dismissed",
        actor_id: owner.id,
        note: null,
      },
    ]);
  });

  it("F-07 migration: stripped defaults produce no change event on the next sync", async () => {
    const c = await connection();
    const pip: ArmResource = {
      id: vm("a").id.replace("virtualMachines/a", "publicIPAddresses/pip"),
      name: "pip",
      type: "Microsoft.Network/publicIPAddresses",
      location: "westeurope",
      resourceGroup: "rg-app",
      tags: {},
      properties: { provisioningState: "Succeeded", publicIPAllocationMethod: "Static" },
    };
    c.reader.graph = [vm("a"), pip];
    await c.sync();
    // Simulate a row written by the previous normalizer, then apply the migration's update.
    const sql = rawDb();
    try {
      await sql`update public.resources
                   set properties = properties || '{"ipConfiguration": null}'::jsonb
                 where connection_id = ${c.connectionId} and name = 'pip'`;
      await sql`update public.resources
                   set properties = properties - 'ipConfiguration', config_hash = null
                 where provider_type = 'microsoft.network/publicipaddresses'
                   and connection_id = ${c.connectionId}
                   and jsonb_typeof(properties -> 'ipConfiguration') = 'null'`;
    } finally {
      await sql.end();
    }
    await c.sync();
    const { data } = await db
      .from("resource_changes")
      .select("change_type")
      .eq("client_id", c.clientId);
    expect(data).toEqual([]);
    const { data: stored } = await db
      .from("resources")
      .select("config_hash, properties")
      .eq("connection_id", c.connectionId)
      .eq("name", "pip")
      .single();
    expect(stored!.config_hash).not.toBeNull();
    expect(stored!.properties).not.toHaveProperty("ipConfiguration");
  });
});
