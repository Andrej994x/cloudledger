import "server-only";
import { graphTokenProvider } from "@/lib/cloud/providers/graph/auth";
import { GraphReadClient, type GraphReader } from "@/lib/cloud/providers/graph/reader";
import {
  GraphTransport,
  type GraphTokenProvider,
  type GraphTransportOptions,
} from "@/lib/cloud/providers/graph/transport";
import { loadCredential } from "@/lib/encryption/vault";
import type { Tables } from "@/types/database";
import { ConnectionConfigError } from "./connection-errors";

/** Tests replace only the token source and the transport's fetch, as for Azure. */
export interface GraphReaderOptions {
  tokenProvider?: typeof graphTokenProvider;
  transport?: GraphTransportOptions;
}

export type GraphReaderFactory = (connection: Tables<"cloud_connections">) => Promise<GraphReader>;

/**
 * The only place where a stored Graph connection becomes a token. The connection model decides
 * how: phase 1 has the customer's own application; a CloudLedger-managed application (phase 2)
 * would be one more case here and nowhere else (plan 3.5).
 */
async function graphToken(
  connection: Tables<"cloud_connections">,
  opts: GraphReaderOptions,
): Promise<GraphTokenProvider> {
  if (connection.provider !== "microsoft_graph")
    throw new ConnectionConfigError("Not a Microsoft Graph connection");
  const tenantId = connection.external_tenant_id;
  if (!tenantId) throw new ConnectionConfigError("The connection has no directory (tenant) ID");
  switch (connection.auth_method) {
    case "service_principal": {
      const credential = await loadCredential(connection.id);
      if (!credential || !connection.application_id)
        throw new ConnectionConfigError("No credential is stored for this connection");
      return (opts.tokenProvider ?? graphTokenProvider)({
        tenantId,
        clientId: connection.application_id,
        clientSecret: credential.clientSecret,
      });
    }
    case "synthetic":
      throw new ConnectionConfigError("Synthetic connections are never synchronized");
    default:
      throw new ConnectionConfigError("This connection model is not available for Microsoft Graph");
  }
}

export function createGraphReaderFactory(opts: GraphReaderOptions = {}): GraphReaderFactory {
  return async (connection) =>
    new GraphReadClient(new GraphTransport(await graphToken(connection, opts), opts.transport));
}

export const graphReaderFactory: GraphReaderFactory = createGraphReaderFactory();
/** One attempt per request, for a controlled test. */
export const singleAttemptGraphReaderFactory: GraphReaderFactory = createGraphReaderFactory({
  transport: { maxRetries: 0 },
});
