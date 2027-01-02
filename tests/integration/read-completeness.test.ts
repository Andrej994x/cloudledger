import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { ArmResource } from "@/lib/cloud/normalization/azure";
import {
  AzureApiError,
  AzureThrottledError,
  IncompleteResultError,
} from "@/lib/cloud/providers/azure/transport";
import { addDays } from "@/lib/domain/dates";
import { RG_QUERIES } from "@/lib/cloud/providers/azure/client";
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

  beforeAll(async () => {
    const owner = await createTestUser("completeness-owner");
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
      // Defender's own Healthy status closes it in Microsoft; the workflow stays the team's
      // (V1 product contract, OD-C03-18).
      c.reader.defenderClosed = [closedAssessment(vm("a"), "x2")];
      const outcome2 = await c.sync();
      expect(outcome2.capabilityResults.defender?.status).toBe("succeeded");
      const closed = await defenderFindings(c);
      const x2After = closed.find((f) => f.external_id!.endsWith("/x2"))!;
      expect([x2After.status, x2After.provider_status]).toEqual(["open", "Healthy"]);
      expect(x2After.evidence).not.toHaveProperty("notReturnedSince");
      const x1After = closed.find((f) => f.external_id!.endsWith("/x1"))!;
      expect([x1After.status, x1After.provider_status]).toEqual(["open", "Unhealthy"]);
      const { data: hist } = await c.db
        .from("security_finding_history")
        .select("event_type, note")
        .eq("finding_id", x2.id)
        .eq("event_type", "provider_state");
      expect(hist).toEqual([
        {
          event_type: "provider_state",
          note: "Microsoft Defender for Cloud: Unhealthy → Healthy.",
        },
      ]);
    });

    async function defenderFindings(c: { db: Db; clientId: string }) {
      const { data } = await c.db
        .from("security_findings")
        .select("id, status, evidence, external_id, provider_status")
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
      for (const n of ["n1", "n2"])
        expect(after.find((f) => f.external_id!.endsWith(`/${n}`))!.provider_status).toBe(
          "Unhealthy",
        );
    });

    it("records that ARM confirmed a Defender finding's resource was deleted", async () => {
      const c = await connection();
      c.reader.graph = [vm("a"), vm("gone", "rg-old")];
      c.reader.defender = [assessment(vm("gone", "rg-old"), "g1")];
      await c.sync();
      c.reader.graph = [vm("a")];
      c.reader.defender = [];
      c.reader.arm.set("rg-old", null);
      await c.sync();
      const [f] = await defenderFindings(c);
      // Recorded as a provider fact; the workflow is unchanged and the record is not current.
      expect(f!.status).toBe("open");
      expect(f!.evidence).toHaveProperty("resourceDeletedAt");
      const { data: current } = await c.db
        .from("security_findings")
        .select("is_current")
        .eq("id", f!.id)
        .single();
      expect(current!.is_current).toBe(false);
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

        // Advisor reports it Completed while the VM is still not returned: the same record
        // records Advisor's state; the workflow is unchanged (OD-C03-18).
        c.reader.advisor = [closed(vm("b"), "kb")];
        await c.sync();
        const after = await recs(c);
        expect(after).toHaveLength(1);
        expect(after[0]).toMatchObject({
          id: first!.id,
          status: "open",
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

      it("identifies a record by its Advisor id under the subscription it was read from", async () => {
        const c = await connection();
        c.reader.graph = [vm("a")];
        const foreign = advice(vm("a"), "kf");
        foreign.id = foreign.id.replace(
          currentSubscription(),
          "00000000-0000-4000-8000-0000000000ff",
        );
        const malformed = { ...advice(vm("a"), "km"), id: "/not/an/advisor/id" };
        c.reader.advisor = [advice(vm("a"), "KA"), foreign, malformed];
        const outcome = await c.sync();
        const rows = await recs(c);
        expect(rows).toHaveLength(1);
        expect(rows[0]!.dedupe_key).toBe(`advisor:${advice(vm("a"), "KA").id.toLowerCase()}`);
        expect(outcome.stats).toMatchObject({ advisor_unverified_identity: 2 });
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
        expect(r!.dedupe_key).toBe(`advisor:${onSub.id.toLowerCase()}`);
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

    it("records Resource Health for every resource type it returns (OD-C03-13)", async () => {
      const c = await connection();
      const storage: ArmResource = {
        ...vm("st"),
        id: `${rg("rg-app")}/providers/Microsoft.Storage/storageAccounts/st2`,
        name: "st2",
        type: "Microsoft.Storage/storageAccounts",
      };
      c.reader.graph = [vm("a"), storage];
      c.reader.health = [availability(storage, "Degraded")];
      await c.sync();
      const before = await c.resource(storage);
      expect(before.health_state).toBe("warning");
      expect(before.health_checked_at).not.toBeNull();
      // The VM Microsoft returned no status for has no Resource Health data.
      expect((await c.resource(vm("a"))).health_checked_at).toBeNull();
      // Not returned again: the storage account keeps its last Microsoft state and its age.
      c.reader.health = [];
      await c.sync();
      const after = await c.resource(storage);
      expect(after.health_state).toBe("warning");
      expect(after.health_checked_at).toBe(before.health_checked_at);
    });
  });

  // CX-R3-02: stored documents the latest inventory read did not return are history; CX-R3-03:
  // an item Advisor and CloudLedger both raise keeps each source's lifecycle.
  describe("provider-requested delay (CX-R4-01)", () => {
    it("records the wait, skips the capability until it passes, then reads it", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.secureScores = new AzureThrottledError(429, 600_000);
      const before = Date.now();
      const first = await c.sync();
      expect(first.capabilityResults.secure_score?.status).toBe("failed");
      const wait = (await c.capabilities()).secure_score as { waitUntil?: string };
      expect(Date.parse(wait.waitUntil!)).toBeGreaterThanOrEqual(before + 600_000);
      expect(first.followUp).toMatchObject({ retryAfterMs: 600_000 });
      expect(first.followUp?.capabilities).toContain("secure_score");

      // Before the wait expires: not read, even by a security job.
      c.reader.secureScores = [];
      const reads = () => c.reader.graphCalls.filter(([q]) => q === RG_QUERIES.secureScores).length;
      const calls = reads();
      const early = await c.sync("security");
      expect(early.capabilityResults.secure_score?.status).toBe("skipped");
      expect(reads()).toBe(calls);

      // After it: read again, and the wait is gone.
      const caps = (await c.capabilities()) as Record<string, Record<string, unknown>>;
      await c.db
        .from("cloud_connections")
        .update({
          capabilities: {
            ...caps,
            secure_score: {
              ...caps.secure_score,
              waitUntil: new Date(Date.now() - 1000).toISOString(),
            },
          },
        })
        .eq("id", c.connectionId);
      const later = await c.sync("security");
      expect(later.capabilityResults.secure_score?.status).toBe("succeeded");
      expect(reads()).toBeGreaterThan(calls);
      expect((await c.capabilities()).secure_score).not.toHaveProperty("waitUntil");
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
