import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateDemoDataset } from "@/lib/demo";
import { buildDemoSeedRows, insertDemoSeed } from "@/lib/demo/seed";
import { addMember, admin, createOrg, createTestUser, rawDb, type TestUser } from "./helpers";

/**
 * R3b (A08-001 / A08-NV-1/2/4, A04-NV-1): table-driven tenant isolation with real user JWTs.
 * The table list comes from the database catalog, so a new table is covered automatically (and
 * the suite fails until it has a fixture row). Organization B holds a full synthetic estate
 * (the demo dataset, then turned into a real organization). Every role of organization A
 * (all six, aal2, Terms accepted) tries, for every table:
 *   - SELECT of B's rows                         → none visible
 *   - UPDATE of B's rows (moving them to A)      → nothing changes
 *   - DELETE of B's rows                         → nothing deleted
 *   - INSERT of a copy of a B row into B         → refused
 *   - INSERT of a copy into A that still references B's rows (cross-tenant foreign keys)
 *                                                 → refused
 * The MFA dimension (aal1 per role) belongs to the provider-stopped A05 scope (OD-02) and is
 * deliberately not exercised here.
 */

const ROLES = [
  "owner",
  "admin",
  "cloud_engineer",
  "finance",
  "security_analyst",
  "viewer",
] as const;
const db = rawDb();

type Row = Record<string, unknown>;
interface TableInfo {
  name: string;
  orgColumn: boolean;
  pk: string[];
  /** Foreign-key columns other than organization_id and user references. */
  fks: string[];
  /** Generated columns (never inserted). */
  generated: string[];
  /** Text columns in unique indexes (given fresh values in copies). */
  uniqueText: string[];
}

let tables: TableInfo[] = [];
let orgA: string;
let orgB: string;
let ownerB: TestUser;
const members = {} as Record<(typeof ROLES)[number], TestUser>;

async function catalog(): Promise<TableInfo[]> {
  const rows = await db<
    {
      name: string;
      org: boolean;
      pk: string[] | null;
      fks: string[] | null;
      generated: string[] | null;
      unique_text: string[] | null;
    }[]
  >`
    select c.relname as name,
           exists (select 1 from pg_attribute a where a.attrelid = c.oid
                    and a.attname = 'organization_id' and not a.attisdropped) as org,
           (select array_agg(a.attname order by a.attnum) from pg_index i
              join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
             where i.indrelid = c.oid and i.indisprimary) as pk,
           (select array_agg(distinct a.attname) from pg_constraint k
              join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
             where k.conrelid = c.oid and k.contype = 'f'
               and k.confrelid not in ('public.organizations'::regclass, 'public.profiles'::regclass,
                                       'auth.users'::regclass)) as fks,
           (select array_agg(a.attname) from pg_attribute a
             where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
               and (a.attgenerated <> '' or a.attidentity = 'a')) as generated,
           (select array_agg(distinct a.attname) from pg_index i
              join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
             where i.indrelid = c.oid and i.indisunique and not i.indisprimary
               and a.atttypid = 'text'::regtype) as unique_text
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'
     order by c.relname`;
  return rows.map((r) => ({
    name: r.name,
    orgColumn: r.org,
    pk: r.pk ?? [],
    fks: r.fks ?? [],
    generated: r.generated ?? [],
    uniqueText: r.unique_text ?? [],
  }));
}

async function rowsOf(table: string, org: string): Promise<Row[]> {
  return db.unsafe(`select * from public."${table}" where organization_id = $1 limit 3`, [org]);
}

/**
 * A copy of `row` for an insert into `org` by `actor`: single-column keys, generated columns and
 * timestamps dropped; user references and unique text values replaced, so that only the
 * tenant rules (not a duplicate key) can refuse it.
 */
function copyOf(row: Row, t: TableInfo, org: string, actor: string): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (t.pk.includes(k) && t.pk.length === 1) continue;
    if (t.generated.includes(k) || ["created_at", "updated_at"].includes(k)) continue;
    out[k] = v instanceof Date ? v.toISOString() : v;
  }
  for (const k of t.uniqueText)
    if (typeof out[k] === "string") out[k] = `${out[k]}-${randomBytes(4).toString("hex")}`;
  for (const k of ["user_id", "created_by", "invited_by"])
    if (k in out && out[k] != null) out[k] = actor;
  out.organization_id = org;
  return out;
}

beforeAll(async () => {
  ownerB = await createTestUser("matrix-owner-b");
  orgB = await createOrg(ownerB, "Matrix B", true);
  const { data: environments } = await admin()
    .from("environments")
    .select("id, name")
    .eq("organization_id", orgB);
  await insertDemoSeed(
    admin(),
    buildDemoSeedRows(generateDemoDataset(new Date()), {
      organizationId: orgB,
      ownerId: ownerB.id,
      environments: environments ?? [],
    }),
    orgB,
    ownerB.id,
  );
  // A real organization from here on: the matrix is about real data.
  await db`update public.organizations set is_demo = false where id = ${orgB}`;
  // Tables the demo dataset does not fill.
  await db`insert into public.client_members (organization_id, client_id, user_id)
           select ${orgB}, id, ${ownerB.id} from public.clients where organization_id = ${orgB} limit 1`;
  await db`insert into public.provider_activity_events
             (organization_id, client_id, connection_id, subscription_id, external_event_id,
              operation_name, event_time)
           select ${orgB}, s.client_id, s.connection_id, s.id, 'matrix-event', 'Microsoft.Compute/read', now()
             from public.cloud_subscriptions s where s.organization_id = ${orgB} limit 1`;
  await db`insert into public.saved_views (organization_id, user_id, page, name, state)
           values (${orgB}, ${ownerB.id}, 'inventory', 'Matrix view', '{}'::jsonb)`;
  await db`insert into public.sync_job_events (organization_id, job_id, level, message)
           select ${orgB}, id, 'info', 'matrix' from public.sync_jobs where organization_id = ${orgB} limit 1`;
  await db`insert into public.organization_invitations
             (organization_id, email, role, token_hash, invited_by, expires_at)
           values (${orgB}, 'invitee-b@example.test', 'viewer', ${randomBytes(32).toString("hex")}, ${ownerB.id},
                   now() + interval '1 day')`;

  members.owner = await createTestUser("matrix-owner-a");
  orgA = await createOrg(members.owner, "Matrix A");
  for (const role of ROLES.slice(1)) {
    members[role] = await createTestUser(`matrix-${role}`);
    await addMember(orgA, members[role], role);
  }
  tables = await catalog();
}, 180_000);

afterAll(() => db.end());

describe("catalog-driven tenant isolation (R3b)", () => {
  it("covers every public table with organization data, each with a fixture row in B", async () => {
    const orgTables = tables.filter((t) => t.orgColumn);
    expect(orgTables.length).toBeGreaterThan(20);
    const empty: string[] = [];
    for (const t of orgTables) if ((await rowsOf(t.name, orgB)).length === 0) empty.push(t.name);
    expect(empty, "tables without a fixture row in organization B").toEqual([]);
  });

  it("no role of A reads, changes, deletes or inserts B's rows in any table", async () => {
    const failures: string[] = [];
    const crossCodes = new Set<string>();
    for (const t of tables.filter((x) => x.orgColumn)) {
      const before = await rowsOf(t.name, orgB);
      const [{ n: countBefore }] = await db.unsafe<{ n: number }[]>(
        `select count(*)::int as n from public."${t.name}" where organization_id = $1`,
        [orgB],
      );
      for (const role of ROLES) {
        const c = members[role].client;
        const label = `${t.name} × ${role}`;
        const sel = await c
          .from(t.name as never)
          .select("*")
          .eq("organization_id", orgB);
        if ((sel.data as Row[] | null)?.length)
          failures.push(`${label}: SELECT saw ${sel.data!.length}`);

        await c
          .from(t.name as never)
          .update({ organization_id: orgA } as never)
          .eq("organization_id", orgB);
        await c
          .from(t.name as never)
          .delete()
          .eq("organization_id", orgB);

        if (before[0]) {
          const ins = await c
            .from(t.name as never)
            .insert(copyOf(before[0], t, orgB, members[role].id) as never);
          if (!ins.error) failures.push(`${label}: INSERT into B succeeded`);
          else if (ins.error.code !== "42501")
            failures.push(`${label}: INSERT into B refused for another reason (${ins.error.code})`);
          if (t.fks.some((f) => before[0]![f] != null)) {
            const cross = await c
              .from(t.name as never)
              .insert(copyOf(before[0], t, orgA, members[role].id) as never);
            if (!cross.error) failures.push(`${label}: INSERT into A referencing B succeeded`);
            else crossCodes.add(`${t.name}:${cross.error.code}`);
          }
        }
      }
      const [{ n: countAfter }] = await db.unsafe<{ n: number }[]>(
        `select count(*)::int as n from public."${t.name}" where organization_id = $1`,
        [orgB],
      );
      if (countAfter !== countBefore)
        failures.push(`${t.name}: B's row count changed ${countBefore} → ${countAfter}`);
    }
    // A cross-tenant reference is refused by RLS (42501) or a tenant-scoped composite foreign
    // key (23503), never by an unrelated constraint.
    for (const entry of crossCodes) {
      const code = entry.split(":")[1];
      if (code !== "42501" && code !== "23503")
        failures.push(`${entry}: cross-tenant reference refused for another reason`);
    }
    expect(new Set([...crossCodes].map((e) => e.split(":")[0])).size).toBeGreaterThan(15);
    expect(failures).toEqual([]);
  }, 300_000);

  it("B's own owner still sees B's data (positive control)", async () => {
    // Tables signed-in users cannot SELECT at all (read through functions instead).
    const noSelect: string[] = [];
    for (const t of tables.filter((x) => x.orgColumn)) {
      const [{ ok }] = await db<{ ok: boolean }[]>`
        select has_table_privilege('authenticated', ${"public." + t.name}, 'select') as ok`;
      if (!ok) noSelect.push(t.name);
    }
    expect(noSelect).toEqual(["organization_invitations"]);
    const failures: string[] = [];
    for (const t of tables.filter((x) => x.orgColumn && !noSelect.includes(x.name))) {
      const visible = await ownerB.client
        .from(t.name as never)
        .select("*")
        .eq("organization_id", orgB)
        .limit(1);
      if (visible.error) failures.push(`${t.name}: ${visible.error.code}`);
    }
    expect(failures).toEqual([]);
  });

  it("profiles of users outside one's organizations are not visible", async () => {
    for (const role of ROLES) {
      const { data } = await members[role].client.from("profiles").select("id").eq("id", ownerB.id);
      expect(data ?? [], role).toEqual([]);
    }
  });
});
