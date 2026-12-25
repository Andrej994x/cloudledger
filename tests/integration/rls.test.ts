/**
 * Row Level Security and authorization integration tests.
 *
 * Runs against the local Supabase stack through the public Data API with real user JWTs,
 * exactly like the application. Two independent organizations and every role are used to
 * prove that unauthorized cross-tenant reads and writes fail.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  addMember,
  admin,
  anon,
  createOrg,
  createTestUser,
  seedEstate,
  type EstateFixture,
  type TestUser,
} from "./helpers";

let ownerA: TestUser;
let adminA: TestUser;
let engineerA: TestUser;
let financeA: TestUser;
let securityA: TestUser;
let viewerA: TestUser;
let restrictedA: TestUser;
let ownerB: TestUser;
let orgA: string;
let orgB: string;
let a1: EstateFixture;
let a2: EstateFixture;
let b1: EstateFixture;

beforeAll(async () => {
  [ownerA, adminA, engineerA, financeA, securityA, viewerA, restrictedA, ownerB] =
    await Promise.all([
      createTestUser("owner-a"),
      createTestUser("admin-a"),
      createTestUser("engineer-a"),
      createTestUser("finance-a"),
      createTestUser("security-a"),
      createTestUser("viewer-a"),
      createTestUser("restricted-a"),
      createTestUser("owner-b"),
    ]);
  orgA = await createOrg(ownerA, "Alpha MSP");
  orgB = await createOrg(ownerB, "Bravo IT");
  a1 = await seedEstate(orgA, "Alpha Client One");
  a2 = await seedEstate(orgA, "Alpha Client Two");
  b1 = await seedEstate(orgB, "Bravo Client");
  await addMember(orgA, adminA, "admin");
  await addMember(orgA, engineerA, "cloud_engineer");
  await addMember(orgA, financeA, "finance");
  await addMember(orgA, securityA, "security_analyst");
  await addMember(orgA, viewerA, "viewer");
  await addMember(orgA, restrictedA, "viewer", "restricted", [a1.clientId]);
});

const tenantTables = [
  "organizations",
  "clients",
  "cloud_connections",
  "cloud_subscriptions",
  "resources",
  "cost_records",
  "security_findings",
  "recommendations",
  "audit_logs",
  "projects",
] as const;

describe("anonymous access", () => {
  it.each(tenantTables)("anon cannot read %s", async (table) => {
    const { data, error } = await anon().from(table).select("*").limit(1);
    // No grants exist for anon: PostgREST returns a permission error, never rows.
    expect(data ?? []).toHaveLength(0);
    expect(error).not.toBeNull();
  });

  it("anon cannot call application RPCs", async () => {
    const { error } = await anon().rpc("create_organization", {
      p_name: "Nope",
      p_type: "msp",
      p_is_demo: false,
    });
    expect(error).not.toBeNull();
  });
});

describe("cross-organization isolation", () => {
  it("each owner sees only their own organization", async () => {
    const { data: a } = await ownerA.client.from("organizations").select("id");
    const { data: b } = await ownerB.client.from("organizations").select("id");
    expect(a?.map((o) => o.id)).toEqual([orgA]);
    expect(b?.map((o) => o.id)).toEqual([orgB]);
  });

  it.each([
    "clients",
    "resources",
    "cost_records",
    "security_findings",
    "recommendations",
    "cloud_connections",
  ] as const)("owner B cannot read organization A rows in %s", async (table) => {
    const { data, error } = await ownerB.client.from(table).select("organization_id");
    expect(error).toBeNull();
    expect((data ?? []).every((row) => row.organization_id === orgB)).toBe(true);
    expect((data ?? []).length).toBeGreaterThan(0);
  });

  it("owner B cannot fetch an organization A resource by id (IDOR)", async () => {
    const { data } = await ownerB.client.from("resources").select("id").eq("id", a1.resourceId);
    expect(data).toEqual([]);
  });

  it("owner B cannot insert a client into organization A", async () => {
    const { error } = await ownerB.client
      .from("clients")
      .insert({ organization_id: orgA, name: "Injected", created_by: ownerB.id });
    expect(error).not.toBeNull();
  });

  it("owner B cannot update organization A data", async () => {
    const { data } = await ownerB.client
      .from("security_findings")
      .update({ status: "resolved" })
      .eq("id", a1.findingId)
      .select("id");
    expect(data ?? []).toEqual([]);
    const { data: check } = await admin()
      .from("security_findings")
      .select("status")
      .eq("id", a1.findingId)
      .single();
    expect(check?.status).toBe("open");
  });

  it("cross-tenant references are rejected by composite foreign keys", async () => {
    // Owner B may manage budgets in B, but cannot point a budget at A's subscription.
    const { error } = await ownerB.client.from("budgets").insert({
      organization_id: orgB,
      client_id: b1.clientId,
      scope_type: "subscription",
      subscription_id: a1.subscriptionId,
      name: "Sneaky",
      amount: 100,
      currency: "EUR",
      created_by: ownerB.id,
    });
    expect(error).not.toBeNull();
  });

  it("cannot classify into another client's project", async () => {
    const { error } = await ownerA.client
      .from("resources")
      .update({ project_id: b1.projectId })
      .eq("id", a1.resourceId);
    expect(error).not.toBeNull();
  });

  it("aggregate RPCs respect RLS", async () => {
    const { data } = await ownerB.client.rpc("cost_summary", {
      p_org: orgA,
      p_from: "2000-01-01",
      p_to: "2100-01-01",
      p_group: "client",
    });
    expect(data ?? []).toEqual([]);
    const { data: own } = await ownerA.client.rpc("cost_summary", {
      p_org: orgA,
      p_from: "2000-01-01",
      p_to: "2100-01-01",
      p_group: "client",
    });
    expect((own ?? []).length).toBe(2);
  });
});

describe("ownership fields are immutable", () => {
  it("cannot move a client to another organization", async () => {
    // organization_id is not in the column grant list, so the update is rejected outright.
    const { error } = await ownerA.client
      .from("clients")
      .update({ organization_id: orgB } as never)
      .eq("id", a1.clientId);
    expect(error).not.toBeNull();
  });

  it("the immutability trigger also blocks privileged moves", async () => {
    const { error } = await admin()
      .from("clients")
      .update({ organization_id: orgB })
      .eq("id", a1.clientId);
    expect(error?.message).toMatch(/immutable/);
  });
});

describe("client-level access restrictions", () => {
  it("restricted member sees only assigned clients", async () => {
    const { data } = await restrictedA.client.from("clients").select("id");
    expect(data?.map((c) => c.id)).toEqual([a1.clientId]);
  });

  it("restricted member cannot read resources of unassigned clients", async () => {
    const { data } = await restrictedA.client.from("resources").select("client_id");
    expect(new Set(data?.map((r) => r.client_id))).toEqual(new Set([a1.clientId]));
  });

  it("restricted member cannot see organization-wide budgets", async () => {
    await admin().from("budgets").insert({
      organization_id: orgA,
      scope_type: "organization",
      name: "Org budget",
      amount: 10000,
      currency: "EUR",
    });
    const { data: restricted } = await restrictedA.client
      .from("budgets")
      .select("id")
      .eq("scope_type", "organization");
    const { data: viewer } = await viewerA.client
      .from("budgets")
      .select("id")
      .eq("scope_type", "organization");
    expect(restricted).toEqual([]);
    expect((viewer ?? []).length).toBe(1);
  });

  it("restricted member cannot generate a report for an unassigned client", async () => {
    const { error } = await restrictedA.client.from("reports").insert({
      organization_id: orgA,
      client_id: a2.clientId,
      report_type: "client_infrastructure",
      date_from: "2026-11-01",
      date_to: "2026-11-30",
      generated_by: restrictedA.id,
    });
    expect(error).not.toBeNull();
  });
});

describe("role permissions", () => {
  it("current_permissions reflects the role matrix", async () => {
    const { data: finance } = await financeA.client.rpc("current_permissions", { p_org: orgA });
    expect(finance).toContain("costs.view");
    expect(finance).not.toContain("security.view");
    const { data: outsider } = await ownerB.client.rpc("current_permissions", { p_org: orgA });
    expect(outsider).toEqual([]);
  });

  it("finance can read costs but not security findings", async () => {
    const { data: costs } = await financeA.client.from("cost_records").select("id");
    const { data: findings } = await financeA.client.from("security_findings").select("id");
    expect((costs ?? []).length).toBeGreaterThan(0);
    expect(findings).toEqual([]);
  });

  it("finance cannot read credentials through any interface", async () => {
    const { error: rpcError } = await financeA.client.rpc("get_connection_credential", {
      p_connection_id: a1.connectionId,
    });
    expect(rpcError).not.toBeNull();
    const { error: schemaError } = await financeA.client
      .schema("private" as never)
      .from("cloud_credentials" as never)
      .select("*");
    expect(schemaError).not.toBeNull();
  });

  it("security analyst cannot read costs", async () => {
    const { data } = await securityA.client.from("cost_records").select("id");
    expect(data).toEqual([]);
  });

  it("viewer cannot write", async () => {
    const insert = await viewerA.client
      .from("clients")
      .insert({ organization_id: orgA, name: "Viewer client", created_by: viewerA.id });
    expect(insert.error).not.toBeNull();
    const { data } = await viewerA.client
      .from("security_findings")
      .update({ status: "acknowledged" })
      .eq("id", a1.findingId)
      .select("id");
    expect(data ?? []).toEqual([]);
  });

  it("security analyst can acknowledge a finding and history + audit are recorded", async () => {
    const { data, error } = await securityA.client
      .from("security_findings")
      .update({ status: "acknowledged" })
      .eq("id", a2.findingId)
      .select("status")
      .single();
    expect(error).toBeNull();
    expect(data?.status).toBe("acknowledged");
    const { data: history } = await ownerA.client
      .from("security_finding_history")
      .select("event_type, from_status, to_status, actor_id")
      .eq("finding_id", a2.findingId);
    expect(history).toContainEqual({
      event_type: "status_changed",
      from_status: "open",
      to_status: "acknowledged",
      actor_id: securityA.id,
    });
    const { data: audit } = await ownerA.client
      .from("audit_logs")
      .select("action, actor_id")
      .eq("target_id", a2.findingId);
    expect(audit).toContainEqual({ action: "finding.status_changed", actor_id: securityA.id });
  });

  it("users cannot forge history entries", async () => {
    const { error } = await securityA.client.from("security_finding_history").insert({
      organization_id: orgA,
      client_id: a2.clientId,
      finding_id: a2.findingId,
      event_type: "status_changed",
      from_status: "open",
      to_status: "resolved",
      actor_id: securityA.id,
    });
    expect(error).not.toBeNull();
  });

  it("engineer can request a sync, viewer cannot, and duplicates are coalesced", async () => {
    const first = await engineerA.client.rpc("request_sync", {
      p_connection_id: a1.connectionId,
      p_kind: "full",
    });
    const second = await engineerA.client.rpc("request_sync", {
      p_connection_id: a1.connectionId,
      p_kind: "full",
    });
    expect(first.error).toBeNull();
    expect(second.data).toBe(first.data);
    const denied = await viewerA.client.rpc("request_sync", {
      p_connection_id: a1.connectionId,
      p_kind: "full",
    });
    expect(denied.error).not.toBeNull();
    const crossTenant = await ownerB.client.rpc("request_sync", {
      p_connection_id: a1.connectionId,
      p_kind: "full",
    });
    expect(crossTenant.error).not.toBeNull();
  });
});

describe("access taken away while a member is signed in", () => {
  // The next request of the same session. What an open page already shows is CX-J-01
  // (docs/progress/UI_UX_BACKLOG.md).
  it("a role, a client and the membership stop counting with the next read", async () => {
    const member = await createTestUser("access-changes");
    await addMember(orgA, member, "cloud_engineer", "restricted", [a1.clientId, a2.clientId]);
    const rows = async (table: "resources" | "cost_records" | "security_findings") => {
      const { data, error } = await member.client.from(table).select("client_id");
      expect(error, table).toBeNull();
      return [...new Set(data!.map((r) => r.client_id))].sort();
    };
    const both = [a1.clientId, a2.clientId].sort();
    expect(await rows("resources")).toEqual(both);
    expect(await rows("cost_records")).toEqual(both);
    expect(await rows("security_findings")).toEqual(both);

    const { error: clientError } = await ownerA.client
      .from("client_members")
      .delete()
      .eq("client_id", a2.clientId)
      .eq("user_id", member.id);
    expect(clientError).toBeNull();
    expect(await rows("resources")).toEqual([a1.clientId]);
    expect(await rows("security_findings")).toEqual([a1.clientId]);

    // Finance reads costs, but no security findings.
    const membership = () => ({ organization_id: orgA, user_id: member.id });
    const { error: roleError } = await ownerA.client
      .from("organization_members")
      .update({ role: "finance" })
      .match(membership());
    expect(roleError).toBeNull();
    expect(await rows("security_findings")).toEqual([]);
    expect(await rows("cost_records")).toEqual([a1.clientId]);

    const { error: removeError } = await ownerA.client
      .from("organization_members")
      .delete()
      .match(membership());
    expect(removeError).toBeNull();
    expect(await rows("resources")).toEqual([]);
    expect(await rows("cost_records")).toEqual([]);
  });
});

describe("membership and privilege escalation", () => {
  it("members cannot elevate their own role", async () => {
    const { data } = await engineerA.client
      .from("organization_members")
      .update({ role: "owner" })
      .eq("user_id", engineerA.id)
      .select("role");
    expect(data ?? []).toEqual([]);
  });

  it("administrators cannot change roles", async () => {
    const { data } = await adminA.client
      .from("organization_members")
      .update({ role: "admin" })
      .eq("user_id", viewerA.id)
      .select("role");
    expect(data ?? []).toEqual([]);
  });

  it("owners cannot change their own role", async () => {
    const { error } = await ownerA.client
      .from("organization_members")
      .update({ role: "viewer" })
      .eq("user_id", ownerA.id)
      .eq("organization_id", orgA);
    expect(error?.message).toMatch(/own role/);
  });

  it("the last owner cannot leave the organization", async () => {
    const { error } = await ownerB.client
      .from("organization_members")
      .delete()
      .eq("user_id", ownerB.id)
      .eq("organization_id", orgB);
    expect(error?.message).toMatch(/at least one owner/);
  });

  it("owners can change another member's role and it is audited", async () => {
    const { error } = await ownerA.client
      .from("organization_members")
      .update({ role: "cloud_engineer" })
      .eq("user_id", viewerA.id)
      .eq("organization_id", orgA);
    expect(error).toBeNull();
    const { data: audit } = await ownerA.client
      .from("audit_logs")
      .select("action")
      .eq("organization_id", orgA)
      .eq("action", "member.updated");
    expect((audit ?? []).length).toBeGreaterThan(0);
    await ownerA.client
      .from("organization_members")
      .update({ role: "viewer" })
      .eq("user_id", viewerA.id)
      .eq("organization_id", orgA);
  });
});

describe("audit log integrity", () => {
  it("audit records cannot be modified or deleted by owners", async () => {
    const { data: rows } = await ownerA.client.from("audit_logs").select("id").limit(1);
    const id = rows?.[0]?.id;
    expect(id).toBeDefined();
    const upd = await ownerA.client.from("audit_logs").update({ action: "x.y" }).eq("id", id!);
    const del = await ownerA.client.from("audit_logs").delete().eq("id", id!);
    const ins = await ownerA.client.from("audit_logs").insert({
      organization_id: orgA,
      actor_label: "forged",
      action: "client.created",
      target_type: "client",
    });
    expect(upd.error).not.toBeNull();
    expect(del.error).not.toBeNull();
    expect(ins.error).not.toBeNull();
  });

  it("non-privileged roles cannot read the audit log", async () => {
    const { data } = await viewerA.client.from("audit_logs").select("id");
    expect(data).toEqual([]);
  });

  it("members cannot write audit events directly (F-09)", async () => {
    // The former caller-chosen event RPC is gone; every event is written by its operation.
    const forged = await ownerA.client.rpc(
      "record_audit_event" as never,
      {
        p_org: orgA,
        p_action: "connection.credentials_revoked",
        p_target_type: "connection",
        p_target_id: a1.connectionId,
      } as never,
    );
    expect(forged.error).not.toBeNull();
    const insert = await ownerA.client.from("audit_logs").insert({
      organization_id: orgA,
      action: "connection.credentials_revoked",
      target_type: "connection",
      target_id: a1.connectionId,
      actor_label: "forged",
    });
    expect(insert.error).not.toBeNull();
    const { count } = await admin()
      .from("audit_logs")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgA)
      .eq("action", "connection.credentials_revoked")
      .eq("target_id", a1.connectionId);
    expect(count).toBe(0);
  });
});

describe("demo and real data isolation", () => {
  it("synthetic connections are rejected in real organizations", async () => {
    await expect(seedEstate(orgA, "Fake synthetic", true)).rejects.toBeTruthy();
  });

  it("real connections are rejected in demo organizations and synthetic data cannot sync", async () => {
    const demoOwner = await createTestUser("demo-owner");
    const demoOrg = await createOrg(demoOwner, "Demo workspace", true);
    await expect(seedEstate(demoOrg, "Real in demo", false)).rejects.toBeTruthy();
    const demo = await seedEstate(demoOrg, "Synthetic client", true);
    const { error } = await demoOwner.client.rpc("request_sync", {
      p_connection_id: demo.connectionId,
      p_kind: "full",
    });
    expect(error?.message).toMatch(/Synthetic/);
    // No credential can be stored for a synthetic connection, not even by its owner.
    const cred = await demoOwner.client.rpc("replace_connection_credential", {
      p_connection_id: demo.connectionId,
      p_key_version: 1,
      p_iv: "x",
      p_auth_tag: "y",
      p_ciphertext: "z",
    });
    expect(cred.error?.code).toBe("42501");
    // A second demo workspace for the same user is refused.
    const again = await demoOwner.client.rpc("create_organization", {
      p_name: "Second demo",
      p_is_demo: true,
      p_type: "msp",
    });
    expect(again.error).not.toBeNull();
  });
});

describe("invitations", () => {
  it("accepting requires the invited email and a valid token", async () => {
    const invitee = await createTestUser("invitee");
    const stranger = await createTestUser("stranger");
    const token = `TEST_ONLY_invitation_${crypto.randomUUID()}`;
    const { createHash } = await import("node:crypto");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const { error } = await ownerA.client.from("organization_invitations").insert({
      organization_id: orgA,
      email: invitee.email,
      role: "viewer",
      client_access: "restricted",
      client_ids: [a2.clientId],
      token_hash: tokenHash,
      invited_by: ownerA.id,
    });
    expect(error).toBeNull();
    // Even the inviting owner cannot read token hashes back.
    const leak = await ownerA.client.from("organization_invitations").select("token_hash");
    expect(leak.error).not.toBeNull();
    const listed = await ownerA.client.from("organization_invitations").select("id, email");
    expect(listed.error).toBeNull();

    const accept = async (c: typeof invitee.client, t: string) =>
      (await c.rpc("accept_invitation", { p_token: t }).single()).data;
    expect((await accept(stranger.client, token))?.outcome).toBe("wrong_account");
    expect((await accept(invitee.client, "nope"))?.outcome).toBe("invalid");
    expect(await accept(invitee.client, token)).toEqual({
      outcome: "accepted",
      organization_id: orgA,
    });
    expect((await accept(invitee.client, token))?.outcome).toBe("already_accepted");

    const { data: clients } = await invitee.client.from("clients").select("id");
    expect(clients?.map((c) => c.id)).toEqual([a2.clientId]);
  });

  it("non-owners cannot create invitations", async () => {
    const { error } = await adminA.client.from("organization_invitations").insert({
      organization_id: orgA,
      email: "x@cloudledger.test",
      role: "owner",
      token_hash: "a".repeat(64),
      invited_by: adminA.id,
    });
    expect(error).not.toBeNull();
  });
});

describe("worker and system functions", () => {
  it("are not callable by authenticated users", async () => {
    const claim = await ownerA.client.rpc("claim_sync_job", { p_worker: "evil", p_contract: 2 });
    const notify = await ownerA.client.rpc("create_notification", {
      p_org: orgA,
      p_client: a1.clientId,
      p_category: "sync_failed",
      p_severity: "high",
      p_title: "x",
      p_body: "x",
      p_link: "/x",
      p_dedupe_key: "x",
      p_permission: "org.view",
    });
    expect(claim.error).not.toBeNull();
    expect(notify.error).not.toBeNull();
  });

  it("notifications are fanned out by permission and deduplicated", async () => {
    const args = {
      p_org: orgA,
      p_client: a2.clientId,
      p_category: "security_finding",
      p_severity: "high",
      p_title: "New high finding",
      p_body: "HTTPS-only disabled",
      p_link: `/security?finding=${a2.findingId}`,
      p_dedupe_key: `finding:${a2.findingId}`,
      p_permission: "security.view",
    };
    const first = await admin().rpc("create_notification", args);
    const second = await admin().rpc("create_notification", args);
    // owner, admin, engineer, security analyst, viewer and the invitee restricted to A2 —
    // not finance (no security.view) and not the member restricted to A1.
    expect(first.data).toBe(6);
    const { data: restrictedNotes } = await restrictedA.client.from("notifications").select("id");
    expect(restrictedNotes).toEqual([]);
    expect(second.data).toBe(0);
    const { data: financeNotes } = await financeA.client.from("notifications").select("id");
    expect(financeNotes).toEqual([]);
    const { data: own } = await securityA.client.from("notifications").select("id, read_at");
    expect(own).toHaveLength(1);
    const { error } = await securityA.client
      .from("notifications")
      .update({ read_at: new Date().toISOString() })
      .eq("id", own![0]!.id);
    expect(error).toBeNull();
  });
});
