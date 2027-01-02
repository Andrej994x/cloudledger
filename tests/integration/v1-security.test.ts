import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser, rawDb, type TestUser } from "./helpers";
import {
  assessment,
  closedAssessment,
  currentSubscription,
  ScriptedReader,
  setSubscription,
  TENANT,
  vm,
} from "./scripted-reader";

/**
 * V1 product contract, security (CBD-28, OD-C03-02, OD-C03-03, OD-C03-18): Defender for Cloud
 * state is stored beside the customer's workflow and never changes it; severity is Microsoft's
 * or not provided; Secure Score is stored as returned; archived CloudLedger checks are never
 * current; workers built before the V1 migration cannot claim jobs; `secure_scores` is
 * tenant-isolated.
 */

describe("V1 security: Defender provider state, Secure Score, fence and isolation", () => {
  const db = admin();
  let orgId: string;
  let owner: TestUser;

  beforeAll(async () => {
    owner = await createTestUser("v1-security-owner");
    orgId = await createOrg(owner, "V1 Security Org");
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
        display_name: "V1",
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
    const findings = async () =>
      (
        await db
          .from("security_findings")
          .select("*")
          .eq("client_id", clientId)
          .eq("source", "defender")
          .order("external_id")
      ).data!;
    const scores = async () =>
      (await db.from("secure_scores").select("*").eq("client_id", clientId).order("score_name"))
        .data!;
    return { clientId, connectionId, reader, sync, findings, scores, sub };
  }

  describe("Defender for Cloud provider state", () => {
    it("stores Microsoft's state beside the workflow and never changes the workflow", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.defender = [assessment(vm("a"), "p1")];
      await c.sync();
      let [f] = await c.findings();
      expect(f).toMatchObject({
        provider_status: "Unhealthy",
        status: "open",
        severity: "high",
        is_current: true,
        retired_at: null,
      });
      expect(f!.provider_identity).toBe(f!.external_id!.toLowerCase());

      // The team accepts the risk; Microsoft then reports the assessment Healthy.
      await db
        .from("security_findings")
        .update({ status: "accepted_risk", assigned_to: owner.id })
        .eq("id", f!.id);
      c.reader.defender = [];
      c.reader.defenderClosed = [closedAssessment(vm("a"), "p1")];
      await c.sync();
      [f] = await c.findings();
      expect(f).toMatchObject({
        provider_status: "Healthy",
        status: "accepted_risk",
        assigned_to: owner.id,
        resolved_at: null,
        is_current: false,
      });
      const { data: hist } = await db
        .from("security_finding_history")
        .select("event_type, from_status, to_status, note")
        .eq("finding_id", f!.id)
        .order("created_at");
      // The test's own workflow update wrote "status_changed" and "assigned"; the sync wrote
      // only Microsoft's state, never a workflow event.
      expect(hist!.map((h) => h.event_type)).toEqual([
        "detected",
        "status_changed",
        "assigned",
        "provider_state",
      ]);
      expect(hist![3]!.note).toBe("Microsoft Defender for Cloud: Unhealthy → Healthy.");

      // Unhealthy again: the record is current again; the workflow still is the team's.
      c.reader.defender = [assessment(vm("a"), "p1")];
      c.reader.defenderClosed = [];
      await c.sync();
      [f] = await c.findings();
      expect(f).toMatchObject({
        provider_status: "Unhealthy",
        status: "accepted_risk",
        is_current: true,
      });
    });

    it("keeps a severity and description Microsoft did not provide as not provided", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      const bare = assessment(vm("a"), "bare");
      bare.properties.metadata = {} as { severity: string };
      c.reader.defender = [bare];
      await c.sync();
      const [f] = await c.findings();
      expect(f!.severity).toBeNull();
      expect(f!.description).toBeNull();
    });

    it("marks not returned only after a complete read and clears it on positive evidence", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.defender = [assessment(vm("a"), "n1")];
      await c.sync();
      c.reader.defender = [];
      c.reader.defenderReason = "result_truncated";
      await c.sync();
      let [f] = await c.findings();
      expect(f!.evidence).not.toHaveProperty("notReturnedSince");
      expect(f!.is_current).toBe(true);
      c.reader.defenderReason = null;
      await c.sync();
      [f] = await c.findings();
      expect(f!.evidence).toHaveProperty("notReturnedSince");
      expect(f!.is_current).toBe(false);
      expect(f!.status).toBe("open");
      // Microsoft reports it Healthy: closed in Microsoft, marker cleared.
      c.reader.defenderClosed = [closedAssessment(vm("a"), "n1")];
      await c.sync();
      [f] = await c.findings();
      expect(f!.evidence).not.toHaveProperty("notReturnedSince");
      expect(f!.provider_status).toBe("Healthy");
    });

    it("keeps distinct long assessment ids apart, and matches a row stored under the old truncated key (CX-V1-05)", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      // Two ids whose first 300 characters are the same.
      const n1 = `${"x".repeat(300)}a`;
      const n2 = `${"x".repeat(300)}b`;
      c.reader.defender = [assessment(vm("a"), n1), assessment(vm("a"), n2)];
      await c.sync();
      let rows = await c.findings();
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((f) => f.dedupe_key)).size).toBe(2);
      for (const f of rows) {
        expect(f.dedupe_key).toMatch(/^defender:sha256:[0-9a-f]{64}$/);
        expect(f.is_current).toBe(true);
      }
      // A row stored before CX-V1-05 carries the truncated key; it is matched by its id.
      const legacy = rows.find((f) => f.external_id!.endsWith(n1))!;
      const truncated = `defender:${legacy.external_id!.toLowerCase()}`.slice(0, 300);
      const set = await db
        .from("security_findings")
        .update({ dedupe_key: truncated })
        .eq("id", legacy.id);
      expect(set.error).toBeNull();
      await c.sync();
      rows = await c.findings();
      expect(rows).toHaveLength(2);
      // Microsoft now reports n1 Healthy and n2 still Unhealthy: each row gets its own state.
      c.reader.defender = [assessment(vm("a"), n2)];
      c.reader.defenderClosed = [closedAssessment(vm("a"), n1)];
      await c.sync();
      rows = await c.findings();
      expect(rows).toHaveLength(2);
      const byName = (n: string) => rows.find((f) => f.external_id!.endsWith(n))!;
      expect(byName(n1)).toMatchObject({ id: legacy.id, provider_status: "Healthy" });
      expect(byName(n1).dedupe_key).toBe(truncated);
      expect(byName(n2).provider_status).toBe("Unhealthy");
    });

    it("a key stored cut to 300 characters never blocks a distinct id equal to its prefix (CX-V1T-02)", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      // `short` is a full assessment id of exactly 291 characters; `long` starts with it.
      const base = assessment(vm("a"), "").id;
      const short = `${"s".repeat(291 - base.length)}`;
      const long = `${short}-longer`;
      expect(assessment(vm("a"), short).id).toHaveLength(291);
      c.reader.defender = [assessment(vm("a"), long)];
      await c.sync();
      // As stored before CX-V1-05: "defender:" and the first 291 characters of the long id.
      const [legacy] = await c.findings();
      const cut = `defender:${legacy!.external_id!.toLowerCase()}`.slice(0, 300);
      expect(cut).toBe(`defender:${assessment(vm("a"), short).id.toLowerCase()}`);
      expect(
        (await db.from("security_findings").update({ dedupe_key: cut }).eq("id", legacy!.id)).error,
      ).toBeNull();
      // Microsoft now also returns the distinct shorter assessment.
      c.reader.defender = [assessment(vm("a"), long), assessment(vm("a"), short)];
      const outcome = await c.sync();
      expect(outcome.capabilityResults.defender?.status).toBe("succeeded");
      const rows = await c.findings();
      expect(rows).toHaveLength(2);
      const added = rows.find((f) => f.id !== legacy!.id)!;
      expect(added.external_id!.toLowerCase()).toBe(assessment(vm("a"), short).id.toLowerCase());
      expect(added.dedupe_key).toMatch(/^defender:sha256:[0-9a-f]{64}$/);
      expect(added.is_current).toBe(true);
      expect(rows.find((f) => f.id === legacy!.id)!.dedupe_key).toBe(cut);
    });

    it("the same holds for ids with characters outside the Basic Multilingual Plane (CX-V1T2-01)", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      // 300 UTF-16 code units but 299 code points: the old cut counted code units.
      const base = assessment(vm("a"), "").id;
      const short = `${"x".repeat(289 - base.length)}\u{1F600}`;
      const shortKey = `defender:${assessment(vm("a"), short).id.toLowerCase()}`;
      expect(shortKey).toHaveLength(300);
      expect([...shortKey]).toHaveLength(299);
      c.reader.defender = [assessment(vm("a"), `${short}-long`)];
      await c.sync();
      const [legacy] = await c.findings();
      const cut = `defender:${legacy!.external_id!.toLowerCase()}`.slice(0, 300);
      expect(cut).toBe(shortKey);
      expect(
        (await db.from("security_findings").update({ dedupe_key: cut }).eq("id", legacy!.id)).error,
      ).toBeNull();
      c.reader.defender = [assessment(vm("a"), `${short}-long`), assessment(vm("a"), short)];
      const outcome = await c.sync();
      expect(outcome.capabilityResults.defender?.status).toBe("succeeded");
      const rows = await c.findings();
      expect(rows).toHaveLength(2);
      const added = rows.find((f) => f.id !== legacy!.id)!;
      expect(added.dedupe_key).toMatch(/^defender:sha256:[0-9a-f]{64}$/);
      expect(added.is_current).toBe(true);
    });

    it("an assessment id longer than 1,000 characters is reported as not stored, and the others are saved (CX-V1T3-01)", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      const first = assessment(vm("a"), `${"x".repeat(1001)}a`);
      const second = assessment(vm("a"), `${"x".repeat(1001)}b`);
      c.reader.defender = [assessment(vm("a"), "ok"), first, second];
      const outcome = await c.sync();
      expect(outcome.capabilityResults.defender?.status).toBe("partial");
      expect(outcome.capabilityResults.defender?.message).toMatch(
        /2 Defender for Cloud assessment\(s\) were not stored: the Microsoft identifier is longer than 1,000 characters/,
      );
      const rows = await c.findings();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.external_id).toMatch(/\/ok$/);
    });

    it("a read with an id that was not stored marks nothing not returned (CX-V1T4-01, I-7)", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.defender = [assessment(vm("a"), "previous")];
      await c.sync();
      c.reader.defender = [assessment(vm("a"), "x".repeat(1001))];
      const partial = await c.sync();
      expect(partial.capabilityResults.defender?.status).toBe("partial");
      let [previous] = await c.findings();
      expect(previous!.evidence).not.toHaveProperty("notReturnedSince");
      expect(previous!.is_current).toBe(true);
      // A later complete read without it still records the absence.
      c.reader.defender = [];
      await c.sync();
      [previous] = await c.findings();
      expect(previous!.evidence).toHaveProperty("notReturnedSince");
      expect(previous!.is_current).toBe(false);
    });

    it("never touches an archived CloudLedger check and lets Defender reuse no archived key", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.defender = [assessment(vm("a"), "k1")];
      await c.sync();
      const [f] = await c.findings();
      // An archived CloudLedger check of the same client (as the V1 migration leaves it).
      const archived = await db
        .from("security_findings")
        .insert({
          organization_id: orgId,
          client_id: c.clientId,
          rule_id: "storage.https_only",
          source: "cloudledger",
          title: "Archived check",
          severity: "medium",
          description: "d",
          dedupe_key: f!.dedupe_key,
          status: "accepted_risk",
          retired_at: new Date().toISOString(),
          retired_reason: "cloudledger_check_retired",
        })
        .select("*")
        .single();
      expect(archived.error).toBeNull();
      expect(archived.data!.is_current).toBe(false);
      await c.sync();
      const after = (
        await db.from("security_findings").select("*").eq("id", archived.data!.id).single()
      ).data!;
      expect(after).toMatchObject({ status: "accepted_risk", provider_status: null });
      expect(after.updated_at).toBe(archived.data!.updated_at);
      // A current CloudLedger check cannot be written any more.
      const current = await db.from("security_findings").insert({
        organization_id: orgId,
        client_id: c.clientId,
        rule_id: "storage.https_only",
        source: "cloudledger",
        title: "New check",
        severity: "medium",
        description: "d",
        dedupe_key: `cl:${randomUUID()}`,
      });
      expect(current.error?.code).toBe("23514");
    });
  });

  describe("Secure Score (P-19)", () => {
    const scoreRow = (
      sub: string,
      current: number | null,
      extra: Record<string, unknown> = {},
    ) => ({
      id: `/subscriptions/${sub}/providers/Microsoft.Security/secureScores/ascScore`,
      type: "Microsoft.Security/secureScores",
      name: "ascScore",
      subscriptionId: sub,
      properties: {
        displayName: "ASC score",
        score: { current, max: 58, percentage: 0.5379 },
        weight: 58,
        ...extra,
      },
    });
    const controlRow = (sub: string, n: string, healthy: number) => ({
      id: `/subscriptions/${sub}/providers/Microsoft.Security/secureScores/ascScore/secureScoreControls/${n}`,
      type: "Microsoft.Security/secureScores/secureScoreControls",
      name: n,
      subscriptionId: sub,
      properties: {
        displayName: `Control ${n}`,
        score: { current: 1.5, max: 4, percentage: 0.375 },
        weight: 7,
        healthyResourceCount: healthy,
        unhealthyResourceCount: 3,
        notApplicableResourceCount: 0,
      },
    });

    it("stores scores and controls as returned and merges controls of a partial read", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.secureScores = [
        scoreRow(c.sub, 31.2),
        controlRow(c.sub, "c1", 4),
        controlRow(c.sub, "c2", 1),
      ];
      const outcome = await c.sync();
      expect(outcome.capabilityResults.secure_score?.status).toBe("succeeded");
      let [s] = await c.scores();
      expect(s).toMatchObject({
        score_name: "ascScore",
        display_name: "ASC score",
        controls_complete: true,
        not_returned_since: null,
      });
      expect(Number(s!.score_current)).toBe(31.2);
      expect(Number(s!.percentage)).toBe(0.5379);
      expect(
        (s!.controls as { externalId: string }[]).map((x) => x.externalId.split("/").pop()),
      ).toEqual(["c1", "c2"]);

      // A partial read returns only c1, changed: c2 is kept as last observed.
      c.reader.secureScores = [scoreRow(c.sub, 33), controlRow(c.sub, "c1", 6)];
      c.reader.secureScoresReason = "result_truncated";
      const partial = await c.sync();
      expect(partial.capabilityResults.secure_score?.status).toBe("partial");
      [s] = await c.scores();
      const controls = s!.controls as { externalId: string; healthy: number }[];
      expect(controls.map((x) => [x.externalId.split("/").pop(), x.healthy])).toEqual([
        ["c1", 6],
        ["c2", 1],
      ]);
      expect(s!.controls_complete).toBe(false);

      // A complete read without the score item marks it not returned; nothing is deleted.
      c.reader.secureScores = [];
      c.reader.secureScoresReason = null;
      await c.sync();
      [s] = await c.scores();
      expect(s!.not_returned_since).toEqual(expect.any(String));
      expect(Number(s!.score_current)).toBe(33);
    });

    it("stores a missing or non-numeric value as not provided, never as zero", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.secureScores = [scoreRow(c.sub, null, { weight: "n/a" })];
      await c.sync();
      const [s] = await c.scores();
      expect(s!.score_current).toBeNull();
      expect(s!.weight).toBeNull();
    });
    // Isolation of `secure_scores` (every role, read and write) is covered by the
    // catalog-driven matrix in authorization-matrix-r3.test.ts, which seeds it.
  });

  describe("worker contract fence", () => {
    it("refuses claims from a worker of another contract version", async () => {
      const wrong = await db.rpc("claim_sync_job", { p_worker: "old", p_contract: 1 });
      expect(wrong.error?.code).toBe("22023");
      const scoped = await db.rpc("claim_sync_job_scoped", {
        p_worker: "old",
        p_connection_id: randomUUID(),
        p_contract: 1,
      });
      expect(scoped.error?.code).toBe("22023");
      // The pre-V1 signature no longer exists in the API schema.
      const sql = rawDb();
      try {
        const rows = await sql`
          select p.proname, pg_get_function_identity_arguments(p.oid) as args, n.nspname
            from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where p.proname in ('claim_sync_job', 'claim_sync_job_scoped')
           order by 1, 2`;
        expect(rows.map((r) => `${r.nspname}.${r.proname}(${r.args})`)).toEqual([
          "public.claim_sync_job(p_worker text, p_contract integer)",
          "public.claim_sync_job_scoped(p_worker text, p_connection_id uuid, p_contract integer)",
        ]);
      } finally {
        await sql.end();
      }
    });
  });
});
