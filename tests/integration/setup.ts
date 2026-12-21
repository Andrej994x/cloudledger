import { existsSync } from "node:fs";
import { disposableStackProblem } from "../support/disposable-stack-check";

// Load local Supabase connection details (written from `supabase status`). Variables already
// set (by scripts/test-stack.mjs or CI) are never overridden.
if (existsSync(".env.local")) process.loadEnvFile(".env.local");

// Integration tests run only against a database positively identified as disposable: the
// test stack (`pnpm test:integration:isolated`, scripts/test-stack.mjs) or CI's ephemeral
// stack. Against the developer database their data would accumulate there (C1-17, CX-C1-R2-05).
const problem = await disposableStackProblem();
if (problem)
  throw new Error(
    `Integration tests need a disposable database: ${problem} Run \`pnpm test:stack up\` and ` +
      "`pnpm test:integration:isolated` (a separate local stack, see scripts/test-stack.mjs).",
  );

// Shared Microsoft quota waits (private.provider_quota_waits) are keyed by the quota holder —
// for Cost Management the tenant — and most suites use one fixed synthetic tenant: a 429 that
// one test provokes must not make the next test's connection skip its costs.
const { afterAll, beforeEach } = await import("vitest");
const { rawDb } = await import("./helpers");
const waitsDb = rawDb();
beforeEach(async () => {
  // The upgrade test starts at the last C1 migration, before this table exists.
  await waitsDb`
    do $$ begin
      if to_regclass('private.provider_quota_waits') is not null then
        delete from private.provider_quota_waits;
      end if;
    end $$`;
});
afterAll(async () => {
  await waitsDb.end();
});
