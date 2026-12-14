import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { ArmResource } from "@/lib/cloud/normalization/azure";
import {
  AzureApiError,
  AzureThrottledError,
  IncompleteResultError,
} from "@/lib/cloud/providers/azure/transport";
import { addDays } from "@/lib/domain/dates";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser, type Db } from "./helpers";
import {
  advice,
  assessment,
  availability,
  closedAssessment,
  currentSubscription,
  rg,
  ScriptedReader,
  sqlDb,
  sqlServer,
  TENANT,
  TODAY,
  setSubscription,
  vm,
} from "./scripted-reader";

/**
 * B2-W1 regression tests (F-12 incl. health/Defender/Advisor addenda, F-02, F-150, F-186,
 * F-188, F-256, O-06): an incomplete or uncertain provider result never deletes resources,
 * resolves findings, retires recommendations, prunes costs or stamps fresh health, and every
 * incomplete capability is reported as such. The real engine runs against the local
 * database; Azure is a scripted reader.
 */

describe("B2-W1: provider read completeness", () => {
  const db = admin();
  let orgId: string;
  let ownerId: string;

  beforeAll(async () => {
    const owner = await createTestUser("completeness-owner");
    ownerId = owner.id;
    orgId = await createOrg(owner, "Completeness Org");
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
        display_name: "Completeness",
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
    // Distinct Azure ids per test: findings are unique per organization (see tracker N-01).
    setSubscription(randomUUID());
    const reader = new ScriptedReader();
    const sync = async (kind = "full") => {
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
        })
        .select("*")
        .single();
      if (job.error) throw job.error;
      const outcome = await runSyncJob(job.data, { db, provider: new AzureProvider(reader) });
      await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", job.data.id);
      return outcome;
    };
    const resource = async (d: ArmResource) =>
      (
        await db
          .from("resources")
          .select("*")
          .eq("connection_id", connectionId)
          .ilike("external_id", d.id)
          .single()
      ).data!;
    const capabilities = async () =>
      (await db.from("cloud_connections").select("capabilities").eq("id", connectionId).single())
        .data!.capabilities as Record<string, { status: string; lastCompleteAt?: string }>;
    return { db: db as Db, clientId, connectionId, reader, sync, resource, capabilities };
  }

  describe("inventory deletion (F-12)", () => {
    it("keeps a resource missing from a truncated snapshot", async () => {
      const c = await connection();
      c.reader.graph = [vm("a"), vm("b")];
      await c.sync();
      c.reader.graph = [vm("a")];
      c.reader.graphReason = "result_truncated";
      const outcome = await c.sync();
      expect(outcome.capabilityResults.inventory?.status).toBe("partial");
      expect(outcome.status).toBe("partial");
      expect((await c.resource(vm("b"))).deleted_at).toBeNull();
      expect((await c.capabilities()).inventory?.status).toBe("partial");
    });

    it("keeps a resource ARM still lists (partial RBAC visibility or index lag)", async () => {
      const c = await connection();
      c.reader.graph = [vm("a"), vm("b")];
      await c.sync();
      c.reader.graph = [vm("a")];
      c.reader.arm.set("rg-app", [vm("a"), vm("b")]);
      const outcome = await c.sync();
      expect(outcome.capabilityResults.inventory?.status).toBe("succeeded");
      const b = await c.resource(vm("b"));
      expect(b.deleted_at).toBeNull();
      expect(b.missing_since).not.toBeNull();
      // It reappears: the marker is cleared and no change event is written.
      c.reader.graph = [vm("a"), vm("b")];
      c.reader.arm.delete("rg-app");
      await c.sync();
      expect((await c.resource(vm("b"))).missing_since).toBeNull();
      const { data: changes } = await c.db
        .from("resource_changes")
        .select("change_type")
        .eq("resource_id", b.id);
      expect(changes).toEqual([]);
    });

    it("keeps resources when ARM cannot be asked (403), and reports it", async () => {
      const c = await connection();
      c.reader.graph = [vm("a"), vm("b")];
      await c.sync();
      c.reader.graph = [vm("a")];
      c.reader.arm.set("rg-app", new AzureApiError(403, "AuthorizationFailed"));
      const outcome = await c.sync();
      expect(outcome.capabilityResults.inventory).toMatchObject({ status: "partial" });
      expect(outcome.capabilityResults.inventory?.message).toMatch(/could not confirm/);
      expect((await c.resource(vm("b"))).deleted_at).toBeNull();
    });

    it("deletes once ARM confirms, with exactly one change event", async () => {
      const c = await connection();
      c.reader.graph = [vm("a"), vm("b"), vm("c", "rg-old")];
      await c.sync();
      c.reader.graph = [vm("a")];
      c.reader.arm.set("rg-old", null); // resource group not found
      const outcome = await c.sync();
      expect(outcome.status).toBe("succeeded");
      for (const d of [vm("b"), vm("c", "rg-old")]) {
        const r = await c.resource(d);
        expect(r.deleted_at).not.toBeNull();
        const { data } = await c.db
          .from("resource_changes")
          .select("change_type")
          .eq("resource_id", r.id);
        expect(data).toEqual([{ change_type: "deleted" }]);
      }
    });

    // CX-VREM2-01 (F-12, CBD-22): Resource Graph omits what the caller may not read and may lag
    // behind ARM; repeated absence is not evidence. Formerly deleted after two absences.
    it("never deletes a child resource ARM cannot confirm, however often it is absent", async () => {
      const c = await connection();
      c.reader.graph = [sqlServer(), sqlDb()];
      await c.sync();
      c.reader.graph = [sqlServer()];
      await c.sync();
      const first = await c.resource(sqlDb());
      expect(first.deleted_at).toBeNull();
      expect(first.missing_since).not.toBeNull();
      await c.sync();
      await c.sync();
      const later = await c.resource(sqlDb());
      expect(later.deleted_at).toBeNull();
      // The first absence is kept as "not returned since"; no deletion event is written.
      expect(later.missing_since).toBe(first.missing_since);
      const { data } = await c.db
        .from("resource_changes")
        .select("change_type")
        .eq("resource_id", later.id);
      expect(data).toEqual([]);
    });

    it("never deletes a subscription-level resource on absence (CX-VREM2-01)", async () => {
      const c = await connection();
      const sub = currentSubscription();
      const subLevel: ArmResource = {
        id: `/subscriptions/${sub}/providers/Microsoft.Network/networkWatchers/nw1`,
        name: "nw1",
        type: "Microsoft.Network/networkWatchers",
        location: "westeurope",
        subscriptionId: sub,
        tags: {},
        properties: { provisioningState: "Succeeded" },
      };
      c.reader.graph = [vm("a"), subLevel];
      await c.sync();
      c.reader.graph = [vm("a")];
      for (let i = 0; i < 3; i++) await c.sync();
      const r = await c.resource(subLevel);
      expect(r.deleted_at).toBeNull();
      expect(r.missing_since).not.toBeNull();
      // Silent permission loss on a child of a visible parent and a resource group ARM still
      // lists both stay; ARM's "group not found" remains the deletion evidence (test above).
    });

    it("keeps a resource ARM still lists across repeated absences (permission loss, index lag)", async () => {
      const c = await connection();
      c.reader.graph = [vm("a"), vm("b")];
      await c.sync();
      // b becomes invisible to Resource Graph only; ARM still lists it, on every repeat.
      c.reader.graph = [vm("a")];
      c.reader.arm.set("rg-app", [vm("a"), vm("b")]);
      for (let i = 0; i < 3; i++) await c.sync();
      const b = await c.resource(vm("b"));
      expect(b.deleted_at).toBeNull();
      expect(b.missing_since).not.toBeNull();
    });

    it("deletes a child resource immediately when its parent is gone from ARM", async () => {
      const c = await connection();
      c.reader.graph = [vm("keep", "rg-data"), sqlServer(), sqlDb()];
      await c.sync();
      c.reader.graph = [vm("keep", "rg-data")];
      await c.sync();
      expect((await c.resource(sqlServer())).deleted_at).not.toBeNull();
      expect((await c.resource(sqlDb())).deleted_at).not.toBeNull();
    });
  });

  describe("Defender, Advisor and Resource Health (F-188, F-12 addenda)", () => {
    it("reports Defender as its own failed capability and keeps its findings", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.defender = [assessment(vm("a"), "x1")];
      await c.sync();
      c.reader.defender = new AzureApiError(403, "AuthorizationFailed");
      const outcome = await c.sync();
      expect(outcome.capabilityResults.security?.status).toBe("succeeded");
      expect(outcome.capabilityResults.defender?.status).toBe("failed");
      expect((await c.capabilities()).defender?.status).toBe("missing_permission");
      expect(outcome.status).toBe("partial");
      const { data } = await c.db
        .from("security_findings")
        .select("status")
        .eq("client_id", c.clientId)
        .eq("source", "defender");
      expect(data).toEqual([{ status: "open" }]);
    });

    it("never resolves Defender findings from an incomplete result", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.defender = [assessment(vm("a"), "x1"), assessment(vm("a"), "x2")];
      await c.sync();
      c.reader.defender = [assessment(vm("a"), "x1")];
      c.reader.defenderReason = "repeated_token";
      const outcome = await c.sync();
      expect(outcome.capabilityResults.defender?.status).toBe("partial");
      const { data } = await c.db
        .from("security_findings")
        .select("status")
        .eq("client_id", c.clientId)
        .eq("source", "defender");
      expect(data!.map((f) => f.status)).toEqual(["open", "open"]);
      // CX-VREM2-02 (CBD-22): a complete result does not resolve it either; absence is not
      // evidence. It is kept, marked "not returned since".
      c.reader.defenderReason = null;
      await c.sync();
      const after = await defenderFindings(c);
      expect(after.map((f) => f.status)).toEqual(["open", "open"]);
      const x2 = after.find((f) => f.external_id!.endsWith("/x2"))!;
      expect((x2.evidence as Record<string, unknown>).notReturnedSince).toEqual(expect.any(String));
      // Defender's own Healthy status resolves it.
      c.reader.defenderClosed = [closedAssessment(vm("a"), "x2")];
      const outcome2 = await c.sync();
      expect(outcome2.capabilityResults.defender?.status).toBe("succeeded");
      const resolved = await defenderFindings(c);
      expect(resolved.find((f) => f.external_id!.endsWith("/x2"))!.status).toBe("resolved");
      expect(resolved.find((f) => f.external_id!.endsWith("/x1"))!.status).toBe("open");
      const { data: hist } = await c.db
        .from("security_finding_history")
        .select("event_type, note")
        .eq("finding_id", x2.id)
        .eq("event_type", "auto_resolved");
      expect(hist).toEqual([
        {
          event_type: "auto_resolved",
          note: "Defender for Cloud reports this assessment as healthy.",
        },
      ]);
    });

    async function defenderFindings(c: { db: Db; clientId: string }) {
      const { data } = await c.db
        .from("security_findings")
        .select("id, status, evidence, external_id")
        .eq("client_id", c.clientId)
        .eq("source", "defender")
        .order("external_id");
      return data!;
    }

    it("keeps a Defender finding whose resource stays visible while the assessment disappears (CBD-22)", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.defender = [assessment(vm("a"), "y1")];
      await c.sync();
      // The VM is still returned; only the assessment is missing. Visibility of the resource
      // does not prove that the Defender read was authorization-complete.
      c.reader.defender = [];
      for (let i = 0; i < 2; i++) await c.sync();
      const [f] = await defenderFindings(c);
      expect(f!.status).toBe("open");
      const since = (f!.evidence as Record<string, unknown>).notReturnedSince;
      expect(since).toEqual(expect.any(String));
      // The marker keeps the first absence and is removed when Defender returns it again.
      c.reader.defender = [assessment(vm("a"), "y1")];
      await c.sync();
      const [again] = await defenderFindings(c);
      expect(again!.status).toBe("open");
      expect(again!.evidence).not.toHaveProperty("notReturnedSince");
    });

    it("resolves only on Healthy: NotApplicable and unknown codes keep the finding; a failed status read keeps it", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.defender = [assessment(vm("a"), "n1"), assessment(vm("a"), "n2")];
      await c.sync();
      c.reader.defender = [];
      c.reader.defenderClosed = new AzureApiError(403, "AuthorizationFailed");
      const failed = await c.sync();
      expect(failed.capabilityResults.defender?.status).toBe("partial");
      expect(failed.capabilityResults.defender?.message).toMatch(
        /healthy assessments could not be read/,
      );
      expect((await defenderFindings(c)).map((f) => f.status)).toEqual(["open", "open"]);
      c.reader.defenderClosed = [
        closedAssessment(vm("a"), "n1", "NotApplicable"),
        closedAssessment(vm("a"), "n2", "Unknown"),
      ];
      await c.sync();
      const after = await defenderFindings(c);
      // NotApplicable: Microsoft documents it as "Assessment for this resource did not happen".
      expect(after.find((f) => f.external_id!.endsWith("/n1"))!.status).toBe("open");
      expect(after.find((f) => f.external_id!.endsWith("/n2"))!.status).toBe("open");
    });

    it("resolves a Defender finding when ARM confirms its resource was deleted", async () => {
      const c = await connection();
      c.reader.graph = [vm("a"), vm("gone", "rg-old")];
      c.reader.defender = [assessment(vm("gone", "rg-old"), "g1")];
      await c.sync();
      c.reader.graph = [vm("a")];
      c.reader.defender = [];
      c.reader.arm.set("rg-old", null);
      await c.sync();
      const [f] = await defenderFindings(c);
      expect(f!.status).toBe("resolved");
    });

    it("never retires Advisor recommendations from an incomplete result", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.advisor = [advice(vm("a"), "r1"), advice(vm("a"), "r2")];
      await c.sync();
      c.reader.advisor = [advice(vm("a"), "r1")];
      c.reader.advisorReason = "page_limit";
      const outcome = await c.sync();
      expect(outcome.capabilityResults.advisor?.status).toBe("partial");
      const { data } = await c.db
        .from("recommendations")
        .select("status")
        .eq("client_id", c.clientId)
        .contains("sources", ["advisor"]);
      expect(data!.every((r) => r.status === "open")).toBe(true);
      expect(data).toHaveLength(2);
    });

    // CX-VREM2-02 (CBD-22): absence from a complete Advisor read is not evidence either.
    it("never retires an Advisor recommendation on absence; marks it and clears the mark when it returns", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.advisor = [advice(vm("a"), "k1"), advice(vm("a"), "k2")];
      await c.sync();
      c.reader.advisor = [advice(vm("a"), "k1")];
      const outcome = await c.sync();
      expect(outcome.capabilityResults.advisor?.status).toBe("succeeded");
      const advisorRecs = async () =>
        (
          await c.db
            .from("recommendations")
            .select("status, evidence, external_id")
            .eq("client_id", c.clientId)
            .contains("sources", ["advisor"])
            .order("external_id")
        ).data!;
      const after = await advisorRecs();
      expect(after.map((r) => r.status)).toEqual(["open", "open"]);
      const k2 = after.find((r) => r.external_id!.endsWith("/k2"))!;
      expect((k2.evidence as Record<string, unknown>).notReturnedSince).toEqual(expect.any(String));
      c.reader.advisor = [advice(vm("a"), "k1"), advice(vm("a"), "k2")];
      await c.sync();
      const back = (await advisorRecs()).find((r) => r.external_id!.endsWith("/k2"))!;
      expect(back.status).toBe("open");
      expect(back.evidence).not.toHaveProperty("notReturnedSince");
    });

    // CX-R1-04: an Advisor item is kept and marked "not returned since" also when its resource
    // was not returned either (permission filtering or index lag hides both).
    it("marks an Advisor item whose resource is not returned either", async () => {
      const c = await connection();
      c.reader.graph = [vm("a"), vm("b")];
      c.reader.advisor = [advice(vm("b"), "kb")];
      await c.sync();
      c.reader.graph = [vm("a")];
      c.reader.arm.set("rg-app", [vm("a"), vm("b")]);
      c.reader.advisor = [];
      const outcome = await c.sync();
      expect(outcome.capabilityResults.advisor?.status).toBe("succeeded");
      expect((await c.resource(vm("b"))).missing_since).not.toBeNull();
      const { data } = await c.db
        .from("recommendations")
        .select("status, evidence")
        .eq("client_id", c.clientId)
        .contains("sources", ["advisor"]);
      expect(data).toHaveLength(1);
      expect(data![0]!.status).toBe("open");
      expect(data![0]!.evidence).toHaveProperty("notReturnedSince");
    });

    // CX-R2-04: one Advisor recommendation is one item, whether or not its resource was returned.
    describe("Advisor identity (CX-R2-04)", () => {
      const recs = async (c: Awaited<ReturnType<typeof connection>>) =>
        (
          await c.db
            .from("recommendations")
            .select("id, status, evidence, external_id, dedupe_key, resource_id, provider_status")
            .eq("client_id", c.clientId)
            .contains("sources", ["advisor"])
            .order("external_id")
        ).data!;
      const closed = (d: ArmResource, n: string, status = "Completed") => {
        const a = advice(d, n);
        return { ...a, properties: { ...a.properties, recommendationStatus: status } };
      };

      it("keeps one item while its resource is not returned, returned active, then closed", async () => {
        const c = await connection();
        c.reader.graph = [vm("a"), vm("b")];
        c.reader.advisor = [advice(vm("b"), "kb")];
        await c.sync();
        const [first] = await recs(c);
        expect(first!.resource_id).not.toBeNull();

        // Resource Graph omits the VM (ARM still lists it); Advisor still returns the item.
        c.reader.graph = [vm("a")];
        c.reader.arm.set("rg-app", [vm("a"), vm("b")]);
        await c.sync();
        expect((await c.resource(vm("b"))).missing_since).not.toBeNull();
        const during = await recs(c);
        expect(during).toHaveLength(1);
        expect(during[0]).toMatchObject({
          id: first!.id,
          dedupe_key: first!.dedupe_key,
          resource_id: first!.resource_id,
          status: "open",
        });
        expect(during[0]!.evidence).not.toHaveProperty("notReturnedSince");

        // Advisor reports it Completed while the VM is still not returned: the same item closes.
        c.reader.advisor = [closed(vm("b"), "kb")];
        await c.sync();
        const after = await recs(c);
        expect(after).toHaveLength(1);
        expect(after[0]).toMatchObject({
          id: first!.id,
          status: "completed",
          provider_status: "Completed",
        });
      });

      it("a resource never inventoried keeps its own identity, and its later inventory does not duplicate it", async () => {
        const c = await connection();
        c.reader.graph = [vm("a")];
        c.reader.advisor = [advice(vm("x"), "kx"), advice(vm("y"), "ky")];
        await c.sync();
        const before = await recs(c);
        // Two resources, two items: not merged into one subscription-wide item.
        expect(before).toHaveLength(2);
        expect(before.map((r) => r.dedupe_key)).toEqual([
          expect.stringContaining("/virtualmachines/x"),
          expect.stringContaining("/virtualmachines/y"),
        ]);
        c.reader.graph = [vm("a"), vm("x"), vm("y")];
        await c.sync();
        const after = await recs(c);
        expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
        expect(after.map((r) => r.dedupe_key)).toEqual(before.map((r) => r.dedupe_key));
        expect(after.every((r) => r.resource_id !== null)).toBe(true);
      });

      it("adopts an item stored under the earlier subscription identity, keeping its history", async () => {
        const c = await connection();
        c.reader.graph = [vm("a")];
        c.reader.advisor = [advice(vm("x"), "kx")];
        await c.sync();
        const [created] = await recs(c);
        // As R2 stored it: keyed by the subscription because vm x was not inventoried.
        const legacyKey = created!.dedupe_key.replace(/:.*$/, `:${currentSubscription()}`);
        await c.db
          .from("recommendations")
          .update({ dedupe_key: legacyKey, status: "acknowledged" })
          .eq("id", created!.id);
        const historyBefore = (
          await c.db
            .from("recommendation_history")
            .select("id")
            .eq("recommendation_id", created!.id)
        ).data!.length;
        await c.sync();
        const after = await recs(c);
        expect(after).toHaveLength(1);
        expect(after[0]).toMatchObject({
          id: created!.id,
          dedupe_key: created!.dedupe_key,
          status: "acknowledged",
        });
        const historyAfter = (
          await c.db
            .from("recommendation_history")
            .select("id, event_type")
            .eq("recommendation_id", created!.id)
        ).data!;
        expect(historyAfter).toHaveLength(historyBefore);
      });

      it("a recommendation on the subscription itself keeps its subscription identity", async () => {
        const c = await connection();
        c.reader.graph = [vm("a")];
        const onSub = advice(vm("a"), "ks");
        onSub.id = `/subscriptions/${currentSubscription()}/providers/Microsoft.Advisor/recommendations/ks`;
        onSub.properties.resourceMetadata = {
          resourceId: `/subscriptions/${currentSubscription()}`,
        };
        c.reader.advisor = [onSub];
        await c.sync();
        const [r] = await recs(c);
        expect(r!.dedupe_key).toMatch(new RegExp(`:${currentSubscription()}$`));
        expect(r!.resource_id).toBeNull();
      });
    });

    it("stamps health only from a signal and never resolves events by absence", async () => {
      const c = await connection();
      const storage: ArmResource = {
        ...vm("st"),
        id: `${rg("rg-app")}/providers/Microsoft.Storage/storageAccounts/st1`,
        name: "st1",
        type: "Microsoft.Storage/storageAccounts",
      };
      c.reader.graph = [vm("a"), storage];
      c.reader.health = [availability(vm("a"), "Unavailable")];
      await c.sync();
      const before = await c.resource(vm("a"));
      expect(before.health_state).toBe("unhealthy");
      expect((await c.resource(storage)).health_state).toBe("unknown");
      // No signal this time: state, timestamp and the open event stay as they were.
      c.reader.health = [];
      const outcome = await c.sync();
      expect(outcome.capabilityResults.resource_health?.status).toBe("partial");
      const after = await c.resource(vm("a"));
      expect(after.health_state).toBe("unhealthy");
      expect(after.health_checked_at).toBe(before.health_checked_at);
      const { data: events } = await c.db
        .from("health_events")
        .select("resolved_at")
        .eq("resource_id", before.id);
      expect(events).toHaveLength(1);
      expect(events![0]!.resolved_at).toBeNull();
    });
  });

  // CX-R3-02: stored documents the latest inventory read did not return are history; CX-R3-03:
  // an item Advisor and CloudLedger both raise keeps each source's lifecycle.
  describe("recommendations on current evidence and by source (CX-R3-02, CX-R3-03)", () => {
    const disk = (name: string, state = "Unattached"): ArmResource => ({
      id: `${rg("rg-app")}/providers/Microsoft.Compute/disks/${name}`,
      name,
      type: "Microsoft.Compute/disks",
      location: "westeurope",
      resourceGroup: "rg-app",
      subscriptionId: currentSubscription(),
      tags: {},
      properties: { diskState: state, diskSizeGB: 32 },
    });
    const diskAdvice = (d: ArmResource, n: string, status?: string, savings?: string) => ({
      id: `${d.id}/providers/Microsoft.Advisor/recommendations/${n}`,
      properties: {
        category: "Cost",
        impact: "Medium",
        impactedField: "Microsoft.Compute/disks",
        shortDescription: { problem: "Delete unattached disks", solution: "Delete the disk" },
        resourceMetadata: { resourceId: d.id },
        ...(status ? { recommendationStatus: status } : {}),
        ...(savings
          ? { extendedProperties: { savingsAmount: savings, savingsCurrency: "EUR" } }
          : {}),
      },
    });
    type Conn = Awaited<ReturnType<typeof connection>>;
    const recs = async (c: Conn) =>
      (
        await c.db
          .from("recommendations")
          .select("*")
          .eq("client_id", c.clientId)
          .eq("dedupe_key", `cost.unattached_disk:${disk("d1").id.toLowerCase()}`)
      ).data!;
    const historyOf = async (c: Conn, id: string) =>
      (
        await c.db
          .from("recommendation_history")
          .select("event_type, to_status")
          .eq("recommendation_id", id)
          .order("created_at")
      ).data!;
    const failInventory = (c: Conn) => {
      c.reader.graphError = new AzureApiError(503, "ServerBusy");
    };

    describe("CloudLedger rules use current resources only (CX-R3-02)", () => {
      it("a failed inventory neither refreshes nor resolves a recommendation from the stored document", async () => {
        const c = await connection();
        c.reader.graph = [vm("a"), disk("d1")];
        await c.sync();
        const [before] = await recs(c);
        expect(before).toMatchObject({ rule_id: "cost.unattached_disk", status: "open" });
        failInventory(c);
        const outcome = await c.sync();
        expect(outcome.capabilityResults.inventory?.status).toBe("failed");
        const [after] = await recs(c);
        // Nothing about it changed: not refreshed, not resolved, no history.
        expect(after).toEqual(before);
        expect(await historyOf(c, before!.id)).toEqual([
          { event_type: "detected", to_status: "open" },
        ]);
      });

      it("a failed inventory creates no recommendation from a stored document", async () => {
        const c = await connection();
        c.reader.graph = [vm("a"), disk("d1")];
        // Inventory only: the disk is stored, no recommendation is evaluated.
        await c.sync("inventory");
        failInventory(c);
        await c.sync();
        expect(await recs(c)).toEqual([]);
      });

      it("a partial inventory evaluates what it returned and keeps the rest as it was (compatibility)", async () => {
        const c = await connection();
        c.reader.graph = [vm("a"), disk("d1")];
        await c.sync();
        const [before] = await recs(c);
        c.reader.graph = [vm("a"), disk("d2")];
        c.reader.graphReason = "page_limit";
        await c.sync();
        const [after] = await recs(c);
        expect(after).toEqual(before);
        const d2 = await c.db
          .from("recommendations")
          .select("status")
          .eq("client_id", c.clientId)
          .eq("dedupe_key", `cost.unattached_disk:${disk("d2").id.toLowerCase()}`);
        expect(d2.data).toEqual([{ status: "open" }]);
      });

      it("after a failure, the next complete inventory evaluates the resource again", async () => {
        const c = await connection();
        c.reader.graph = [vm("a"), disk("d1")];
        await c.sync();
        const [before] = await recs(c);
        failInventory(c);
        await c.sync();
        c.reader.graphError = null;
        c.reader.graph = [vm("a"), disk("d1", "Attached")];
        await c.sync();
        const [after] = await recs(c);
        expect(after).toMatchObject({ id: before!.id, status: "completed" });
        expect((await historyOf(c, before!.id)).map((h) => h.event_type)).toEqual([
          "detected",
          "auto_resolved",
        ]);
      });
    });

    describe("an item Advisor and CloudLedger both raise (CX-R3-03)", () => {
      async function merged() {
        const c = await connection();
        c.reader.graph = [vm("a"), disk("d1")];
        c.reader.advisor = [diskAdvice(disk("d1"), "kd")];
        await c.sync();
        const [item] = await recs(c);
        expect(item).toMatchObject({
          rule_id: "cost.unattached_disk",
          sources: ["advisor", "cloudledger"],
          status: "open",
        });
        expect(item!.external_id).toMatch(/recommendations\/kd$/);
        expect(item!.evidence).toMatchObject({
          diskState: "Unattached",
          "advisor.impact": "Medium",
        });
        return { c, item: item! };
      }

      it("CloudLedger clearing its part while Advisor omits the item keeps it, marked, with Advisor's evidence", async () => {
        const { c, item } = await merged();
        c.reader.graph = [vm("a"), disk("d1", "Attached")];
        c.reader.advisor = [];
        const outcome = await c.sync();
        expect(outcome.capabilityResults.advisor?.status).toBe("succeeded");
        const [after] = await recs(c);
        expect(after).toMatchObject({
          id: item.id,
          status: "open",
          sources: ["advisor"],
          external_id: item.external_id,
        });
        const ev = after!.evidence as Record<string, unknown>;
        expect(ev.notReturnedSince).toEqual(expect.any(String));
        expect(ev["advisor.impact"]).toBe("Medium");
        expect(ev).not.toHaveProperty("diskState");
        expect((await historyOf(c, item.id)).map((h) => h.event_type)).toEqual(["detected"]);
      });

      it("its resource and the Advisor item both missing: kept and marked", async () => {
        const { c, item } = await merged();
        c.reader.graph = [vm("a")];
        c.reader.arm.set("rg-app", [vm("a"), disk("d1")]);
        c.reader.advisor = [];
        await c.sync();
        expect((await c.resource(disk("d1"))).missing_since).not.toBeNull();
        const [after] = await recs(c);
        expect(after).toMatchObject({ id: item.id, status: "open" });
        expect(after!.sources).toEqual(["advisor", "cloudledger"]);
        expect(after!.evidence).toHaveProperty("notReturnedSince");
      });

      it("CloudLedger still raising it keeps Advisor's part and its mark; Advisor's return clears the mark, keeping status, assignee and history", async () => {
        const { c, item } = await merged();
        await c.db
          .from("recommendations")
          .update({ status: "acknowledged", assigned_to: ownerId })
          .eq("id", item.id);
        const historyBefore = await historyOf(c, item.id);
        c.reader.advisor = [];
        await c.sync();
        const [first] = await recs(c);
        expect(first).toMatchObject({
          id: item.id,
          status: "acknowledged",
          assigned_to: ownerId,
          rule_id: "cost.unattached_disk",
          sources: ["advisor", "cloudledger"],
          external_id: item.external_id,
        });
        const since = (first!.evidence as Record<string, unknown>).notReturnedSince;
        expect(since).toEqual(expect.any(String));
        expect(first!.evidence).toMatchObject({
          diskState: "Unattached",
          "advisor.impact": "Medium",
        });
        await c.sync();
        const [second] = await recs(c);
        // The first time Advisor stopped returning it is kept.
        expect((second!.evidence as Record<string, unknown>).notReturnedSince).toBe(since);
        c.reader.advisor = [diskAdvice(disk("d1"), "kd")];
        await c.sync();
        const [back] = await recs(c);
        expect(back).toMatchObject({
          id: item.id,
          dedupe_key: item.dedupe_key,
          status: "acknowledged",
          assigned_to: ownerId,
          sources: ["advisor", "cloudledger"],
        });
        expect(back!.evidence).not.toHaveProperty("notReturnedSince");
        // No lifecycle event: the user's status change is the last one.
        expect(await historyOf(c, item.id)).toEqual(historyBefore);
      });

      it("an incomplete Advisor read neither retires nor marks it, whatever CloudLedger finds", async () => {
        const { c, item } = await merged();
        c.reader.graph = [vm("a"), disk("d1", "Attached")];
        c.reader.advisor = [];
        c.reader.advisorReason = "page_limit";
        await c.sync();
        const [after] = await recs(c);
        expect(after).toMatchObject({ id: item.id, status: "open", sources: ["advisor"] });
        expect(after!.evidence).not.toHaveProperty("notReturnedSince");
      });

      it("Advisor returning it while CloudLedger could not evaluate the resource keeps CloudLedger's part", async () => {
        const { c, item } = await merged();
        c.reader.graph = [vm("a")];
        c.reader.graphReason = "page_limit";
        await c.sync();
        const [after] = await recs(c);
        expect(after).toMatchObject({
          id: item.id,
          status: "open",
          rule_id: "cost.unattached_disk",
          sources: ["advisor", "cloudledger"],
        });
        expect(after!.evidence).toMatchObject({
          diskState: "Unattached",
          "advisor.impact": "Medium",
        });
      });

      it("Advisor reporting it Completed closes it once CloudLedger no longer raises it (F-185, compatibility)", async () => {
        const { c, item } = await merged();
        c.reader.advisor = [diskAdvice(disk("d1"), "kd", "Completed")];
        await c.sync();
        // CloudLedger still raises it: it stays open.
        expect((await recs(c))[0]).toMatchObject({ id: item.id, status: "open" });
        c.reader.graph = [vm("a"), disk("d1", "Attached")];
        await c.sync();
        expect((await recs(c))[0]).toMatchObject({
          id: item.id,
          status: "completed",
          provider_status: "Completed",
        });
      });

      // CX-R4-02: Advisor's reported state is its own observation.
      it("Advisor reporting it closed while CloudLedger still raises it keeps Advisor's identity and evidence, with the state", async () => {
        const { c, item } = await merged();
        for (const status of ["Postponed", "Completed"]) {
          c.reader.advisor = [diskAdvice(disk("d1"), "kd", status)];
          await c.sync();
          const [after] = await recs(c);
          expect(after).toMatchObject({
            id: item.id,
            status: "open",
            provider_status: null,
            rule_id: "cost.unattached_disk",
            sources: ["advisor", "cloudledger"],
            external_id: item.external_id,
          });
          expect(after!.evidence).toMatchObject({
            diskState: "Unattached",
            "advisor.impact": "Medium",
            "advisor.advisorStatus": status,
          });
          expect(after!.evidence).not.toHaveProperty("notReturnedSince");
        }
        // Advisor active again: its current observation replaces the reported state.
        c.reader.advisor = [diskAdvice(disk("d1"), "kd")];
        await c.sync();
        expect((await recs(c))[0]!.evidence).toMatchObject({
          "advisor.advisorStatus": "not reported",
        });
        expect((await historyOf(c, item.id)).map((h) => h.event_type)).toEqual(["detected"]);
      });

      // CX-R4-04: an estimate is the observing source's; another's is kept as its history.
      it("a source that did not observe the item keeps its savings as history; the current estimate is never another source's", async () => {
        const c = await connection();
        c.reader.graph = [vm("a"), disk("d1")];
        c.reader.advisor = [diskAdvice(disk("d1"), "kd", undefined, "40")];
        await c.sync();
        const [first] = await recs(c);
        expect(first).toMatchObject({
          sources: ["advisor", "cloudledger"],
          estimated_monthly_savings: 40,
          savings_currency: "EUR",
        });
        expect(first!.evidence).toMatchObject({ savingsSource: "advisor" });

        // Advisor omits it; CloudLedger (no attributed cost: no estimate) still raises it.
        c.reader.advisor = [];
        await c.sync();
        const [during] = await recs(c);
        expect(during).toMatchObject({ estimated_monthly_savings: null, savings_currency: null });
        expect((during!.evidence as Record<string, unknown>)["advisor.lastSavings"]).toEqual({
          amount: 40,
          currency: "EUR",
          observedAt: first!.last_evaluated_at,
        });
        // Kept unchanged across further runs, still history.
        await c.sync();
        expect((await recs(c))[0]!.evidence).toMatchObject({
          "advisor.lastSavings": {
            amount: 40,
            currency: "EUR",
            observedAt: first!.last_evaluated_at,
          },
        });

        // Advisor observes it again with a changed estimate: that is current, the history goes.
        c.reader.advisor = [diskAdvice(disk("d1"), "kd", undefined, "45")];
        await c.sync();
        const [back] = await recs(c);
        expect(back).toMatchObject({ estimated_monthly_savings: 45, savings_currency: "EUR" });
        expect(back!.evidence).not.toHaveProperty("advisor.lastSavings");
        expect(back!.evidence).toMatchObject({ savingsSource: "advisor" });
      });
    });

    // CX-R4-05: Advisor's observations are recorded whatever the user decided.
    describe("observation history of items the user closed (CX-R4-05)", () => {
      const k1 = async (c: Conn) =>
        (
          await c.db
            .from("recommendations")
            .select("*")
            .eq("client_id", c.clientId)
            .contains("sources", ["advisor"])
        ).data!;

      it("a dismissed item is marked when Advisor omits it, never reopened, and records Advisor's states", async () => {
        const c = await connection();
        c.reader.graph = [vm("a")];
        c.reader.advisor = [advice(vm("a"), "k1")];
        await c.sync();
        const [item] = await k1(c);
        await c.db
          .from("recommendations")
          .update({ status: "dismissed", assigned_to: ownerId })
          .eq("id", item!.id);
        const historyBefore = await historyOf(c, item!.id);

        c.reader.advisor = [];
        await c.sync();
        const [omitted] = await k1(c);
        expect(omitted).toMatchObject({ status: "dismissed", assigned_to: ownerId });
        expect(omitted!.evidence).toHaveProperty("notReturnedSince");

        const closed = advice(vm("a"), "k1");
        c.reader.advisor = [
          { ...closed, properties: { ...closed.properties, recommendationStatus: "Completed" } },
        ];
        await c.sync();
        const [reported] = await k1(c);
        expect(reported).toMatchObject({ status: "dismissed", provider_status: null });
        expect(reported!.evidence).toMatchObject({ advisorStatus: "Completed" });
        expect(reported!.evidence).not.toHaveProperty("notReturnedSince");

        c.reader.advisor = [advice(vm("a"), "k1")];
        await c.sync();
        const [back] = await k1(c);
        expect(back).toMatchObject({ status: "dismissed", assigned_to: ownerId });
        expect(back!.evidence).not.toHaveProperty("notReturnedSince");
        expect(await historyOf(c, item!.id)).toEqual(historyBefore);
      });
    });
  });

  // CX-R4-01: Azure's delay outlives the run; the next runs respect it.
  describe("provider-requested delay in security evidence (CX-R4-01)", () => {
    it("records the wait, skips security until it passes, then reads it", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.config.set(vm("a").id.toLowerCase(), new AzureThrottledError(429, 600_000));
      const before = Date.now();
      const first = await c.sync();
      expect(first.capabilityResults.security?.status).toBe("partial");
      const wait = (await c.capabilities()).security as { waitUntil?: string };
      expect(Date.parse(wait.waitUntil!)).toBeGreaterThanOrEqual(before + 600_000);
      expect(first.followUp).toMatchObject({ retryAfterMs: 600_000 });
      expect(first.followUp?.capabilities).toContain("security");

      // Before the wait expires: not read, even by a security job.
      c.reader.config.delete(vm("a").id.toLowerCase());
      const calls = c.reader.configCalls.length;
      const early = await c.sync("security");
      expect(early.capabilityResults.security?.status).toBe("skipped");
      expect(c.reader.configCalls).toHaveLength(calls);

      // After it: read again, and the wait is gone.
      const caps = (await c.capabilities()) as Record<string, Record<string, unknown>>;
      await c.db
        .from("cloud_connections")
        .update({
          capabilities: {
            ...caps,
            security: { ...caps.security, waitUntil: new Date(Date.now() - 1000).toISOString() },
          },
        })
        .eq("id", c.connectionId);
      const later = await c.sync("security");
      expect(later.capabilityResults.security?.status).toBe("succeeded");
      expect(c.reader.configCalls.length).toBeGreaterThan(calls);
      expect((await c.capabilities()).security).not.toHaveProperty("waitUntil");
    });
  });

  describe("metrics (F-186, O-06)", () => {
    it("rotates past the per-run limit and reports coverage", async () => {
      const c = await connection();
      c.reader.graph = Array.from({ length: 205 }, (_, i) => vm(`vm-${i}`));
      const first = await c.sync();
      expect(first.capabilityResults.metrics?.status).toBe("partial");
      expect(first.capabilityResults.metrics?.message).toMatch(/200 of 205/);
      expect(c.reader.metricCalls.size).toBe(200);
      c.reader.metricCalls.clear();
      await c.sync();
      // The five resources left out first are collected first in the next run.
      const { count } = await c.db
        .from("resources")
        .select("id", { count: "exact", head: true })
        .eq("connection_id", c.connectionId)
        .is("metrics_collected_at", null);
      expect(count).toBe(0);
    });

    it("reports a per-metric error returned with HTTP 200", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.metricError = "InvalidSamplingType";
      const outcome = await c.sync();
      expect(outcome.capabilityResults.metrics?.status).toBe("partial");
      expect(outcome.capabilityResults.metrics?.message).toMatch(
        /some metrics could not be used.*Azure reported an error/i,
      );
      // Provider text never reaches the message (CX-C1-01).
      expect(outcome.capabilityResults.metrics?.message).not.toMatch(/InvalidSamplingType/);
    });
  });

  describe("activity (F-150)", () => {
    it("reports a capped read and catches up from the last complete read", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      await c.sync();
      const firstComplete = (await c.capabilities()).activity?.lastCompleteAt;
      expect(firstComplete).toBeTruthy();
      c.reader.activity = { rows: [], complete: false, reason: "page_limit" };
      const outcome = await c.sync();
      expect(outcome.capabilityResults.activity?.status).toBe("partial");
      expect((await c.capabilities()).activity?.lastCompleteAt).toBe(firstComplete);
      c.reader.activity = { rows: [], complete: true };
      c.reader.activityWindows = [];
      await c.sync();
      expect(Date.parse(c.reader.activityWindows[0]!)).toBe(Date.parse(firstComplete!) - 3_600_000);
    });
  });

  // CX-R1-01 (CBD-23): a document Azure did not return in this run is not evidence for a pass.
  describe("security evaluation of resources not returned (CX-R1-01)", () => {
    const network = (nicProps: Record<string, unknown>) => {
      const base = `${rg("rg-app")}/providers/Microsoft.Network`;
      const nicId = `${base}/networkInterfaces/nic-a`;
      const pipId = `${base}/publicIPAddresses/pip-a`;
      const machine: ArmResource = {
        ...vm("a"),
        properties: {
          provisioningState: "Succeeded",
          networkProfile: { networkInterfaces: [{ id: nicId }] },
        },
      };
      const nic: ArmResource = {
        ...vm("x"),
        id: nicId,
        name: "nic-a",
        type: "Microsoft.Network/networkInterfaces",
        properties: {
          ipConfigurations: [
            {
              name: "ipconfig1",
              properties: { privateIPAllocationMethod: "Dynamic", ...nicProps },
            },
          ],
        },
      };
      const pip: ArmResource = {
        ...vm("x"),
        id: pipId,
        name: "pip-a",
        type: "Microsoft.Network/publicIPAddresses",
        properties: {
          publicIPAllocationMethod: "Static",
          provisioningState: "Succeeded",
          ipConfiguration: { id: `${nicId}/ipConfigurations/ipconfig1` },
        },
      };
      return { machine, nic, pip, pipId };
    };
    const vmFinding = async (c: Awaited<ReturnType<typeof connection>>) =>
      (
        await c.db
          .from("security_findings")
          .select("status, rule_id")
          .eq("client_id", c.clientId)
          .eq("rule_id", "vm.public_ip_exposure")
      ).data!;

    it("an open exposure finding is not resolved when the public IP and the association vanish", async () => {
      const c = await connection();
      const bound = network({});
      bound.nic.properties = {
        ipConfigurations: [
          {
            name: "ipconfig1",
            properties: {
              privateIPAllocationMethod: "Dynamic",
              publicIPAddress: { id: bound.pipId },
            },
          },
        ],
      };
      c.reader.graph = [bound.machine, bound.nic, bound.pip];
      await c.sync();
      expect(await vmFinding(c)).toEqual([{ status: "open", rule_id: "vm.public_ip_exposure" }]);

      // Permission filtering or index lag: the IP is not returned and Resource Graph's NIC shows
      // no association. ARM still lists the IP, so it is kept as not returned; ARM's current
      // NIC document still shows the association (CX-R2-01).
      const omitted = network({});
      c.reader.graph = [omitted.machine, omitted.nic];
      c.reader.arm.set("rg-app", [omitted.machine, omitted.nic, omitted.pip]);
      c.reader.config.set(bound.nic.id.toLowerCase(), structuredClone(bound.nic));
      await c.sync();
      expect((await c.resource(omitted.pip)).missing_since).not.toBeNull();
      expect(await vmFinding(c)).toEqual([{ status: "open", rule_id: "vm.public_ip_exposure" }]);

      // A security-only run evaluates stored data: the kept IP is still not evidence.
      await c.sync("security");
      expect(await vmFinding(c)).toEqual([{ status: "open", rule_id: "vm.public_ip_exposure" }]);

      // ARM confirms the deletion and its NIC document no longer shows the association: the
      // check passes.
      c.reader.arm.set("rg-app", [omitted.machine, omitted.nic]);
      c.reader.config.delete(bound.nic.id.toLowerCase());
      await c.sync();
      expect(await vmFinding(c)).toEqual([
        { status: "resolved", rule_id: "vm.public_ip_exposure" },
      ]);
    });

    it("a public IP Resource Graph never returned is found through ARM's NIC document (CX-R2-01)", async () => {
      const c = await connection();
      const stale = network({});
      // Resource Graph has not indexed the new binding and never returned the IP at all.
      c.reader.graph = [stale.machine, stale.nic];
      const current = structuredClone(stale.nic);
      current.properties = {
        ipConfigurations: [
          {
            id: `${stale.nic.id}/ipConfigurations/ipconfig1`,
            name: "ipconfig1",
            properties: {
              privateIPAllocationMethod: "Dynamic",
              publicIPAddress: { id: stale.pipId },
            },
          },
        ],
      };
      c.reader.config.set(stale.nic.id.toLowerCase(), current);
      await c.sync();
      expect(await vmFinding(c)).toEqual([{ status: "open", rule_id: "vm.public_ip_exposure" }]);
      expect(c.reader.configCalls).toEqual(
        expect.arrayContaining([stale.machine.id.toLowerCase(), stale.nic.id.toLowerCase()]),
      );
    });

    it("without ARM's documents the check is unknown: no finding opens and none resolves (CX-R2-01)", async () => {
      const c = await connection();
      const bound = network({});
      bound.nic.properties = {
        ipConfigurations: [
          {
            name: "ipconfig1",
            properties: {
              privateIPAllocationMethod: "Dynamic",
              publicIPAddress: { id: bound.pipId },
            },
          },
        ],
      };
      c.reader.graph = [bound.machine, bound.nic, bound.pip];
      await c.sync();
      expect(await vmFinding(c)).toEqual([{ status: "open", rule_id: "vm.public_ip_exposure" }]);
      // Unbound everywhere Resource Graph looks, but the VM cannot be read from ARM.
      const free = network({});
      free.pip.properties = { publicIPAllocationMethod: "Static", provisioningState: "Succeeded" };
      c.reader.graph = [free.machine, free.nic, free.pip];
      c.reader.config.set(free.machine.id.toLowerCase(), new AzureApiError(429, "TooManyRequests"));
      await c.sync();
      expect(await vmFinding(c)).toEqual([{ status: "open", rule_id: "vm.public_ip_exposure" }]);
      const caps = (
        await c.db
          .from("cloud_connections")
          .select("capabilities")
          .eq("id", c.connectionId)
          .single()
      ).data!.capabilities as Record<string, { status: string; message?: string }>;
      expect(caps.security).toMatchObject({ status: "partial" });
      expect(caps.security!.message).toMatch(/network interfaces .*could not be read/i);
    });

    it("after an incomplete inventory, a security-only run does not treat what it omitted as current (CX-R2-02)", async () => {
      const c = await connection();
      const bound = network({});
      const boundConfig = {
        id: `${bound.nic.id}/ipConfigurations/ipconfig1`,
        name: "ipconfig1",
        properties: { privateIPAllocationMethod: "Dynamic", publicIPAddress: { id: bound.pipId } },
      };
      bound.nic.properties = { ipConfigurations: [boundConfig] };
      c.reader.graph = [bound.machine, bound.nic, bound.pip];
      await c.sync();
      expect(await vmFinding(c)).toEqual([{ status: "open", rule_id: "vm.public_ip_exposure" }]);
      const before = await c.resource(bound.machine);

      // An incomplete inventory omits the VM: nothing is marked or deleted from it.
      c.reader.graph = [bound.nic, bound.pip];
      c.reader.graphReason = "result_truncated";
      await c.sync();
      const kept = await c.resource(bound.machine);
      expect(kept).toMatchObject({ missing_since: null, deleted_at: null });
      expect(kept.last_seen_at).toBe(before.last_seen_at);

      // ARM now shows nothing bound. The stored VM document is history, not current evidence,
      // so the security-only run neither evaluates nor reads it, and the finding stays open.
      c.reader.graphReason = null;
      c.reader.graph = [bound.machine, bound.nic, bound.pip];
      const unbound = structuredClone(bound.nic);
      unbound.properties = {
        ipConfigurations: [
          { ...boundConfig, properties: { privateIPAllocationMethod: "Dynamic" } },
        ],
      };
      c.reader.config.set(bound.nic.id.toLowerCase(), unbound);
      c.reader.configCalls.length = 0;
      const inventoryRecord = (await c.capabilities()).inventory;
      expect(inventoryRecord).toMatchObject({ status: "partial" });
      await c.sync("security");
      // A run that does not read inventory keeps its record (time of the latest read, last
      // complete time for freshness), instead of replacing it with "unknown".
      expect((await c.capabilities()).inventory).toEqual(inventoryRecord);
      expect(c.reader.configCalls).not.toContain(bound.machine.id.toLowerCase());
      expect(await vmFinding(c)).toEqual([{ status: "open", rule_id: "vm.public_ip_exposure" }]);
      expect(await c.resource(bound.machine)).toMatchObject({
        missing_since: null,
        deleted_at: null,
        last_seen_at: before.last_seen_at,
      });

      // The next inventory that returns it makes it current again: evaluated, passes, resolves.
      c.reader.graph = [bound.machine, unbound, bound.pip];
      bound.pip.properties = { publicIPAllocationMethod: "Static", provisioningState: "Succeeded" };
      await c.sync();
      expect(await vmFinding(c)).toEqual([
        { status: "resolved", rule_id: "vm.public_ip_exposure" },
      ]);
    });

    it("documented omission on returned documents still creates no finding and passes", async () => {
      const c = await connection();
      const free = network({});
      free.pip.properties = { publicIPAllocationMethod: "Static", provisioningState: "Succeeded" };
      c.reader.graph = [free.machine, free.nic, free.pip];
      await c.sync();
      expect(await vmFinding(c)).toEqual([]);
    });
  });

  describe("costs (F-02)", () => {
    it("keeps existing cost history when the result is malformed or incomplete", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.costs = [
        {
          usageDate: addDays(TODAY, -2),
          resourceId: vm("a").id,
          serviceName: "Virtual Machines",
          chargeType: "usage",
          cost: 5,
          currency: "EUR",
        },
      ];
      await c.sync();
      for (const reason of ["malformed", "page_limit", "repeated_token"] as const) {
        c.reader.costs = new IncompleteResultError(reason, "Cost Management");
        const outcome = await c.sync();
        expect(outcome.capabilityResults.costs?.status).toBe("failed");
      }
      const { data } = await c.db.from("cost_records").select("cost").eq("client_id", c.clientId);
      expect(data!.map((r) => Number(r.cost))).toEqual([5]);
    });
  });
});
