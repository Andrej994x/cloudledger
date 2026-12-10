import { randomUUID } from "node:crypto";
import type { TablesInsert } from "@/types/database";
import { beforeAll, describe, expect, it } from "vitest";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  seedEstate,
  type EstateFixture,
  consentHash,
  consentTransaction,
  type TestUser,
  sessionOf,
} from "./helpers";

/**
 * Remediation B1-W3 regression tests: membership-bound saved views and preferences (F-203),
 * tenant-consistent budget scopes (F-20), server-derived attribution (F-270), assignee
 * eligibility (F-243), parent/organization consistency (O-01) and the consent completion
 * function's actor binding.
 */

const db = admin();

describe("tenant isolation and actor binding", () => {
  let ownerA: TestUser;
  let ownerB: TestUser;
  let orgA: string;
  let orgB: string;
  let a: EstateFixture;
  let a2: EstateFixture;
  let b: EstateFixture;

  beforeAll(async () => {
    ownerA = await createTestUser("iso-owner-a");
    ownerB = await createTestUser("iso-owner-b");
    orgA = await createOrg(ownerA, "Isolation A");
    orgB = await createOrg(ownerB, "Isolation B");
    a = await seedEstate(orgA, "Iso A1");
    a2 = await seedEstate(orgA, "Iso A2");
    b = await seedEstate(orgB, "Iso B1");
  });

  describe("F-203: saved views and preferences end with membership", () => {
    it("a removed member's still-valid session reads and deletes nothing", async () => {
      const member = await createTestUser("iso-viewer");
      await addMember(orgA, member, "viewer");
      const view = await member.client
        .from("saved_views")
        .insert({
          organization_id: orgA,
          user_id: member.id,
          page: "inventory",
          name: "Mine",
          state: { q: "TEST_ONLY_secret_search" },
        })
        .select("id")
        .single();
      expect(view.error).toBeNull();
      const pref = await member.client.from("notification_preferences").insert({
        organization_id: orgA,
        user_id: member.id,
        category: "sync_failed",
        email: true,
      });
      expect(pref.error).toBeNull();
      // Current member: own rows visible; another member cannot see them.
      expect((await member.client.from("saved_views").select("id")).data).toHaveLength(1);
      expect(
        (await ownerA.client.from("saved_views").select("id").eq("id", view.data!.id)).data,
      ).toEqual([]);

      await db
        .from("organization_members")
        .delete()
        .eq("organization_id", orgA)
        .eq("user_id", member.id);

      expect((await member.client.from("saved_views").select("id")).data).toEqual([]);
      expect(
        (await member.client.from("notification_preferences").select("category")).data,
      ).toEqual([]);
      const del = await member.client
        .from("saved_views")
        .delete()
        .eq("id", view.data!.id)
        .select("id");
      expect(del.data ?? []).toEqual([]);

      // Removal also cleared the rows, so a re-invitation starts clean.
      await addMember(orgA, member, "viewer");
      expect((await member.client.from("saved_views").select("id")).data).toEqual([]);
    });
  });

  describe("F-20: budget scopes", () => {
    const budget = (extra: Record<string, unknown>) =>
      ({
        organization_id: orgA,
        name: `Budget ${randomUUID().slice(0, 4)}`,
        amount: 100,
        currency: "EUR",
        created_by: ownerA.id,
        ...extra,
      }) as TablesInsert<"budgets">;

    it("rejects foreign or irrelevant references for every scope", async () => {
      const env = await db
        .from("environments")
        .select("id")
        .eq("organization_id", orgA)
        .limit(1)
        .single();
      const bad = [
        // F-20 reproduction: environment scope, null client, foreign subscription and project.
        {
          scope_type: "environment",
          environment_id: env.data!.id,
          subscription_id: b.subscriptionId,
          project_id: b.projectId,
        },
        // Environment scope with an own project is also not a valid environment budget.
        { scope_type: "environment", environment_id: env.data!.id, project_id: a.projectId },
        { scope_type: "subscription", client_id: a.clientId, subscription_id: b.subscriptionId },
        {
          scope_type: "subscription",
          client_id: a.clientId,
          subscription_id: a.subscriptionId,
          project_id: a.projectId,
        },
        { scope_type: "project", client_id: a.clientId, project_id: b.projectId },
        { scope_type: "project", client_id: a.clientId, project_id: randomUUID() },
        { scope_type: "client", client_id: b.clientId },
      ];
      for (const extra of bad) {
        const res = await ownerA.client.from("budgets").insert(budget(extra)).select("id");
        expect(res.error, JSON.stringify(extra)).not.toBeNull();
      }
    });

    it("accepts valid budgets of every scope", async () => {
      const env = await db
        .from("environments")
        .select("id")
        .eq("organization_id", orgA)
        .limit(1)
        .single();
      const good = [
        { scope_type: "organization" },
        { scope_type: "client", client_id: a.clientId },
        { scope_type: "subscription", client_id: a.clientId, subscription_id: a.subscriptionId },
        { scope_type: "project", client_id: a.clientId, project_id: a.projectId },
        { scope_type: "environment", environment_id: env.data!.id },
        { scope_type: "environment", environment_id: env.data!.id, client_id: a.clientId },
      ];
      for (const extra of good) {
        const res = await ownerA.client.from("budgets").insert(budget(extra)).select("id");
        expect(res.error, JSON.stringify(extra)).toBeNull();
      }
    });
  });

  describe("F-270: attribution is derived from the session", () => {
    it("governance updated_by is always the actor", async () => {
      const { data: policy } = await db
        .from("governance_policies")
        .select("id")
        .eq("organization_id", orgA)
        .is("client_id", null)
        .single();
      const res = await ownerA.client
        .from("governance_policies")
        .update({ required_tags: ["owner"], updated_by: ownerB.id })
        .eq("id", policy!.id)
        .select("updated_by")
        .single();
      expect(res.error).toBeNull();
      expect(res.data!.updated_by).toBe(ownerA.id);
    });

    it("an invitation cannot be created as already accepted by someone", async () => {
      const res = await ownerA.client.from("organization_invitations").insert({
        organization_id: orgA,
        email: `x-${randomUUID().slice(0, 6)}@cloudledger.test`,
        role: "viewer",
        token_hash: randomUUID().replace(/-/g, "").padEnd(64, "0"),
        invited_by: ownerA.id,
        accepted_by: ownerB.id,
      });
      expect(res.error).not.toBeNull();
    });
  });

  describe("F-243: assignees must be eligible members", () => {
    it("rejects non-members and members without access to the client; accepts eligible members", async () => {
      const restricted = await createTestUser("iso-restricted");
      await addMember(orgA, restricted, "cloud_engineer", "restricted", [a2.clientId]);
      const eligible = await createTestUser("iso-eligible");
      await addMember(orgA, eligible, "cloud_engineer");

      for (const assignee of [ownerB.id, restricted.id, randomUUID()]) {
        const f = await ownerA.client
          .from("security_findings")
          .update({ assigned_to: assignee })
          .eq("id", a.findingId)
          .select("id");
        expect(f.error, assignee).not.toBeNull();
        const r = await ownerA.client
          .from("recommendations")
          .update({ assigned_to: assignee })
          .eq("id", a.recommendationId)
          .select("id");
        expect(r.error, assignee).not.toBeNull();
      }
      const ok = await ownerA.client
        .from("security_findings")
        .update({ assigned_to: eligible.id })
        .eq("id", a.findingId)
        .select("assigned_to")
        .single();
      expect(ok.data?.assigned_to).toBe(eligible.id);

      // Removing the member clears the assignment.
      await db
        .from("organization_members")
        .delete()
        .eq("organization_id", orgA)
        .eq("user_id", eligible.id);
      const { data } = await db
        .from("security_findings")
        .select("assigned_to")
        .eq("id", a.findingId)
        .single();
      expect(data!.assigned_to).toBeNull();
    });
  });

  describe("O-01: child rows stay within their parent's organization", () => {
    it("rejects job events, budget alerts and changes pointing to another organization", async () => {
      const jobB = await db
        .from("sync_jobs")
        .insert({
          organization_id: orgB,
          client_id: b.clientId,
          connection_id: b.connectionId,
          kind: "full",
          trigger: "manual",
          status: "succeeded",
        })
        .select("id")
        .single();
      if (jobB.error) throw jobB.error;
      const ev = await db
        .from("sync_job_events")
        .insert({ organization_id: orgA, job_id: jobB.data.id, level: "info", message: "x" });
      expect(ev.error?.code).toBe("23503");

      const change = await db.from("resource_changes").insert({
        organization_id: orgA,
        client_id: a.clientId,
        resource_id: a.resourceId,
        resource_name: "vm",
        change_type: "config_changed",
        summary: "x",
        source: "sync",
        sync_job_id: jobB.data.id,
      } as never);
      expect(change.error?.code).toBe("23503");

      const budgetB = await db
        .from("budgets")
        .insert({
          organization_id: orgB,
          scope_type: "organization",
          name: "B budget",
          amount: 10,
          currency: "EUR",
        })
        .select("id")
        .single();
      if (budgetB.error) throw budgetB.error;
      const alert = await db.from("budget_alerts").insert({
        organization_id: orgA,
        budget_id: budgetB.data.id,
        period_start: "2026-12-01",
        threshold: 80,
        actual_amount: 1,
        currency: "EUR",
      } as never);
      expect(alert.error?.code).toBe("23503");
    });
  });

  describe("consent completion binds the actor (F-242 pattern)", () => {
    it("is refused for a removed actor and not callable by users", async () => {
      const manager = await createTestUser("iso-consent");
      await addMember(orgA, manager, "admin");
      const started = await manager.client.rpc("start_consent_connection", {
        p_client: a.clientId,
        p_display_name: "Consent",
        p_application_id: randomUUID(),
      });
      expect(started.error).toBeNull();
      const sub = randomUUID();
      const tx = await consentTransaction(started.data!, manager.id, {
        tenantId: randomUUID(),
        subscriptions: [sub],
      });
      const args = {
        p_state_hash: consentHash(tx.consentState!),
        p_actor: manager.id,
        p_session_id: sessionOf(manager.id),
        p_subscription_ids: [sub],
        p_status_message: "x",
      };
      expect((await manager.client.rpc("complete_consent_connection", args)).error).not.toBeNull();
      await db
        .from("organization_members")
        .delete()
        .eq("organization_id", orgA)
        .eq("user_id", manager.id);
      const res = await db.rpc("complete_consent_connection", args);
      expect(res.error?.code).toBe("42501");
      const { data } = await db
        .from("cloud_connections")
        .select("external_tenant_id")
        .eq("id", started.data!)
        .single();
      expect(data!.external_tenant_id).toBeNull();
    });

    it("records the validation with an audit event attributed to the actor", async () => {
      const started = await ownerA.client.rpc("start_consent_connection", {
        p_client: a.clientId,
        p_display_name: "Consent ok",
        p_application_id: randomUUID(),
      });
      const tenant = randomUUID();
      const subject = randomUUID();
      const subs = [randomUUID(), randomUUID(), randomUUID()];
      const tx = await consentTransaction(started.data!, ownerA.id, {
        tenantId: tenant.toUpperCase(),
        subscriptions: subs,
        subject,
      });
      const res = await db.rpc("complete_consent_connection", {
        p_state_hash: consentHash(tx.consentState!),
        p_actor: ownerA.id,
        p_session_id: sessionOf(ownerA.id),
        p_subscription_ids: subs,
        p_status_message: null as unknown as string,
      });
      expect(res.error).toBeNull();
      const { data: conn } = await db
        .from("cloud_connections")
        .select("external_tenant_id, last_validated_at, consent_verified_at, status")
        .eq("id", started.data!)
        .single();
      expect(conn!.external_tenant_id).toBe(tenant);
      expect(conn!.last_validated_at).not.toBeNull();
      expect(conn!.consent_verified_at).not.toBeNull();
      const { data: audit } = await db
        .from("audit_logs")
        .select("actor_id, metadata")
        .eq("target_id", started.data!)
        .eq("action", "connection.validated");
      expect(audit).toEqual([
        {
          actor_id: ownerA.id,
          metadata: {
            auth_method: "multi_tenant_consent",
            subscriptions: 3,
            tenant_id: tenant,
            verified_by_object_id: subject,
          },
        },
      ]);
    });
  });
});
