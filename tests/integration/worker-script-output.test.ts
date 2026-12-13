import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { admin, createOrg, createTestUser, rawDb } from "./helpers";

/**
 * F-240, the script itself: `scripts/worker.ts` prints its refusals and its scoped preflight
 * report to stdout and stderr. Run as a child process against the disposable stack, with
 * synthetic canary secrets in its environment, none of them may appear in its output.
 * Only paths that claim nothing run here (refusals and `--preflight`): no job is processed, so
 * no provider is contacted; any outbound HTTP(S) proxy-aware client is also pointed at a
 * closed local port. Job processing is covered by error-redaction.test.ts.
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
  }, 120_000);
  afterAll(async () => {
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
    expect(r.output).toMatch(/must be the only connection in its client and organization/);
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
});
