#!/usr/bin/env node
// A disposable local Supabase stack for integration tests (C1-17).
//
// Integration tests create users, organizations, connections and jobs and do not remove all of
// them. Run against the developer database, they accumulate there (566 users and 191
// organizations from one phase). This script keeps a second stack with its own project id,
// ports and data volume, so tests never touch the developer database.
//
//   node scripts/test-stack.mjs up            create (first time) and start the stack
//   node scripts/test-stack.mjs run <cmd...>  apply new migrations, then run <cmd> against it
//   node scripts/test-stack.mjs reset         recreate its database from the migrations
//   node scripts/test-stack.mjs down          stop it (its data volume is kept)
//
// `pnpm test:integration:isolated` runs the integration tests this way. The stack's settings
// live in its own folder (default .test-stack/, git-ignored), including a generated
// credential-encryption key used only by this stack.
//
// Settings (environment): TEST_STACK_DIR (folder), TEST_STACK_PROJECT (project id, default
// cloudledger-test), TEST_STACK_PORT_OFFSET (added to the default 543xx ports and the inspector
// port, default 3000: API 57321, database 57322, Mailpit 57324).

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const DIR = resolve(ROOT, process.env.TEST_STACK_DIR ?? ".test-stack");
const PROJECT = process.env.TEST_STACK_PROJECT ?? "cloudledger-test";
const OFFSET = Number(process.env.TEST_STACK_PORT_OFFSET ?? 3000);
const ENV_FILE = join(DIR, ".env.test");
const WINDOWS = process.platform === "win32";

if (!/^[a-z0-9][a-z0-9-]{2,40}$/.test(PROJECT) || PROJECT === "cloudledger")
  fail("TEST_STACK_PROJECT must be a project id other than the developer stack's (cloudledger).");
if (!Number.isInteger(OFFSET) || OFFSET <= 0 || OFFSET > 9000)
  fail("TEST_STACK_PORT_OFFSET must be a whole number between 1 and 9000.");

function fail(message) {
  console.error(`test-stack: ${message}`);
  process.exit(1);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: WINDOWS, cwd: ROOT, ...opts });
  if (r.status !== 0 && !opts.allowFailure) fail(`${cmd} ${args.join(" ")} failed`);
  return r;
}

function supabase(args, opts = {}) {
  return run("pnpm", ["exec", "supabase", ...args, "--workdir", DIR], opts);
}

/** Copies the repository's Supabase project and gives it its own id and ports. */
function syncProject() {
  const from = join(ROOT, "supabase");
  const to = join(DIR, "supabase");
  mkdirSync(to, { recursive: true });
  for (const part of ["migrations", "tests", "templates"]) {
    if (!existsSync(join(from, part))) continue;
    rmSync(join(to, part), { recursive: true, force: true });
    cpSync(join(from, part), join(to, part), { recursive: true });
  }
  if (existsSync(join(from, "seed.sql"))) cpSync(join(from, "seed.sql"), join(to, "seed.sql"));
  const config = readFileSync(join(from, "config.toml"), "utf8")
    .replace(/^project_id\s*=\s*".*"$/m, `project_id = "${PROJECT}"`)
    .replace(/\b(port\s*=\s*)(54[0-9]{3})\b/g, (_, k, p) => `${k}${Number(p) + OFFSET}`)
    .replace(/:(54[0-9]{3})\b/g, (_, p) => `:${Number(p) + OFFSET}`)
    .replace(/\b(inspector_port\s*=\s*)(\d+)\b/, (_, k, p) => `${k}${Number(p) + OFFSET}`);
  if (!config.includes(`project_id = "${PROJECT}"`)) fail("could not set the project id");
  writeFileSync(join(to, "config.toml"), config);
}

/** The variables the app and the tests read, for this stack. */
function writeEnv() {
  const r = spawnSync(
    "pnpm",
    [
      "exec",
      "supabase",
      "status",
      "-o",
      "env",
      "--workdir",
      DIR,
      "--override-name",
      "api.url=NEXT_PUBLIC_SUPABASE_URL",
      "--override-name",
      "auth.publishable_key=NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
      "--override-name",
      "auth.secret_key=SUPABASE_SECRET_KEY",
      "--override-name",
      "db.url=SUPABASE_DB_URL",
    ],
    { cwd: ROOT, shell: WINDOWS, encoding: "utf8" },
  );
  if (r.status !== 0) fail("supabase status failed; is the stack running?");
  const wanted =
    /^(NEXT_PUBLIC_SUPABASE_URL|NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY|SUPABASE_SECRET_KEY|SUPABASE_DB_URL)=/;
  const lines = r.stdout.split(/\r?\n/).filter((l) => wanted.test(l));
  if (lines.length !== 4) fail("supabase status did not report the stack's URL and keys");
  // Keep this stack's own encryption key across restarts (stored credentials stay readable).
  const previous = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
  const key =
    /^CREDENTIAL_ENCRYPTION_KEYS=(.+)$/m.exec(previous)?.[1] ??
    `1:${randomBytes(32).toString("base64")}`;
  const env = [
    ...lines,
    "NEXT_PUBLIC_APP_URL=http://localhost:3000",
    // Cloudflare Turnstile's published always-pass test site key (not a credential).
    "NEXT_PUBLIC_TURNSTILE_SITE_KEY=1x00000000000000000000AA",
    `CREDENTIAL_ENCRYPTION_KEYS=${key}`,
    "CREDENTIAL_ENCRYPTION_KEY_VERSION=1",
    "EMAIL_TRANSPORT=mailpit",
    `MAILPIT_URL=http://127.0.0.1:${54324 + OFFSET}`,
    // Integration tests refuse any database not declared disposable (tests/integration/setup.ts).
    "CLOUDLEDGER_DISPOSABLE_DB=1",
  ];
  writeFileSync(ENV_FILE, env.join("\n") + "\n", { mode: 0o600 });
}

function readEnv() {
  if (!existsSync(ENV_FILE))
    fail("the test stack is not set up; run: node scripts/test-stack.mjs up");
  const env = {};
  for (const line of readFileSync(ENV_FILE, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  return env;
}

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case "up":
    mkdirSync(DIR, { recursive: true });
    syncProject();
    supabase(["start"]);
    writeEnv();
    process.stdout.write(`test-stack: ${PROJECT} is running; settings in ${ENV_FILE}\n`);
    break;
  case "run": {
    if (rest.length === 0) fail("usage: node scripts/test-stack.mjs run <command...>");
    syncProject();
    supabase(["migration", "up", "--local"]);
    // The stack's variables win over .env.local, which process.loadEnvFile never overrides.
    const r = run(rest[0], rest.slice(1), {
      env: { ...process.env, ...readEnv() },
      allowFailure: true,
    });
    process.exit(r.status ?? 1);
  }
  case "reset":
    syncProject();
    supabase(["db", "reset", "--local"]);
    break;
  case "down":
    supabase(["stop"]);
    break;
  default:
    fail("usage: node scripts/test-stack.mjs up | run <command...> | reset | down");
}
