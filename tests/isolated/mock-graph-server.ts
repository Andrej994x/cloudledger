import http from "node:http";
import { once } from "node:events";
import { classifyGraphAuthError } from "@/lib/cloud/providers/graph/auth";
import type { GraphTokenProvider } from "@/lib/cloud/providers/graph/transport";
import type { MockGraph } from "../graph/mock-graph";

/**
 * The synthetic Microsoft Graph (tests/graph/mock-graph.ts) behind a loopback HTTP server, with
 * the client-credentials token endpoint beside it, for Worker processes of the isolated fixture.
 * It listens on 127.0.0.1 only. Workers reach it through the real GraphTransport, whose fetch is
 * redirected here after the transport has built and checked the https://graph.microsoft.com
 * request.
 */
const ORIGIN = "https://graph.microsoft.com";

export function startMockGraph(graph: MockGraph) {
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    // Answers name Microsoft's address (paging links), so the transport's origin check applies.
    const url = new URL(req.url ?? "/", ORIGIN);
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    const token = /^\/([^/]+)\/oauth2\/v2\.0\/token$/.exec(url.pathname);
    if (token) {
      const form = new URLSearchParams(raw);
      if (req.method !== "POST" || form.get("scope") !== `${ORIGIN}/.default`)
        return send(400, { error_description: "AADSTS70011: invalid scope" });
      const r = graph.signIn(
        token[1]!,
        form.get("client_id") ?? "",
        form.get("client_secret") ?? "",
      );
      return "error" in r
        ? send(401, { error_description: r.error })
        : send(200, { access_token: r.token });
    }
    const r = graph.handle(req.method ?? "GET", url, req.headers.authorization ?? null);
    send(r.status, r.body, r.headers);
  });
  server.listen(0, "127.0.0.1");
  return {
    ready: once(server, "listening").then(
      () => `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    ),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** Stands in for `graphTokenProvider`; refusals go through the production classifier. */
export function mockGraphTokenProvider(base: string) {
  return (input: {
    tenantId: string;
    clientId: string;
    clientSecret: string;
  }): GraphTokenProvider => {
    let cached: string | null = null;
    return async () => {
      if (cached) return cached;
      const res = await fetch(`${base}/${input.tenantId}/oauth2/v2.0/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: input.clientId,
          client_secret: input.clientSecret,
          scope: `${ORIGIN}/.default`,
        }),
      });
      const body = (await res.json()) as { access_token?: string; error_description?: string };
      if (!res.ok || !body.access_token)
        throw classifyGraphAuthError(new Error(body.error_description ?? "token request failed"));
      return (cached = body.access_token);
    };
  };
}

/** Sends the transport's checked https://graph.microsoft.com request to the loopback mock. */
export function loopbackGraphFetch(base: string): typeof fetch {
  return (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.origin !== ORIGIN) throw new Error(`isolated fixture: unexpected origin ${url.origin}`);
    return fetch(`${base}${url.pathname}${url.search}`, init);
  };
}
