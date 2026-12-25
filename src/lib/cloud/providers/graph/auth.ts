import "server-only";
import { ClientSecretCredential } from "@azure/identity";
import { entraErrorFacts } from "@/lib/cloud/providers/azure/auth";
import type { GraphTokenProvider } from "./transport";

const GRAPH_SCOPE = "https://graph.microsoft.com/.default";

export type GraphAuthReason =
  | "secret_expired"
  | "secret_rejected"
  | "application_not_found"
  | "application_disabled"
  | "tenant_not_found"
  | "unreachable"
  | "unknown";

const TEXT: Record<GraphAuthReason, string> = {
  secret_expired:
    "The client secret has expired (AADSTS7000222). Create a new secret in Microsoft Entra and replace it here.",
  secret_rejected:
    "Microsoft Entra ID rejected the client secret. Enter the secret's value, not its ID.",
  application_not_found:
    "The application does not exist in this Microsoft Entra tenant (AADSTS700016).",
  application_disabled:
    "The application is disabled in this Microsoft Entra tenant (AADSTS7000112).",
  tenant_not_found: "The Microsoft Entra tenant was not found.",
  unreachable: "Microsoft Entra ID could not be reached.",
  unknown: "Signing in to Microsoft Entra ID failed.",
};

/** A sign-in failure of a Graph connection, reduced to a reason: no secret is ever echoed. */
export class GraphAuthError extends Error {
  constructor(readonly reason: GraphAuthReason) {
    super(TEXT[reason]);
    this.name = "GraphAuthError";
  }

  /** Repeating the attempt cannot succeed until someone changes the credential or application. */
  get permanent(): boolean {
    return this.reason !== "unreachable" && this.reason !== "unknown";
  }

  /** The application was removed or disabled by the customer (plan 3.4). */
  get accessRemoved(): boolean {
    return this.reason === "application_not_found" || this.reason === "application_disabled";
  }
}

export function classifyGraphAuthError(e: unknown): GraphAuthError {
  const { codes, oauthError, unreachable } = entraErrorFacts(e);
  if (codes.has(7000222)) return new GraphAuthError("secret_expired");
  if (codes.has(700016)) return new GraphAuthError("application_not_found");
  if (codes.has(7000112)) return new GraphAuthError("application_disabled");
  if (codes.has(90002) || codes.has(900023)) return new GraphAuthError("tenant_not_found");
  if (codes.has(7000215) || oauthError === "invalid_client")
    return new GraphAuthError("secret_rejected");
  return new GraphAuthError(unreachable ? "unreachable" : "unknown");
}

/**
 * Bearer tokens for Microsoft Graph from the customer's own application (client credentials).
 * The token is requested from exactly the given tenant, so a token proves that the application
 * and its secret are valid in that tenant.
 */
export function graphTokenProvider(input: {
  tenantId: string;
  clientId: string;
  clientSecret: string;
}): GraphTokenProvider {
  const credential = new ClientSecretCredential(
    input.tenantId,
    input.clientId,
    input.clientSecret,
    // Never another tenant and never another identity of the host.
    { additionallyAllowedTenants: [] },
  );
  return async () => {
    try {
      const token = await credential.getToken(GRAPH_SCOPE);
      if (!token?.token) throw new Error("empty token");
      return token.token;
    } catch (e) {
      throw classifyGraphAuthError(e);
    }
  };
}
