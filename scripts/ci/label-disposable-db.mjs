#!/usr/bin/env node
// CI only: labels the job's ephemeral Supabase database disposable and hands the token to the
// later steps (GITHUB_ENV), so the integration tests accept it (tests/integration/setup.ts).
// It refuses to run outside GitHub Actions: a developer database must never carry the label.
import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { labelDatabase } from "../lib/disposable-stack.mjs";

if (process.env.GITHUB_ACTIONS !== "true" || !process.env.GITHUB_ENV) {
  console.error("label-disposable-db: only for the ephemeral stack of a GitHub Actions job.");
  process.exit(1);
}
const dbUrl = /^SUPABASE_DB_URL=(.+)$/m
  .exec(readFileSync(".env.local", "utf8"))?.[1]
  ?.replace(/^"(.*)"$/, "$1");
if (!dbUrl || !["127.0.0.1", "localhost"].includes(new URL(dbUrl).hostname)) {
  console.error("label-disposable-db: no local database URL in .env.local.");
  process.exit(1);
}
const token = randomBytes(24).toString("hex");
await labelDatabase(dbUrl, token);
appendFileSync(process.env.GITHUB_ENV, `CLOUDLEDGER_DISPOSABLE_DB=${token}\n`);
process.stdout.write("label-disposable-db: database labelled for this job\n");
