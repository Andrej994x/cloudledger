import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { announceExpiringCredentials, RETENTION_KINDS, runRetention } from "@/lib/sync/retention";
import {
  admin,
  anon,
  createOrg,
  createTestUser,
  rawDb,
  seedEstate,
  type EstateFixture,
  type TestUser,
} from "./helpers";

/**
 * C-06: retention runs for one organization after the other. A slow, failing or locked one does
 * not keep another organization's data longer. Disposable database only: the faults are triggers
 * and locks made here.
 */
const db = admin();
const sql = rawDb();
const STEP = "public.apply_organization_retention(uuid, text[], integer)";

interface Tenant {
  org: string;
  estate: EstateFixture;
}
let owner: TestUser;
let bad: Tenant;
let good: Tenant;

async function tenant(name: string): Promise<Tenant> {
  const org = await createOrg(owner, name);
  return { org, estate: await seedEstate(org, `${name} client`) };
}
const oldMetrics = (t: Tenant, rows: number) =>
  sql`insert into public.metric_records
        (organization_id, client_id, resource_id, metric, aggregation, granularity, bucket_start, value)
      select ${t.org}, ${t.estate.clientId}, ${t.estate.resourceId}, 'cpu_percent', 'average', 'P1D',
             now() - interval '500 days' - make_interval(mins => n), 1
        from generate_series(1, ${rows}) n`;
const oldChange = (t: Tenant) =>
  sql`insert into public.resource_changes
        (organization_id, client_id, resource_id, change_type, resource_name, summary, source, detected_at)
      values (${t.org}, ${t.estate.clientId}, ${t.estate.resourceId}, 'config_changed', 'app-web', 'old', 'sync', now() - interval '900 days')`;
const count = async (table: string, t: Tenant) =>
  Number(
    (
      await sql.unsafe(
        `select count(*) n from public.${table} where organization_id = '${t.org}'
           and ${table === "metric_records" ? "bucket_start < now() - interval '400 days'" : "detected_at < now() - interval '730 days'"}`,
      )
    )[0]!.n,
  );
/** Only the given organizations are due; every other one of this shared database has had its turn. */
async function due(...tenants: Tenant[]) {
  await sql`insert into private.retention_state (organization_id, due_at)
            select id, now() + interval '1 day' from public.organizations
            on conflict (organization_id) do update set due_at = excluded.due_at`;
  for (const [i, t] of tenants.entries())
    await sql`update private.retention_state set due_at = now() - interval '1 day' + make_interval(secs => ${i})
               where organization_id = ${t.org}`;
}
const step = (t: Tenant, args: { p_kinds?: string[]; p_limit?: number } = {}) =>
  db.rpc("apply_organization_retention", { p_org: t.org, ...args });

/** A fault that hits one organization's rows of one table. */
async function fault(table: string, t: Tenant, statement: string) {
  await sql.unsafe(`
    create or replace function private.test_retention_fault() returns trigger language plpgsql as $f$
    begin
      if old.organization_id = '${t.org}' then ${statement} end if;
      return old;
    end $f$;
    create or replace trigger test_retention_fault before delete on public.${table}
      for each row execute function private.test_retention_fault();`);
}
const repair = () => sql.unsafe(`drop function if exists private.test_retention_fault() cascade;`);

beforeAll(async () => {
  owner = await createTestUser("retention-owner");
  bad = await tenant("Retention, in trouble");
  good = await tenant("Retention, fine");
}, 60_000);
beforeEach(async () => {
  await sql`delete from public.metric_records where organization_id in (${bad.org}, ${good.org})`;
  await sql`delete from public.resource_changes where organization_id in (${bad.org}, ${good.org})`;
});
afterEach(repair);
afterAll(() => sql.end());

describe("one organization's problem is its own", () => {
  it("a kind that fails is reported; its other kinds and the other organization are done", async () => {
    await Promise.all([oldMetrics(bad, 5), oldChange(bad), oldMetrics(good, 5), oldChange(good)]);
    await fault(
      "metric_records",
      bad,
      "raise exception 'TEST_ONLY_CANARY' using errcode = 'XX001';",
    );
    await due(bad, good);
    const log = vi.fn();
    await runRetention(db, log);
    expect(await count("metric_records", bad)).toBe(5);
    expect(await count("resource_changes", bad)).toBe(0);
    expect(await count("metric_records", good)).toBe(0);
    expect(await count("resource_changes", good)).toBe(0);
    expect(log.mock.calls.flat()).toEqual([
      `retention: metrics of organization ${bad.org} failed (XX001)`,
    ]);
    // Recovery: once the cause is gone, the next turn deletes what was left.
    await repair();
    await due(bad);
    await runRetention(db, log);
    expect(await count("metric_records", bad)).toBe(0);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("a deletion that takes too long is ended for its organization and kind alone", async () => {
    await Promise.all([oldMetrics(bad, 3), oldChange(bad), oldMetrics(good, 3)]);
    await fault("metric_records", bad, "perform pg_sleep(30);");
    // The real limit is 20 seconds; the shorter one here keeps the test short.
    await sql.unsafe(`alter function ${STEP} set statement_timeout = '1s'`);
    await sql`notify pgrst, 'reload schema'`;
    await new Promise((r) => setTimeout(r, 2_000));
    try {
      await due(bad, good);
      const log = vi.fn();
      const started = Date.now();
      await runRetention(db, log);
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(await count("metric_records", good)).toBe(0);
      expect(await count("resource_changes", bad)).toBe(0);
      expect(await count("metric_records", bad)).toBe(3);
      expect(log.mock.calls.flat().join("\n")).toContain(
        `metrics of organization ${bad.org} failed (57014)`,
      );
      await repair();
      await due(bad);
      await runRetention(db, log);
      expect(await count("metric_records", bad)).toBe(0);
    } finally {
      await sql.unsafe(`alter function ${STEP} set statement_timeout = '20s'`);
      await sql`notify pgrst, 'reload schema'`;
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }, 60_000);

  it("the time limits are part of the functions", async () => {
    const rows = await sql<{ proname: string; proconfig: string[] }[]>`
      select proname, proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and proname in ('claim_retention_organization',
         'apply_organization_retention', 'apply_account_retention', 'announce_expiring_credentials')`;
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.proconfig.join(" "), r.proname).toMatch(/statement_timeout=\d+s/);
      expect(r.proconfig, r.proname).toContain("lock_timeout=2s");
    }
  });

  it("rows somebody else holds are left for the next turn, without waiting", async () => {
    await oldMetrics(bad, 4);
    await sql.begin(async (tx) => {
      await tx`select id from public.metric_records where organization_id = ${bad.org} limit 1 for update`;
      const started = Date.now();
      const { data, error } = await step(bad, { p_kinds: ["metrics"] });
      expect(error).toBeNull();
      expect(data).toMatchObject({ deleted: { metrics: 3 }, failed: {}, more: false });
      expect(Date.now() - started).toBeLessThan(1_500);
    });
    expect(await count("metric_records", bad)).toBe(1);
    await step(bad, { p_kinds: ["metrics"] });
    expect(await count("metric_records", bad)).toBe(0);
  });

  it("unreadable settings: nothing on a guessed period, personal data on the fixed one", async () => {
    const rollback = new Error("rollback");
    await oldMetrics(bad, 2);
    await expect(
      sql.begin(async (tx) => {
        await tx`alter table public.organizations drop constraint organizations_settings_valid`;
        await tx`update public.organizations set settings = '{"retention_days":{"metrics":"forever"}}'
                  where id = ${bad.org}`;
        const [{ r }] =
          (await tx`select public.apply_organization_retention(${bad.org}) as r`) as unknown as [
            { r: { deleted: Record<string, number>; unreadable_settings: string[] } },
          ];
        expect(r.unreadable_settings).toEqual(
          expect.arrayContaining(["metrics", "changes", "sync_events", "notifications"]),
        );
        expect(Object.keys(r.deleted).sort()).toEqual(["activity", "directory", "staged"]);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});

describe("large amounts go in portions", () => {
  it("12,000 rows are three portions, and the other organization has its turn in between", async () => {
    await Promise.all([oldMetrics(bad, 12_000), oldMetrics(good, 10)]);
    await due(bad, good);
    const turns: string[] = [];
    for (;;) {
      const { data: org, error } = await db.rpc("claim_retention_organization");
      expect(error).toBeNull();
      if (!org) break;
      turns.push(org);
      const { data } = await db.rpc("apply_organization_retention", { p_org: org });
      expect((data as { deleted: { metrics: number } }).deleted.metrics).toBeLessThanOrEqual(5_000);
    }
    expect(turns).toEqual([bad.org, good.org, bad.org, bad.org]);
    expect(await count("metric_records", bad)).toBe(0);
  });

  it("a run that ends early goes on where it stopped, also in a new worker", async () => {
    await Promise.all([oldMetrics(bad, 2), oldMetrics(good, 2)]);
    await due(bad, good);
    const log = vi.fn();
    let time = 0;
    // The clock passes the budget after the first organization.
    await runRetention(db, log, { budgetMs: 10, clock: () => (time += 6) });
    expect(await count("metric_records", bad)).toBe(0);
    expect(await count("metric_records", good)).toBe(2);
    expect(log).toHaveBeenCalledWith("retention: not finished in this run; the next one continues");
    await runRetention(db, vi.fn());
    expect(await count("metric_records", good)).toBe(0);
  });

  it("two workers never get the same organization", async () => {
    const more = await Promise.all([1, 2].map((n) => tenant(`Retention, further ${n}`)));
    await due(bad, good, ...more);
    const claims = await Promise.all(
      Array.from({ length: 4 }, () => db.rpc("claim_retention_organization")),
    );
    const got = claims.map((c) => c.data).filter(Boolean);
    expect(new Set(got).size).toBe(got.length);
    // Whatever a concurrent claim passed over is still due.
    for (;;) {
      const { data } = await db.rpc("claim_retention_organization");
      if (!data) break;
      got.push(data);
    }
    expect(got.sort()).toEqual([bad, good, ...more].map((t) => t.org).sort());
  });

  it("a new organization is due at once and a deleted one is forgotten", async () => {
    await due();
    const fresh = await tenant("Retention, new");
    expect((await db.rpc("claim_retention_organization")).data).toBe(fresh.org);
    await sql`delete from public.organizations where id = ${fresh.org}`;
    expect((await step(fresh)).data).toMatchObject({ deleted: {}, failed: {}, more: false });
    expect((await db.rpc("claim_retention_organization")).data).toBeNull();
    const [left] =
      await sql`select 1 from private.retention_state where organization_id = ${fresh.org}`;
    expect(left).toBeUndefined();
  });
});

describe("directory data (GR-05)", () => {
  async function directory(t: Tenant, over: Record<string, unknown> = {}) {
    const read = {
      status: "available",
      checkedAt: "2026-01-01T00:00:00.000Z",
      lastCompleteAt: "2026-01-01T00:00:00.000Z",
    };
    const { data, error } = await db
      .from("cloud_connections")
      .insert({
        organization_id: t.org,
        client_id: t.estate.clientId,
        provider: "microsoft_graph",
        display_name: "Directory",
        auth_method: "service_principal",
        external_tenant_id: randomUUID(),
        application_id: randomUUID(),
        status: "active",
        capabilities: { directory_applications: read, directory_users: read },
        ...over,
      })
      .select("id, external_tenant_id")
      .single();
    if (error) throw error;
    await sql`insert into public.directory_objects (organization_id, client_id, connection_id, tenant_id,
                object_type, object_id, display_name, first_seen_at, last_seen_at)
              select ${t.org}, ${t.estate.clientId}, ${data.id}, ${data.external_tenant_id}, 'application',
                     'object-' || n, 'App ' || n, now(), now() from generate_series(1, 7) n`;
    await sql`insert into public.directory_credentials (organization_id, client_id, connection_id, object_type,
                object_id, credential_key, kind, end_at, first_seen_at, last_seen_at)
              select ${t.org}, ${t.estate.clientId}, ${data.id}, 'application', 'object-' || n, 'key', 'secret',
                     now(), now(), now() from generate_series(1, 7) n`;
    return data.id;
  }
  /** The database sets the date itself when a connection is switched off; only then is it moved. */
  const disconnect = async (id: string, days: number) => {
    await sql`update public.cloud_connections set status = 'disabled' where id = ${id}`;
    await sql`update public.cloud_connections
                 set disconnected_at = now() - make_interval(days => ${days}) where id = ${id}`;
  };
  const left = async (id: string) => {
    const [r] = await sql<{ objects: number; credentials: number; capabilities: unknown }[]>`
      select (select count(*)::int from public.directory_objects where connection_id = ${id}) objects,
             (select count(*)::int from public.directory_credentials where connection_id = ${id}) credentials,
             (select capabilities from public.cloud_connections where id = ${id}) capabilities`;
    return r!;
  };
  const portion = async (t: Tenant, p_limit: number) => {
    const { data, error } = await step(t, { p_kinds: ["directory"], p_limit });
    expect(error).toBeNull();
    return data;
  };

  it("a disconnected directory is unread from the first portion on, never partly there", async () => {
    const id = await directory(bad);
    await disconnect(id, 29);
    await portion(bad, 5);
    expect(await left(id)).toMatchObject({ objects: 7, credentials: 7 });
    expect((await left(id)).capabilities).not.toEqual({});
    await disconnect(id, 31);
    expect(await portion(bad, 5)).toMatchObject({ deleted: { directory: 5 }, more: true });
    expect(await left(id)).toEqual({ objects: 2, credentials: 2, capabilities: {} });
    expect(await portion(bad, 5)).toMatchObject({ deleted: { directory: 2 }, more: false });
    expect(await left(id)).toEqual({ objects: 0, credentials: 0, capabilities: {} });
  });

  it("connected again in between: the rest stays, and the directory counts as unread", async () => {
    const id = await directory(bad);
    await disconnect(id, 31);
    await portion(bad, 3);
    await sql`update public.cloud_connections set status = 'active', disconnected_at = null where id = ${id}`;
    await portion(bad, 100);
    expect(await left(id)).toEqual({ objects: 4, credentials: 4, capabilities: {} });
  });

  it("while somebody holds the connection, neither its state nor its data is touched", async () => {
    const id = await directory(bad);
    await disconnect(id, 31);
    await sql.begin(async (tx) => {
      await tx`select 1 from public.cloud_connections where id = ${id} for update`;
      expect(await portion(bad, 100)).toMatchObject({ failed: {} });
    });
    const after = await left(id);
    expect(after).toMatchObject({ objects: 7, credentials: 7 });
    expect(after.capabilities).not.toEqual({});
    await portion(bad, 100);
    expect((await left(id)).objects).toBe(0);
  });

  it("objects no longer returned leave after 30 days; one returned again stays", async () => {
    const id = await directory(good);
    await sql`update public.directory_objects set not_returned_since = now() - interval '31 days'
               where connection_id = ${id} and object_id in ('object-1', 'object-2')`;
    await sql`update public.directory_objects set not_returned_since = now() - interval '29 days'
               where connection_id = ${id} and object_id = 'object-3'`;
    await sql`update public.directory_credentials set not_returned_since = now() - interval '31 days'
               where connection_id = ${id} and object_id = 'object-4'`;
    await sql`update public.directory_objects set not_returned_since = null
               where connection_id = ${id} and object_id = 'object-2'`;
    await portion(good, 100);
    expect(await left(id)).toMatchObject({ objects: 6, credentials: 5 });
    expect((await left(id)).capabilities).not.toEqual({});
  });
});

describe("notices about end dates", () => {
  it("a connection that fails is reported and tried again; the others get theirs once", async () => {
    // Two of their own: the directories above have end dates as well.
    const [bad, good] = [await tenant("Notices, in trouble"), await tenant("Notices, fine")];
    const expiring = (t: Tenant) =>
      sql`update public.cloud_connections set credential_expires_at = now() + interval '3 days'
           where id = ${t.estate.connectionId}`;
    await Promise.all([expiring(bad), expiring(good)]);
    const notices = async (t: Tenant) =>
      (
        await sql`select 1 from public.notifications
                   where organization_id = ${t.org} and category = 'credential_expiring'`
      ).length;
    await sql.unsafe(`
      create or replace function private.test_retention_fault() returns trigger language plpgsql as $f$
      begin
        if new.organization_id = '${bad.org}' then raise exception 'TEST_ONLY_CANARY'; end if;
        return new;
      end $f$;
      create or replace trigger test_retention_fault before insert on public.notifications
        for each row execute function private.test_retention_fault();`);
    const log = vi.fn();
    await announceExpiringCredentials(db, log);
    expect(await notices(good)).toBe(1);
    expect(await notices(bad)).toBe(0);
    expect(log.mock.calls.flat().join("\n")).toContain(
      `credential notices failed for 1 connection(s): ${bad.estate.connectionId}`,
    );
    expect(log.mock.calls.flat().join("\n")).not.toContain("TEST_ONLY_CANARY");
    await repair();
    await announceExpiringCredentials(db, log);
    await announceExpiringCredentials(db, log);
    expect(await notices(bad)).toBe(1);
    expect(await notices(good)).toBe(1);
  });
});

describe("only the worker may run it", () => {
  it.each(["signed in as an owner", "not signed in"])("%s: refused", async (who) => {
    const client = who === "not signed in" ? anon() : owner.client;
    const calls = [
      client.rpc("claim_retention_organization"),
      client.rpc("apply_organization_retention", { p_org: good.org }),
      client.rpc("apply_account_retention"),
      client.rpc("announce_expiring_credentials"),
    ];
    for (const r of await Promise.all(calls)) expect(r.error?.code).toBe("42501");
  });

  it("a request for another kind, or without a sensible portion, is refused", async () => {
    expect((await step(good, { p_kinds: ["audit_logs"] })).error?.code).toBe("22023");
    for (const p_limit of [0, -1, 1_000_000])
      expect((await step(good, { p_limit })).error?.code).toBe("22023");
  });

  it("names the same kinds as the worker", async () => {
    const { data } = await step(good);
    expect(Object.keys((data as { deleted: object }).deleted).sort()).toEqual(
      [...RETENTION_KINDS].sort(),
    );
  });
});
