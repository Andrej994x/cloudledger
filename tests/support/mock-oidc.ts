import { createServer, type IncomingMessage, type Server } from "node:http";
import { randomBytes } from "node:crypto";

/**
 * A minimal local OpenID Connect provider for tests (R6, EXT-A09-OAUTH). It speaks the three
 * endpoints Supabase Auth's `keycloak` provider uses (`/protocol/openid-connect/auth`, `/token`,
 * `/userinfo`) and signs in whatever synthetic identity the test sets with `nextIdentity`.
 * It runs only on loopback, only for a disposable stack configured to use it, and holds no real
 * accounts or secrets.
 */
export interface MockIdentity {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
}

export interface MockOidc {
  port: number;
  /** The identity the next authorization signs in. */
  nextIdentity(identity: MockIdentity): void;
  /** Request paths seen, for evidence (no codes or tokens). */
  readonly seen: string[];
  close(): Promise<void>;
}

const body = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let data = "";
    req.on("data", (c: Buffer) => (data += c.toString("utf8")));
    req.on("end", () => resolve(data));
  });

export async function startMockOidc(opts: {
  port: number;
  clientId: string;
  clientSecret: string;
}): Promise<MockOidc> {
  let next: MockIdentity | null = null;
  const codes = new Map<string, MockIdentity>();
  const tokens = new Map<string, MockIdentity>();
  const seen: string[] = [];

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${opts.port}`);
    seen.push(`${req.method} ${url.pathname}`);
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "GET" && url.pathname === "/protocol/openid-connect/auth") {
      const redirect = url.searchParams.get("redirect_uri");
      if (!redirect || url.searchParams.get("client_id") !== opts.clientId || !next) {
        return json(400, { error: "invalid_request" });
      }
      const code = randomBytes(16).toString("hex");
      codes.set(code, next);
      const to = new URL(redirect);
      to.searchParams.set("code", code);
      to.searchParams.set("state", url.searchParams.get("state") ?? "");
      res.writeHead(302, { location: to.toString() });
      return res.end();
    }
    if (req.method === "POST" && url.pathname === "/protocol/openid-connect/token") {
      const form = new URLSearchParams(await body(req));
      const basic = req.headers.authorization?.startsWith("Basic ")
        ? Buffer.from(req.headers.authorization.slice(6), "base64").toString("utf8").split(":")
        : [];
      const id = form.get("client_id") ?? decodeURIComponent(basic[0] ?? "");
      const secret = form.get("client_secret") ?? decodeURIComponent(basic[1] ?? "");
      const identity = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      if (id !== opts.clientId || secret !== opts.clientSecret || !identity) {
        return json(400, { error: "invalid_grant" });
      }
      const token = randomBytes(24).toString("hex");
      tokens.set(token, identity);
      return json(200, { access_token: token, token_type: "Bearer", expires_in: 300 });
    }
    if (req.method === "GET" && url.pathname === "/protocol/openid-connect/userinfo") {
      const identity = tokens.get((req.headers.authorization ?? "").replace(/^Bearer /, ""));
      if (!identity) return json(401, { error: "invalid_token" });
      return json(200, { ...identity, preferred_username: identity.email });
    }
    json(404, { error: "not_found" });
  });
  await new Promise<void>((resolve) => server.listen(opts.port, "127.0.0.1", resolve));
  return {
    port: opts.port,
    nextIdentity: (identity) => {
      next = identity;
    },
    seen,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
