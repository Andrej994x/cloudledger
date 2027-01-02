import { spawn } from "node:child_process";
import { sealCredential } from "@/lib/encryption/vault";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  rawDb,
  type TestUser,
} from "../integration/helpers";
import { ORGANIZATIONS, type FixtureConnection } from "./azure-fixtures";
import type { Call, Scenario } from "./mock-azure";

/**
 * Reusable pieces of the network-isolated acceptance fixture: the three synthetic
 * organizations, Worker processes against the loopback Microsoft mock, and the mock's control
 * endpoint. Only for the disposable stack inside the isolated runner (docs/ISOLATED_TESTING.md).
 */

export interface SeededConnection {
  fixture: FixtureConnection;
  orgKey: string;
  orgId: string;
  clientId: string;
  connectionId: string;
}

export interface SeededOrg {
  key: "t1" | "t2" | "t3";
  id: string;
  owner: TestUser;
  connections: SeededConnection[];
}

export interface Seeded {
  orgs: SeededOrg[];
  /** T1 cloud engineer restricted to T1 Client Alpha. */
  restricted: TestUser;
  /** T3 viewer. */
  viewer: TestUser;
  /** T2 finance member with access to every T2 client. */
  finance: TestUser;
}

export function requireIsolated() {
  if (process.env.CLOUDLEDGER_ISOLATED !== "1")
    throw new Error("isolated acceptance runs only inside the isolated fixture");
}

/** Three organizations, five connections with real AES-GCM sealed mock secrets, four roles. */
export async function seedOrganizations(): Promise<Seeded> {
  const db = admin();
  const sql = rawDb();
  const orgs: SeededOrg[] = [];
  try {
    for (const o of ORGANIZATIONS) {
      const owner = await createTestUser(`iso-${o.key}-owner`);
      const id = await createOrg(owner, o.name);
      const connections: SeededConnection[] = [];
      for (const c of o.connections) {
        const client = await db
          .from("clients")
          .insert({ organization_id: id, name: c.client })
          .select("id")
          .single();
        if (client.error) throw client.error;
        const conn = await db
          .from("cloud_connections")
          .insert({
            organization_id: id,
            client_id: client.data.id,
            provider: "azure",
            display_name: `${c.key.toUpperCase()} connection`,
            auth_method: "service_principal",
            new_subscriptions: "include",
            external_tenant_id: c.tenantId,
            application_id: c.appId,
            status: "active",
          })
          .select("id")
          .single();
        if (conn.error) throw conn.error;
        const sealed = sealCredential(conn.data.id, {
          type: "client_secret",
          clientSecret: c.secret,
        });
        await sql`insert into private.cloud_credentials
                    (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
                  values (${conn.data.id}, ${id}, ${sealed.keyVersion}, ${sealed.iv},
                          ${sealed.authTag}, ${sealed.ciphertext})`;
        connections.push({
          fixture: c,
          orgKey: o.key,
          orgId: id,
          clientId: client.data.id,
          connectionId: conn.data.id,
        });
      }
      orgs.push({ key: o.key, id, owner, connections });
    }
  } finally {
    await sql.end();
  }
  const [t1, t2, t3] = orgs as [SeededOrg, SeededOrg, SeededOrg];
  const restricted = await createTestUser("iso-t1-restricted");
  await addMember(t1.id, restricted, "cloud_engineer", "restricted", [t1.connections[0]!.clientId]);
  const viewer = await createTestUser("iso-t3-viewer");
  await addMember(t3.id, viewer, "viewer");
  const finance = await createTestUser("iso-t2-finance");
  await addMember(t2.id, finance, "finance");
  return { orgs, restricted, viewer, finance };
}

/**
 * Queues a job as the scheduler or a user request would. Like `request_sync`, an active job of
 * the same connection and kind is reused (one per connection and kind, `sync_jobs_active_uidx`)
 * and made due now, which stands in for the time a queued retry waits.
 */
export async function queueJob(
  c: Pick<SeededConnection, "orgId" | "clientId" | "connectionId">,
  kind: "full" | "costs" | "identity",
  trigger: "manual" | "scheduled" | "initial" | "retry",
  priority: number,
) {
  const db = admin();
  const { data, error } = await db
    .from("sync_jobs")
    .insert({
      organization_id: c.orgId,
      client_id: c.clientId,
      connection_id: c.connectionId,
      kind,
      trigger,
      status: "queued",
      priority,
    })
    .select("id")
    .single();
  if (!error) return data.id;
  if (error.code !== "23505") throw error;
  const existing = await db
    .from("sync_jobs")
    .update({ run_after: new Date().toISOString() })
    .eq("connection_id", c.connectionId)
    .eq("kind", kind)
    .eq("status", "queued")
    .select("id")
    .single();
  if (existing.error) throw existing.error;
  return existing.data.id;
}

export interface WorkerLine {
  workerId: string;
  jobId?: string;
  status?: string;
  results?: Record<string, string>;
  followUp?: string[] | null;
  at?: number;
  done?: boolean;
  jobs?: number;
  waits?: number[];
  peakRssMb?: number;
  peakHeapMb?: number;
}

/** Runs `count` Worker processes at once until the queue is empty; returns their reports. */
export async function runWorkers(
  count: number,
  mockUrl: string,
  extra: string[] = [],
  env: Record<string, string> = {},
) {
  const runs = Array.from({ length: count }, (_, i) => {
    const id = `iso-w${i + 1}`;
    return new Promise<{ lines: WorkerLine[]; code: number | null; stderr: string }>((resolve) => {
      const child = spawn(
        "pnpm",
        [
          "exec",
          "tsx",
          "--conditions=react-server",
          "tests/isolated/worker-process.ts",
          id,
          ...extra,
        ],
        {
          env: { ...process.env, ...env, MOCK_AZURE_URL: mockUrl },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let out = "";
      let stderr = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", (code) =>
        resolve({
          code,
          stderr,
          lines: out
            .split("\n")
            .filter((l) => l.startsWith("{"))
            .map((l) => JSON.parse(l) as WorkerLine),
        }),
      );
    });
  });
  const results = await Promise.all(runs);
  return {
    codes: results.map((r) => r.code),
    stderr: results.map((r) => r.stderr).join(""),
    jobs: results.flatMap((r) => r.lines.filter((l) => l.jobId)),
    waits: results.flatMap((r) => r.lines.find((l) => l.done)?.waits ?? []),
    peaks: results.map((r) => {
      const d = r.lines.find((l) => l.done);
      return { rssMb: d?.peakRssMb ?? null, heapMb: d?.peakHeapMb ?? null, jobs: d?.jobs ?? 0 };
    }),
  };
}

export function mockControl(base: string) {
  return {
    scenario: (s: Scenario) =>
      fetch(`${base}/__scenario`, { method: "POST", body: JSON.stringify(s) }).then((r) =>
        r.json(),
      ),
    reset: () => fetch(`${base}/__reset`, { method: "POST" }).then((r) => r.json()),
    calls: () => fetch(`${base}/__calls`).then((r) => r.json() as Promise<Call[]>),
  };
}
