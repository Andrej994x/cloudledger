import { existsSync } from "node:fs";

// Load local Supabase connection details (written from `supabase status`). Variables already
// set (by scripts/test-stack.mjs or CI) are never overridden.
if (existsSync(".env.local")) process.loadEnvFile(".env.local");

// Integration tests create users, organizations, connections and jobs and do not remove all of
// them. They run only against a database declared disposable: the test stack
// (`pnpm test:integration:isolated`, scripts/test-stack.mjs) or CI's ephemeral stack. Run
// against the developer database they would accumulate there (C1-17).
if (process.env.CLOUDLEDGER_DISPOSABLE_DB !== "1")
  throw new Error(
    "Integration tests need a disposable database. Run `pnpm test:integration:isolated` " +
      "(a separate local stack, see scripts/test-stack.mjs), or set CLOUDLEDGER_DISPOSABLE_DB=1 " +
      "only if the database in your environment may be filled with test data.",
  );
