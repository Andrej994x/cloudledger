import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runMaintenanceTurns } from "@/lib/sync/maintenance-turns";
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
/** Kinds of data of one organization, each with its own turn (`private.retention_kinds`). */
const KINDS = 10;
const TURN = "public.run_maintenance_turn(text, uuid, integer)";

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
/** Only the given organizations are due; everything else in this shared database had its turn. */
async function due(...tenants: Tenant[]) {
  await db.rpc("refresh_maintenance_turns");
  await sql`update private.maintenance_turns set due_at = now() + interval '1 day'`;
  for (const [i, t] of tenants.entries())
    await sql`update private.maintenance_turns
                 set due_at = now() - interval '1 day' + make_interval(secs => ${i})
               where subject_id = ${t.org}`;
}
const claim = async () => {
  const { data, error } = await db.rpc("claim_maintenance_turn");
  if (error) throw error;
  return data as unknown as { task: string | null; subject_id: string | null };
};
const turn = (t: Tenant, p_task: string, p_limit?: number) =>
  db.rpc("run_maintenance_turn", { p_task, p_subject: t.org, ...(p_limit ? { p_limit } : {}) });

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
    await runMaintenanceTurns(db, log);
    expect(await count("metric_records", bad)).toBe(5);
    expect(await count("resource_changes", bad)).toBe(0);
    expect(await count("metric_records", good)).toBe(0);
    expect(await count("resource_changes", good)).toBe(0);
    expect(log.mock.calls.flat()).toEqual([
      `maintenance: metrics of organization ${bad.org} failed (XX001)`,
    ]);
    // Recovery: once the cause is gone, the next turn deletes what was left.
    await repair();
    await due(bad);
    await runMaintenanceTurns(db, log);
    expect(await count("metric_records", bad)).toBe(0);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("a deletion that takes too long is ended for its organization and kind alone", async () => {
    await Promise.all([oldMetrics(bad, 3), oldChange(bad), oldMetrics(good, 3)]);
    await fault("metric_records", bad, "perform pg_sleep(30);");
    // The real limit is 20 seconds; the shorter one here keeps the test short.
    await sql.unsafe(`alter function ${TURN} set statement_timeout = '1s'`);
    await sql`notify pgrst, 'reload schema'`;
    await new Promise((r) => setTimeout(r, 2_000));
    try {
      await due(bad, good);
      const log = vi.fn();
      const started = Date.now();
      await runMaintenanceTurns(db, log);
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(await count("metric_records", good)).toBe(0);
      expect(await count("resource_changes", bad)).toBe(0);
      expect(await count("metric_records", bad)).toBe(3);
      expect(log.mock.calls.flat().join("\n")).toContain(
        `metrics of organization ${bad.org} failed (57014)`,
      );
      await repair();
      await due(bad);
      await runMaintenanceTurns(db, log);
      expect(await count("metric_records", bad)).toBe(0);
    } finally {
      await sql.unsafe(`alter function ${TURN} set statement_timeout = '20s'`);
      await sql`notify pgrst, 'reload schema'`;
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }, 60_000);

  it("the time limits are part of the functions", async () => {
    const rows = await sql<{ proname: string; proconfig: string[] }[]>`
      select proname, proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and proname in ('refresh_maintenance_turns',
         'claim_maintenance_turn', 'run_maintenance_turn')`;
    expect(rows).toHaveLength(3);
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
      const { data, error } = await turn(bad, "metrics");
      expect(error).toBeNull();
      expect(data).toEqual({ deleted: 3, more: false });
      expect(Date.now() - started).toBeLessThan(1_500);
    });
    expect(await count("metric_records", bad)).toBe(1);
    await turn(bad, "metrics");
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
        const run = async (task: string) =>
          (
            await tx<{ r: { unreadable_settings?: boolean } }[]>`
              select public.run_maintenance_turn(${task}, ${bad.org}) as r`
          )[0]!.r.unreadable_settings ?? false;
        for (const task of [
          "metrics",
          "changes",
          "sync_events",
          "notifications",
          "provider_records",
        ])
          expect(await run(task), task).toBe(true);
        for (const task of ["activity", "directory", "staged"])
          expect(await run(task), task).toBe(false);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});

describe("large amounts go in portions", () => {
  it("12,000 rows are three portions, and everything else has its turn in between", async () => {
    await Promise.all([oldMetrics(bad, 12_000), oldMetrics(good, 10)]);
    await due(bad, good);
    const turns: string[] = [];
    for (;;) {
      const { task, subject_id } = await claim();
      if (!task) break;
      turns.push(`${subject_id === bad.org ? "bad" : "good"}:${task}`);
      const { data } = await db.rpc("run_maintenance_turn", {
        p_task: task,
        p_subject: subject_id!,
      });
      expect((data as { deleted: number }).deleted).toBeLessThanOrEqual(5_000);
    }
    expect(turns).toHaveLength(2 * KINDS + 2);
    expect(new Set(turns.slice(0, 2 * KINDS)).size).toBe(2 * KINDS);
    expect(turns.slice(2 * KINDS)).toEqual(["bad:metrics", "bad:metrics"]);
    expect(await count("metric_records", bad)).toBe(0);
  });

  it("a run that ends early goes on where it stopped, also in a new worker", async () => {
    await Promise.all([oldMetrics(bad, 2), oldMetrics(good, 2)]);
    await due(bad, good);
    const log = vi.fn();
    let time = 0;
    // The clock passes the budget after the turns of the first organization.
    await runMaintenanceTurns(db, log, { budgetMs: KINDS, clock: () => time++ });
    expect(await count("metric_records", bad)).toBe(0);
    expect(await count("metric_records", good)).toBe(2);
    expect(log).toHaveBeenCalledWith(
      "maintenance: not finished in this run; the next one continues",
    );
    await runMaintenanceTurns(db, vi.fn());
    expect(await count("metric_records", good)).toBe(0);
  });

  it("two workers never get the same turn", async () => {
    await due(bad, good);
    const got: string[] = [];
    const worker = async () => {
      for (let i = 0; i < KINDS; i++) {
        const { task, subject_id } = await claim();
        if (task) got.push(`${task} ${subject_id}`);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    // Whatever a concurrent claim passed over is still due.
    for (let c = await claim(); c.task; c = await claim()) got.push(`${c.task} ${c.subject_id}`);
    expect(got).toHaveLength(2 * KINDS);
    expect(new Set(got).size).toBe(2 * KINDS);
  });

  it("a turn that ends the process is not the first one of the next process", async () => {
    await oldMetrics(good, 2);
    await due(bad, good);
    // Workers that die right after their claim: every turn of the first organization.
    for (let i = 0; i < KINDS; i++) expect((await claim()).subject_id).toBe(bad.org);
    await runMaintenanceTurns(db, vi.fn());
    expect(await count("metric_records", good)).toBe(0);
  });

  it("a new organization is due at once and a deleted one is forgotten", async () => {
    await due();
    const fresh = await tenant("Retention, new");
    await db.rpc("refresh_maintenance_turns");
    const subjects: (string | null)[] = [];
    for (let c = await claim(); c.task; c = await claim()) subjects.push(c.subject_id);
    expect(subjects.filter((x) => x === fresh.org)).toHaveLength(KINDS);
    expect(subjects.filter((x) => x !== fresh.org)).toEqual([fresh.estate.connectionId]);
    await sql`delete from public.organizations where id = ${fresh.org}`;
    expect((await turn(fresh, "metrics")).data).toEqual({ deleted: 0, more: false });
    await db.rpc("refresh_maintenance_turns");
    expect((await claim()).task).toBeNull();
    const left = await sql`select 1 from private.maintenance_turns
      where subject_id in (${fresh.org}, ${fresh.estate.connectionId})`;
    expect(left).toHaveLength(0);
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
    const { data, error } = await turn(t, "directory", p_limit);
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
    expect(await portion(bad, 5)).toEqual({ deleted: 5, more: true });
    expect(await left(id)).toEqual({ objects: 2, credentials: 2, capabilities: {} });
    expect(await portion(bad, 5)).toEqual({ deleted: 2, more: false });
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
      expect(await portion(bad, 100)).toEqual({ deleted: 0, more: false });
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
    const connections = [bad.estate.connectionId, good.estate.connectionId];
    const again = async () => {
      await due();
      await sql`update private.maintenance_turns set due_at = now() - interval '1 minute'
                 where task = 'notices' and subject_id = any (${connections})`;
    };
    const log = vi.fn();
    await again();
    await runMaintenanceTurns(db, log);
    expect(await notices(good)).toBe(1);
    expect(await notices(bad)).toBe(0);
    expect(log.mock.calls.flat().sort()).toEqual([
      "created 1 credential notice(s)",
      `maintenance: notices of connection ${bad.estate.connectionId} failed (P0001)`,
    ]);
    await repair();
    for (let i = 0; i < 2; i++) {
      await again();
      await runMaintenanceTurns(db, log);
    }
    expect(await notices(bad)).toBe(1);
    expect(await notices(good)).toBe(1);
  });

  it("the same notices as the function of the earlier worker, and only once between them", async () => {
    const [one, two] = [await tenant("Notices, earlier"), await tenant("Notices, now")];
    await sql`update public.cloud_connections set credential_expires_at = now() + interval '5 days'
               where id in (${one.estate.connectionId}, ${two.estate.connectionId})`;
    const texts = (t: Tenant) =>
      sql`select title, body, severity, link_path from public.notifications
           where organization_id = ${t.org} and category = 'credential_expiring'`;
    await db.rpc("run_maintenance_turn", { p_task: "notices", p_subject: two.estate.connectionId });
    await db.rpc("notify_expiring_credentials");
    const [[a], [b]] = [await texts(one), await texts(two)];
    expect(await texts(one)).toHaveLength(1);
    expect(await texts(two)).toHaveLength(1);
    expect({ ...a, title: "" }).toEqual({ ...b, title: "" });
    expect(a!.title.replace("Notices, earlier", "")).toBe(b!.title.replace("Notices, now", ""));
  });
});

describe("only the worker may run it", () => {
  it.each(["signed in as an owner", "not signed in"])("%s: refused", async (who) => {
    const client = who === "not signed in" ? anon() : owner.client;
    const calls = [
      client.rpc("refresh_maintenance_turns"),
      client.rpc("claim_maintenance_turn"),
      client.rpc("run_maintenance_turn", { p_task: "metrics", p_subject: good.org }),
    ];
    for (const r of await Promise.all(calls)) expect(r.error?.code).toBe("42501");
  });

  it("a request for another kind, or without a sensible portion, is refused", async () => {
    expect((await turn(good, "audit_logs")).error?.code).toBe("22023");
    for (const p_limit of [-1, 1_000_000])
      expect((await turn(good, "metrics", p_limit)).error?.code).toBe("22023");
  });
});
