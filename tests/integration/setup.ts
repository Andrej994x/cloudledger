import { existsSync } from "node:fs";
import postgres from "postgres";
import { disposableDatabaseProblem } from "./disposable-guard";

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
if (problem)
  throw new Error(
    `Integration tests need a disposable database: ${problem} Run \`pnpm test:stack up\` and ` +
      "`pnpm test:integration:isolated` (a separate local stack, see scripts/test-stack.mjs).",
  );
