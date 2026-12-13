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
