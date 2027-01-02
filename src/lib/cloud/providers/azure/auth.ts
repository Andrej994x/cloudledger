import "server-only";
import { ClientSecretCredential } from "@azure/identity";
import { AZURE_TENANT_NOT_FOUND, SIGN_IN_MESSAGE } from "@/lib/domain/sign-in";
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

/** Microsoft Entra ID error codes (AADSTS…) that definitively reject the credential. */
const REJECTED_CREDENTIAL_CODES = new Set([7000215, 7000222, 700016]);
/** Microsoft Entra ID error codes that definitively reject the directory (tenant). */
const REJECTED_TENANT_CODES = new Set([90002, 900023]);

/**
 * Maps a sign-in failure to a reason (CX-B3-02). Structured evidence comes first: the
 * `AuthenticationError` of `@azure/identity` carries Microsoft Entra ID's error codes, OAuth
 * error and HTTP status. Without it, only an explicit AADSTS code or OAuth error in the text
 * counts as a rejection; a word such as "tenant" alone never does. Network and service
 * failures are `unreachable` (retried); anything else is `unknown`, never a rejection.
 */
export function classifyAuthError(e: unknown): AzureAuthError {
  const { codes, oauthError, unreachable } = entraErrorFacts(e);
  if ([...codes].some((c) => REJECTED_CREDENTIAL_CODES.has(c)) || oauthError === "invalid_client")
    return rejectedCredential(codes);
  if ([...codes].some((c) => REJECTED_TENANT_CODES.has(c)))
    return new AzureAuthError(AZURE_TENANT_NOT_FOUND, "tenant_not_found");
  if (unreachable) return new AzureAuthError(SIGN_IN_MESSAGE.unreachable, "unreachable");
  return new AzureAuthError(SIGN_IN_MESSAGE.unknown, "unknown");
}

/** What a failed token request says for certain: error codes, OAuth error, and reachability. */
export function entraErrorFacts(e: unknown): {
  codes: ReadonlySet<number>;
  oauthError: string | null;
  unreachable: boolean;
} {
  const response = structuredResponse(e);
  const text = e instanceof Error ? e.message : String(e);
  const codes = new Set<number>([
    ...(response?.errorCodes ?? []),
    ...[...text.matchAll(/\bAADSTS(\d{5,7})\b/g)].map((m) => Number(m[1])),
  ]);
  const oauthError = response?.error ?? /\binvalid_client\b/.exec(text)?.[0] ?? null;
  const status = response?.statusCode ?? null;
  const unreachable =
    (status !== null && (status === 429 || status >= 500)) ||
    oauthError === "temporarily_unavailable" ||
    oauthError === "server_error" ||
    /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|network|fetch failed|timed? ?out/i.test(
      text,
    );
  return { codes, oauthError, unreachable };
}

/** Names what Microsoft's code says about the rejection; without a code, only that it was one. */
function rejectedCredential(codes: ReadonlySet<number>) {
  const reason = codes.has(7000222)
    ? "secret_expired"
    : codes.has(700016)
      ? "application_not_found"
      : codes.has(7000215)
        ? "secret_rejected"
        : "credential_rejected";
  return new AzureAuthError(SIGN_IN_MESSAGE[reason], "invalid_credentials");
}

/** The structured fields of an `@azure/identity` `AuthenticationError`, if present. */
function structuredResponse(
  e: unknown,
): { statusCode: number | null; error: string | null; errorCodes: number[] } | null {
  if (!(e instanceof Error) || e.name !== "AuthenticationError") return null;
  const { statusCode, errorResponse } = e as {
    statusCode?: unknown;
    errorResponse?: { error?: unknown; errorCodes?: unknown };
  };
  return {
    statusCode: typeof statusCode === "number" ? statusCode : null,
    error: typeof errorResponse?.error === "string" ? errorResponse.error : null,
    errorCodes: Array.isArray(errorResponse?.errorCodes)
      ? errorResponse.errorCodes.filter((c): c is number => typeof c === "number")
      : [],
  };
}
