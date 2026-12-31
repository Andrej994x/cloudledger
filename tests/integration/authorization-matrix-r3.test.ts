import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateDemoDataset } from "@/lib/demo";
import { buildDemoSeedRows, insertDemoSeed } from "@/lib/demo/seed";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  rawDb,
  sessionOf,
  type TestUser,
} from "./helpers";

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
 * Every client-callable function that takes a tenant-scoped argument is called by every role
 * of A with B's identifiers. A member of another organization must learn no more than an
 * outsider, and B's data must stay byte-identical. Restricted members of B see only their
 * assigned client, in tables and functions alike.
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
interface Entity {
  client: string;
  connection: string;
  subscription: string;
  resource: string;
  /** The client's Microsoft Graph connection and one user it holds. */
  graph: string;
  object: string;
  /** One of its app registrations, one with an entry in the change history where there is one. */
  application: string;
  applicationName: string;
  /** The Azure resource of one of its managed identities. */
  identityOf: string;
}
let orgB: string;
let ownerB: TestUser;
const members = {} as Record<(typeof ROLES)[number], TestUser>;
/** A signed-in user (aal2, Terms accepted) with no organization at all. */
let outsider: TestUser;
/** Restricted members of B, assigned to `target` only. */
const restricted: TestUser[] = [];
/** B's entities: the busiest client (assigned to the restricted members) and another one. */
let target: Entity;
let other: Entity;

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
  return db.unsafe(`select * from public."${table}" where organization_id = $1 limit 50`, [org]);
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

  const entities = await db<Pick<Entity, "client" | "connection" | "subscription" | "resource">[]>`
    select c.client_id as client, s.connection_id as connection, s.id as subscription,
           c.resource_id as resource
      from public.cost_records c
      join public.cloud_subscriptions s on s.id = c.subscription_id
     where c.organization_id = ${orgB} and c.resource_id is not null
     group by 1, 2, 3, 4
     order by count(*) desc`;
  // The two clients whose demo data includes a Microsoft Graph connection, the directory with a
  // history first, so that every function has something to return.
  const directories = await db<
    Pick<Entity, "client" | "graph" | "object" | "application" | "applicationName" | "identityOf">[]
  >`
    select u.client_id as client, u.connection_id as graph, min(u.object_id::text) as object,
           app.object_id as application, app.display_name as "applicationName",
           coalesce((select min(p.properties ->> 'azureResourceId') from public.directory_objects p
                      where p.connection_id = u.connection_id), '/none') as "identityOf"
      from public.directory_objects u
      cross join lateral (
        select a.object_id, a.display_name from public.directory_objects a
         where a.connection_id = u.connection_id and a.object_type = 'application'
         order by exists (select 1 from public.directory_changes h
                           where h.connection_id = a.connection_id and h.object_id = a.object_id) desc, a.object_id
         limit 1) app
     where u.organization_id = ${orgB} and u.object_type = 'user'
     group by 1, 2, 4, 5
     order by (select count(*) from public.directory_changes h where h.connection_id = u.connection_id) desc`;
  const full = entities.flatMap((e) => {
    const d = directories.find((x) => x.client === e.client);
    return d ? [{ ...e, ...d }] : [];
  });
  target = full.find((e) => e.client === directories[0]!.client)!;
  other = full.find((e) => e.client !== target.client)!;
  // Demo-seeded connections are synthetic, which no one can manage; make the two used here real
  // (no credential is stored) so the connection functions have something to refuse.
  await db`update public.cloud_connections
              set is_synthetic = false, auth_method = 'service_principal',
                  application_id = ${randomUUID()}
            where id in (${target.connection}, ${other.connection})`;
  for (const role of ["viewer", "cloud_engineer"] as const) {
    const user = await createTestUser(`matrix-restricted-${role}`);
    await addMember(orgB, user, role, "restricted", [target.client]);
    restricted.push(user);
  }
  outsider = await createTestUser("matrix-outsider");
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
          // A row that references B in every foreign key, so that the copy into A cannot
          // collide with A's own rows (for example its organization-wide policy).
          const crossRow =
            before.find((r) => t.fks.length && t.fks.every((f) => r[f] != null)) ??
            before.find((r) => t.fks.some((f) => r[f] != null));
          if (crossRow) {
            const cross = await c
              .from(t.name as never)
              .insert(copyOf(crossRow, t, orgA, members[role].id) as never);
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
      else if (!(visible.data as Row[]).length) failures.push(`${t.name}: no rows visible`);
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

/** Arguments that name another tenant's data; a function taking one is called with B's. */
const TENANT_ARGS = [
  "p_org",
  "p_client",
  "p_connection_id",
  "p_source",
  "p_connection",
  "p_resource",
  "p_subscription",
  "p_session_id",
  "p_assignments",
];

/** Client-callable functions without a tenant-scoped argument, and why. */
const NO_TENANT_TARGET: Record<string, string> = {
  accept_invitation: "token-bound (invitation tests)",
  accept_terms: "caller only",
  account_auth_methods: "caller only",
  account_deletion_check: "caller only",
  check_rate_limit: "caller only",
  check_request: "pre-request hook",
  create_organization: "creates the caller's own organization",
  current_session: "caller only",
  delete_own_account: "caller only",
  mfa_status: "caller only",
  my_security_activity: "caller only",
  my_sessions: "caller only",
  terms_status: "caller only",
};

interface Fn {
  name: string;
  args: string[];
  readOnly: boolean;
}

async function callableFunctions(): Promise<Fn[]> {
  const rows = await db<{ name: string; args: string[] | null; volatile: string }[]>`
    select p.proname as name, p.proargnames[1:p.pronargs] as args, p.provolatile::text as volatile
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype
       and has_function_privilege('authenticated', p.oid, 'execute')
     order by 1`;
  return rows.map((r) => ({ name: r.name, args: r.args ?? [], readOnly: r.volatile !== "v" }));
}

type Entities = typeof target;

function argValue(name: string, e: Entities): unknown {
  const values: Record<string, unknown> = {
    p_org: orgB,
    p_client: e.client,
    p_connection_id: e.connection,
    p_source: e.connection,
    p_other_id: e.graph,
    p_connection: e.graph,
    p_object_ids: [e.object],
    p_type: "application",
    p_query: e.applicationName,
    p_check: "high_impact",
    p_relation: "application_owner",
    p_object_id: e.application,
    p_target_id: null,
    p_resource_ids: [e.identityOf],
    p_area: null,
    p_action: null,
    p_high_impact: null,
    p_filter: "returned",
    p_limit: 50,
    p_offset: 0,
    p_resource: e.resource,
    p_subscription: e.subscription,
    p_session_id: sessionOf(ownerB.id),
    p_assignments: [{ id: e.resource, project_id: null, environment_id: null }],
    p_project: null,
    p_environment: null,
    p_provider: null,
    p_from: "2000-01-01",
    p_to: "2100-01-01",
    p_group: "day",
    p_since: "2000-01-01T00:00:00Z",
    p_kind: "full",
    p_id: randomUUID(),
    p_display_name: "Matrix",
    p_application_id: randomUUID(),
    p_tenant_id: randomUUID(),
    p_key_version: 1,
    p_iv: "TEST_ONLY_x",
    p_auth_tag: "TEST_ONLY_x",
    p_ciphertext: "TEST_ONLY_x",
    p_source_revision: 1,
    p_updated_at: null,
    p_other_updated_at: null,
    p_other_key_version: 1,
    p_other_iv: "TEST_ONLY_x",
    p_other_auth_tag: "TEST_ONLY_x",
    p_other_ciphertext: "TEST_ONLY_x",
    p_expires_at: null,
    p_subscription_count: 0,
    p_seen: { [e.subscription]: "monitored" },
    p_seen_new_subscriptions: "include",
    p_monitored: [],
    p_new_subscriptions: "include",
  };
  if (!(name in values)) throw new Error(`no matrix value for argument ${name}`);
  return values[name];
}

async function call(user: TestUser, fn: Fn, e: Entities) {
  const args = Object.fromEntries(fn.args.map((a) => [a, argValue(a, e)]));
  const res = await user.client.rpc(fn.name as never, args as never);
  return { error: res.error?.code ?? null, data: res.error ? null : (res.data ?? null) };
}

/** Byte-level fingerprint of every row organization B owns, plus the B owner's session. */
async function fingerprintB(): Promise<string> {
  const parts: string[] = [];
  for (const t of tables.filter((x) => x.orgColumn)) {
    const [{ h }] = await db.unsafe<{ h: string | null }[]>(
      `select md5(string_agg(t::text, ',' order by t::text)) as h
         from public."${t.name}" t where organization_id = $1`,
      [orgB],
    );
    parts.push(`${t.name}:${h}`);
  }
  const [{ n }] = await db<{ n: number }[]>`
    select count(*)::int as n from auth.sessions where id = ${sessionOf(ownerB.id)}`;
  parts.push(`session:${n}`);
  return parts.join("|");
}

describe("catalog-driven function matrix (R3b)", () => {
  let fns: Fn[] = [];
  beforeAll(async () => {
    fns = (await callableFunctions()).filter((f) => f.args.some((a) => TENANT_ARGS.includes(a)));
  });

  it("classifies every client-callable function", async () => {
    const unclassified = (await callableFunctions())
      .filter((f) => !f.args.some((a) => TENANT_ARGS.includes(a)))
      .map((f) => f.name)
      .filter((n) => !(n in NO_TENANT_TARGET));
    expect(unclassified, "functions to classify in NO_TENANT_TARGET or TENANT_ARGS").toEqual([]);
    expect(fns.length).toBeGreaterThan(15);
  });

  it("B's owner gets data from every read function an outsider does not (positive control)", async () => {
    const vacuous: string[] = [];
    for (const fn of fns.filter((f) => f.readOnly)) {
      const mine = await call(ownerB, fn, target);
      const theirs = await call(outsider, fn, target);
      if (mine.error || JSON.stringify(mine.data) === JSON.stringify(theirs.data))
        vacuous.push(`${fn.name}: ${mine.error ?? "same result as an outsider"}`);
    }
    expect(vacuous).toEqual([]);
  });

  it("no role of A learns more than an outsider or changes anything through a function", async () => {
    const before = await fingerprintB();
    const failures: string[] = [];
    for (const fn of fns) {
      const baseline = await call(outsider, fn, target);
      for (const role of ROLES) {
        const res = await call(members[role], fn, target);
        if (res.error) continue;
        if (baseline.error)
          failures.push(`${fn.name} × ${role}: succeeded where an outsider is refused`);
        else if (JSON.stringify(res.data) !== JSON.stringify(baseline.data))
          failures.push(`${fn.name} × ${role}: ${JSON.stringify(res.data).slice(0, 120)}`);
      }
    }
    expect(failures).toEqual([]);
    expect(await fingerprintB()).toBe(before);
  }, 300_000);

  it("restricted members of B learn nothing about an unassigned client through a function", async () => {
    const clientScoped = [
      "p_client",
      "p_connection_id",
      "p_source",
      "p_connection",
      "p_resource",
      "p_subscription",
      "p_assignments",
    ];
    const before = await fingerprintB();
    const failures: string[] = [];
    for (const fn of fns.filter((f) => f.args.some((a) => clientScoped.includes(a)))) {
      const baseline = await call(outsider, fn, other);
      for (const user of restricted) {
        const res = await call(user, fn, other);
        if (res.error) continue;
        if (baseline.error) failures.push(`${fn.name}: succeeded where an outsider is refused`);
        else if (JSON.stringify(res.data) !== JSON.stringify(baseline.data))
          failures.push(`${fn.name}: ${JSON.stringify(res.data).slice(0, 120)}`);
      }
    }
    expect(failures).toEqual([]);
    expect(await fingerprintB()).toBe(before);
  }, 300_000);
});

describe("restricted client access across every table (R3b)", () => {
  it("restricted members of B see only rows of their assigned client", async () => {
    const failures: string[] = [];
    let assignedRows = 0;
    const withClient = await db<{ name: string }[]>`
      select c.table_name as name from information_schema.columns c
       where c.table_schema = 'public' and c.column_name = 'client_id'
         and has_table_privilege('authenticated', format('%I.%I', c.table_schema, c.table_name), 'select')`;
    for (const { name } of withClient) {
      for (const user of restricted) {
        const { data, error } = await user.client
          .from(name as never)
          .select("client_id")
          .eq("organization_id", orgB);
        if (error) {
          failures.push(`${name}: ${error.code}`);
          continue;
        }
        for (const row of data as { client_id: string | null }[]) {
          if (row.client_id === target.client) assignedRows++;
          else if (row.client_id !== null) failures.push(`${name}: row of client ${row.client_id}`);
        }
      }
    }
    expect(failures).toEqual([]);
    expect(assignedRows).toBeGreaterThan(0);
  });
});
