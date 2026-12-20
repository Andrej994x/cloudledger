import { classifyAuthError } from "@/lib/cloud/providers/azure/auth";
import type { TokenProvider } from "@/lib/cloud/providers/azure/transport";

/**
 * Client-credentials token source against the loopback mock Entra endpoint (mock-azure.ts),
 * standing in for `clientSecretTokenProvider` in the isolated fixture only. Like
 * `@azure/identity` it caches the token and requests a new one when the announced lifetime
 * has passed; a refused request is classified by the production `classifyAuthError`. Real
 * Entra caching and refresh are NOT exercised by this stand-in (docs/ISOLATED_TESTING.md).
 */
export function mockEntraTokenProvider(base: string) {
  return (input: { tenantId: string; clientId: string; clientSecret: string }): TokenProvider => {
    let cached: { token: string; refreshAt: number } | null = null;
    return async () => {
      // Renewed before it expires, as @azure/identity does (here: the last quarter of its life).
      if (cached && cached.refreshAt > Date.now()) return cached.token;
      const res = await fetch(`${base}/${input.tenantId}/oauth2/v2.0/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: input.clientId,
          client_secret: input.clientSecret,
          scope: "https://management.azure.com/.default",
        }),
      });
      const body = (await res.json()) as {
        access_token?: string;
        expires_in?: number;
        error_description?: string;
      };
      if (!res.ok || !body.access_token)
        throw classifyAuthError(new Error(body.error_description ?? "token request failed"));
      cached = {
        token: body.access_token,
        refreshAt: Date.now() + (body.expires_in ?? 0) * 750,
      };
      return cached.token;
    };
  };
}

/** Sends the transport's checked https://management.azure.com request to the loopback mock. */
export function loopbackArmFetch(base: string): typeof fetch {
  return (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.origin !== "https://management.azure.com")
      throw new Error(`isolated fixture: unexpected origin ${url.origin}`);
    return fetch(`${base}${url.pathname}${url.search}`, init);
  };
}
