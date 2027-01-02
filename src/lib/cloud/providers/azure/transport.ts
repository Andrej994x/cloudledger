/**
 * Read-only HTTP transport for Azure Resource Manager.
 *
 * Guarantees enforced here (not by convention at call sites):
 * - Only GET requests, plus POST to the documented *query* endpoints (Azure Resource Graph,
 *   Cost Management Query and the subscription-scope Cost Management Forecast), which read data. Anything else throws before a request is
 *   made, so a coding mistake cannot create, modify or delete customer resources.
 * - Requests (including pagination `nextLink`s returned by Azure) only go to the ARM host, so
 *   the bearer token can never be sent to another origin.
 * - Throttling (429) and transient errors (5xx) are retried with `Retry-After` / exponential
 *   backoff; every request has a timeout.
 * - Errors carry status and an allowlisted Azure error code only; tokens and response bodies
 *   (including provider error messages) are never kept, logged or persisted (F-240).
 */

import {
  IncompleteResultError,
  ProviderReadError,
  incompleteText,
  type IncompleteReason,
} from "@/lib/cloud/contract";
import { safeAzureCode } from "@/lib/errors/safe";

export { IncompleteResultError, incompleteText, type IncompleteReason };

export const ARM_ORIGIN = "https://management.azure.com";

const POST_QUERY_ENDPOINTS: readonly RegExp[] = [
  /^\/providers\/microsoft\.resourcegraph\/resources$/i,
  /^\/subscriptions\/[0-9a-f-]{36}\/providers\/microsoft\.costmanagement\/query$/i,
  // OD-AZ-14: exactly the subscription-scope forecast (a read; Microsoft "Forecast - Usage").
  /^\/subscriptions\/[0-9a-f-]{36}\/providers\/microsoft\.costmanagement\/forecast$/i,
];

export type ArmMethod = "GET" | "POST";

export class ReadOnlyViolationError extends Error {
  constructor(method: string, path: string) {
    super(`Blocked ${method} ${path}: CloudLedger only performs read operations`);
    this.name = "ReadOnlyViolationError";
  }
}

export type { ReadErrorStatus as CapabilityStatus } from "@/lib/cloud/contract";
import type { ReadErrorStatus as CapabilityStatus } from "@/lib/cloud/contract";

/**
 * A failed Azure request. The provider's error text is untrusted and may echo request data,
 * so it is never kept (F-240): the message is built from the HTTP status and an allowlisted
 * error code only. Status 0 means no response (network failure or timeout).
 */
export class AzureApiError extends ProviderReadError {
  /** Allowlisted Azure error code ("Other" for unknown codes), safe to log and persist. */
  readonly code: string | null;
  /** How this failure should be reported for a capability (derived from the raw code). */
  override readonly capabilityStatus: CapabilityStatus;
  override readonly transient: boolean;
  override readonly invalidRequest: boolean;
  override readonly throttled: boolean;

  constructor(
    readonly status: number,
    rawCode: string | null,
    override readonly retryAfterMs: number | null = null,
    retried = true,
  ) {
    const code = safeAzureCode(rawCode);
    super(azureErrorMessage(status, code, retried));
    this.name = "AzureApiError";
    this.code = code;
    this.capabilityStatus = classify(status, typeof rawCode === "string" ? rawCode : "");
    // No response, or a status the transport retries in place (CB-12). 529 is also treated
    // as temporary: it was reported for Azure Monitor metrics throttling during C1 research,
    // but the source page was not re-confirmed, so nothing else depends on it.
    this.transient = isTransientStatus(status);
    this.invalidRequest = status === 400;
    this.throttled = status === 429;
  }
}

/**
 * A plain message and next step for each failure class (CB-70). Built only from the status and
 * the allowlisted code, never from response text (F-240). An unrecognized code ("Other") is
 * left out because it tells the reader nothing.
 */
export function azureErrorMessage(status: number, code: string | null, retried = true): string {
  if (status === 204) return "Azure reported that no data is available for this scope";
  if (status === 0 && !retried)
    return code === "Timeout"
      ? "Azure did not respond in time"
      : "Azure could not be reached (network error)";
  if (status === 0)
    return code === "Timeout"
      ? "Azure did not respond in time, also after CloudLedger retried"
      : "Azure could not be reached (network error), also after CloudLedger retried";
  const ref = `HTTP ${status}${code && code !== "Other" ? `, ${code}` : ""}`;
  if (status === 401)
    return `Azure rejected the access token (${ref}). Check the connection's authentication settings.`;
  if (status === 403)
    return `The connection's identity is not allowed to read this (${ref}). Grant the read-only role listed in the Azure connection guide.`;
  if (status === 404)
    return `Azure reports that this scope or feature does not exist or is not available (${ref})`;
  // Provider-reported cost restriction (C1-B3). Microsoft names the code but does not
  // document it publicly, so the text states what Microsoft returned and no cause.
  if (code === "SubscriptionCostDisabled" && !isTransientStatus(status))
    return `Microsoft reports that cost data is disabled for this subscription (${ref}). Microsoft does not document a fix for this code; CloudLedger reads costs again at every synchronization and stores them once Microsoft returns them.`;
  if (status === 400)
    return `Azure rejected the request as not valid for this scope or resource (${ref})`;
  // Only the statuses in RETRYABLE are retried by this transport; the text says so only then.
  if (!retried && status === 429) return `Azure is limiting requests (throttling, ${ref})`;
  if (!retried && RETRYABLE.has(status)) return `Azure had a temporary service problem (${ref})`;
  if (status === 429)
    return `Azure is limiting requests (throttling, ${ref}). CloudLedger waited and retried, but the limit persisted`;
  if (status === 529) return `Azure is limiting requests (throttling, ${ref})`;
  if (RETRYABLE.has(status))
    return `Azure had a temporary service problem (${ref}) that persisted after CloudLedger retried`;
  if (status >= 500) return `Azure had a service problem (${ref})`;
  return `Azure returned an error (${ref})`;
}

function waitText(ms: number): string {
  const s = Math.ceil(ms / 1000);
  return s < 120 ? `${s} seconds` : `${Math.ceil(s / 60)} minutes`;
}

function classify(status: number, rawCode: string): CapabilityStatus {
  if (status === 401) return "error";
  if (status === 403) return "missing_permission";
  // Documented 204 of Cost Management Query: "Resource is not available" (F-156).
  if (status === 204) return "unsupported";
  // A provider-reported restriction is never inferred from a temporary status: a throttled or
  // failed response stays a temporary error whatever code it carries (C1-B3).
  if (
    status === 404 ||
    (!isTransientStatus(status) &&
      /NotRegistered|NotSupported|Unsupported|BillingAccessDenied|IndirectCostDisabled|SubscriptionCostDisabled/i.test(
        rawCode,
      ))
  )
    return "unsupported";
  return "error";
}

/** No response, or a status the transport treats as temporary (CB-12). */
function isTransientStatus(status: number): boolean {
  return status === 0 || RETRYABLE.has(status) || status === 529;
}

export function assertReadOnly(method: string, url: URL): void {
  if (url.origin !== ARM_ORIGIN) throw new ReadOnlyViolationError(method, url.origin);
  if (method === "GET") return;
  if (method === "POST" && POST_QUERY_ENDPOINTS.some((re) => re.test(url.pathname))) return;
  throw new ReadOnlyViolationError(method, url.pathname);
}

export type TokenProvider = () => Promise<string>;

/** Default bound for `nextLink` pagination (pages per listing). */
export const DEFAULT_MAX_PAGES = 1000;

/** Per-request options. */
export interface RequestOptions {
  /**
   * JSON keys whose number (or numeric string) values are returned as their exact source text,
   * never through a JavaScript number (CBD-28a: individual provider values keep their precision).
   */
  exactNumberKeys?: readonly string[];
}

export interface TransportOptions {
  fetch?: typeof fetch;
  maxRetries?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

/**
 * Placed instead of a number under an exact key when this runtime cannot give its source text:
 * the value is then unavailable, never approximated (N8).
 */
export const INEXACT_NUMBER: unique symbol = Symbol("inexact number");

type ReviverContext = { source?: string } | undefined;

/**
 * Parses JSON, keeping the values under `keys` as text: a number as its exact source text
 * (`JSON.parse` source-text access, Node 22), a string as it is. Every other value parses as
 * usual.
 */
export function parseJsonExact(text: string, keys: readonly string[]): unknown {
  const exact = new Set(keys);
  const reviver = function (this: unknown, key: string, value: unknown, context?: ReviverContext) {
    if (!exact.has(key) || typeof value !== "number") return value;
    return typeof context?.source === "string" ? context.source : INEXACT_NUMBER;
  };
  return JSON.parse(text, reviver as (key: string, value: unknown) => unknown);
}

/** Whether this runtime gives `JSON.parse` revivers the source text of numbers (N8). */
export function exactJsonSupported(): boolean {
  const out = parseJsonExact('{"a":0.10000000000000000001}', ["a"]) as { a: unknown };
  return out.a === "0.10000000000000000001";
}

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

  async request<T>(
    method: ArmMethod,
    url: URL,
    body?: unknown,
    opts: RequestOptions = {},
  ): Promise<T> {
    assertReadOnly(method, url);
    for (let attempt = 0; ; attempt++) {
      const token = await this.getToken();
      this.requests++;
      let res: Response;
      let text: string | null = null;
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
        // 204 No Content carries no body; callers interpret it (e.g. cost data unavailable).
        if (res.status === 204) return null as T;
        // The body arrives after the status and can be cut off or time out by itself. That is
        // the same network problem as before it. Every request here reads, so repeating it is safe.
        if (res.ok) text = await res.text();
      } catch (e) {
        if (attempt < this.maxRetries) {
          await this.sleep(backoff(attempt));
          continue;
        }
        throw new AzureApiError(0, networkCode(e), null, attempt > 0);
      }
      if (text !== null) return parseAnswer(text, opts) as T;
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
      throw await toApiError(res, attempt > 0);
    }
  }

  /**
   * Follows `nextLink` pagination (GET) and yields each page's `value` array. Ends normally
   * only when Azure returned no `nextLink`. A repeated link, or more than `maxPages` pages,
   * throws IncompleteResultError after the pages read so far were yielded (F-150, F-256).
   */
  async *pages<T>(
    url: URL,
    operation: string,
    maxPages = DEFAULT_MAX_PAGES,
    opts: RequestOptions = {},
  ): AsyncGenerator<T[]> {
    let next: URL | null = url;
    const seen = new Set<string>();
    for (let page = 0; next; page++) {
      if (page >= maxPages) throw new IncompleteResultError("page_limit", operation);
      const key = next.toString();
      if (seen.has(key)) throw new IncompleteResultError("repeated_token", operation);
      seen.add(key);
      const body: { value?: unknown; nextLink?: unknown } | null = await this.request(
        "GET",
        next,
        undefined,
        opts,
      );
      if (!body || (body.value !== undefined && !Array.isArray(body.value)))
        throw new IncompleteResultError("malformed", operation);
      yield (body.value ?? []) as T[];
      if (body.nextLink != null && typeof body.nextLink !== "string")
        throw new IncompleteResultError("malformed", operation);
      next = body.nextLink ? ArmTransport.url(body.nextLink) : null;
    }
  }
}

/** A request other than the one a list-only reader may send. Blocked before it is sent. */
export class ListOnlyViolationError extends Error {
  constructor(method: string, path: string) {
    super(`Blocked ${method} ${path}: this run may only read the list of subscriptions, once`);
    this.name = "ListOnlyViolationError";
  }
}

/**
 * The transport of a controlled run that may read only the list of subscriptions
 * (`pnpm sync:controlled --subscriptions-only`). Whatever the code above it asks for, at most one
 * request leaves: one GET of `/subscriptions`, never repeated. A list that Azure continues on
 * another page ends as incomplete, before that page is asked for.
 */
export class SubscriptionListTransport extends ArmTransport {
  private sent = false;

  constructor(getToken: TokenProvider, opts: Omit<TransportOptions, "maxRetries"> = {}) {
    super(getToken, { ...opts, maxRetries: 0 });
  }

  override async request<T>(
    method: ArmMethod,
    url: URL,
    body?: unknown,
    opts: RequestOptions = {},
  ): Promise<T> {
    const allowed =
      method === "GET" &&
      body === undefined &&
      url.origin === ARM_ORIGIN &&
      url.pathname === "/subscriptions" &&
      [...url.searchParams.keys()].join() === "api-version";
    if (!allowed || this.sent) throw new ListOnlyViolationError(method, url.pathname);
    this.sent = true;
    return super.request<T>(method, url, body, opts);
  }

  override pages<T>(
    url: URL,
    operation: string,
    _maxPages?: number,
    opts: RequestOptions = {},
  ): AsyncGenerator<T[]> {
    return super.pages<T>(url, operation, 1, opts);
  }
}

/** An answer that arrived whole and is not JSON. Its text is not part of the error (F-240). */
function parseAnswer(text: string, opts: RequestOptions): unknown {
  try {
    return opts.exactNumberKeys?.length
      ? parseJsonExact(text, opts.exactNumberKeys)
      : JSON.parse(text);
  } catch {
    throw new IncompleteResultError("malformed", "response");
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
    override readonly retryAfterMs: number,
  ) {
    super(status, "TooManyRequests");
    this.message = `Azure is limiting requests (throttling) and asked CloudLedger to wait ${waitText(retryAfterMs)}; this read was postponed`;
    this.name = "AzureThrottledError";
  }
}

function networkCode(e: unknown): string {
  return e instanceof Error && e.name === "TimeoutError" ? "Timeout" : "NetworkError";
}

/** Reads only the error code of the response body; its message is discarded unread. */
async function toApiError(res: Response, retried: boolean): Promise<AzureApiError> {
  let code: string | null = null;
  try {
    const body = (await res.json()) as { error?: { code?: unknown } };
    if (typeof body.error?.code === "string") code = body.error.code;
  } catch {
    // non-JSON error body
  }
  return new AzureApiError(
    res.status,
    code,
    RETRYABLE.has(res.status) ? retryAfter(res) : null,
    retried,
  );
}
