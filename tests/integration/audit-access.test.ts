import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchAllRows } from "@/lib/data/fetch-all";
import { LiveRepository } from "@/lib/data/live-repository";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  rawDb,
  signInAal1,
  type TestUser,
} from "./helpers";

/**
 * C-03: a member limited to some clients reads only their entries of the audit log. Every check
 * goes through the Data API with the member's own session, as an attacker with that session would,
 * and not through the page's filters.
 */
const db = admin();
const sql = rawDb();
const MANY = 1_300;

let owner: TestUser;
let administrator: TestUser;
let limited: TestUser;
let nobody: TestUser;
let analyst: TestUser;
let stranger: TestUser;
let org: string;
let otherOrg: string;
let x: string;
let y: string;
let deleted: string;
let foreign: string;

async function client(orgId: string, name: string) {
  const { data, error } = await db
    .from("clients")
    .insert({ organization_id: orgId, name })
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}
const entry = (orgId: string, clientId: string | null, action: string) =>
  sql`insert into public.audit_logs (organization_id, actor_label, action, target_type, client_id, metadata)
      values (${orgId}, 'Synthetic actor', ${action}, 'connection', ${clientId}, '{}')`;
const read = async (u: TestUser, orgId = org) => {
  const { data, error, count } = await u.client
    .from("audit_logs")
    .select("id, organization_id, client_id, action", { count: "exact" })
    .eq("organization_id", orgId)
    .like("action", "synthetic.%");
  if (error) throw error;
  return { actions: data.map((r) => r.action).sort(), rows: data, count };
};

beforeAll(async () => {
  [owner, administrator, limited, nobody, analyst, stranger] = (await Promise.all(
    ["owner", "admin", "limited", "nobody", "analyst", "stranger"].map((n) =>
      createTestUser(`audit-${n}`),
    ),
  )) as [TestUser, TestUser, TestUser, TestUser, TestUser, TestUser];
  org = await createOrg(owner, "Audit access");
  otherOrg = await createOrg(stranger, "Audit access, another organization");
  [x, y, deleted, foreign] = [
    await client(org, "Client X"),
    await client(org, "Client Y"),
    await client(org, "Deleted client"),
    await client(otherOrg, "Foreign client"),
  ];
  await addMember(org, administrator, "admin");
  await addMember(org, limited, "admin", "restricted", [x]);
  await addMember(org, nobody, "admin", "restricted", []);
  await addMember(org, analyst, "security_analyst");
  // One person with two memberships: limited here, everything there.
  await addMember(otherOrg, limited, "admin");
  await entry(org, x, "synthetic.x");
  await entry(org, y, "synthetic.y");
  await entry(org, null, "synthetic.organization");
  await entry(org, deleted, "synthetic.deleted");
  // The client's own record is the target of its entries.
  const record = (id: string, name: string) =>
    sql`insert into public.audit_logs (organization_id, actor_label, action, target_type, target_id, metadata)
        values (${org}, 'Synthetic actor', ${name}, 'client', ${id}, '{}')`;
  await record(x, "synthetic.record_x");
  await record(y, "synthetic.record_y");
  await record(deleted, "synthetic.record_deleted");
  await record(foreign, "synthetic.record_foreign");
  // An id of the client under another kind of target says nothing about the client.
  await sql`insert into public.audit_logs (organization_id, actor_label, action, target_type, target_id, metadata)
            values (${org}, 'Synthetic actor', 'synthetic.other_target', 'member', ${x}, '{}')`;
  // An entry that names a client of another organization is nobody's but the whole organization's.
  await entry(org, foreign, "synthetic.misattributed");
  await entry(otherOrg, foreign, "synthetic.foreign");
  await entry(otherOrg, null, "synthetic.foreign_organization");
  await sql`delete from public.clients where id = ${deleted}`;
}, 60_000);
afterAll(() => sql.end());

const ALL = [
  "synthetic.deleted",
  "synthetic.misattributed",
  "synthetic.organization",
  "synthetic.other_target",
  "synthetic.record_deleted",
  "synthetic.record_foreign",
  "synthetic.record_x",
  "synthetic.record_y",
  "synthetic.x",
  "synthetic.y",
];

describe("audit log through the Data API", () => {
  it.each<[string, () => TestUser]>([
    ["the owner", () => owner],
    ["an administrator with access to all clients", () => administrator],
  ])("%s reads every entry of the organization, and none of another", async (_who, who) => {
    const { actions, rows, count } = await read(who());
    expect(actions).toEqual(ALL);
    expect(count).toBe(ALL.length);
    expect(new Set(rows.map((r) => r.organization_id))).toEqual(new Set([org]));
    expect((await read(who(), otherOrg)).actions).toEqual([]);
  });

  it("an administrator limited to one client reads its entries only", async () => {
    const { actions, count } = await read(limited);
    expect(actions).toEqual(["synthetic.record_x", "synthetic.x"]);
    // The number of hidden entries is not given away either.
    expect(count).toBe(2);
  });

  it("the same person reads the other organization by the rights they have there", async () => {
    expect((await read(limited, otherOrg)).actions).toEqual([
      "synthetic.foreign",
      "synthetic.foreign_organization",
    ]);
  });

  it("hidden entries cannot be reached by id, filter, order or aggregate", async () => {
    const hidden = await sql<{ id: string }[]>`
      select id::text from public.audit_logs
       where organization_id = ${org} and client_id is distinct from ${x}
         and not (target_type = 'client' and target_id = ${x})`;
    const ids = hidden.map((r) => Number(r.id));
    expect(ids.length).toBeGreaterThan(3);
    const byId = await limited.client.from("audit_logs").select("*").in("id", ids);
    expect(byId.error).toBeNull();
    expect(byId.data).toEqual([]);
    for (const filter of [
      `client_id.eq.${y},target_id.eq.${y}`,
      `client_id.eq.${deleted},target_id.eq.${deleted}`,
      "target_type.neq.client,client_id.not.is.null",
    ]) {
      const or = await limited.client
        .from("audit_logs")
        .select("id")
        .eq("organization_id", org)
        .or(filter)
        .or(`client_id.is.null,client_id.neq.${x}`);
      expect(or.data).toEqual([]);
    }
    const head = await limited.client
      .from("audit_logs")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", org)
      .neq("client_id", x);
    expect(head.count).toBe(0);
  });

  it("limited to no client, or without audit.view: nothing", async () => {
    expect((await read(nobody)).actions).toEqual([]);
    expect((await read(analyst)).actions).toEqual([]);
    expect((await read(stranger)).actions).toEqual([]);
  });

  it("a session without the second factor reads nothing", async () => {
    const aal1 = await signInAal1(administrator);
    const { data } = await aal1.from("audit_logs").select("id").eq("organization_id", org);
    expect(data).toEqual([]);
  });

  it("a change of the member's clients counts from the next request on", async () => {
    const give = await db
      .from("client_members")
      .insert({ organization_id: org, client_id: y, user_id: limited.id });
    expect(give.error).toBeNull();
    expect((await read(limited)).actions).toEqual([
      "synthetic.record_x",
      "synthetic.record_y",
      "synthetic.x",
      "synthetic.y",
    ]);
    await db.from("client_members").delete().eq("client_id", y).eq("user_id", limited.id);
    expect((await read(limited)).actions).toEqual(["synthetic.record_x", "synthetic.x"]);
  });
});

describe("what the page and its file read", () => {
  const repo = (u: TestUser) => new LiveRepository(u.client, org, u.id);
  beforeAll(async () => {
    await sql`insert into public.audit_logs (organization_id, actor_label, action, target_type, client_id, metadata, created_at)
              select ${org}, 'Synthetic actor', case when n % 2 = 0 then 'many.x' else 'many.y' end, 'finding',
                     case when n % 2 = 0 then ${x}::uuid else ${y}::uuid end, '{}', now() - make_interval(secs => n)
                from generate_series(1, ${MANY * 2}) n`;
  });

  it("the file holds every entry of the member's client and no other", async () => {
    const file = await fetchAllRows((at) => repo(limited).listAuditLogs(at));
    expect(file.partial).toBeNull();
    expect(new Set(file.rows.map((r) => r.clientId))).toEqual(new Set([x]));
    expect(file.rows.filter((r) => r.action === "many.x")).toHaveLength(MANY);
    // The page's own filter cannot widen it.
    expect((await repo(limited).listAuditLogs({ clientId: y })).total).toBe(0);
    expect((await repo(limited).listAuditLogs({ action: "many.y" })).total).toBe(0);
    expect((await repo(owner).listAuditLogs({ action: "many.y" })).total).toBe(MANY);
    // Chosen by client, the entries about the client's own record belong to it too.
    const chosen = await repo(owner).listAuditLogs({ clientId: x, action: "synthetic.record_x" });
    expect(chosen.rows.map((r) => r.clientId)).toEqual([x]);
  });
});

it("every table with a client checks the client in what members may read", async () => {
  const rows = await sql<{ tablename: string }[]>`
    select p.tablename from pg_policies p
     where p.schemaname = 'public' and p.cmd in ('SELECT', 'ALL')
       and exists (select 1 from information_schema.columns c
                    where c.table_schema = 'public' and c.table_name = p.tablename
                      and c.column_name = 'client_id')
       and p.qual !~ 'accessible_client_ids|can_view_client'`;
  // Each exception is looked at by hand: a row there belongs to one person.
  const reviewed = new Set(["notifications", "client_members"]);
  expect(rows.map((r) => r.tablename).filter((t) => !reviewed.has(t))).toEqual([]);
});
