import type postgres from "postgres";

/** Shared by the upgrade tests (`node scripts/test-stack.mjs upgrade <version> <cmd>`). */

export interface Snapshot {
  columns: Record<string, string[]>;
  digests: Record<string, { rows: number; md5: string | null }>;
}

export async function appliedMigrations(sql: postgres.Sql) {
  return (
    await sql<{ version: string }[]>`select version from supabase_migrations.schema_migrations`
  ).map((r) => r.version);
}

/** Row count and digest of every public table, over the given columns or all of them. */
export async function snapshotTables(
  sql: postgres.Sql,
  columns?: Record<string, string[]>,
): Promise<Snapshot> {
  const cols =
    columns ??
    Object.fromEntries(
      (
        await sql<{ table_name: string; cols: string[] }[]>`
          select c.table_name, array_agg(c.column_name::text order by c.ordinal_position) as cols
            from information_schema.columns c
            join information_schema.tables t
              on t.table_schema = c.table_schema and t.table_name = c.table_name
           where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
           group by c.table_name`
      ).map((r) => [r.table_name, r.cols]),
    );
  const digests: Snapshot["digests"] = {};
  for (const [table, list] of Object.entries(cols)) {
    const select = list.map((c) => `"${c}"`).join(", ");
    const [r] = await sql.unsafe<{ rows: number; md5: string | null }[]>(
      `select count(*)::int as rows, md5(string_agg(j, '|' order by j)) as md5
         from (select row(${select})::text as j from public."${table}") x`,
    );
    digests[table] = r!;
  }
  return { columns: cols, digests };
}

/** Tables whose rows are no longer exactly what they were. */
export function changedTables(before: Snapshot, after: Snapshot): string[] {
  return Object.keys(before.digests).filter(
    (t) =>
      after.digests[t]!.rows !== before.digests[t]!.rows ||
      after.digests[t]!.md5 !== before.digests[t]!.md5,
  );
}

type SeedRow = Record<string, unknown> & { id?: string };

/** Removes what the Microsoft Graph Core demo data adds, for a seed before its migration. */
export function withoutGraphRows(payload: Record<string, unknown>): Record<string, unknown> {
  const rows = (key: string) => (payload[key] as SeedRow[] | undefined) ?? [];
  const graph = new Set(
    rows("cloud_connections")
      .filter((c) => c.provider === "microsoft_graph")
      .map((c) => c.id),
  );
  const newer = new Set<unknown>(["app_credential_expiry", "identity_alert"]);
  const strip = (row: SeedRow): SeedRow => {
    const copy = { ...row };
    delete copy.permission_check;
    delete copy.disconnected_at;
    return copy;
  };
  return {
    ...payload,
    cloud_connections: rows("cloud_connections")
      .filter((c) => !graph.has(c.id))
      .map(strip),
    sync_jobs: rows("sync_jobs").filter((j) => j.kind !== "identity"),
    notifications: rows("notifications").filter((n) => !newer.has(n.category)),
    notification_preferences: rows("notification_preferences").filter(
      (n) => !newer.has(n.category),
    ),
    directory_objects: [],
    directory_credentials: [],
    directory_links: [],
    directory_link_reads: [],
    directory_api_permissions: [],
    directory_changes: [],
  };
}
