import { spawnSync } from "node:child_process";
import { createServer, type Server } from "node:net";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { admin, createOrg, createTestUser, rawDb } from "./helpers";

/**
 * F-240, the script itself: `scripts/worker.ts` prints its refusals and its scoped preflight
 * report to stdout and stderr. Run as a child process against the disposable stack, with
 * synthetic canary secrets in its environment, none of them may appear in its output.
 * Paths covered: refusals, `--preflight`, a scoped `--once` run (startup, maintenance, job
 * result, stop) and a top-level failure. The only job processed here belongs to a synthetic
 * test connection whose stored credential cannot be decrypted, so it fails before any token
 * request: no provider is contacted. Any proxy-aware HTTP(S) client is also pointed at a
 * closed local port. What a job writes to the database is covered by error-redaction.test.ts.
 */
const CANARY = `TEST_ONLY_CANARY_${randomBytes(6).toString("hex")}`;
const ENCRYPTION_KEY = randomBytes(32).toString("base64");

function runWorker(args: string[], env: Record<string, string | undefined> = {}) {
  const r = spawnSync(
    process.execPath,
    ["node_modules/tsx/dist/cli.mjs", "--conditions=react-server", "scripts/worker.ts", ...args],
    {
      encoding: "utf8",
      timeout: 90_000,
      env: {
        ...process.env,
        NODE_ENV: "development",
        EMAIL_TRANSPORT: "none",
        AZURE_MULTITENANT_CLIENT_SECRET: `${CANARY}-client-secret`,
        CREDENTIAL_ENCRYPTION_KEYS: `1:${ENCRYPTION_KEY}`,
        CREDENTIAL_ENCRYPTION_KEY_VERSION: "1",
        HTTPS_PROXY: "http://127.0.0.1:9",
        HTTP_PROXY: "http://127.0.0.1:9",
        NO_PROXY: "127.0.0.1,localhost",
        ...env,
      },
    },
  );
  const output = `${r.stdout}\n${r.stderr}`;
  return { status: r.status, output };
}

function expectNoSecret(output: string) {
  expect(output).not.toContain(CANARY);
  expect(output).not.toContain(ENCRYPTION_KEY);
  expect(output).not.toContain(process.env.SUPABASE_SECRET_KEY!);
}

describe("F-240: the worker script's own output carries no secret", () => {
  const db = admin();
  let orgId: string;
  let soleConnection: string;
  let sharedConnection: string;
  let jobOrg: string;
  let jobConnection: { id: string; client_id: string };

  async function connection(org: string, clientId?: string) {
    const client =
      clientId ??
      (
        await db
          .from("clients")
          .insert({ organization_id: org, name: `Client ${randomUUID().slice(0, 6)}` })
          .select("id")
          .single()
      ).data!.id;
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: org,
        client_id: client,
        provider: "azure",
        display_name: `Script output ${randomUUID().slice(0, 6)}`,
        auth_method: "service_principal",
        new_subscriptions: "include",
        is_synthetic: false,
        external_tenant_id: randomUUID(),
        application_id: randomUUID(),
        status: "pending",
      })
      .select("id, client_id")
      .single();
    if (conn.error) throw conn.error;
    return conn.data;
  }

  beforeAll(async () => {
    const owner = await createTestUser("script-output");
    orgId = await createOrg(owner, "Worker Script Output Org");
    soleConnection = (await connection(orgId)).id;
    const other = await createOrg(owner, "Worker Script Output Shared Org");
    const first = await connection(other);
    void first;
    sharedConnection = (await connection(other)).id;
    jobOrg = await createOrg(owner, "Worker Script Output Job Org");
    jobConnection = await connection(jobOrg);
    // A synthetic credential whose ciphertext holds the canary: it never decrypts.
    const sql = rawDb();
    await sql`insert into private.cloud_credentials
                (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
              values (${jobConnection.id}, ${jobOrg}, 1, ${randomBytes(12).toString("base64")},
                      ${randomBytes(16).toString("base64")},
                      ${Buffer.from(`${CANARY}-stored-secret`).toString("base64")})`;
    await sql.end();
  }, 120_000);
  afterAll(async () => {
    // A retry may be queued for the failed job: leave no active job for other suites.
    if (jobOrg)
      await db
        .from("sync_jobs")
        .update({ status: "cancelled" })
        .eq("organization_id", jobOrg)
        .in("status", ["queued", "running"]);
    await rawDb().end();
  });

  it("refuses a non-local Supabase URL without echoing it", () => {
    const r = runWorker(["--scope-connection", soleConnection, "--preflight"], {
      NEXT_PUBLIC_SUPABASE_URL: `https://user:${CANARY}@db.example.invalid`,
    });
    expect(r.status).toBe(2);
    expect(r.output).toMatch(/NEXT_PUBLIC_SUPABASE_URL must point at this machine/);
    expectNoSecret(r.output);
  }, 120_000);

  it("names only a database error code when the secret key is rejected", () => {
    const r = runWorker(["--scope-connection", soleConnection, "--preflight"], {
      SUPABASE_SECRET_KEY: `sb_secret_${CANARY}_rejected_key`,
    });
    expect(r.status).toBe(2);
    expect(r.output).toMatch(/refused to start: The scoped connection could not be read/);
    expectNoSecret(r.output);
  }, 120_000);

  it("prints the database's scope refusal without secrets", () => {
    const r = runWorker(["--scope-connection", sharedConnection, "--preflight"]);
    expect(r.status).toBe(2);
    expect(r.output).toMatch(
      /must be the only connection of its provider in its client and organization/,
    );
    expectNoSecret(r.output);
  }, 120_000);

  it("reports a preflight without secrets and changes nothing", async () => {
    const before = await db
      .from("sync_jobs")
      .select("id, status")
      .eq("connection_id", soleConnection);
    const r = runWorker(["--scope-connection", soleConnection, "--preflight"]);
    expect(r.output).toMatch(/preflight: nothing was claimed, run or changed/);
    expect(r.status).toBe(0);
    expectNoSecret(r.output);
    const after = await db
      .from("sync_jobs")
      .select("id, status")
      .eq("connection_id", soleConnection);
    expect(after.data).toEqual(before.data);
  }, 120_000);

  it("runs a scoped --once pass (startup, maintenance, stop) without secrets", async () => {
    const queued = await db
      .from("sync_jobs")
      .select("id")
      .eq("connection_id", soleConnection)
      .in("status", ["queued", "running"]);
    expect(queued.data).toEqual([]); // nothing to process: no provider path can run
    const r = runWorker(["--scope-connection", soleConnection, "--once"]);
    expect(r.output).toMatch(/SCOPED MODE/);
    expect(r.output).toMatch(/started as /);
    expect(r.output).toMatch(/stopped \(0 job\(s\) processed\)/);
    expect(r.status).toBe(0);
    expectNoSecret(r.output);
  }, 120_000);

  it("logs a job result without the stored secret or its ciphertext", async () => {
    const job = await db
      .from("sync_jobs")
      .insert({
        organization_id: jobOrg,
        client_id: jobConnection.client_id,
        connection_id: jobConnection.id,
        kind: "full",
        trigger: "manual",
        status: "queued",
        priority: 5,
        run_after: "2000-01-01T00:00:00Z",
      })
      .select("id")
      .single();
    if (job.error) throw job.error;
    const r = runWorker(["--scope-connection", jobConnection.id, "--once"]);
    expect(r.output).toMatch(new RegExp(`job ${job.data.id}: \\w+`));
    expect(r.output).toMatch(/stopped \(1 job\(s\) processed\)/);
    expectNoSecret(r.output);
    expect(r.output).not.toContain(Buffer.from(`${CANARY}-stored-secret`).toString("base64"));
    // The job fails offline on the undecryptable credential; the crash is named by type only.
    expect(r.output).toMatch(new RegExp(`job ${job.data.id}: failed`));
    expect(r.output).toMatch(
      new RegExp(`job ${job.data.id} crashed \\(CredentialDecryptionError\\)`),
    );
  }, 120_000);

  it("names only the error type on a top-level failure", async () => {
    // The health endpoint cannot bind a port that is already taken.
    const blocker: Server = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const port = (blocker.address() as { port: number }).port;
    try {
      const r = runWorker(["--scope-connection", soleConnection, "--once"], {
        WORKER_HEALTH_PORT: String(port),
      });
      expect(r.status).toBe(1);
      expect(r.output).toMatch(/\[worker\] stopped unexpectedly \(\w+\)/);
      expectNoSecret(r.output);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  }, 120_000);
});
