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

export type MockSource =
  | "users"
  | "groups"
  | "applications"
  | "servicePrincipals"
  | "permissions"
  /** Lists with an expanded relationship. */
  | "applications.owners"
  | "applications.federatedIdentityCredentials"
  | "servicePrincipals.owners"
  | "servicePrincipals.appRoleAssignments"
  | "groups.members"
  /** The same relationship of one object. */
  | "application.owners"
  | "application.federatedIdentityCredentials"
  | "servicePrincipal.owners"
  | "servicePrincipal.appRoleAssignments"
  | "group.members"
  /** One enterprise application, for the names of the permissions it publishes. */
  | "servicePrincipal";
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

/**
 * Relationships are properties of the rows, as Microsoft names them: `owners`, `members`,
 * `appRoleAssignments` and `federatedIdentityCredentials`.
 */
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
  groups: ["Group.ReadBasic.All", "GroupMember.Read.All", "Group.Read.All", "Directory.Read.All"],
  applications: ["Application.Read.All", "Directory.Read.All"],
  servicePrincipals: ["Application.Read.All", "Directory.Read.All"],
  permissions: ["Application.Read.All", "Directory.Read.All"],
  "applications.owners": ["Application.Read.All", "Directory.Read.All"],
  "applications.federatedIdentityCredentials": ["Application.Read.All"],
  "servicePrincipals.owners": ["Application.Read.All", "Directory.Read.All"],
  "servicePrincipals.appRoleAssignments": ["Application.Read.All", "Directory.Read.All"],
  // Seen in two real directories (2027-01-01): `Group.ReadBasic.All` is enough for each of the two
  // requests alone, and the combined one is refused, also where there is no group at all.
  "groups.members": ["GroupMember.Read.All", "Group.Read.All", "Directory.Read.All"],
  "application.owners": ["Application.Read.All", "Directory.Read.All"],
  "application.federatedIdentityCredentials": ["Application.Read.All"],
  "servicePrincipal.owners": ["Application.Read.All", "Directory.Read.All"],
  "servicePrincipal.appRoleAssignments": ["Application.Read.All", "Directory.Read.All"],
  "group.members": [
    "Group.ReadBasic.All",
    "GroupMember.Read.All",
    "Group.Read.All",
    "Directory.Read.All",
  ],
  servicePrincipal: ["Application.Read.All", "Directory.Read.All"],
};
/** "`$expand` typically returns a maximum of 20 items", without a next link. */
const EXPANDED = 20;
const ID_OF_PERMISSION = new Map(
  Object.entries(reference.applicationPermissions).map(([id, name]) => [name, id]),
);
export const REQUIRED = ["User.ReadBasic.All", "Group.ReadBasic.All", "Application.Read.All"];
const GRAPH_RESOURCE = "00000003-0000-0000-c000-000000000000";

export class MockGraph {
  readonly tenants = new Map<string, MockTenant>();
  readonly faults = new Map<string, MockFault>();
  readonly calls: MockCall[] = [];
  /**
   * Rows per page, whatever `$top` asks for (Microsoft may return fewer than asked); null answers
   * with as many as asked.
   */
  pageSize: number | null = 2;
  /** Faults of one object's own list, by object id. */
  readonly objectFaults = new Map<string, MockFault>();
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
    const single =
      /^\/v1\.0\/(applications|servicePrincipals|groups)\/([0-9a-f-]{36})(?:\/(owners|members|appRoleAssignments|federatedIdentityCredentials))?$/.exec(
        path,
      );
    const byAppId = /^\/v1\.0\/servicePrincipals\(appId='([0-9a-f-]+)'\)$/.exec(path);
    const expand = /^(\w+)(?:\(\$select=([\w,]+)\))?$/.exec(url.searchParams.get("$expand") ?? "");
    const source = ((): MockCall["source"] => {
      if (own) return "permissions";
      if (byAppId) return "servicePrincipal";
      if (single)
        return [single[1]!.slice(0, -1), single[3]].filter(Boolean).join(".") as MockSource;
      if (!list) return "unknown";
      return (expand ? `${list[1]}.${expand[1]}` : list[1]) as MockSource;
    })();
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
    if (method !== "GET" || !(source in NEEDS)) return error(400, "BadRequest");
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
    if (!NEEDS[source as MockSource].some((p) => app.permissions.includes(p)))
      return error(403, "Authorization_RequestDenied");
    const select = (url.searchParams.get("$select") ?? "").split(",");
    const pick = (r: Row, keys: readonly string[]) =>
      Object.fromEntries(
        Object.entries(r).filter(([k]) => k.startsWith("@odata") || keys.includes(k)),
      );
    let rows: Row[];
    if (own) rows = this.assignments(own[1]!, tenant);
    else if (single || byAppId) {
      const kind = single ? (single[1] as "applications" | "servicePrincipals" | "groups") : null;
      const found = byAppId
        ? tenant.servicePrincipals.find((r) => r.appId === byAppId[1])
        : tenant[kind!].find((r) => r.id === single![2]);
      if (!found) return error(404, "Request_ResourceNotFound");
      const mine = this.objectFaults.get(String(found.id));
      if (mine && single?.[3] && page >= (mine.fromPage ?? 0)) {
        if (mine.times !== undefined && --mine.times <= 0)
          this.objectFaults.delete(String(found.id));
        return error(
          mine.status,
          mine.code,
          mine.retryAfterSeconds !== undefined
            ? { "retry-after": String(mine.retryAfterSeconds) }
            : {},
        );
      }
      if (!single?.[3]) return answer(200, pick(found, select));
      rows = (found[single[3]] as Row[] | undefined) ?? [];
      if (single[3] === "members") {
        // Hidden members need another permission; service principals are left out in v1.0.
        if (found.visibility === "HiddenMembership") rows = [];
        rows = rows.filter((r) => r["@odata.type"] !== "#microsoft.graph.servicePrincipal");
      }
    } else rows = tenant[list![1] as "users" | "groups" | "applications" | "servicePrincipals"];
    const related = (r: Row): Row => {
      if (!expand) return {};
      const all = r.visibility === "HiddenMembership" ? [] : ((r[expand[1]!] as Row[]) ?? []);
      const keys = expand[2]?.split(",");
      return { [expand[1]!]: all.slice(0, EXPANDED).map((x) => (keys ? pick(x, keys) : x)) };
    };
    const size = this.pageSize ?? Number(url.searchParams.get("$top") ?? 100);
    const slice = rows.slice(page * size, (page + 1) * size);
    const next = (page + 1) * size < rows.length;
    const link = new URL(url);
    link.searchParams.set("$skiptoken", `p${page + 1}`);
    return answer(200, {
      value: slice.map((r) => ({ ...pick(r, select), ...related(r) })),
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
  visibility: null,
  ...more,
});

/** A related object as Microsoft returns it with `$select=id`: its type and its id. */
export const ref = (type: "user" | "group" | "servicePrincipal" | "device", id: string): Row => ({
  "@odata.type": `#microsoft.graph.${type}`,
  id,
  // Never selected, so it must never be stored.
  displayName: "private name",
});

export const grant = (resourceId: string, resourceName: string, appRoleId: string): Row => ({
  id: `grant-${resourceId}-${appRoleId}`,
  appRoleId,
  createdDateTime: "2026-02-01T00:00:00Z",
  principalDisplayName: "private name",
  resourceDisplayName: resourceName,
  resourceId,
});

export const federated = (id: string, name: string, subject: string): Row => ({
  id,
  name,
  issuer: "https://token.actions.githubusercontent.com",
  subject,
  description: "never stored",
  audiences: ["api://AzureADTokenExchange"],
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
  requiredResourceAccess: [],
  ...more,
});

export const servicePrincipal = (id: string, appId: string, name: string, more: Row = {}): Row => ({
  id,
  appId,
  displayName: name,
  servicePrincipalType: "Application",
  accountEnabled: true,
  appOwnerOrganizationId: null,
  alternativeNames: [],
  keyCredentials: [],
  passwordCredentials: [],
  ...more,
});
