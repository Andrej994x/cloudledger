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
// TEST_STACK_CAPTCHA=off starts Auth without CAPTCHA and leaves the Turnstile site key empty;
// only the network-isolated fixture uses it (scripts/isolated-fixture.mjs), because Auth there
// cannot reach Cloudflare. MFA and application permissions stay on.
//
// `upgrade <version> <command...>` recreates the database at an older migration, runs <command>
// to seed (UPGRADE_PHASE=seed), applies the newer migrations and runs it again to verify.
//
// Safety (scripts/lib/disposable-stack.mjs): the folder must be empty when the stack is created
// and then carries an ownership marker; it can never be the repository, a folder containing it
// or another folder inside it, and it may contain no links. Every path written or removed is
// checked immediately before use. The project id must differ from the developer stack's, and
// the running stack is identified on its own ports before anything is copied into the folder
// or its database is reset, labelled or tested.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  MARKER_FILE,
  StackSafetyError,
  TOKEN_PATTERN,
  checkEndpoints,
  checkOwnership,
  checkProject,
  checkNoLinks,
  checkStackDir,
  checkWriteTarget,
  labelDatabase,
} from "./lib/disposable-stack.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const PROJECT = process.env.TEST_STACK_PROJECT ?? "cloudledger-test";
const OFFSET = Number(process.env.TEST_STACK_PORT_OFFSET ?? 3000);
const WINDOWS = process.platform === "win32";
const CAPTCHA_OFF = process.env.TEST_STACK_CAPTCHA === "off";

function fail(message) {
  console.error(`test-stack: ${message}`);
  process.exit(1);
}

// Identify the target before anything is written (CX-C1-R2-05).
let DIR;
try {
  if (!Number.isInteger(OFFSET) || OFFSET <= 0 || OFFSET > 9000)
    throw new StackSafetyError("TEST_STACK_PORT_OFFSET must be a whole number between 1 and 9000.");
  checkProject({
    project: PROJECT,
    rootConfig: readFileSync(join(ROOT, "supabase", "config.toml"), "utf8"),
  });
  DIR = checkStackDir({
    root: ROOT,
    dir: resolve(ROOT, process.env.TEST_STACK_DIR ?? ".test-stack"),
  });
} catch (e) {
  fail(e instanceof StackSafetyError ? e.message : String(e));
}
const ENV_FILE = join(DIR, ".env.test");

/** Every write, replacement or removal inside the stack folder goes through this check. */
function writable(target) {
  try {
    checkWriteTarget({ dir: DIR, target });
  } catch (e) {
    fail(e instanceof StackSafetyError ? e.message : String(e));
  }
  return target;
}

/** Every command except a first "up" requires the folder's ownership marker. */
function owned(creating = false) {
  try {
    if (checkOwnership({ dir: DIR, project: PROJECT, creating }) === "new") {
      mkdirSync(DIR, { recursive: true });
      checkWriteTarget({ dir: DIR, target: join(DIR, MARKER_FILE) });
      writeFileSync(
        join(DIR, MARKER_FILE),
        JSON.stringify({ project: PROJECT, purpose: "disposable integration-test stack" }) + "\n",
      );
    }
    // No part of the folder may redirect elsewhere (CX-C1-R3-02).
    checkNoLinks({ dir: DIR });
    const stackConfig = join(DIR, "supabase", "config.toml");
    if (existsSync(stackConfig))
      checkProject({
        project: PROJECT,
        rootConfig: readFileSync(join(ROOT, "supabase", "config.toml"), "utf8"),
        stackConfig: readFileSync(stackConfig, "utf8"),
      });
  } catch (e) {
    fail(e instanceof StackSafetyError ? e.message : String(e));
  }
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
  mkdirSync(writable(to), { recursive: true });
  for (const part of ["migrations", "tests", "templates"]) {
    if (!existsSync(join(from, part))) continue;
    rmSync(writable(join(to, part)), { recursive: true, force: true });
    cpSync(join(from, part), writable(join(to, part)), { recursive: true });
  }
  if (existsSync(join(from, "seed.sql")))
    cpSync(join(from, "seed.sql"), writable(join(to, "seed.sql")));
  const config = readFileSync(join(from, "config.toml"), "utf8")
    .replace(/^project_id\s*=\s*".*"$/m, `project_id = "${PROJECT}"`)
    .replace(/\b(port\s*=\s*)(54[0-9]{3})\b/g, (_, k, p) => `${k}${Number(p) + OFFSET}`)
    .replace(/:(54[0-9]{3})\b/g, (_, p) => `:${Number(p) + OFFSET}`)
    .replace(/\b(inspector_port\s*=\s*)(\d+)\b/, (_, k, p) => `${k}${Number(p) + OFFSET}`);
  const finalConfig = CAPTCHA_OFF
    ? config.replace(/(\[auth\.captcha\]\s*\nenabled\s*=\s*)true/, "$1false")
    : config;
  if (CAPTCHA_OFF && finalConfig === config) fail("could not turn CAPTCHA off in the stack config");
  try {
    checkProject({
      project: PROJECT,
      rootConfig: readFileSync(join(from, "config.toml"), "utf8"),
      stackConfig: finalConfig,
    });
  } catch (e) {
    fail(e instanceof StackSafetyError ? e.message : String(e));
  }
  writeFileSync(writable(join(to, "config.toml")), finalConfig);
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
  const value = (name) =>
    lines
      .find((l) => l.startsWith(`${name}=`))
      .slice(name.length + 1)
      .replace(/^"(.*)"$/, "$1");
  try {
    checkEndpoints({
      apiUrl: value("NEXT_PUBLIC_SUPABASE_URL"),
      dbUrl: value("SUPABASE_DB_URL"),
      offset: OFFSET,
    });
  } catch (e) {
    fail(e instanceof StackSafetyError ? e.message : String(e));
  }
  // Keep this stack's own encryption key across restarts (stored credentials stay readable).
  const previous = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
  const key =
    /^CREDENTIAL_ENCRYPTION_KEYS=(.+)$/m.exec(previous)?.[1] ??
    `1:${randomBytes(32).toString("base64")}`;
  // This stack's disposable-database token: the database is labelled with it below and the
  // integration tests run only against a database carrying the token they were given.
  const previousToken = /^CLOUDLEDGER_DISPOSABLE_DB=(.+)$/m.exec(previous)?.[1];
  const token = TOKEN_PATTERN.test(previousToken ?? "")
    ? previousToken
    : randomBytes(24).toString("hex");
  const env = [
    ...lines,
    // The application's own URL is where Playwright serves it (E2E_PORT, default 3100, as in
    // CI): auth and invitation links then lead back to the test build, never to a developer
    // server on port 3000 (IV-05).
    `NEXT_PUBLIC_APP_URL=http://localhost:${Number(process.env.E2E_PORT ?? 3100)}`,
    // Cloudflare Turnstile's published always-pass test site key (not a credential).
    `NEXT_PUBLIC_TURNSTILE_SITE_KEY=${CAPTCHA_OFF ? "" : "1x00000000000000000000AA"}`,
    `CREDENTIAL_ENCRYPTION_KEYS=${key}`,
    "CREDENTIAL_ENCRYPTION_KEY_VERSION=1",
    "EMAIL_TRANSPORT=mailpit",
    `MAILPIT_URL=http://127.0.0.1:${54324 + OFFSET}`,
    // Integration tests refuse any database not labelled with this token
    // (tests/integration/disposable-guard.ts).
    `CLOUDLEDGER_DISPOSABLE_DB=${token}`,
  ];
  writeFileSync(writable(ENV_FILE), env.join("\n") + "\n", { mode: 0o600 });
  return { dbUrl: value("SUPABASE_DB_URL"), token };
}

/** Labels the identified stack's database disposable. */
async function label({ dbUrl, token }) {
  await labelDatabase(dbUrl, token).catch((e) =>
    fail(`labelling the test database failed (${e instanceof Error ? e.name : "error"})`),
  );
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
    // Nothing runs yet: the folder is checked, filled and started, then identified.
    owned(true);
    syncProject();
    supabase(["start"]);
    await label(writeEnv());
    process.stdout.write(`test-stack: ${PROJECT} is running; settings in ${ENV_FILE}\n`);
    break;
  case "run": {
    if (rest.length === 0) fail("usage: node scripts/test-stack.mjs run <command...>");
    owned();
    // Identify the running stack before anything is copied or applied.
    const stack = writeEnv();
    syncProject();
    await label(stack);
    supabase(["migration", "up", "--local"]);
    // The stack's variables win over .env.local, which process.loadEnvFile never overrides.
    const r = run(rest[0], rest.slice(1), {
      env: { ...process.env, ...readEnv() },
      allowFailure: true,
    });
    process.exit(r.status ?? 1);
  }
  case "reset":
    owned();
    // Identified before anything is copied or reset; labelled again after the reset, which
    // recreates the database.
    writeEnv();
    syncProject();
    supabase(["db", "reset", "--local"]);
    await label(writeEnv());
    break;
  case "upgrade": {
    // Upgrade test (C2–C6 §4): the disposable database is recreated with the migrations up to
    // <version> only, labelled, filled by <command> with UPGRADE_PHASE=seed, upgraded with the
    // remaining migrations, then checked by the same <command> with UPGRADE_PHASE=verify.
    const [version, ...cmd] = rest;
    if (!/^\d{14}$/.test(version ?? "") || cmd.length === 0)
      fail("usage: node scripts/test-stack.mjs upgrade <migration version> <command...>");
    owned();
    writeEnv();
    syncProject();
    supabase(["db", "reset", "--local", "--version", version]);
    await label(writeEnv());
    const phase = (name) =>
      run(cmd[0], cmd.slice(1), {
        env: { ...process.env, ...readEnv(), UPGRADE_PHASE: name },
        allowFailure: true,
      }).status;
    if (phase("seed") !== 0) fail("the seed phase failed");
    supabase(["migration", "up", "--local"]);
    process.exit(phase("verify") ?? 1);
  }
  case "down":
    owned();
    supabase(["stop"]);
    break;
  default:
    fail(
      "usage: node scripts/test-stack.mjs up | run <command...> | upgrade <version> <command...> | reset | down",
    );
}
