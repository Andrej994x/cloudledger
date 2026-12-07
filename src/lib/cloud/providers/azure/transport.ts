/**
 * Read-only HTTP transport for Azure Resource Manager.
 *
 * Guarantees enforced here (not by convention at call sites):
 * - Only GET requests, plus POST to the two documented *query* endpoints (Azure Resource
 *   Graph and Cost Management), which read data. Anything else throws before a request is
 *   made, so a coding mistake cannot create, modify or delete customer resources.
 * - Requests (including pagination `nextLink`s returned by Azure) only go to the ARM host, so
 *   the bearer token can never be sent to another origin.
 * - Throttling (429) and transient errors (5xx) are retried with `Retry-After` / exponential
 *   backoff; every request has a timeout.
 * - Errors carry status and an allowlisted Azure error code only; tokens and response bodies
 *   (including provider error messages) are never kept, logged or persisted (F-240).
 */

import { safeAzureCode } from "@/lib/errors/safe";

export const ARM_ORIGIN = "https://management.azure.com";

const POST_QUERY_ENDPOINTS: readonly RegExp[] = [
  /^\/providers\/microsoft\.resourcegraph\/resources$/i,
  /^\/subscriptions\/[0-9a-f-]{36}\/providers\/microsoft\.costmanagement\/query$/i,
];

export type ArmMethod = "GET" | "POST";

export class ReadOnlyViolationError extends Error {
  constructor(method: string, path: string) {
    super(`Blocked ${method} ${path}: CloudLedger only performs read operations`);
    this.name = "ReadOnlyViolationError";
  }
}

export type CapabilityStatus = "available" | "missing_permission" | "unsupported" | "error";

/**
 * A failed Azure request. The provider's error text is untrusted and may echo request data,
 * so it is never kept (F-240): the message is built from the HTTP status and an allowlisted
 * error code only. Status 0 means no response (network failure or timeout).
 */
export class AzureApiError extends Error {
  /** Allowlisted Azure error code ("Other" for unknown codes), safe to log and persist. */
  readonly code: string | null;
  /** How this failure should be reported for a capability (derived from the raw code). */
  readonly capabilityStatus: CapabilityStatus;

  constructor(
    readonly status: number,
    rawCode: string | null,
  ) {
    const code = safeAzureCode(rawCode);
    super(
      status === 204
        ? "Azure reported that no data is available for this scope"
        : status === 0
          ? code === "Timeout"
            ? "Azure did not respond in time"
            : "Azure could not be reached"
          : `Azure returned HTTP ${status}${code ? ` (${code})` : ""}`,
    );
    this.name = "AzureApiError";
    this.code = code;
    this.capabilityStatus = classify(status, typeof rawCode === "string" ? rawCode : "");
  }
}

function classify(status: number, rawCode: string): CapabilityStatus {
  if (status === 401 || status === 403) return "missing_permission";
  // Documented 204 of Cost Management Query: "Resource is not available" (F-156).
  if (status === 204) return "unsupported";
  if (
    status === 404 ||
    /NotRegistered|NotSupported|Unsupported|BillingAccessDenied|IndirectCostDisabled/i.test(rawCode)
  )
    return "unsupported";
  return "error";
}

export function assertReadOnly(method: string, url: URL): void {
  if (url.origin !== ARM_ORIGIN) throw new ReadOnlyViolationError(method, url.origin);
  if (method === "GET") return;
  if (method === "POST" && POST_QUERY_ENDPOINTS.some((re) => re.test(url.pathname))) return;
  throw new ReadOnlyViolationError(method, url.pathname);
}

export type TokenProvider = () => Promise<string>;

/** Why a provider read could not be shown to be complete (F-12, F-150, F-256, F-02). */
export type IncompleteReason =
  "page_limit" | "repeated_token" | "result_truncated" | "row_limit" | "malformed" | "inconsistent";

const INCOMPLETE_TEXT: Record<IncompleteReason, string> = {
  page_limit: "the page limit was reached with more results outstanding",
  repeated_token: "Azure repeated a continuation token",
  result_truncated: "Azure reported a truncated result",
  row_limit: "the row limit was reached",
  malformed: "the response did not have the documented shape",
  inconsistent: "the queried breakdowns did not add up to the same total",
};

/**
 * A read whose result is known to be incomplete. Callers must never treat what was read as a
 * complete snapshot (no deletion, resolution or pruning may be inferred from it).
 */
export class IncompleteResultError extends Error {
  constructor(
    readonly reason: IncompleteReason,
    readonly operation: string,
  ) {
    super(`Azure ${operation} result is incomplete: ${INCOMPLETE_TEXT[reason]}`);
    this.name = "IncompleteResultError";
  }
}

export function incompleteText(reason: IncompleteReason): string {
  return INCOMPLETE_TEXT[reason];
}

/** Default bound for `nextLink` pagination (pages per listing). */
export const DEFAULT_MAX_PAGES = 1000;

export interface TransportOptions {
  fetch?: typeof fetch;
  maxRetries?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

export class ArmTransport {
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Number of HTTP requests sent (for sync statistics). */
  requests = 0;

  constructor(
    private readonly getToken: TokenProvider,
    opts: TransportOptions = {},
  ) {
    this.fetchImpl = opts.fetch ?? fetch;
    this.maxRetries = opts.maxRetries ?? 4;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Builds an absolute ARM URL from a path (or validates an absolute nextLink). */
  static url(pathOrUrl: string, query: Record<string, string> = {}): URL {
    const url = pathOrUrl.startsWith("https://")
      ? new URL(pathOrUrl)
      : new URL(pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`, ARM_ORIGIN);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    return url;
  }

  async request<T>(method: ArmMethod, url: URL, body?: unknown): Promise<T> {
    assertReadOnly(method, url);
    for (let attempt = 0; ; attempt++) {
      const token = await this.getToken();
      this.requests++;
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
            ...(body !== undefined ? { "content-type": "application/json" } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          redirect: "error",
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (e) {
        if (attempt < this.maxRetries) {
          await this.sleep(backoff(attempt));
          continue;
        }
        throw new AzureApiError(0, networkCode(e));
      }
      // 204 No Content carries no body; callers interpret it (e.g. cost data unavailable).
      if (res.status === 204) return null as T;
      if (res.ok) return (await res.json()) as T;
      if (RETRYABLE.has(res.status)) {
        const wait = retryAfter(res);
        if (wait !== null && wait > MAX_RETRY_WAIT_MS) {
          await res.body?.cancel();
          throw new AzureThrottledError(res.status, wait);
        }
        if (attempt < this.maxRetries) {
          await res.body?.cancel();
          // The server's delay is a minimum: a small jitter is only ever added (F-151).
          await this.sleep(
            wait !== null ? wait + Math.floor(Math.random() * 250) : backoff(attempt),
          );
          continue;
        }
      }
      throw await toApiError(res);
    }
  }

  /**
   * Follows `nextLink` pagination (GET) and yields each page's `value` array. Ends normally
   * only when Azure returned no `nextLink`. A repeated link, or more than `maxPages` pages,
   * throws IncompleteResultError after the pages read so far were yielded (F-150, F-256).
   */
  async *pages<T>(url: URL, operation: string, maxPages = DEFAULT_MAX_PAGES): AsyncGenerator<T[]> {
    let next: URL | null = url;
    const seen = new Set<string>();
    for (let page = 0; next; page++) {
      if (page >= maxPages) throw new IncompleteResultError("page_limit", operation);
      const key = next.toString();
      if (seen.has(key)) throw new IncompleteResultError("repeated_token", operation);
      seen.add(key);
      const body: { value?: unknown; nextLink?: unknown } | null = await this.request("GET", next);
      if (!body || (body.value !== undefined && !Array.isArray(body.value)))
        throw new IncompleteResultError("malformed", operation);
      yield (body.value ?? []) as T[];
      if (body.nextLink != null && typeof body.nextLink !== "string")
        throw new IncompleteResultError("malformed", operation);
      next = body.nextLink ? ArmTransport.url(body.nextLink) : null;
    }
  }
}

function backoff(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 250);
}

/**
 * Headers that tell how long to wait before retrying (seconds or an HTTP date). ARM uses
 * `Retry-After` ("Request limits and throttling"); Cost Management uses
 * `x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after` ("Manage costs with automation")
 * and, for other quotas, the entity/tenant variants; the Consumption-backed Query path
 * returns `x-ms-ratelimit-microsoft.consumption-retry-after`.
 */
const RETRY_HEADERS = [
  "retry-after",
  "x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after",
  "x-ms-ratelimit-microsoft.costmanagement-entity-retry-after",
  "x-ms-ratelimit-microsoft.costmanagement-tenant-retry-after",
  "x-ms-ratelimit-microsoft.consumption-retry-after",
] as const;

/** Longest wait a request waits in place; a longer one defers the read (F-151). */
export const MAX_RETRY_WAIT_MS = 5 * 60_000;

/**
 * The longest valid delay any retry header asks for, in milliseconds, or null when none is
 * valid. A request sent before the delay expires is not processed (Microsoft), so the delay
 * is never shortened (F-151).
 */
export function retryAfter(res: Pick<Response, "headers">, now = Date.now()): number | null {
  let wait: number | null = null;
  for (const name of RETRY_HEADERS) {
    const header = res.headers.get(name)?.trim();
    if (!header) continue;
    let ms: number | null = null;
    if (/^\d+(\.\d+)?$/.test(header)) ms = Math.ceil(Number(header) * 1000);
    // HTTP-date (e.g. "Mon, 07 Dec 2026 12:00:00 GMT"); bare numbers such as "-5" are invalid.
    else if (/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(header)) {
      const date = Date.parse(header);
      if (Number.isFinite(date)) ms = Math.max(0, date - now);
    }
    if (ms !== null && Number.isFinite(ms) && (wait === null || ms > wait)) wait = ms;
  }
  return wait;
}

/** Azure asked for a longer wait than a sync waits in place; the read is deferred (F-151). */
export class AzureThrottledError extends AzureApiError {
  constructor(
    status: number,
    readonly retryAfterMs: number,
  ) {
    super(status, "TooManyRequests");
    this.message = `Azure asked to wait ${Math.ceil(retryAfterMs / 1000)} seconds before retrying; the read was deferred to the next run`;
    this.name = "AzureThrottledError";
  }
}

function networkCode(e: unknown): string {
  return e instanceof Error && e.name === "TimeoutError" ? "Timeout" : "NetworkError";
}

/** Reads only the error code of the response body; its message is discarded unread. */
async function toApiError(res: Response): Promise<AzureApiError> {
  let code: string | null = null;
  try {
    const body = (await res.json()) as { error?: { code?: unknown } };
    if (typeof body.error?.code === "string") code = body.error.code;
  } catch {
    // non-JSON error body
  }
  return new AzureApiError(res.status, code);
}
