import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import {
  application,
  group,
  MockGraph,
  REQUIRED,
  secret,
  servicePrincipal,
  user,
  type MockApp,
  type MockFault,
  type MockSource,
} from "../../graph/mock-graph";
import { startMockAzure } from "../mock-azure";
import { DIRECTORIES, type Directory, type DirectoryKey } from "./directories";
import { CERT, KEY } from "./tls";

/**
 * The synthetic Microsoft of the onboarding rehearsal: Microsoft Entra sign-in, Azure Resource
 * Manager and Microsoft Graph under their own host names on 127.0.0.1:443, for the unmodified
 * application and worker (see tls.ts). It is not Microsoft: passing against it does not verify
 * the behaviour of the real services.
 *
 *   tsx --conditions=react-server tests/isolated/front/microsoft.ts <control port>
 *
 * Control (loopback HTTP): GET /calls; POST /app {directory, change}; POST /fault {directory,
 * source, fault}.
 */
if (process.env.CLOUDLEDGER_ISOLATED !== "1")
  throw new Error("the synthetic Microsoft runs only inside the isolated fixture");

const pad = (n: number) => String(n).padStart(4, "0");
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
// The same object ids in every directory: only connection and tenant tell the objects apart.
const id = (_: Directory, kind: number, n: number) =>
  `0d0d0d0d-000${kind}-4000-9000-${String(n).padStart(12, "0")}`;
const list = <T>(n: number, make: (i: number) => T) =>
  Array.from({ length: n }, (_, i) => make(i + 1));

const graph = new MockGraph();
// As many as Microsoft documents for one page; `$top` never asks for more.
graph.pageSize = 999;
for (const d of Object.values(DIRECTORIES))
  graph.tenant(d.tenantId, {
    apps: { [d.appId]: { secret: d.secret, permissions: [...REQUIRED] } },
    users: list(d.users, (n) =>
      user(id(d, 1, n), `${d.key} Person${pad(n)}`, `${d.key.toLowerCase()}.example`),
    ),
    groups: list(d.groups, (n) => group(id(d, 2, n), `${d.key} Group ${pad(n)}`)),
    // One secret of every directory ended five days ago, another one ends in ten days.
    applications: list(d.applications, (n) =>
      application(id(d, 3, n), id(d, 4, n), `${d.key} App ${pad(n)}`, {
        passwordCredentials: n > 2 ? [] : [secret(id(d, 6, n), day(n === 1 ? -5 : 10))],
      }),
    ),
    servicePrincipals: list(d.servicePrincipals, (n) =>
      servicePrincipal(id(d, 5, n), id(d, 4, n), `${d.key} Enterprise ${pad(n)}`),
    ),
  });

interface SignIn {
  tenant: string;
  app: string;
  for: "azure" | "graph";
  ok: boolean;
}
const signIns: SignIn[] = [];
const azure = startMockAzure();

async function main() {
  const azureUrl = `http://127.0.0.1:${await azure.ready}`;
  const read = async (req: http.IncomingMessage) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    return raw;
  };
  const toAzure = async (req: http.IncomingMessage, raw: string) => {
    const res = await fetch(`${azureUrl}${req.url}`, {
      method: req.method,
      headers: Object.fromEntries(
        ["authorization", "content-type"].flatMap((h) =>
          typeof req.headers[h] === "string" ? [[h, req.headers[h]]] : [],
        ),
      ),
      ...(raw ? { body: raw } : {}),
    });
    const retryAfter = res.headers.get("retry-after");
    const headers: Record<string, string> = retryAfter ? { "retry-after": retryAfter } : {};
    return {
      status: res.status,
      body: (await res.json()) as Record<string, unknown>,
      headers,
    };
  };

  https
    .createServer({ key: readFileSync(KEY), cert: readFileSync(CERT) }, async (req, res) => {
      const raw = await read(req);
      const host = req.headers.host ?? "";
      const url = new URL(req.url ?? "/", `https://${host}`);
      const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { "content-type": "application/json", ...headers });
        res.end(JSON.stringify(body));
      };
      if (host === "management.azure.com") {
        const r = await toAzure(req, raw);
        return send(r.status, r.body, r.headers);
      }
      if (host === "graph.microsoft.com") {
        const r = graph.handle(req.method ?? "GET", url, req.headers.authorization ?? null);
        return send(r.status, r.body, r.headers);
      }
      if (host !== "login.microsoftonline.com") return send(421, { error: "unknown host" });

      const token = /^\/([^/]+)\/oauth2\/v2\.0\/token$/.exec(url.pathname);
      if (token) {
        const form = new URLSearchParams(raw);
        const scopes = (form.get("scope") ?? "").split(" ");
        const service = scopes.includes("https://graph.microsoft.com/.default") ? "graph" : "azure";
        const app = form.get("client_id") ?? "";
        const answer = (ok: boolean) => signIns.push({ tenant: token[1]!, app, for: service, ok });
        const refuse = (text: string) => {
          answer(false);
          const code = Number(/AADSTS(\d+)/.exec(text)?.[1] ?? 0);
          return code
            ? send(401, { error: "invalid_client", error_description: text, error_codes: [code] })
            : send(503, { error: "temporarily_unavailable", error_description: text });
        };
        if (service === "azure") {
          const r = await toAzure(req, raw);
          if (r.status !== 200) return refuse(String(r.body.error_description));
          answer(true);
          return send(200, r.body);
        }
        const r = graph.signIn(token[1]!, app, form.get("client_secret") ?? "");
        if ("error" in r) return refuse(r.error);
        answer(true);
        return send(200, { token_type: "Bearer", expires_in: 3600, access_token: r.token });
      }
      // What the Microsoft sign-in library may ask before it requests a token.
      if (url.pathname === "/common/discovery/instance")
        return send(200, {
          tenant_discovery_endpoint: `https://${host}/common/v2.0/.well-known/openid-configuration`,
          metadata: [
            { preferred_network: host, preferred_cache: "login.windows.net", aliases: [host] },
          ],
        });
      const openid = /^\/([^/]+)\/v2\.0\/\.well-known\/openid-configuration$/.exec(url.pathname);
      if (openid)
        return send(200, {
          issuer: `https://${host}/${openid[1]}/v2.0`,
          authorization_endpoint: `https://${host}/${openid[1]}/oauth2/v2.0/authorize`,
          token_endpoint: `https://${host}/${openid[1]}/oauth2/v2.0/token`,
          jwks_uri: `https://${host}/${openid[1]}/discovery/v2.0/keys`,
        });
      return send(404, { error: "not_found" });
    })
    .listen(443, "127.0.0.1");

  const control = http.createServer(async (req, res) => {
    const raw = await read(req);
    const send = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/calls")
      return send({
        signIns,
        graph: graph.calls.map(({ tenant, app, method, source, page, status }) => ({
          ...{ tenant, app, method, source, page, status },
        })),
        azure: await (await fetch(`${azureUrl}/__calls`)).json(),
      });
    const body = JSON.parse(raw || "{}") as {
      directory: DirectoryKey;
      change?: Partial<MockApp>;
      source?: MockSource;
      fault?: MockFault | null;
    };
    const d = DIRECTORIES[body.directory];
    if (req.url === "/app")
      Object.assign(graph.tenants.get(d.tenantId)!.apps[d.appId]!, body.change);
    if (req.url === "/fault") graph.fault(d.tenantId, body.source!, body.fault ?? null);
    return send({ ok: true });
  });
  control.listen(Number(process.argv[2]), "127.0.0.1", () =>
    process.stdout.write("synthetic Microsoft ready\n"),
  );
}
void main();
