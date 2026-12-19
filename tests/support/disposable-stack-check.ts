import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { apiPairingProblem, disposableDatabaseProblem } from "../integration/disposable-guard";

/**
 * Why the configured Supabase stack is not provably disposable, or null when it is: the
 * database carries the disposable label with this run's token, the API sits next to it, and
 * the API serves exactly that database (C1-17, CX-C1-R2-05, CX-C1-R3-02). Shared by the
 * integration setup and the E2E global setup.
 */
export async function disposableStackProblem(): Promise<string | null> {
  const problem = disposableDatabaseProblem({
    token: process.env.CLOUDLEDGER_DISPOSABLE_DB,
    databaseComment: await databaseComment(process.env.SUPABASE_DB_URL),
    apiUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    dbUrl: process.env.SUPABASE_DB_URL,
  });
  return problem ?? (await apiServesDatabase());
}

async function databaseComment(dbUrl: string | undefined): Promise<string | null> {
  if (!dbUrl) return null;
  const sql = postgres(dbUrl, { max: 1, onnotice: () => {}, connect_timeout: 10 });
  try {
    const [row] = await sql<{ comment: string | null }[]>`
      select shobj_description(oid, 'pg_database') as comment
        from pg_database where datname = current_database()`;
    return row?.comment ?? null;
  } catch {
    return null;
  } finally {
    await sql.end();
  }
}

/**
 * The REST API serves the labelled database: a random value that this database holds (written
 * through the database connection, already proven disposable, the first time) must be read
 * back through the API. Ports alone do not prove that the two belong together (CX-C1-R3-02).
 * Another database has no such row, or another value. One row per database, written once.
 */
const PAIRING_ORG = "00000000-0000-4000-8000-0000d15b0001";
async function apiServesDatabase(): Promise<string | null> {
  const sql = postgres(process.env.SUPABASE_DB_URL!, { max: 1, onnotice: () => {} });
  let expected: string | undefined;
  try {
    await sql`insert into public.organizations (id, name)
              values (${PAIRING_ORG}, ${`Disposable check ${randomBytes(8).toString("hex")}`})
              on conflict (id) do nothing`;
    [{ name: expected } = { name: undefined }] = await sql<{ name: string }[]>`
      select name from public.organizations where id = ${PAIRING_ORG}`;
  } finally {
    await sql.end();
  }

  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) return "SUPABASE_SECRET_KEY is missing.";
  const res = await fetch(
    `${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/organizations?id=eq.${PAIRING_ORG}&select=name`,
    { headers: { apikey: key } },
  ).catch(() => null);
  const rows = res?.ok ? ((await res.json()) as { name: string }[]) : null;
  const pairing = apiPairingProblem(expected, rows?.[0]?.name);
  return pairing
    ? `${pairing} The API and the database must belong to the same disposable stack (scripts/test-stack.mjs).`
    : null;
}
