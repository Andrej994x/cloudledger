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
    const start = (u: TestUser, clientId: string) =>
      u.client.rpc("start_consent_connection", {
        p_client: clientId,
        p_display_name: "Wizard test",
        p_application_id: randomUUID(),
      });
    expect((await start(viewer, a.clientId)).error?.code).toBe("42501");
    expect((await start(restrictedAdmin, b.clientId)).error?.code).toBe("42501");
    const ok = await start(restrictedAdmin, a.clientId);
    expect(ok.error).toBeNull();
    const id = ok.data!;
    // System columns are set by the database, never by the caller.
    const { data: created } = await admin()
      .from("cloud_connections")
      .select("status, created_by, external_tenant_id, last_validated_at, credential_updated_at")
      .eq("id", id)
      .single();
    expect(created).toEqual({
      status: "pending",
      created_by: restrictedAdmin.id,
      external_tenant_id: null,
      last_validated_at: null,
      credential_updated_at: null,
    });
    // ... and identity fields cannot be changed afterwards (the tenant is set by the server).
    const tamper = await restrictedAdmin.client
      .from("cloud_connections")
      .update({ external_tenant_id: randomUUID() })
      .eq("id", id)
      .select("id");
    expect(tamper.error).not.toBeNull();
    await admin().from("cloud_connections").delete().eq("id", id);
  });

  it("F-271: nobody can insert a connection row directly with forged system columns", async () => {
    const forged = {
      organization_id: orgId,
      client_id: a.clientId,
      provider: "azure",
      display_name: "Forged",
      auth_method: "service_principal",
      external_tenant_id: randomUUID(),
      application_id: randomUUID(),
      status: "pending",
      status_message: "Validated by Microsoft",
      last_validated_at: "2000-01-01T00:00:00Z",
      credential_updated_at: "2000-01-01T00:00:00Z",
      created_at: "2000-01-01T00:00:00Z",
    };
    for (const u of [owner, restrictedAdmin]) {
      const res = await u.client
        .from("cloud_connections")
        .insert({ ...forged, created_by: u.id })
        .select("id");
      expect(res.error).not.toBeNull();
    }
  });

  it("users never read stored credentials", async () => {
    const { error } = await owner.client.rpc("get_connection_credential", {
      p_connection_id: a.connectionId,
    });
    expect(error).not.toBeNull();
  });

  describe("monitored subscriptions", () => {
    /** The one way for a member (20261226000100): with the choice as it is now. */
    const setSelected = async (u: TestUser, e: typeof a, selected: boolean) => {
      const { data: now } = await admin()
        .from("cloud_subscriptions")
        .select("is_selected")
        .eq("id", e.subscriptionId)
        .single();
      return u.client.rpc("choose_subscriptions", {
        p_connection_id: e.connectionId,
        p_seen: { [e.subscriptionId]: now!.is_selected ? "monitored" : "excluded" },
        p_seen_new_subscriptions: "include",
        p_monitored: selected ? [e.subscriptionId] : [],
        p_new_subscriptions: "include",
      });
    };

    it("members with connections.manage can exclude and re-include a subscription", async () => {
      expect(await setSelected(owner, a, false)).toMatchObject({ error: null, data: 0 });
      expect(await setSelected(owner, a, true)).toMatchObject({ error: null, data: 1 });
      // Not around the function, also for somebody who may choose.
      const direct = await owner.client
        .from("cloud_subscriptions")
        .update({ is_selected: false })
        .eq("id", a.subscriptionId);
      expect(direct.error?.code).toBe("42501");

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
        [viewer, a],
        [outsider, a],
        [restrictedAdmin, b],
      ] as const) {
        const { data, error } = await setSelected(user, id, false);
        expect(error?.code).toBe("42501");
        expect(data).toBeNull();
      }
      const { data } = await admin()
        .from("cloud_subscriptions")
        .select("is_selected")
        .in("id", [a.subscriptionId, b.subscriptionId]);
      expect(data!.every((r) => r.is_selected)).toBe(true);
    });

    it("no other column is writable either", async () => {
      const { error } = await owner.client
        .from("cloud_subscriptions")
        .update({ display_name: "Renamed" })
        .eq("id", a.subscriptionId);
      expect(error).not.toBeNull();
    });
  });
});
