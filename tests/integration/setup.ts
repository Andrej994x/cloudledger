import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import postgres from "postgres";
import { apiPairingProblem, disposableDatabaseProblem } from "./disposable-guard";

// Load local Supabase connection details (written from `supabase status`). Variables already
// set (by scripts/test-stack.mjs or CI) are never overridden.
if (existsSync(".env.local")) process.loadEnvFile(".env.local");

// Integration tests run only against a database positively identified as disposable: the
// test stack (`pnpm test:integration:isolated`, scripts/test-stack.mjs) or CI's ephemeral
// stack. Against the developer database their data would accumulate there (C1-17, CX-C1-R2-05).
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

const problem = disposableDatabaseProblem({
  token: process.env.CLOUDLEDGER_DISPOSABLE_DB,
  databaseComment: await databaseComment(process.env.SUPABASE_DB_URL),
  apiUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  dbUrl: process.env.SUPABASE_DB_URL,
});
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
  return apiPairingProblem(expected, rows?.[0]?.name);
}

if (problem)
  throw new Error(
    `Integration tests need a disposable database: ${problem} Run \`pnpm test:stack up\` and ` +
      "`pnpm test:integration:isolated` (a separate local stack, see scripts/test-stack.mjs).",
  );
const pairing = await apiServesDatabase();
if (pairing)
  throw new Error(
    `Integration tests need a disposable database: ${pairing} The API and the database must ` +
      "belong to the same disposable stack (scripts/test-stack.mjs).",
  );
