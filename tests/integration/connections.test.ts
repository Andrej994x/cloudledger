import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  seedEstate,
  type EstateFixture,
  type TestUser,
} from "./helpers";

/** Authorization the connection wizard relies on before it touches the credential vault. */
describe("connection management authorization", () => {
  let owner: TestUser;
  let viewer: TestUser;
  let restrictedAdmin: TestUser;
  let outsider: TestUser;
  let orgId: string;
  let a: EstateFixture;
  let b: EstateFixture;

  beforeAll(async () => {
    owner = await createTestUser("conn-owner");
    viewer = await createTestUser("conn-viewer");
    restrictedAdmin = await createTestUser("conn-admin");
    outsider = await createTestUser("conn-outsider");
    orgId = await createOrg(owner, "Connections Org");
    a = await seedEstate(orgId, "Client A");
    b = await seedEstate(orgId, "Client B");
    await addMember(orgId, viewer, "viewer");
    await addMember(orgId, restrictedAdmin, "admin", "restricted", [a.clientId]);
    await createOrg(outsider, "Outsider Org");
  });

  const canManage = (u: TestUser, id: string) =>
    u.client.rpc("can_manage_connection", { p_connection_id: id }).then((r) => r.data);

  it("owners can manage connections", async () => {
    expect(await canManage(owner, a.connectionId)).toBe(true);
  });

  it("viewers and outsiders cannot", async () => {
    expect(await canManage(viewer, a.connectionId)).toBe(false);
    expect(await canManage(outsider, a.connectionId)).toBe(false);
  });

  it("client-restricted admins can only manage their clients' connections", async () => {
    expect(await canManage(restrictedAdmin, a.connectionId)).toBe(true);
    expect(await canManage(restrictedAdmin, b.connectionId)).toBe(false);
  });

  it("unknown ids are not manageable and anonymous callers are refused", async () => {
    expect(await canManage(owner, randomUUID())).toBe(false);
    const { createClient } = await import("@supabase/supabase-js");
    const anon = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
      { auth: { persistSession: false } },
    );
    const { error } = await anon.rpc("can_manage_connection", { p_connection_id: a.connectionId });
    expect(error).not.toBeNull();
  });

  it("synthetic demo connections are never manageable", async () => {
    const demoOwner = await createTestUser("conn-demo");
    const demoOrg = await createOrg(demoOwner, "Demo", true);
    const demo = await seedEstate(demoOrg, "Synthetic", true);
    expect(await canManage(demoOwner, demo.connectionId)).toBe(false);
  });

  it("only users with connections.manage can create a pending connection", async () => {
    const row = (u: TestUser) => ({
      organization_id: orgId,
      client_id: a.clientId,
      provider: "azure",
      display_name: "Wizard test",
      auth_method: "service_principal",
      external_tenant_id: randomUUID(),
      application_id: randomUUID(),
      status: "pending",
      created_by: u.id,
    });
    const denied = await viewer.client.from("cloud_connections").insert(row(viewer)).select("id");
    expect(denied.error).not.toBeNull();
    const deniedOtherClient = await restrictedAdmin.client
      .from("cloud_connections")
      .insert({ ...row(restrictedAdmin), client_id: b.clientId })
      .select("id");
    expect(deniedOtherClient.error).not.toBeNull();
    // Users cannot create a connection that claims to be active or impersonates the creator.
    const forged = await owner.client
      .from("cloud_connections")
      .insert({ ...row(owner), status: "active" })
      .select("id");
    expect(forged.error).not.toBeNull();
    const ok = await restrictedAdmin.client
      .from("cloud_connections")
      .insert(row(restrictedAdmin))
      .select("id")
      .single();
    expect(ok.error).toBeNull();
    // ... and cannot change identity fields afterwards (tenant id is set by the server only).
    const tamper = await restrictedAdmin.client
      .from("cloud_connections")
      .update({ external_tenant_id: randomUUID() })
      .eq("id", ok.data!.id)
      .select("id");
    expect(tamper.error).not.toBeNull();
    await admin().from("cloud_connections").delete().eq("id", ok.data!.id);
  });

  it("users never read stored credentials", async () => {
    const { error } = await owner.client.rpc("get_connection_credential", {
      p_connection_id: a.connectionId,
    });
    expect(error).not.toBeNull();
  });

  describe("monitored subscriptions", () => {
    const setSelected = (u: TestUser, id: string, selected: boolean) =>
      u.client
        .from("cloud_subscriptions")
        .update({ is_selected: selected })
        .eq("id", id)
        .select("id, is_selected");

    it("members with connections.manage can exclude and re-include a subscription", async () => {
      const off = await setSelected(owner, a.subscriptionId, false);
      expect(off.error).toBeNull();
      expect(off.data).toEqual([{ id: a.subscriptionId, is_selected: false }]);
      const on = await setSelected(owner, a.subscriptionId, true);
      expect(on.data).toEqual([{ id: a.subscriptionId, is_selected: true }]);

      // The database records both changes in the audit log, attributed to the member.
      const { data: audit } = await admin()
        .from("audit_logs")
        .select("actor_id, target_id, client_id, metadata")
        .eq("organization_id", orgId)
        .eq("action", "connection.subscriptions_selected")
        .order("created_at");
      expect(audit).toHaveLength(2);
      expect(audit!.map((e) => (e.metadata as { selected: boolean }).selected)).toEqual([
        false,
        true,
      ]);
      expect(
        audit!.every(
          (e) =>
            e.actor_id === owner.id && e.target_id === a.connectionId && e.client_id === a.clientId,
        ),
      ).toBe(true);
    });

    it("changes made without a user session (worker) are not audited as member actions", async () => {
      await admin()
        .from("cloud_subscriptions")
        .update({ is_selected: false })
        .eq("id", b.subscriptionId);
      await admin()
        .from("cloud_subscriptions")
        .update({ is_selected: true })
        .eq("id", b.subscriptionId);
      const { count } = await admin()
        .from("audit_logs")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", orgId)
        .eq("action", "connection.subscriptions_selected")
        .eq("client_id", b.clientId);
      expect(count).toBe(0);
    });

    it("viewers, outsiders and admins of other clients change nothing", async () => {
      for (const [user, id] of [
        [viewer, a.subscriptionId],
        [outsider, a.subscriptionId],
        [restrictedAdmin, b.subscriptionId],
      ] as const) {
        const { data } = await setSelected(user, id, false);
        expect(data ?? []).toEqual([]);
      }
      const { data } = await admin()
        .from("cloud_subscriptions")
        .select("is_selected")
        .in("id", [a.subscriptionId, b.subscriptionId]);
      expect(data!.every((r) => r.is_selected)).toBe(true);
    });

    it("only is_selected is writable", async () => {
      const { error } = await owner.client
        .from("cloud_subscriptions")
        .update({ display_name: "Renamed" })
        .eq("id", a.subscriptionId);
      expect(error).not.toBeNull();
    });
  });
});
