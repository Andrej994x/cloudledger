import { afterAll, describe, expect, it } from "vitest";
import { addMember, admin, createOrg, createTestUser, rawDb } from "./helpers";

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
});
