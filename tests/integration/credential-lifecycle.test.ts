import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { buildDemoSeedRows, demoSeedPayload } from "@/lib/demo/seed";
import { generateDemoDataset } from "@/lib/demo";
import type { Json } from "@/types/database";
import { addMember, admin, createOrg, createTestUser, type TestUser } from "./helpers";

/**
 * Remediation B1-W2 regression tests: transactional authorization of credential changes
 * (F-242), compare-and-swap key rotation (F-201), atomic connect/replace/revoke (F-254) and
 * atomic demo seeding (F-255). Envelopes are synthetic strings: these tests exercise the
 * database contract, not the cryptography (covered by tests/unit/encryption.test.ts).
 */

const db = admin();
const envelope = (tag: string) => ({
  p_key_version: 1,
  p_iv: `iv-${tag}`,
  p_auth_tag: `tag-${tag}`,
  p_ciphertext: `ct-${tag}`,
});

async function storedCiphertext(connectionId: string) {
  const { data, error } = await db.rpc("get_connection_credential", {
    p_connection_id: connectionId,
  });
  if (error) throw error;
  return data?.[0]?.ciphertext ?? null;
}

async function connectionRow(connectionId: string) {
  const { data, error } = await db
    .from("cloud_connections")
    .select("*")
    .eq("id", connectionId)
    .single();
  if (error) throw error;
  return data;
}

describe("credential lifecycle", () => {
  let owner: TestUser;
  let manager: TestUser;
  let orgId: string;
  let clientId: string;

  async function createConnection(by: TestUser, tag = randomUUID().slice(0, 6)) {
    const id = randomUUID();
    const { error } = await by.client.rpc("create_service_principal_connection", {
      p_id: id,
      p_client: clientId,
      p_display_name: `Lifecycle ${tag}`,
      p_tenant_id: randomUUID(),
      p_application_id: randomUUID(),
      ...envelope(`initial-${tag}`),
      p_expires_at: "2030-01-01T00:00:00Z",
      p_subscription_count: 2,
    });
    if (error) throw error;
    return id;
  }

  beforeEach(async () => {
    owner = await createTestUser("cred-owner");
    manager = await createTestUser("cred-manager");
    orgId = await createOrg(owner, "Credential Org");
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: "Credential client" })
      .select("id")
      .single();
    if (client.error) throw client.error;
    clientId = client.data.id;
    await addMember(orgId, manager, "admin");
  });

  describe("connect (F-254, F-242)", () => {
    it("creates connection, credential and audit event together", async () => {
      const id = await createConnection(manager, "ok");
      expect(await storedCiphertext(id)).toBe("ct-initial-ok");
      const conn = await connectionRow(id);
      expect(conn).toMatchObject({ status: "pending", created_by: manager.id });
      expect(conn.credential_expires_at).toMatch(/^2030-01-01/);
      const { data: audit } = await db
        .from("audit_logs")
        .select("action, actor_id, metadata")
        .eq("target_id", id)
        .eq("action", "connection.validated");
      expect(audit).toEqual([
        {
          action: "connection.validated",
          actor_id: manager.id,
          metadata: { auth_method: "service_principal", subscriptions: 2 },
        },
      ]);
    });

    it("leaves nothing behind when the credential cannot be stored", async () => {
      const id = randomUUID();
      const { error } = await manager.client.rpc("create_service_principal_connection", {
        p_id: id,
        p_client: clientId,
        p_display_name: "Broken",
        p_tenant_id: randomUUID(),
        p_application_id: randomUUID(),
        ...envelope("x"),
        p_key_version: 0, // violates the key_version check after the connection insert
      });
      expect(error).not.toBeNull();
      const { count } = await db
        .from("cloud_connections")
        .select("id", { count: "exact", head: true })
        .eq("id", id);
      expect(count).toBe(0);
    });

    it("rejects a member removed after the pre-check", async () => {
      const pre = await manager.client.rpc("can_create_connection", { p_client: clientId });
      expect(pre.data).toBe(true);
      await db
        .from("organization_members")
        .delete()
        .eq("organization_id", orgId)
        .eq("user_id", manager.id);
      const id = randomUUID();
      const { error } = await manager.client.rpc("create_service_principal_connection", {
        p_id: id,
        p_client: clientId,
        p_display_name: "Too late",
        p_tenant_id: randomUUID(),
        p_application_id: randomUUID(),
        ...envelope("late"),
      });
      expect(error?.code).toBe("42501");
      const { count } = await db
        .from("cloud_connections")
        .select("id", { count: "exact", head: true })
        .eq("id", id);
      expect(count).toBe(0);
    });
  });

  describe("replace and revoke re-check the caller at write time (F-242)", () => {
    const stale: [string, (u: TestUser) => Promise<void>][] = [
      [
        "membership removed",
        async (u) => {
          await db
            .from("organization_members")
            .delete()
            .eq("organization_id", orgId)
            .eq("user_id", u.id);
        },
      ],
      [
        "role downgraded to viewer",
        async (u) => {
          await db
            .from("organization_members")
            .update({ role: "viewer" })
            .eq("organization_id", orgId)
            .eq("user_id", u.id);
        },
      ],
      [
        "restricted client grant removed",
        async (u) => {
          await db
            .from("organization_members")
            .update({ client_access: "restricted" })
            .eq("organization_id", orgId)
            .eq("user_id", u.id);
        },
      ],
    ];

    for (const [name, revokeAccess] of stale) {
      it(`replacement is rejected when ${name} after the pre-check`, async () => {
        const id = await createConnection(owner);
        const before = await storedCiphertext(id);
        const pre = await manager.client.rpc("can_manage_connection", { p_connection_id: id });
        expect(pre.data).toBe(true);
        await revokeAccess(manager);
        const { error } = await manager.client.rpc("replace_connection_credential", {
          p_connection_id: id,
          ...envelope("stale"),
        });
        expect(error?.code).toBe("42501");
        expect(await storedCiphertext(id)).toBe(before);
      });

      it(`revocation is rejected when ${name} after the pre-check`, async () => {
        const id = await createConnection(owner);
        await revokeAccess(manager);
        const { error } = await manager.client.rpc("revoke_connection_access", {
          p_connection_id: id,
        });
        expect(error?.code).toBe("42501");
        expect(await storedCiphertext(id)).not.toBeNull();
        expect((await connectionRow(id)).status).toBe("pending");
      });
    }

    it("an authorized manager can still replace (control)", async () => {
      const id = await createConnection(owner);
      const { error } = await manager.client.rpc("replace_connection_credential", {
        p_connection_id: id,
        ...envelope("fresh"),
      });
      expect(error).toBeNull();
      expect(await storedCiphertext(id)).toBe("ct-fresh");
    });
  });

  describe("revocation is atomic and authoritative (F-254, F-202)", () => {
    it("destroys the credential, disables the connection, cancels its jobs and audits", async () => {
      const id = await createConnection(owner);
      const jobs = await db
        .from("sync_jobs")
        .insert([
          {
            organization_id: orgId,
            client_id: clientId,
            connection_id: id,
            kind: "full",
            trigger: "manual",
            status: "running",
            attempts: 1,
          },
          {
            organization_id: orgId,
            client_id: clientId,
            connection_id: id,
            kind: "costs",
            trigger: "manual",
            status: "queued",
            attempts: 0,
          },
        ])
        .select("id");
      if (jobs.error) throw jobs.error;

      const { error } = await manager.client.rpc("revoke_connection_access", {
        p_connection_id: id,
      });
      expect(error).toBeNull();
      expect(await storedCiphertext(id)).toBeNull();
      const conn = await connectionRow(id);
      expect(conn.status).toBe("disabled");
      expect(conn.credential_expires_at).toBeNull();
      const { data: after } = await db
        .from("sync_jobs")
        .select("status")
        .in(
          "id",
          jobs.data.map((j) => j.id),
        );
      expect(after!.map((j) => j.status)).toEqual(["cancelled", "cancelled"]);
      const { data: audit } = await db
        .from("audit_logs")
        .select("action, actor_id, metadata")
        .eq("target_id", id)
        .eq("action", "connection.credentials_revoked");
      expect(audit).toEqual([
        {
          action: "connection.credentials_revoked",
          actor_id: manager.id,
          metadata: { cancelled_jobs: 2, provider: "azure" },
        },
      ]);
      // No new job is accepted until re-authorized.
      const again = await manager.client.rpc("request_sync", { p_connection_id: id });
      expect(again.error).not.toBeNull();
    });

    it("replacing the credential re-enables a revoked connection and audits", async () => {
      const id = await createConnection(owner);
      await manager.client.rpc("revoke_connection_access", { p_connection_id: id });
      const { error } = await manager.client.rpc("replace_connection_credential", {
        p_connection_id: id,
        ...envelope("reauth"),
        p_expires_at: "2031-06-01T00:00:00Z",
      });
      expect(error).toBeNull();
      const conn = await connectionRow(id);
      expect(conn).toMatchObject({ status: "pending", status_message: null });
      expect(conn.credential_expires_at).toMatch(/^2031-06-01/);
      expect(await storedCiphertext(id)).toBe("ct-reauth");
      const { count } = await db
        .from("audit_logs")
        .select("id", { count: "exact", head: true })
        .eq("target_id", id)
        .eq("action", "connection.credentials_replaced");
      expect(count).toBe(1);
    });
  });

  describe("key rotation is a compare-and-swap (F-201)", () => {
    async function listed(id: string) {
      // Version 99 is never current, so every stored envelope is listed.
      const { data, error } = await db.rpc("list_credentials_for_rotation", {
        p_current_version: 99,
      });
      if (error) throw error;
      return data.find((r) => r.connection_id === id)!;
    }
    const rotate = (id: string, revision: number, tag: string) =>
      db.rpc("rotate_connection_credential", {
        p_connection_id: id,
        p_expected_revision: revision,
        p_key_version: 2,
        p_iv: `iv-${tag}`,
        p_auth_tag: `tag-${tag}`,
        p_ciphertext: `ct-${tag}`,
      });

    it("rotates an unchanged credential and preserves its expiry", async () => {
      const id = await createConnection(owner, "rot");
      const snapshot = await listed(id);
      const res = await rotate(id, snapshot.revision, "rotated");
      expect(res.data).toBe(true);
      expect(await storedCiphertext(id)).toBe("ct-rotated");
      expect((await connectionRow(id)).credential_expires_at).toMatch(/^2030-01-01/);
      // The same snapshot cannot be applied twice.
      expect((await rotate(id, snapshot.revision, "again")).data).toBe(false);
    });

    it("does not overwrite a replacement made after the listing", async () => {
      const id = await createConnection(owner);
      const snapshot = await listed(id);
      await owner.client.rpc("replace_connection_credential", {
        p_connection_id: id,
        ...envelope("replacement"),
      });
      const res = await rotate(id, snapshot.revision, "stale");
      expect(res.error).toBeNull();
      expect(res.data).toBe(false);
      expect(await storedCiphertext(id)).toBe("ct-replacement");
    });

    it("does not resurrect a credential revoked after the listing", async () => {
      const id = await createConnection(owner);
      const snapshot = await listed(id);
      await owner.client.rpc("revoke_connection_access", { p_connection_id: id });
      const res = await rotate(id, snapshot.revision, "stale");
      expect(res.data).toBe(false);
      expect(await storedCiphertext(id)).toBeNull();
      // ...and not after a later re-authorization either.
      await owner.client.rpc("replace_connection_credential", {
        p_connection_id: id,
        ...envelope("new"),
      });
      expect((await rotate(id, snapshot.revision, "stale")).data).toBe(false);
      expect(await storedCiphertext(id)).toBe("ct-new");
    });

    it("rotation functions are not callable by users", async () => {
      const id = await createConnection(owner);
      const res = await owner.client.rpc("rotate_connection_credential", {
        p_connection_id: id,
        p_expected_revision: 1,
        p_key_version: 2,
        p_iv: "a",
        p_auth_tag: "b",
        p_ciphertext: "c",
      });
      expect(res.error).not.toBeNull();
    });
  });
});

describe("demo seeding is atomic (F-255)", () => {
  async function demoOrg() {
    const user = await createTestUser("seed-owner");
    const org = await createOrg(user, "Seed demo", true);
    const { data: environments } = await db
      .from("environments")
      .select("id, name")
      .eq("organization_id", org);
    const rows = buildDemoSeedRows(generateDemoDataset(new Date()), {
      organizationId: org,
      ownerId: user.id,
      environments: environments ?? [],
    });
    return { user, org, payload: demoSeedPayload(rows) };
  }
  const count = async (table: "resources" | "cost_records" | "clients", org: string) =>
    (await db.from(table).select("id", { count: "exact", head: true }).eq("organization_id", org))
      .count;

  it("a failure in a late table rolls back every earlier table", async () => {
    const { user, org, payload } = await demoOrg();
    const broken = {
      ...payload,
      reports: [{ ...payload.reports[0]!, report_type: "not-a-report-type" }],
    };
    const { error } = await db.rpc("seed_demo_workspace", {
      p_org: org,
      p_owner: user.id,
      p_seed: broken as unknown as Json,
    });
    expect(error).not.toBeNull();
    expect(await count("clients", org)).toBe(0);
    expect(await count("resources", org)).toBe(0);
    expect(await count("cost_records", org)).toBe(0);
  }, 60_000);

  it("rejects rows of another organization and a non-owner", async () => {
    const { user, org, payload } = await demoOrg();
    const other = await demoOrg();
    const foreign = { ...payload, clients: other.payload.clients };
    const a = await db.rpc("seed_demo_workspace", {
      p_org: org,
      p_owner: user.id,
      p_seed: foreign as unknown as Json,
    });
    expect(a.error?.code).toBe("22023");
    const b = await db.rpc("seed_demo_workspace", {
      p_org: org,
      p_owner: other.user.id,
      p_seed: payload as unknown as Json,
    });
    expect(b.error?.code).toBe("42501");
    expect(await count("clients", org)).toBe(0);
  }, 60_000);
});
