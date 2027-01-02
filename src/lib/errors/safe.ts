/**
 * Safe error representations (F-240). Provider responses, database errors and unexpected
 * exceptions may contain secrets or customer data, so their free text is NEVER logged,
 * persisted (job events, connection status, job outcome) or returned to a browser. Only these
 * bounded, allowlisted values are:
 *
 * - Azure error codes from the documented list below (anything else becomes "Other");
 * - PostgreSQL SQLSTATE / PostgREST error codes (fixed formats);
 * - standard exception class names.
 *
 * Diagnostics correlate through job ids, connection ids and these codes.
 */

/**
 * Azure Resource Manager / Microsoft Entra error codes CloudLedger may report. Codes are
 * identifiers chosen by Microsoft, but the response is untrusted input, so only known values
 * pass through verbatim.
 */
const AZURE_CODES = new Set([
  "AuthenticationFailed",
  "AuthorizationFailed",
  "BadRequest",
  "BillingAccessDenied",
  "Conflict",
  "DisallowedOperation",
  "ExpiredAuthenticationToken",
  "Forbidden",
  "GatewayTimeout",
  "IndirectCostDisabled",
  "InternalServerError",
  "InvalidAuthenticationToken",
  "InvalidAuthenticationTokenTenant",
  "InvalidRequestContent",
  "InvalidResourceType",
  "LinkedAuthorizationFailed",
  "MissingSubscription",
  "MissingSubscriptionRegistration",
  "NetworkError",
  "NoRegisteredProviderFound",
  "NotFound",
  "NotSupported",
  "RBACAccessDenied",
  "RequestDisallowedByPolicy",
  "ResourceGroupNotFound",
  "ResourceNotFound",
  "ServiceUnavailable",
  "SubscriptionCostDisabled",
  "SubscriptionNotFound",
  "SubscriptionNotRegistered",
  "Timeout",
  "TooManyRequests",
  "Unauthorized",
  "Unsupported",
]);

export function safeAzureCode(code: unknown): string | null {
  if (code == null || code === "") return null;
  return typeof code === "string" && AZURE_CODES.has(code) ? code : "Other";
}

/** Microsoft Graph error codes CloudLedger may report; anything else becomes "Other". */
const GRAPH_CODES = new Set([
  "Authentication_ExpiredToken",
  "Authentication_MissingOrMalformed",
  "Authorization_IdentityNotFound",
  "Authorization_RequestDenied",
  "BadRequest",
  "InvalidAuthenticationToken",
  "NetworkError",
  "Request_BadRequest",
  "Request_ResourceNotFound",
  "Request_UnsupportedQuery",
  "ResourceNotFound",
  "ServiceNotAvailable",
  "Timeout",
  "TooManyRequests",
  "UnknownError",
]);

export function safeGraphCode(code: unknown): string | null {
  if (code == null || code === "") return null;
  return typeof code === "string" && GRAPH_CODES.has(code) ? code : "Other";
}

/** SQLSTATE (5 alphanumerics) or PostgREST code (PGRST + 3 digits); anything else is unknown. */
export function safeDbCode(error: unknown): string {
  const code =
    error && typeof error === "object" && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  return typeof code === "string" && /^(?:[0-9A-Z]{5}|PGRST\d{3})$/.test(code) ? code : "unknown";
}

const ERROR_NAMES = new Set([
  "Error",
  "AbortError",
  "AggregateError",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TimeoutError",
  "TypeError",
  "URIError",
  "AzureApiError",
  "AzureAuthError",
  "GraphApiError",
  "GraphAuthError",
  "GraphReadOnlyViolationError",
  "ReadOnlyViolationError",
  "CredentialDecryptionError",
  "LeaseLostError",
  "ConnectionDisabledError",
  "ConnectionConfigError",
  "StageError",
]);

/** The exception's class name if it is a known one, never its message, cause or properties. */
export function safeErrorName(e: unknown): string {
  if (!(e instanceof Error)) return "non-error value";
  return ERROR_NAMES.has(e.name) ? e.name : "Error";
}
