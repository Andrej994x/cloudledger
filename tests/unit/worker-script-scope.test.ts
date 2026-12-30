import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * C1 manual acceptance: `scripts/worker.ts` itself fails closed in the development-only scoped
 * mode. A local HTTP recorder stands in for Supabase, so the tests can show that a refused
 * start makes no database call at all, and that an unknown scope is refused after a single read
 * of the connection, before any job is claimed or any maintenance runs.
 */

const SCOPE = "5c09ed00-0000-4000-8000-000000000001";
const lab2 = {
  id: SCOPE,
  display_name: "CloudOps Azure Lab2",
  status: "pending",
  provider: "azure",
  is_synthetic: false,
  auth_method: "service_principal",
  organization_id: "07e40000-0000-4000-8000-000000000002",
};
const requests: { method: string; path: string }[] = [];
/** Rows the recorder returns for GET requests per table; empty unless a test sets them. */
let tables: Record<string, unknown[]> = {};
/** The database's refusal of the scope in `check_worker_scope`, if any (SW-01, R1-02). */
let scopeRefusal: string | null = null;
let server: Server;
let supabase: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push({ method: req.method ?? "", path: (req.url ?? "").split("?")[0]! });
    res.setHeader("content-type", "application/json");
    if (req.url === "/rest/v1/rpc/check_worker_scope" && scopeRefusal) {
      res.statusCode = 400;
      res.end(JSON.stringify({ code: "55000", message: scopeRefusal, details: null, hint: null }));
      return;
    }
    const rows = tables[(req.url ?? "").split("?")[0]!.replace("/rest/v1/", "")] ?? [];
    res.setHeader("content-range", `0-${Math.max(rows.length - 1, 0)}/${rows.length}`);
    // Reads return the configured rows; scoped claims find nothing, counters return 0.
    const path = (req.url ?? "").split("?")[0]!;
    res.end(
      req.method === "GET" ? JSON.stringify(rows) : path.includes("/rpc/claim_") ? "[]" : "0",
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  supabase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

function worker(args: string[], env: Record<string, string>) {
  return new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "--conditions=react-server", "scripts/worker.ts", ...args],
      {
        env: {
          PATH: process.env.PATH ?? "",
          SYSTEMROOT: process.env.SYSTEMROOT ?? "",
          NEXT_PUBLIC_SUPABASE_URL: supabase,
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "TEST_ONLY_publishable_not_real",
          SUPABASE_SECRET_KEY: "TEST_ONLY_secret_key_not_real",
          // A throwaway all-zero test key: nothing is decrypted in these tests.
          CREDENTIAL_ENCRYPTION_KEYS: `1:${Buffer.alloc(32).toString("base64")}`,
          CREDENTIAL_ENCRYPTION_KEY_VERSION: "1",
          NEXT_PUBLIC_APP_URL: "http://localhost:3000",
          EMAIL_TRANSPORT: "console",
          ...env,
        } as unknown as NodeJS.ProcessEnv,
      },
    );
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out }));
  });
}

describe("scripts/worker.ts in scoped mode", () => {
  it.each([
    [["--scope-connection", SCOPE], { NODE_ENV: "production" }, /NODE_ENV=production/],
    [["--scope-connection", SCOPE], { EMAIL_TRANSPORT: "smtp" }, /local email transports/],
    [["--scope-conection", SCOPE], {}, /Unknown worker argument/],
    [["--scope-connection", "CloudOps Azure Lab2"], {}, /connection's id/],
    [["--preflight"], {}, /only available with --scope-connection/],
  ])(
    "refuses %j %j before any database call",
    async (args, env, message) => {
      requests.length = 0;
      const { code, out } = await worker(args, env);
      expect(out).toMatch(/refused to start/);
      expect(out).toMatch(message);
      expect(code).toBe(2);
      expect(requests).toEqual([]);
    },
    60_000,
  );

  it("refuses a non-local Supabase API without contacting it", async () => {
    requests.length = 0;
    const { code, out } = await worker(["--scope-connection", SCOPE, "--preflight"], {
      NEXT_PUBLIC_SUPABASE_URL: "https://example.invalid",
    });
    expect(out).toMatch(/NEXT_PUBLIC_SUPABASE_URL must point at this machine/);
    expect(code).toBe(2);
    expect(requests).toEqual([]);
  }, 60_000);

  it("refuses an unknown connection after reading it, before claiming or maintenance", async () => {
    requests.length = 0;
    tables = {};
    const { code, out } = await worker(["--scope-connection", SCOPE], {});
    expect(out).toMatch(/refused to start: The scoped connection does not exist/);
    expect(code).toBe(2);
    expect(requests).toEqual([{ method: "GET", path: "/rest/v1/cloud_connections" }]);
  }, 60_000);

  it.each([
    "scoped worker: the scoped connection must be the only connection of its provider in its client and organization",
    "scoped worker: the organization's data cannot be attributed to the scoped connection alone",
  ])(
    "refuses when the database check refuses (%s), before claiming",
    async (reason) => {
      requests.length = 0;
      tables = { cloud_connections: [lab2], organizations: [{ name: "C1 Acceptance Testing" }] };
      scopeRefusal = reason;
      const { code, out } = await worker(["--scope-connection", SCOPE], {});
      expect(out).toContain(`refused to start: ${reason.replace("scoped worker: ", "")}`);
      expect(code).toBe(2);
      expect(requests).toEqual([
        { method: "GET", path: "/rest/v1/cloud_connections" },
        { method: "POST", path: "/rest/v1/rpc/check_worker_scope" },
      ]);
      scopeRefusal = null;
      tables = {};
    },
    60_000,
  );

  it("a scoped --once run calls only the scoped queue and maintenance functions, and sends no email", async () => {
    requests.length = 0;
    tables = { cloud_connections: [lab2], organizations: [{ name: "C1 Acceptance Testing" }] };
    // Mailpit is configured (the recorder would answer): scoped mode must still not use it.
    const { code, out } = await worker(["--scope-connection", SCOPE, "--once"], {
      EMAIL_TRANSPORT: "mailpit",
      MAILPIT_URL: supabase,
    });
    expect(out).toContain("SCOPED MODE (development only)");
    expect(out).toContain("email delivery off (queued emails stay in the outbox)");
    expect(code).toBe(0);
    const rpcs = requests.filter((r) => r.path.startsWith("/rest/v1/rpc/")).map((r) => r.path);
    expect([...new Set(rpcs)].sort()).toEqual([
      "/rest/v1/rpc/check_worker_scope",
      "/rest/v1/rpc/claim_sync_job_scoped",
      "/rest/v1/rpc/recover_stale_sync_jobs_scoped",
      "/rest/v1/rpc/schedule_pending_sync_follow_ups_scoped",
    ]);
    // Nothing global: no scheduled syncs, retention, picture sweep or storage access, and no
    // email: no outbox claim and no request to Mailpit (CX-C1-SW-R1-03).
    expect(requests.some((r) => r.path.startsWith("/storage/"))).toBe(false);
    expect(requests.some((r) => r.path.startsWith("/api/"))).toBe(false);
    tables = {};
  }, 60_000);

  it("without a scope, a --once run uses the global functions exactly as before", async () => {
    requests.length = 0;
    tables = {};
    const { code, out } = await worker(["--once"], {});
    expect(out).not.toContain("SCOPED MODE");
    expect(code).toBe(0);
    const rpcs = new Set(
      requests.filter((r) => r.path.startsWith("/rest/v1/rpc/")).map((r) => r.path.slice(13)),
    );
    for (const name of [
      "claim_notification_emails",
      "recover_stale_sync_jobs",
      "enqueue_scheduled_syncs",
      "schedule_pending_sync_follow_ups",
      "announce_expiring_credentials",
      "claim_retention_organization",
      "apply_account_retention",
      "avatar_orphans",
      "claim_sync_job",
    ])
      expect(rpcs).toContain(name);
    expect([...rpcs].some((n) => n.endsWith("_scoped"))).toBe(false);
  }, 60_000);

  it("--preflight reports the scope and exits after reads only", async () => {
    requests.length = 0;
    tables = {
      cloud_connections: [lab2],
      organizations: [{ name: "C1 Acceptance Testing" }],
      sync_jobs: [
        { kind: "full", trigger: "initial", status: "queued", run_after: "2026-12-11T14:12:56Z" },
      ],
    };
    const { code, out } = await worker(["--scope-connection", SCOPE, "--preflight"], {});
    expect(out).toContain('SCOPED MODE (development only): connection "CloudOps Azure Lab2"');
    expect(out).toContain("no scheduled syncs, retention or global clean-up");
    expect(out).toContain("preflight:   queued full (initial)");
    expect(out).toContain("preflight: nothing was claimed, run or changed");
    expect(code).toBe(0);
    // Reads, and the read-only scope check; nothing is claimed or run.
    expect(
      requests.filter((r) => r.method !== "GET" && r.method !== "HEAD").map((r) => r.path),
    ).toEqual(["/rest/v1/rpc/check_worker_scope"]);
    tables = {};
  }, 60_000);
});
