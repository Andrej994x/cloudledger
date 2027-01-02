import { sealCredential } from "@/lib/encryption/vault";
import type { RelationLimits } from "@/lib/cloud/providers/graph/relations";
import { GraphReadClient } from "@/lib/cloud/providers/graph/reader";
import { GraphTransport } from "@/lib/cloud/providers/graph/transport";
import { createGraphReaderFactory, type GraphReaderFactory } from "@/lib/sync/graph-reader";
import { processNextJob } from "@/lib/sync/worker";
import type { MockGraph } from "../graph/mock-graph";
import { admin, leaseClient, type rawDb } from "./helpers";

/** What tests of identity synchronization share: a stored connection and one job at a time. */
export interface GraphConn {
  orgId: string;
  clientId: string;
  id: string;
  tenant: string;
}

export function graphStack(sql: ReturnType<typeof rawDb>, graph: MockGraph) {
  const db = admin();

  async function client(orgId: string, name: string): Promise<string> {
    const { data, error } = await db
      .from("clients")
      .insert({ organization_id: orgId, name })
      .select("id")
      .single();
    if (error) throw error;
    return data.id;
  }

  async function connect(
    orgId: string,
    clientId: string,
    tenant: string,
    app: string,
  ): Promise<GraphConn> {
    const { data, error } = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        provider: "microsoft_graph",
        display_name: `Graph ${tenant.slice(-1)}`,
        auth_method: "service_principal",
        external_tenant_id: tenant,
        application_id: app,
        status: "pending",
      })
      .select("id")
      .single();
    if (error) throw error;
    const sealed = sealCredential(data.id, {
      type: "client_secret",
      clientSecret: graph.tenants.get(tenant)!.apps[app]!.secret,
    });
    await sql`insert into private.cloud_credentials
                (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
              values (${data.id}, ${orgId}, ${sealed.keyVersion}, ${sealed.iv}, ${sealed.authTag},
                      ${sealed.ciphertext})`;
    return { orgId, clientId, id: data.id, tenant };
  }

  const transport = {
    fetch: ((input, init) => graph.fetch(input, init)) as typeof fetch,
    maxRetries: 1,
    sleep: async () => {},
  };
  const readerFactory = createGraphReaderFactory({ tokenProvider: graph.tokenProvider, transport });
  /** The production reader with other limits per run. */
  const limitedFactory =
    (limits: RelationLimits): GraphReaderFactory =>
    async (c) =>
      new GraphReadClient(
        new GraphTransport(
          graph.tokenProvider({
            tenantId: c.external_tenant_id!,
            clientId: c.application_id!,
            clientSecret: graph.tenants.get(c.external_tenant_id!)!.apps[c.application_id!]!.secret,
          }),
          transport,
        ),
        limits,
      );

  async function queue(c: GraphConn, over: Record<string, unknown> = {}): Promise<string> {
    const { data, error } = await db
      .from("sync_jobs")
      .insert({
        organization_id: c.orgId,
        client_id: c.clientId,
        connection_id: c.id,
        kind: "identity",
        trigger: "manual",
        status: "queued",
        priority: 0,
        run_after: "2000-01-01T00:00:00Z",
        ...over,
      })
      .select("id")
      .single();
    if (error) throw error;
    return data.id;
  }

  async function work(
    jobId: string,
    factory: GraphReaderFactory = readerFactory,
    lease: typeof leaseClient = leaseClient,
  ) {
    const res = await processNextJob({
      db,
      leaseClient: lease,
      workerId: "graph-test",
      readerFactory: async () => {
        throw new Error("a Graph job must never build an Azure reader");
      },
      graphReaderFactory: factory,
      heartbeatMs: 60_000,
      log: () => {},
    });
    if (res?.jobId !== jobId) throw new Error("another job was claimed");
    return res;
  }

  const read = async (c: GraphConn, factory?: GraphReaderFactory) => work(await queue(c), factory);

  const cancelQueued = (c: GraphConn) =>
    db
      .from("sync_jobs")
      .update({ status: "cancelled" })
      .eq("connection_id", c.id)
      .eq("status", "queued");

  const caps = async (c: GraphConn) => {
    const { data } = await db
      .from("cloud_connections")
      .select("capabilities")
      .eq("id", c.id)
      .single();
    return data!.capabilities as Record<
      string,
      {
        status?: string;
        message?: string;
        checkedAt?: string;
        lastCompleteAt?: string;
        limitedAt?: string;
      }
    >;
  };

  return {
    db,
    client,
    connect,
    readerFactory,
    limitedFactory,
    queue,
    work,
    read,
    cancelQueued,
    caps,
  };
}
