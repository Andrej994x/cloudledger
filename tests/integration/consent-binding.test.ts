import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addMember,
  admin,
  consentHash,
  consentTransaction,
  createOrg,
  createTestUser,
  rawDb,
  sessionIdOf,
  sessionOf,
  signInAal1,
  type TestUser,
  verifyTotp,
} from "./helpers";

/**
 * F-155 regression tests for the server-side consent protocol against the real database: the
 * tenant bound to a connection is the one verified in step 2, each step is one-time and bound
 * to the same CloudLedger user, connections.manage is re-checked, and the shared application
 * may not read subscriptions the verifying Microsoft user could not read.
 */

describe("F-155: verified, one-time consent binding", () => {
  const db = admin();
  const sql = rawDb();
  let owner: TestUser;
  let orgId: string;
  let clientId: string;

  beforeAll(async () => {
    owner = await createTestUser("consent-owner");
    orgId = await createOrg(owner, "Consent Org");
    const c = await db
      .from("clients")
      .insert({ organization_id: orgId, name: "Consent client" })
      .select("id")
      .single();
    if (c.error) throw c.error;
    clientId = c.data.id;
  });
  afterAll(async () => {
    await sql.end();
  });

  async function pending(user: TestUser = owner, client = clientId) {
    const r = await user.client.rpc("start_consent_connection", {
      p_client: client,
      p_display_name: `Consent ${randomUUID().slice(0, 6)}`,
      p_application_id: "0f0f0f0f-1111-4222-8333-444444444444",
    });
    if (r.error) throw r.error;
    return r.data!;
  }
  const complete = (state: string, actor: string, subs: string[]) =>
    db
      .rpc("complete_consent_connection", {
        p_state_hash: consentHash(state),
        p_actor: actor,
        p_session_id: sessionOf(actor),
        p_subscription_ids: subs,
        p_status_message: null as unknown as string,
      })
      .maybeSingle();
  const connection = async (id: string) =>
    (
      await db
        .from("cloud_connections")
        .select("external_tenant_id, consent_verified_at, status")
        .eq("id", id)
        .single()
    ).data!;
  const validations = async (id: string) =>
    (
      await db
        .from("audit_logs")
        .select("id")
        .eq("target_id", id)
        .eq("action", "connection.validated")
    ).data!.length;

  describe("A06-001: only the live session that started the flow can continue it", () => {
    async function verifiedFor(label: string) {
      const manager = await createTestUser(label);
      await addMember(orgId, manager, "admin");
      const id = await pending(manager);
      const sub = randomUUID();
      const tx = await consentTransaction(id, manager.id, {
        tenantId: randomUUID(),
        subscriptions: [sub],
      });
      return { manager, id, sub, tx };
    }

    it("a signed-out session cannot complete it, and the transaction is not consumed", async () => {
      const { manager, id, sub, tx } = await verifiedFor("consent-ended");
      const session = sessionOf(manager.id);
      await manager.client.auth.signOut({ scope: "global" });
      const res = await complete(tx.consentState!, manager.id, [sub]);
      expect(res.error?.code).toBe("CL002");
      expect((await connection(id)).external_tenant_id).toBeNull();
      const [row] = await sql`select count(*)::int as n from private.azure_consent_transactions
                               where session_id = ${session}`;
      expect(row!.n).toBe(1);
      const lookup = await db.rpc("azure_consent_lookup", {
        p_state_hash: consentHash(tx.consentState!),
        p_actor: manager.id,
        p_session_id: session,
      });
      expect(lookup.data).toEqual([]);
    });

    it("a session downgraded by removing the authenticator cannot complete it", async () => {
      const { manager, id, sub, tx } = await verifiedFor("consent-downgraded");
      const { error } = await manager.client.auth.mfa.unenroll({
        factorId: manager.totp!.factorId,
      });
      expect(error).toBeNull();
      const res = await complete(tx.consentState!, manager.id, [sub]);
      expect(res.error?.code).toBe("CL002");
      expect((await connection(id)).external_tenant_id).toBeNull();
    });

    it("another live session of the same user cannot continue it", async () => {
      const { manager, id, sub, tx } = await verifiedFor("consent-other-session");
      const second = await signInAal1(manager);
      await verifyTotp(second, manager.totp!);
      const res = await db
        .rpc("complete_consent_connection", {
          p_state_hash: consentHash(tx.consentState!),
          p_actor: manager.id,
          p_subscription_ids: [sub],
          p_status_message: null as unknown as string,
          p_session_id: await sessionIdOf(second),
        })
        .maybeSingle();
      expect(res.error?.code).toBe("22023");
      expect((await connection(id)).external_tenant_id).toBeNull();
      // The session that started it still can (positive control).
      expect((await complete(tx.consentState!, manager.id, [sub])).error).toBeNull();
    });
  });

  it("binds exactly the verified tenant", async () => {
    const id = await pending();
    const tenant = randomUUID();
    const sub = randomUUID();
    const tx = await consentTransaction(id, owner.id, { tenantId: tenant, subscriptions: [sub] });
    const res = await complete(tx.consentState!, owner.id, [sub.toUpperCase()]);
    expect(res.error).toBeNull();
    expect(res.data).toEqual({ connection_id: id, tenant_id: tenant });
    const conn = await connection(id);
    expect(conn.external_tenant_id).toBe(tenant);
    expect(conn.consent_verified_at).not.toBeNull();
  });

  it("cannot complete from the sign-in phase (no verified identity)", async () => {
    const id = await pending();
    const tx = await consentTransaction(id, owner.id);
    expect((await complete(tx.signInState, owner.id, [])).error?.code).toBe("22023");
    expect((await connection(id)).external_tenant_id).toBeNull();
  });

  it("rejects replay of either step", async () => {
    const id = await pending();
    const sub = randomUUID();
    const tx = await consentTransaction(id, owner.id, {
      tenantId: randomUUID(),
      subscriptions: [sub],
    });
    const again = await db.rpc("azure_consent_verified", {
      p_state_hash: consentHash(tx.signInState),
      p_actor: owner.id,
      p_session_id: sessionOf(owner.id),
      p_tenant_id: randomUUID(),
      p_subject: randomUUID(),
      p_subscription_ids: [sub],
      p_next_state_hash: consentHash(randomUUID() + randomUUID()),
    });
    expect(again.error?.code).toBe("22023");
    expect((await complete(tx.consentState!, owner.id, [sub])).error).toBeNull();
    expect((await complete(tx.consentState!, owner.id, [sub])).error?.code).toBe("22023");
    expect(await validations(id)).toBe(1);
  });

  it("lets exactly one of two concurrent completions bind", async () => {
    const id = await pending();
    const sub = randomUUID();
    const tx = await consentTransaction(id, owner.id, {
      tenantId: randomUUID(),
      subscriptions: [sub],
    });
    const results = await Promise.all([
      complete(tx.consentState!, owner.id, [sub]),
      complete(tx.consentState!, owner.id, [sub]),
    ]);
    expect(results.filter((r) => r.error === null)).toHaveLength(1);
    expect(results.find((r) => r.error)?.error?.code).toBe("22023");
    expect(await validations(id)).toBe(1);
  });

  it("binds the transaction to the CloudLedger user who started it", async () => {
    const colleague = await createTestUser("consent-colleague");
    await addMember(orgId, colleague, "admin");
    const id = await pending();
    const sub = randomUUID();
    const tx = await consentTransaction(id, owner.id, {
      tenantId: randomUUID(),
      subscriptions: [sub],
    });
    const lookup = await db.rpc("azure_consent_lookup", {
      p_state_hash: consentHash(tx.consentState!),
      p_actor: colleague.id,
      p_session_id: sessionOf(colleague.id),
    });
    expect(lookup.data).toEqual([]);
    expect((await complete(tx.consentState!, colleague.id, [sub])).error?.code).toBe("22023");
    expect((await connection(id)).external_tenant_id).toBeNull();
  });

  it("re-checks connections.manage at every step", async () => {
    const manager = await createTestUser("consent-revoked");
    await addMember(orgId, manager, "admin");
    const id = await pending(manager);
    const tx = await consentTransaction(id, manager.id);
    await db
      .from("organization_members")
      .update({ role: "viewer" })
      .eq("organization_id", orgId)
      .eq("user_id", manager.id);
    const verified = await db.rpc("azure_consent_verified", {
      p_state_hash: consentHash(tx.signInState),
      p_actor: manager.id,
      p_session_id: sessionOf(manager.id),
      p_tenant_id: randomUUID(),
      p_subject: randomUUID(),
      p_subscription_ids: [randomUUID()],
      p_next_state_hash: consentHash(randomUUID() + randomUUID()),
    });
    expect(verified.error?.code).toBe("42501");
    expect((await connection(id)).external_tenant_id).toBeNull();
  });

  it("refuses when the application can read subscriptions the verifying user cannot", async () => {
    const id = await pending();
    const mine = randomUUID();
    const tx = await consentTransaction(id, owner.id, {
      tenantId: randomUUID(),
      subscriptions: [mine],
    });
    const res = await complete(tx.consentState!, owner.id, [mine, randomUUID()]);
    expect(res.error?.code).toBe("CL001");
    expect((await connection(id)).external_tenant_id).toBeNull();
    // The refusal rolls back: the same verified transaction can still bind the allowed scope.
    expect((await complete(tx.consentState!, owner.id, [mine])).error).toBeNull();
  });

  it("expires after 15 minutes", async () => {
    const id = await pending();
    const sub = randomUUID();
    const tx = await consentTransaction(id, owner.id, {
      tenantId: randomUUID(),
      subscriptions: [sub],
    });
    await sql`update private.azure_consent_transactions set expires_at = now() - interval '1 second'
              where connection_id = ${id}`;
    expect((await complete(tx.consentState!, owner.id, [sub])).error?.code).toBe("22023");
  });

  it("a tenant already linked elsewhere needs its own verified approval", async () => {
    const tenant = randomUUID();
    const sub = randomUUID();
    const first = await pending();
    const tx1 = await consentTransaction(first, owner.id, {
      tenantId: tenant,
      subscriptions: [sub],
    });
    expect((await complete(tx1.consentState!, owner.id, [sub])).error).toBeNull();

    // Another organization cannot bind the same tenant without a verified identity there.
    const other = await createTestUser("consent-other-org");
    const otherOrg = await createOrg(other, "Other Consent Org");
    const oc = await db
      .from("clients")
      .insert({ organization_id: otherOrg, name: "Other client" })
      .select("id")
      .single();
    const second = await pending(other, oc.data!.id);
    const tx2 = await consentTransaction(second, other.id);
    expect((await complete(tx2.signInState, other.id, [sub])).error?.code).toBe("22023");
    expect((await connection(second)).external_tenant_id).toBeNull();

    // The same tenant for the same client again is a duplicate.
    const dup = await pending();
    const tx3 = await consentTransaction(dup, owner.id, { tenantId: tenant, subscriptions: [sub] });
    expect((await complete(tx3.consentState!, owner.id, [sub])).error?.code).toBe("23505");
  });

  it("is not callable by users and keeps the transaction table private", async () => {
    const id = await pending();
    for (const [fn, args] of [
      [
        "azure_consent_begin",
        {
          p_connection_id: id,
          p_actor: owner.id,
          p_session_id: sessionOf(owner.id),
          p_state_hash: "0".repeat(64),
          p_nonce_hash: "0".repeat(64),
        },
      ],
      ["azure_consent_lookup", { p_state_hash: "0".repeat(64), p_actor: owner.id }],
    ] as const) {
      const res = await owner.client.rpc(fn, args as never);
      expect(res.error).not.toBeNull();
    }
    const [{ rls }] = await sql<{ rls: boolean }[]>`
      select relrowsecurity as rls from pg_class where oid = 'private.azure_consent_transactions'::regclass`;
    expect(rls).toBe(true);
    const grants = await sql`
      select grantee from information_schema.role_table_grants
       where table_schema = 'private' and table_name = 'azure_consent_transactions'
         and grantee in ('anon', 'authenticated', 'service_role')`;
    expect(grants).toEqual([]);
    // Only hashes of the one-time values are stored.
    const tx = await consentTransaction(id, owner.id);
    const rows = await sql`select state_hash, nonce_hash from private.azure_consent_transactions
                            where connection_id = ${id}`;
    expect(rows).toEqual([
      { state_hash: consentHash(tx.signInState), nonce_hash: consentHash(tx.nonce) },
    ]);
  });
});
