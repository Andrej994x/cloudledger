import { afterAll, describe, expect, it } from "vitest";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  rawDb,
  sessionIdOf,
  signInAal1,
} from "./helpers";

/**
 * R7 (R7-NEW-1): deleting one's own account must work when the account created rows in an
 * organization that outlives it. Clearing those references fires the audit trigger after the
 * auth user is gone; the audit entry must then record no actor id instead of failing the
 * deletion on `audit_logs_actor_id_fkey`.
 */
const sql = rawDb();
afterAll(() => sql.end());

const auditOf = (org: string) =>
  sql<{ actor_id: string | null; actor_label: string; action: string }[]>`
    select actor_id, actor_label, action from public.audit_logs
     where organization_id = ${org} order by created_at desc, id desc`;

describe("self-service deletion with an organization that outlives the account", () => {
  it("an organization creator who shares it can delete their account", async () => {
    const creator = await createTestUser("r7-del-creator");
    const coOwner = await createTestUser("r7-del-coowner");
    const org = await createOrg(creator, "R7 Shared Org");
    await addMember(org, coOwner, "owner");

    const res = await creator.client.rpc("delete_own_account", { p_confirm_email: creator.email });
    expect(res.error).toBeNull();
    expect((await admin().auth.admin.getUserById(creator.id)).data.user).toBeNull();

    // The organization stays with the co-owner; the creator reference is cleared.
    const [row] = await sql<{ created_by: string | null }[]>`
      select created_by from public.organizations where id = ${org}`;
    expect(row).toBeDefined();
    expect(row!.created_by).toBeNull();
    // Entries written after the account was gone name no account and no email address.
    const entries = await auditOf(org);
    expect(entries.some((e) => e.actor_label === "deleted account" && e.actor_id === null)).toBe(
      true,
    );
    expect(entries.some((e) => e.actor_id === creator.id)).toBe(false);
    // Leaving the organization is part of the deletion: not labelled with the email (R7-NEW-1).
    const leaving = entries.filter((e) => e.action === "member.deleted");
    expect(leaving.length).toBeGreaterThan(0);
    expect(leaving.every((e) => e.actor_label === "deleted account" && e.actor_id === null)).toBe(
      true,
    );
    // No reference to the deleted account is left behind (R7-NEW-3: governance updated_by).
    const [policy] = await sql<{ updated_by: string | null }[]>`
      select updated_by from public.governance_policies
       where organization_id = ${org} and client_id is null`;
    expect(policy!.updated_by).toBeNull();
    const [dangling] = await sql<{ n: number }[]>`
      select count(*)::int n from public.governance_policies g
       where g.updated_by is not null
         and not exists (select 1 from auth.users u where u.id = g.updated_by)`;
    expect(dangling!.n).toBe(0);
    // An operator or worker update of the policy still works afterwards.
    await sql`update public.governance_policies set required_tags = array['owner']
               where organization_id = ${org} and client_id is null`;
  });

  it("a creator who left the organization first can delete their account", async () => {
    const creator = await createTestUser("r7-del-left");
    const coOwner = await createTestUser("r7-del-left-co");
    const org = await createOrg(creator, "R7 Left Org");
    await addMember(org, coOwner, "owner");
    const left = await creator.client
      .from("organization_members")
      .delete()
      .eq("organization_id", org)
      .eq("user_id", creator.id)
      .select("user_id");
    expect(left.error).toBeNull();
    expect(left.data).toHaveLength(1);

    const res = await creator.client.rpc("delete_own_account", { p_confirm_email: creator.email });
    expect(res.error).toBeNull();
    expect((await admin().auth.admin.getUserById(creator.id)).data.user).toBeNull();
  });

  it("audit entries of a live actor are unchanged", async () => {
    const owner = await createTestUser("r7-del-live");
    const org = await createOrg(owner, "R7 Live Org");
    const upd = await owner.client
      .from("organizations")
      .update({ name: "R7 Live Org renamed" })
      .eq("id", org)
      .select("id");
    expect(upd.error).toBeNull();
    const [latest] = await auditOf(org);
    expect(latest!.actor_id).toBe(owner.id);
    expect(latest!.actor_label).toBe(owner.email);
  });

  it("an assignee of findings and recommendations can delete their account", async () => {
    const creator = await createTestUser("r7-del-assignee");
    const coOwner = await createTestUser("r7-del-assignee-co");
    const org = await createOrg(creator, "R7 Assignee Org");
    await addMember(org, coOwner, "owner");
    const [client] = await sql<{ id: string }[]>`
      insert into public.clients (organization_id, name) values (${org}, 'R7 client') returning id`;
    const [finding] = await sql<{ id: string }[]>`
      insert into public.security_findings (organization_id, client_id, rule_id, source,
        dedupe_key, title, severity, description, assigned_to)
      values (${org}, ${client!.id}, 'r7.rule', 'defender', 'r7:1', 'R7 finding', 'low', 'x',
        ${creator.id})
      returning id`;
    const [rec] = await sql<{ id: string }[]>`
      insert into public.recommendations (organization_id, client_id, rule_id, category, priority,
        title, explanation, recommended_action, dedupe_key, assigned_to, sources, provider_identity)
      values (${org}, ${client!.id}, 'advisor.cost', 'cost', 'low', 'R7 rec', 'x', 'y', 'r7:1',
        ${creator.id}, '{advisor}', 'r7:1')
      returning id`;

    const res = await creator.client.rpc("delete_own_account", { p_confirm_email: creator.email });
    expect(res.error).toBeNull();
    const [state] = await sql<{ f: string | null; r: string | null; h: number }[]>`
      select (select assigned_to from public.security_findings where id = ${finding!.id}) f,
             (select assigned_to from public.recommendations where id = ${rec!.id}) r,
             (select count(*)::int from public.security_finding_history
               where actor_id = ${creator.id}) +
             (select count(*)::int from public.recommendation_history
               where actor_id = ${creator.id}) h`;
    expect(state).toEqual({ f: null, r: null, h: 0 });
  });
});

describe("session list (R7-NEW-4)", () => {
  it("does not list sessions past the 7-day maximum session age", async () => {
    const u = await createTestUser("r7-sessions");
    const other = await signInAal1(u);
    const otherId = await sessionIdOf(other);
    const currentId = await sessionIdOf(u.client);

    const before = await u.client.rpc("my_sessions");
    expect(before.error).toBeNull();
    expect(before.data!.map((s) => s.id)).toEqual(expect.arrayContaining([currentId, otherId]));

    await sql`update auth.sessions set created_at = now() - interval '8 days' where id = ${otherId}`;
    const after = await u.client.rpc("my_sessions");
    expect(after.error).toBeNull();
    const ids = after.data!.map((s) => s.id);
    expect(ids).toContain(currentId);
    expect(ids).not.toContain(otherId);
  });
});
