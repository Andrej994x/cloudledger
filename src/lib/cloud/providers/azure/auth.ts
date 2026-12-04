import "server-only";
import { ClientSecretCredential } from "@azure/identity";
import type { TokenProvider } from "./transport";

const ARM_SCOPE = "https://management.azure.com/.default";

export class AzureAuthError extends Error {
  constructor(
    message: string,
    readonly reason: "invalid_credentials" | "tenant_not_found" | "unreachable" | "unknown",
  ) {
    super(message);
    this.name = "AzureAuthError";
  }
}

/**
 * Bearer tokens for Azure Resource Manager from a service principal (client credentials).
 * `@azure/identity` caches tokens and refreshes them before expiry. Error messages are
 * reduced to a reason so that no credential material is ever echoed.
 */
export function clientSecretTokenProvider(input: {
  tenantId: string;
  clientId: string;
  clientSecret: string;
}): TokenProvider {
  const credential = new ClientSecretCredential(
    input.tenantId,
    input.clientId,
    input.clientSecret,
    {
      // Never fall back to other identities on the host (managed identity, CLI login, ...).
      additionallyAllowedTenants: [],
    },
  );
  return async () => {
    try {
      const token = await credential.getToken(ARM_SCOPE);
      if (!token?.token) throw new Error("empty token");
      return token.token;
    } catch (e) {
      throw classifyAuthError(e);
    }
  };
}

export function classifyAuthError(e: unknown): AzureAuthError {
  const text = e instanceof Error ? e.message : String(e);
  if (/AADSTS7000215|AADSTS7000222|invalid_client|AADSTS700016/i.test(text))
    return new AzureAuthError(
      "Microsoft Entra ID rejected the application ID or client secret (wrong, expired or for another tenant).",
      "invalid_credentials",
    );
  if (/AADSTS90002|AADSTS900023|tenant/i.test(text))
    return new AzureAuthError("The directory (tenant) ID was not found.", "tenant_not_found");
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network|fetch failed/i.test(text))
    return new AzureAuthError("Microsoft Entra ID could not be reached.", "unreachable");
  return new AzureAuthError("Signing in to Microsoft Entra ID failed.", "unknown");
}
