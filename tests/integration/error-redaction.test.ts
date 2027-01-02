import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { classifyAuthError } from "@/lib/cloud/providers/azure/auth";
import { AzureReadClient, type AzureReader } from "@/lib/cloud/providers/azure/client";
import { ArmTransport } from "@/lib/cloud/providers/azure/transport";
import { processNextJob } from "@/lib/sync/worker";
import { admin, createOrg, createTestUser, leaseClient } from "./helpers";

/**
 * F-240 regression: a synthetic marker placed in provider error messages, error codes, nested
 * causes, token-endpoint errors, throttling responses and unexpected exceptions never reaches
 * worker logs, the console, job events, any column of the job (error summary, capability
 * results), any column of the connection (status message, capabilities), the organization's
 * audit log or notifications. The real transport, engine and
 * worker run against the local database; only Azure is replaced by a scripted fetch.
 */

const MARKER = "TEST_ONLY_CANARY_7f3a";
const TENANT = "11111111-2222-4333-8444-555555555555";
const SUB = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

type Handler = (url: URL) => Response;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const providerError = (status: number) =>
  json(
    {
      error: {
        code: `Bad_${MARKER}`,
        message: `secret=${MARKER} in the provider message`,
        details: [{ message: MARKER }],
      },
    },
    status,
  );
const subscriptions = () =>
  json({
    value: [{ subscriptionId: SUB, displayName: "Sub", state: "Enabled", tenantId: TENANT }],
  });

function readerFor(
  handler: Handler,
  getToken: () => Promise<string> = async () => "TEST_ONLY_token",
): AzureReader {
  const fetchImpl = (async (input: URL | RequestInfo) =>
    handler(new URL(String(input)))) as typeof fetch;
  return new AzureReadClient(
    new ArmTransport(getToken, {
      fetch: fetchImpl,
      maxRetries: 0,
      sleep: async () => {},
    }),
  );
}

describe("F-240: errors are redacted before every sink", () => {
  const db = admin();
  let orgId: string;
  const consoleCalls: unknown[][] = [];

  beforeAll(async () => {
    orgId = await createOrg(await createTestUser("redact-owner"), "Redaction Org");
    for (const m of ["log", "info", "warn", "error"] as const)
      vi.spyOn(console, m).mockImplementation((...args) => void consoleCalls.push(args));
  });
  afterEach(() => {
    consoleCalls.length = 0;
  });

  async function queuedJob() {
    await db
      .from("sync_jobs")
      .update({ status: "cancelled" })
      .eq("status", "queued")
      .eq("run_after", "2000-01-01T00:00:00+00:00");
    // Its own client: within one client, a subscription is read through one connection only.
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: `Redaction ${randomUUID().slice(0, 6)}` })
      .select("id")
      .single();
    if (client.error) throw client.error;
    const clientId = client.data.id;
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        provider: "azure",
        display_name: `Redact ${randomUUID().slice(0, 6)}`,
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "active",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    const job = await db
      .from("sync_jobs")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        connection_id: conn.data.id,
        kind: "full",
        trigger: "manual",
        status: "queued",
        priority: 0,
        run_after: "2000-01-01T00:00:00Z",
        max_attempts: 1,
      })
      .select("id")
      .single();
    if (job.error) throw job.error;
    return { connectionId: conn.data.id, jobId: job.data.id };
  }

  /** Runs the queued job and returns everything a marker could have reached. */
  async function runAndCollect(readerFactory: () => Promise<AzureReader>) {
    const { connectionId, jobId } = await queuedJob();
    const started = new Date().toISOString();
    const logs: string[] = [];
    const res = await processNextJob({
      db,
      leaseClient,
      workerId: "redaction-test",
      readerFactory,
      heartbeatMs: 60_000,
      log: (m) => logs.push(m),
    });
    expect(res?.jobId).toBe(jobId);
    const [events, job, conn, notes, audit] = await Promise.all([
      db.from("sync_job_events").select("*").eq("job_id", jobId),
      db.from("sync_jobs").select("*").eq("id", jobId).single(),
      db.from("cloud_connections").select("*").eq("id", connectionId).single(),
      db.from("notifications").select("*").eq("organization_id", orgId),
      db.from("audit_logs").select("*").eq("organization_id", orgId).gte("created_at", started),
    ]);
    // Every column is collected, so a new sink cannot be missed by an outdated select.
    expect(job.data?.capability_results).toBeTruthy();
    return {
      result: res,
      sinks: JSON.stringify({
        logs,
        console: consoleCalls.map((args) => args.map((a) => (a instanceof Error ? a.stack : a))),
        events: events.data,
        job: job.data,
        conn: conn.data,
        notes: notes.data,
        audit: audit.data,
        outcome: res?.outcome,
      }),
      job: job.data,
      conn: conn.data,
    };
  }

  it("a provider error during discovery", async () => {
    const { sinks, job, conn } = await runAndCollect(async () =>
      readerFor(() => providerError(403)),
    );
    expect(sinks).not.toContain(MARKER);
    expect(job?.error_summary).toBe(
      "The connection's identity is not allowed to read this (HTTP 403). Grant the read-only role listed in the Azure connection guide.",
    );
    expect(conn?.status_message).toBe(
      "The connection's identity is not allowed to read this (HTTP 403). Grant the read-only role listed in the Azure connection guide.",
    );
  });

  it("a provider error in a later capability", async () => {
    const { sinks } = await runAndCollect(async () =>
      readerFor((url) =>
        url.pathname === "/subscriptions" ? subscriptions() : providerError(500),
      ),
    );
    expect(sinks).not.toContain(MARKER);
    expect(sinks).toContain("Azure had a temporary service problem (HTTP 500)");
  });

  it("a known Azure error code is kept for diagnosis", async () => {
    const { sinks } = await runAndCollect(async () =>
      readerFor(() =>
        json({ error: { code: "AuthorizationFailed", message: `no ${MARKER}` } }, 403),
      ),
    );
    expect(sinks).not.toContain(MARKER);
    expect(sinks).toContain("(HTTP 403, AuthorizationFailed)");
  });

  it("a network failure whose exception carries the marker", async () => {
    const { sinks } = await runAndCollect(async () =>
      readerFor(() => {
        throw new TypeError(`fetch failed ${MARKER}`, { cause: new Error(MARKER) });
      }),
    );
    expect(sinks).not.toContain(MARKER);
    expect(sinks).toContain("Azure could not be reached");
  });

  it("a throttled (429) later capability whose body carries the marker", async () => {
    const { sinks } = await runAndCollect(async () =>
      readerFor((url) =>
        url.pathname === "/subscriptions"
          ? subscriptions()
          : new Response(
              JSON.stringify({ error: { code: `Throttled_${MARKER}`, message: MARKER } }),
              { status: 429, headers: { "content-type": "application/json", "retry-after": "1" } },
            ),
      ),
    );
    expect(sinks).not.toContain(MARKER);
    expect(sinks).toContain("HTTP 429");
  });

  it("a rejected (400) query in a later capability, including Cost Management", async () => {
    const { sinks } = await runAndCollect(async () =>
      readerFor((url) =>
        url.pathname === "/subscriptions" ? subscriptions() : providerError(400),
      ),
    );
    expect(sinks).not.toContain(MARKER);
    expect(sinks).toContain("HTTP 400");
  });

  it("a token-endpoint failure, classified as the worker classifies it", async () => {
    for (const text of [
      `AADSTS7000215: Invalid client secret provided. Trace ID: ${MARKER}`,
      `AADSTS90002: Tenant '${MARKER}' not found.`,
      `unclassified token failure ${MARKER}`,
    ]) {
      const { sinks, job } = await runAndCollect(async () =>
        readerFor(subscriptions, async () => {
          throw classifyAuthError(new Error(text, { cause: new Error(MARKER) }));
        }),
      );
      expect(sinks).not.toContain(MARKER);
      expect(job?.error_summary).toBeTruthy();
    }
  });

  it("an unexpected exception inside the engine", async () => {
    const reader = readerFor(() => subscriptions());
    reader.listSubscriptions = async () => {
      throw Object.assign(new Error(`boom ${MARKER}`, { cause: { token: MARKER } }), {
        request: { headers: { authorization: `Bearer ${MARKER}` } },
      });
    };
    const { sinks, job } = await runAndCollect(async () => reader);
    expect(sinks).not.toContain(MARKER);
    expect(job?.error_summary).toBe("Unexpected error");
  });

  it("an unexpected worker exception is logged by name only", async () => {
    const { sinks, job } = await runAndCollect(async () => {
      const e = new RangeError(`crash ${MARKER}`);
      (e as Error & { secret: string }).secret = MARKER;
      throw e;
    });
    expect(sinks).not.toContain(MARKER);
    expect(job?.error_summary).toBe("Unexpected worker error");
    expect(consoleCalls.flat().join(" ")).toMatch(/crashed \(RangeError\)/);
  });
});
