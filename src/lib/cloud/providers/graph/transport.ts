import {
  IncompleteResultError,
  ProviderReadError,
  type IncompleteReason,
  type ReadErrorStatus,
} from "@/lib/cloud/contract";
import { MAX_RETRY_WAIT_MS, retryAfter } from "@/lib/cloud/providers/azure/transport";
import { safeGraphCode } from "@/lib/errors/safe";
import { GRAPH_ORIGIN, isAllowedGraphPath, type GraphRequest } from "./requests";

/**
 * Read-only HTTP transport for Microsoft Graph, separate from the Azure one.
 *
 * Enforced here, before a request is sent, and not by convention at call sites:
 * - method GET only; there is no POST, and no function that sends an arbitrary request;
 * - origin `https://graph.microsoft.com` and exactly the v1.0 paths of `./requests`;
 * - only `$select`, `$expand` and `$top` as CloudLedger wrote them, and Microsoft's paging token;
 * - a paging link only for the same path and the same selection; no redirects.
 * Throttling (429) waits `Retry-After`, or backs off exponentially without it. Errors carry the
 * HTTP status and an allowlisted code only: no token, response body, name or address (F-240).
 */

export class GraphReadOnlyViolationError extends Error {
  constructor(what: string) {
    super(`Blocked Microsoft Graph request (${what}): CloudLedger only reads fixed lists`);
    this.name = "GraphReadOnlyViolationError";
  }
}

/** Refuses everything that is not one of the fixed reads. */
export function assertGraphRead(method: string, url: URL, request: GraphRequest): void {
  if (method !== "GET") throw new GraphReadOnlyViolationError("method");
  if (url.origin !== GRAPH_ORIGIN || url.username || url.password)
    throw new GraphReadOnlyViolationError("host");
  if (url.hash) throw new GraphReadOnlyViolationError("fragment");
  const path = decodePath(url.pathname);
  if (path === null || path !== request.path || !isAllowedGraphPath(path))
    throw new GraphReadOnlyViolationError("path");
  const seen = new Set<string>();
  for (const [name, value] of url.searchParams) {
    const key = name.toLowerCase();
    if (seen.has(key)) throw new GraphReadOnlyViolationError("repeated parameter");
    seen.add(key);
    if (key === "$select") {
      if (value !== request.select) throw new GraphReadOnlyViolationError("selection");
    } else if (key === "$expand") {
      // Microsoft may write its own spaces into the next link; nothing else may differ.
      if (!request.expand || value.replace(/\s+/g, "") !== request.expand)
        throw new GraphReadOnlyViolationError("expansion");
    } else if (key === "$top") {
      if (!/^\d{1,3}$/.test(value)) throw new GraphReadOnlyViolationError("page size");
    } else if (key !== "$skiptoken") {
      throw new GraphReadOnlyViolationError("parameter");
    }
  }
  // Without the selection Microsoft returns its default properties, which CloudLedger did not
  // announce; the paging token carries it on, so only a first page needs it here.
  if (!seen.has("$select") && !seen.has("$skiptoken"))
    throw new GraphReadOnlyViolationError("selection");
  if (request.expand && !seen.has("$expand") && !seen.has("$skiptoken"))
    throw new GraphReadOnlyViolationError("expansion");
}

function decodePath(path: string): string | null {
  try {
    const decoded = decodeURIComponent(path);
    // A second layer of encoding, or a traversal, is never something Microsoft sends.
    return /%|\\|\.\.|\/\//.test(decoded) ? null : decoded;
  } catch {
    return null;
  }
}

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

/** A failed Microsoft Graph request. Status 0 means no response. */
export class GraphApiError extends ProviderReadError {
  readonly code: string | null;
  override readonly capabilityStatus: ReadErrorStatus;
  override readonly transient: boolean;
  override readonly throttled: boolean;
  override readonly invalidRequest: boolean;

  constructor(
    readonly status: number,
    rawCode: string | null,
    override readonly retryAfterMs: number | null = null,
    message?: string,
  ) {
    const code = safeGraphCode(rawCode);
    super(message ?? graphErrorMessage(status, code));
    this.name = "GraphApiError";
    this.code = code;
    this.capabilityStatus = status === 403 ? "missing_permission" : "error";
    this.transient = status === 0 || RETRYABLE.has(status);
    this.throttled = status === 429;
    this.invalidRequest = status === 400;
  }
}

export function graphErrorMessage(status: number, code: string | null): string {
  if (status === 0)
    return code === "Timeout"
      ? "Microsoft Graph did not respond in time"
      : "Microsoft Graph could not be reached (network error)";
  const ref = `HTTP ${status}${code && code !== "Other" ? `, ${code}` : ""}`;
  if (status === 401) return `Microsoft Graph rejected the access token (${ref})`;
  if (status === 403) return `Microsoft refused access (${ref})`;
  if (status === 404) return `Microsoft Graph did not find this list (${ref})`;
  if (status === 429) return `Microsoft Graph is limiting requests (throttling, ${ref})`;
  if (status >= 500 || status === 408)
    return `Microsoft Graph had a temporary service problem (${ref})`;
  if (status === 400) return `Microsoft Graph rejected the request as not valid (${ref})`;
  return `Microsoft Graph returned an error (${ref})`;
}

const INCOMPLETE: Partial<Record<IncompleteReason, string>> = {
  page_limit: "the page limit was reached with more results outstanding",
  repeated_token: "Microsoft repeated a paging link",
  malformed: "the response did not have the documented shape",
};

/** A list that could not be read to its end. Nothing of it is ever stored. */
export class GraphIncompleteError extends IncompleteResultError {
  constructor(reason: IncompleteReason, operation: string, text?: string) {
    super(reason, operation);
    this.message = `The ${operation} from Microsoft Graph is incomplete: ${text ?? INCOMPLETE[reason] ?? reason}`;
  }
}

export type GraphTokenProvider = () => Promise<string>;

export interface GraphTransportOptions {
  fetch?: typeof fetch;
  maxRetries?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  maxPages?: number;
}

/** 5,000 pages are 4.9 million users or 500,000 enterprise applications. */
export const DEFAULT_MAX_PAGES = 5000;

export class GraphTransport {
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly maxPages: number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Number of HTTP requests sent (for sync statistics). */
  requests = 0;

  constructor(
    private readonly getToken: GraphTokenProvider,
    opts: GraphTransportOptions = {},
  ) {
    this.fetchImpl = opts.fetch ?? fetch;
    this.maxRetries = opts.maxRetries ?? 4;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
    this.maxPages = opts.maxPages ?? DEFAULT_MAX_PAGES;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /**
   * Every row of one list. Returns only when Microsoft sent a page without a next link; a
   * repeated or unusable link, a page limit or an unexpected shape throws, and the caller has
   * nothing it could mistake for the whole list.
   */
  async readAll(request: GraphRequest): Promise<unknown[]> {
    const rows: unknown[] = [];
    for await (const page of this.pages(request)) for (const row of page) rows.push(row);
    return rows;
  }

  /**
   * The same, a page at a time, for lists that should not be held in memory as a whole. The list
   * is complete only when the last page was delivered; until then an error can still follow.
   */
  async *pages(request: GraphRequest): AsyncGenerator<unknown[], void, void> {
    const seen = new Set<string>();
    let next: URL | null = firstPage(request, request.top);
    for (let page = 0; next; page++) {
      if (page >= this.maxPages) throw new GraphIncompleteError("page_limit", request.operation);
      const key = next.toString();
      if (seen.has(key)) throw new GraphIncompleteError("repeated_token", request.operation);
      seen.add(key);
      const body = await this.send(next, request);
      yield body.value;
      next = body.next;
    }
  }

  /** One object. */
  async readOne(request: GraphRequest): Promise<Record<string, unknown>> {
    const { value } = await this.send(firstPage(request, null), request);
    return value[0] as Record<string, unknown>;
  }

  /** One row, to learn whether the list may be read. The row itself is discarded. */
  async probe(request: GraphRequest): Promise<void> {
    await this.send(firstPage(request, 1), request);
  }

  private async send(
    url: URL,
    request: GraphRequest,
  ): Promise<{ value: unknown[]; next: URL | null }> {
    const method = "GET";
    assertGraphRead(method, url, request);
    for (let attempt = 0; ; attempt++) {
      const token = await this.getToken();
      this.requests++;
      let res: Response;
      let body: string | null = null;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers: { authorization: `Bearer ${token}`, accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        // The body arrives after the status and can be cut off or time out by itself. That is the
        // same network problem as before it, and not an answer with a wrong shape.
        if (res.ok) body = await res.text();
      } catch (e) {
        if (attempt < this.maxRetries) {
          await this.sleep(backoff(attempt));
          continue;
        }
        throw new GraphApiError(
          0,
          e instanceof Error && e.name === "TimeoutError" ? "Timeout" : "NetworkError",
        );
      }
      if (body !== null) return this.page(body, request);
      if (RETRYABLE.has(res.status)) {
        const wait = retryAfter(res);
        if (wait !== null && wait > MAX_RETRY_WAIT_MS) {
          await res.body?.cancel();
          throw new GraphApiError(
            res.status,
            "TooManyRequests",
            wait,
            `Microsoft Graph is limiting requests (throttling) and asked CloudLedger to wait ${Math.ceil(wait / 60_000)} minutes; this read was postponed`,
          );
        }
        if (attempt < this.maxRetries) {
          await res.body?.cancel();
          // Microsoft's delay is a minimum; a small jitter is only ever added.
          await this.sleep(
            wait !== null ? wait + Math.floor(Math.random() * 250) : backoff(attempt),
          );
          continue;
        }
      }
      throw await toApiError(res);
    }
  }

  private page(text: string, request: GraphRequest) {
    let body: { value?: unknown; "@odata.nextLink"?: unknown } | null;
    try {
      body = JSON.parse(text);
    } catch {
      throw new GraphIncompleteError("malformed", request.operation);
    }
    if (request.single) {
      if (!body || typeof body !== "object" || Array.isArray(body))
        throw new GraphIncompleteError("malformed", request.operation);
      return { value: [body], next: null };
    }
    if (!body || typeof body !== "object" || !Array.isArray(body.value))
      throw new GraphIncompleteError("malformed", request.operation);
    const link = body["@odata.nextLink"];
    if (link === undefined || link === null) return { value: body.value, next: null };
    if (typeof link !== "string") throw new GraphIncompleteError("malformed", request.operation);
    let next: URL;
    try {
      next = new URL(link);
      assertGraphRead("GET", next, request);
    } catch {
      // The link is untrusted: it is neither followed nor quoted.
      throw new GraphIncompleteError(
        "malformed",
        request.operation,
        "the next page did not belong to the same list",
      );
    }
    return { value: body.value, next };
  }
}

function firstPage(request: GraphRequest, top: number | null): URL {
  const url = new URL(request.path, GRAPH_ORIGIN);
  // Microsoft's parameter names contain "$"; it is kept readable instead of %24.
  url.search = `$select=${request.select}${request.expand ? `&$expand=${request.expand}` : ""}${top !== null ? `&$top=${top}` : ""}`;
  return url;
}

function backoff(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 250);
}

/** Reads only the error code of the response body; its message is discarded unread. */
async function toApiError(res: Response): Promise<GraphApiError> {
  let code: string | null = null;
  try {
    const body = (await res.json()) as { error?: { code?: unknown } };
    if (typeof body.error?.code === "string") code = body.error.code;
  } catch {
    // non-JSON error body
  }
  return new GraphApiError(res.status, code, RETRYABLE.has(res.status) ? retryAfter(res) : null);
}
