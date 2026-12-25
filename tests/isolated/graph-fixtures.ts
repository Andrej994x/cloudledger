import {
  application,
  certificate,
  group,
  MockGraph,
  REQUIRED,
  secret,
  servicePrincipal,
  user,
} from "../graph/mock-graph";
import {
  azureOf,
  directoryId as id,
  graphApp,
  graphSecret,
  marker,
  rbacPrincipal,
  tenantId,
  TENANTS,
  USERS,
  wrongName,
} from "./graph-tenants";

export * from "./graph-tenants";

/** The synthetic Microsoft Graph that serves the directories of `graph-tenants.ts`. */
export function buildMockGraph(): MockGraph {
  const graph = new MockGraph();
  const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
  for (const t of TENANTS) {
    const m = marker(t);
    const own = [...new Set(azureOf(t).subscriptions.map((s) => rbacPrincipal(s.id)))];
    // Object ids of another tenant's principals, with a name that must never be used for them.
    const others = [
      ...new Set(
        TENANTS.filter((x) => x !== t).flatMap((x) =>
          azureOf(x).subscriptions.map((s) => rbacPrincipal(s.id)),
        ),
      ),
    ];
    graph.tenant(tenantId(t), {
      apps: { [graphApp(t)]: { secret: graphSecret(t), permissions: [...REQUIRED] } },
      users: Array.from({ length: USERS }, (_, i) =>
        user(id(t, 100 + i), `${m} Person${i + 1}`, `${t}.example`),
      ),
      groups: [1, 2, 3].map((n) => group(id(t, 200 + n), `${m} Group ${n}`)),
      applications: [
        application(id(t, 301), id(t, 401), `${m} Portal`, {
          passwordCredentials: [secret(id(t, 501), inDays(5))],
        }),
        application(id(t, 302), id(t, 402), `${m} Quiet`),
      ],
      servicePrincipals: [
        ...own.map((p, i) =>
          servicePrincipal(p, id(t, 410 + i), `${m} Deployment`, {
            keyCredentials: [certificate(id(t, 510 + i), inDays(200))],
          }),
        ),
        ...others.map((p, i) => servicePrincipal(p, id(t, 430 + i), wrongName(t))),
      ],
    });
  }
  return graph;
}
