import reference from "@/lib/cloud/providers/graph/app-permissions.json";
import { classifyGraphAuthError } from "@/lib/cloud/providers/graph/auth";
import type { GraphTokenProvider } from "@/lib/cloud/providers/graph/transport";

/**
 * A synthetic Microsoft Graph for tests, following Microsoft's documented shapes: several
 * tenants, each with its own applications, secrets, permissions and directory. It answers a
 * request as Microsoft documents it (only selected properties, paging links, 403, 429 with
 * Retry-After) and records what was asked. It is not Microsoft Graph: nothing here is a recorded
 * response, and passing against it does not verify behaviour of the real service.
 *
 * `handle` is transport-neutral: integration tests call it through `fetch`, the isolated fixture
 * through a loopback HTTP server.
 */

export type MockSource = "users" | "groups" | "applications" | "servicePrincipals" | "permissions";
export type Row = Record<string, unknown>;

export interface MockApp {
  secret: string;
  /** Names of Microsoft Graph application permissions with admin consent. */
  permissions: string[];
  /** Raw assignments besides them: other APIs, unknown ids. */
  extraAssignments?: Row[];
  /** What Microsoft Entra answers instead of a token. */
  signIn?: "secret_expired" | "disabled" | "removed" | "unreachable";
}

export interface MockTenant {
  apps: Record<string, MockApp>;
  users: Row[];
  groups: Row[];
  applications: Row[];
  servicePrincipals: Row[];
}

export interface MockFault {
  status: number;
  code: string;
  retryAfterSeconds?: number;
  /** Answer this many times, then normally (default: always). */
  times?: number;
  /** Only from this page on (0 = the first). */
  fromPage?: number;
}

export interface MockCall {
  tenant: string;
  app: string;
  method: string;
  source: MockSource | "unknown";
  page: number;
  status: number;
  url: string;
}

const NEEDS: Record<MockSource, readonly string[]> = {
  users: ["User.ReadBasic.All", "User.Read.All", "Directory.Read.All"],
  groups: ["Group.ReadBasic.All", "Group.Read.All", "Directory.Read.All"],
  applications: ["Application.Read.All", "Directory.Read.All"],
  servicePrincipals: ["Application.Read.All", "Directory.Read.All"],
  permissions: ["Application.Read.All", "Directory.Read.All"],
};
const ID_OF_PERMISSION = new Map(
  Object.entries(reference.applicationPermissions).map(([id, name]) => [name, id]),
);
export const REQUIRED = ["User.ReadBasic.All", "Group.ReadBasic.All", "Application.Read.All"];
const GRAPH_RESOURCE = "00000003-0000-0000-c000-000000000000";

export class MockGraph {
  readonly tenants = new Map<string, MockTenant>();
  readonly faults = new Map<string, MockFault>();
  readonly calls: MockCall[] = [];
  /** Rows per page, whatever `$top` asks for (Microsoft may return fewer than asked). */
  pageSize = 2;
  private readonly tokens = new Map<string, { tenant: string; app: string }>();

  tenant(id: string, t: Partial<MockTenant> = {}): MockTenant {
    const tenant: MockTenant = {
      apps: {},
      users: [],
      groups: [],
      applications: [],
      servicePrincipals: [],
      ...t,
    };
    this.tenants.set(id.toLowerCase(), tenant);
    return tenant;
  }

  fault(tenant: string, source: MockSource, fault: MockFault | null) {
    const key = `${tenant.toLowerCase()}:${source}`;
    if (fault) this.faults.set(key, { ...fault });
    else this.faults.delete(key);
  }

  /** The client-credentials answer: a token, or the `error_description` Microsoft would send. */
  signIn(
    tenantId: string,
    clientId: string,
    secret: string,
  ): { token: string } | { error: string } {
    const tenant = this.tenants.get(tenantId.toLowerCase());
    if (!tenant) return { error: "AADSTS90002: Tenant not found." };
    const app = tenant.apps[clientId.toLowerCase()];
    if (!app || app.signIn === "removed")
      return { error: "AADSTS700016: Application was not found in the directory." };
    if (app.signIn === "disabled") return { error: "AADSTS7000112: Application is disabled." };
    if (app.signIn === "secret_expired")
      return { error: "AADSTS7000222: The provided client secret keys are expired." };
    if (app.signIn === "unreachable") return { error: "temporarily unavailable" };
    if (app.secret !== secret) return { error: "AADSTS7000215: Invalid client secret provided." };
    const token = `mock.${this.tokens.size + 1}`;
    this.tokens.set(token, { tenant: tenantId.toLowerCase(), app: clientId.toLowerCase() });
    return { token };
  }

  handle(
    method: string,
    url: URL,
    authorization: string | null,
  ): { status: number; headers: Record<string, string>; body: unknown } {
    const who = this.tokens.get(authorization?.replace(/^Bearer /, "") ?? "");
    const path = decodeURIComponent(url.pathname);
    const list = /^\/v1\.0\/(users|groups|applications|servicePrincipals)$/.exec(path);
    const own = /^\/v1\.0\/servicePrincipals\(appId='([0-9a-f-]+)'\)\/appRoleAssignments$/.exec(
      path,
    );
    const source = (list?.[1] ?? (own ? "permissions" : "unknown")) as MockCall["source"];
    const page = Number(url.searchParams.get("$skiptoken")?.replace("p", "") ?? 0);
    const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      this.calls.push({
        tenant: who?.tenant ?? "none",
        app: who?.app ?? "none",
        method,
        source,
        page,
        status,
        url: url.toString(),
      });
      return { status, headers, body };
    };
    const error = (status: number, code: string, headers?: Record<string, string>) =>
      // The message holds what a real one could: it must never reach a log or a screen.
      answer(status, { error: { code, message: `private detail of ${who?.tenant}` } }, headers);
    if (!who) return error(401, "InvalidAuthenticationToken");
    if (method !== "GET" || source === "unknown") return error(400, "BadRequest");
    const tenant = this.tenants.get(who.tenant)!;
    const app = tenant.apps[who.app]!;
    const key = `${who.tenant}:${source}`;
    const fault = this.faults.get(key);
    if (fault && page >= (fault.fromPage ?? 0)) {
      if (fault.times !== undefined && --fault.times <= 0) this.faults.delete(key);
      return error(
        fault.status,
        fault.code,
        fault.retryAfterSeconds !== undefined
          ? { "retry-after": String(fault.retryAfterSeconds) }
          : {},
      );
    }
    if (!NEEDS[source].some((p) => app.permissions.includes(p)))
      return error(403, "Authorization_RequestDenied");
    const rows =
      source === "permissions"
        ? this.assignments(own![1]!, tenant)
        : tenant[source as Exclude<MockSource, "permissions">];
    const select = (url.searchParams.get("$select") ?? "").split(",");
    const slice = rows.slice(page * this.pageSize, (page + 1) * this.pageSize);
    const next = (page + 1) * this.pageSize < rows.length;
    const link = new URL(url);
    link.searchParams.set("$skiptoken", `p${page + 1}`);
    return answer(200, {
      value: slice.map((r) =>
        Object.fromEntries(
          Object.entries(r).filter(([k]) => k.startsWith("@odata") || select.includes(k)),
        ),
      ),
      ...(next ? { "@odata.nextLink": link.toString() } : {}),
    });
  }

  private assignments(appId: string, tenant: MockTenant): Row[] {
    const app = tenant.apps[appId];
    return [
      ...(app?.permissions ?? []).map((name) => ({
        appRoleId: ID_OF_PERMISSION.get(name),
        resourceId: GRAPH_RESOURCE,
        resourceDisplayName: "Microsoft Graph",
      })),
      ...(app?.extraAssignments ?? []),
    ];
  }

  /** For `GraphTransportOptions.fetch`. */
  readonly fetch: typeof fetch = async (input, init) => {
    const res = this.handle(
      init?.method ?? "GET",
      new URL(String(input)),
      new Headers(init?.headers).get("authorization"),
    );
    return new Response(JSON.stringify(res.body), {
      status: res.status,
      headers: { "content-type": "application/json", ...res.headers },
    });
  };

  /** Stands in for `graphTokenProvider`; refusals go through the production classifier. */
  readonly tokenProvider = (input: {
    tenantId: string;
    clientId: string;
    clientSecret: string;
  }): GraphTokenProvider => {
    let token: string | null = null;
    return async () => {
      if (token) return token;
      const res = this.signIn(input.tenantId, input.clientId, input.clientSecret);
      if ("error" in res) throw classifyGraphAuthError(new Error(res.error));
      return (token = res.token);
    };
  };
}

// ---------------------------------------------------------------------- synthetic rows
export const user = (id: string, name: string, domain: string): Row => ({
  id,
  displayName: name,
  givenName: name.split(" ")[0],
  surname: name.split(" ")[1] ?? null,
  userPrincipalName: `${name.toLowerCase().replace(/ /g, ".")}@${domain}`,
  mail: null,
  // Never selected, so it must never be stored.
  mobilePhone: "+000000000",
});

export const group = (id: string, name: string, more: Row = {}): Row => ({
  id,
  displayName: name,
  description: null,
  mail: null,
  groupTypes: [],
  securityEnabled: true,
  mailEnabled: false,
  ...more,
});

export const secret = (keyId: string, endDateTime: string, displayName = "ci"): Row => ({
  keyId,
  displayName,
  startDateTime: "2026-01-01T00:00:00Z",
  endDateTime,
  hint: "hint-marker",
  secretText: null,
});

export const certificate = (keyId: string, endDateTime: string, usage = "Verify"): Row => ({
  keyId,
  displayName: "CN=synthetic",
  type: "AsymmetricX509Cert",
  usage,
  startDateTime: "2026-01-01T00:00:00Z",
  endDateTime,
  key: null,
  customKeyIdentifier: "THUMB-marker",
});

export const application = (id: string, appId: string, name: string, more: Row = {}): Row => ({
  id,
  appId,
  displayName: name,
  createdDateTime: "2026-01-01T00:00:00Z",
  signInAudience: "AzureADMyOrg",
  keyCredentials: [],
  passwordCredentials: [],
  ...more,
});

export const servicePrincipal = (id: string, appId: string, name: string, more: Row = {}): Row => ({
  id,
  appId,
  displayName: name,
  servicePrincipalType: "Application",
  accountEnabled: true,
  appOwnerOrganizationId: null,
  keyCredentials: [],
  passwordCredentials: [],
  ...more,
});
