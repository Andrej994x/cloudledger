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
 * - Errors carry status and Azure error code only; tokens and response bodies are not logged.
 */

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

export class AzureApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = "AzureApiError";
  }

  /** How this failure should be reported for a capability. */
  get capabilityStatus(): CapabilityStatus {
    if (this.status === 401 || this.status === 403) return "missing_permission";
    if (
      this.status === 404 ||
      /NotRegistered|NotSupported|Unsupported|BillingAccessDenied|IndirectCostDisabled/i.test(
        this.code ?? "",
      )
    )
      return this.status === 403 ? "missing_permission" : "unsupported";
    return "error";
  }
}

export function assertReadOnly(method: string, url: URL): void {
  if (url.origin !== ARM_ORIGIN) throw new ReadOnlyViolationError(method, url.origin);
  if (method === "GET") return;
  if (method === "POST" && POST_QUERY_ENDPOINTS.some((re) => re.test(url.pathname))) return;
  throw new ReadOnlyViolationError(method, url.pathname);
}

export type TokenProvider = () => Promise<string>;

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
        throw new AzureApiError(0, "NetworkError", networkMessage(e));
      }
      if (res.ok) return (await res.json()) as T;
      if (RETRYABLE.has(res.status) && attempt < this.maxRetries) {
        await this.sleep(retryAfter(res) ?? backoff(attempt));
        continue;
      }
      throw await toApiError(res);
    }
  }

  /** Follows `nextLink` pagination (GET) and yields each page's `value` array. */
  async *pages<T>(url: URL): AsyncGenerator<T[]> {
    let next: URL | null = url;
    let guard = 0;
    while (next && guard++ < 1000) {
      const page: { value?: T[]; nextLink?: string | null } = await this.request("GET", next);
      yield page.value ?? [];
      next = page.nextLink ? ArmTransport.url(page.nextLink) : null;
    }
  }
}

function backoff(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 250);
}

function retryAfter(res: Response): number | null {
  const header =
    res.headers.get("retry-after") ??
    res.headers.get("x-ms-ratelimit-microsoft.costmanagement-entity-retry-after") ??
    res.headers.get("x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after");
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.min(60, Math.max(1, seconds)) * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.min(60_000, Math.max(1000, date - Date.now())) : null;
}

function networkMessage(e: unknown): string {
  if (e instanceof Error && e.name === "TimeoutError") return "Azure did not respond in time";
  return "Azure could not be reached";
}

async function toApiError(res: Response): Promise<AzureApiError> {
  let code: string | null = null;
  let message = `Azure returned HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    code = body.error?.code ?? null;
    if (body.error?.message) message = `${message}: ${body.error.message.slice(0, 300)}`;
  } catch {
    // non-JSON error body
  }
  return new AzureApiError(res.status, code, message);
}
