import { describe, expect, it } from "vitest";
import { buildActionItems, type ActionInputs } from "@/lib/domain/action-center";
import type { CredentialAlert } from "@/lib/domain/directory";
import type { CapabilityStatus, GraphConnection } from "@/lib/domain/types";

/** Application credentials and the Graph connection in the Action Center (plan 6.3, GR-06). */
const now = new Date("2026-12-24T12:00:00Z");
const day = (n: number) => new Date(now.getTime() + n * 86_400_000).toISOString();
const complete = (at = day(-0.1)): CapabilityStatus => ({
  status: "available",
  checkedAt: at,
  lastCompleteAt: at,
});
const graph = (over: Partial<GraphConnection> = {}) =>
  ({
    id: "g1",
    clientId: "c1",
    provider: "microsoft_graph",
    displayName: "Contoso Entra ID",
    authMethod: "service_principal",
    status: "active",
    statusMessage: null,
    externalTenantId: "t1",
    credentialExpiresAt: null,
    lastSyncAt: day(-0.1),
    lastSuccessfulSyncAt: day(-0.1),
    disconnectedAt: null,
    capabilities: {
      directory_applications: complete(),
      directory_service_principals: complete(),
    },
    ...over,
  }) as unknown as GraphConnection;
const alert = (over: Partial<CredentialAlert> = {}): CredentialAlert => ({
  connectionId: "g1",
  clientId: "c1",
  appKey: "app-1",
  appId: "app-1",
  displayName: "Billing sync",
  type: "application",
  objectId: "o1",
  firstEndAt: day(5),
  lastSeenAt: day(-0.1),
  credentials: [
    {
      type: "application",
      kind: "secret",
      keyId: "k1",
      displayName: "ci",
      endAt: day(5),
      confirmed: true,
    },
  ],
  ...over,
});
const items = (over: Partial<ActionInputs> = {}) =>
  buildActionItems({
    now,
    findings: [],
    recommendations: [],
    budgets: [],
    connections: [],
    syncStates: [],
    healthEvents: [],
    resources: new Map(),
    staleAfterHours: 48,
    graphConnections: [graph()],
    credentialAlerts: [alert()],
    ...over,
  });

describe("application credentials", () => {
  it("one item per application, with Microsoft's date, no severity and a link to it", () => {
    const [item, ...rest] = items({
      credentialAlerts: [
        alert({
          credentials: [
            alert().credentials[0]!,
            {
              type: "service_principal",
              kind: "certificate",
              keyId: "k2",
              displayName: null,
              endAt: day(9),
              confirmed: true,
            },
          ],
        }),
      ],
    });
    expect(rest).toEqual([]);
    expect(item).toMatchObject({
      id: "app-credential:g1:app-1",
      kind: "credential",
      severity: null,
      title: "Billing sync: client secret expires in 5 days",
      microsoft: { state: "active" },
    });
    expect(item!.why).toContain("2 credentials of this application");
    expect(item!.detail!.split("\n")).toHaveLength(2);
    expect(item!.href).toBe("/identity?tab=applications&connection=g1&q=app-1");
    expect(items({ credentialAlerts: [alert({ type: "service_principal" })] })[0]!.href).toContain(
      "view=enterprise",
    );
  });

  it("names the directory only when the client has several", () => {
    expect(items()[0]!.why).not.toContain("Directory:");
    const other = { ...graph(), id: "g2", displayName: "Customers" };
    const [item] = items({ graphConnections: [graph(), other] });
    expect(item!.why).toContain(` Directory: ${graph().displayName}.`);
    expect(item!.href).toContain("connection=g1");
    const elsewhere = { ...other, clientId: "another-client", displayName: "Hidden" };
    expect(items({ graphConnections: [graph(), elsewhere] })[0]!.why).not.toContain("Directory:");
  });

  it("an expired one says for how long", () => {
    expect(items({ credentialAlerts: [alert({ firstEndAt: day(-3) })] })[0]!.title).toBe(
      "Billing sync: client secret expired 3 days ago",
    );
  });

  it.each([
    ["refused", { status: "missing_permission", checkedAt: day(0), lastCompleteAt: day(-1) }],
    ["failed", { status: "error", checkedAt: day(0), lastCompleteAt: day(-1) }],
    ["stale", { status: "available", checkedAt: day(-9), lastCompleteAt: day(-9) }],
  ] as [string, CapabilityStatus][])(
    "a %s list keeps the item and says that it is not confirmed",
    (_what, status) => {
      const item = items({
        graphConnections: [graph({ capabilities: { directory_applications: status } })],
      }).find((i) => i.id.startsWith("app-credential"))!;
      expect(item.microsoft).toMatchObject({ state: "not_reported" });
      expect(item.why).toContain("whether it still applies is not known");
    },
  );

  it("a credential the latest complete read left out is not called returned", () => {
    const credentials = [{ ...alert().credentials[0]!, confirmed: false }];
    const item = items({ credentialAlerts: [alert({ credentials })] })[0]!;
    expect(item.microsoft).toMatchObject({
      state: "not_reported",
      label: "Not confirmed by a current read",
    });
    expect(item.why).toContain("left out this application's client secrets");
  });

  it("one application with credentials of two lists: each list's state counts", () => {
    const app = alert().credentials[0]!;
    const item = items({
      credentialAlerts: [
        alert({ credentials: [app, { ...app, type: "service_principal", keyId: "k2" }] }),
      ],
      graphConnections: [
        graph({
          capabilities: {
            directory_applications: {
              status: "available",
              checkedAt: day(0),
              lastCompleteAt: day(0),
            },
            directory_service_principals: {
              status: "error",
              checkedAt: day(0),
              lastCompleteAt: day(-1),
            },
          },
        }),
      ],
    }).find((i) => i.id.startsWith("app-credential"))!;
    expect(item.microsoft).toMatchObject({ state: "not_reported" });
    expect(item.why).toContain("The dates from enterprise applications are from the last complete");
    expect(item.why).not.toContain("dates from app registrations");
  });

  it("a disconnected connection keeps the item with its date", () => {
    const item = items({
      graphConnections: [graph({ status: "disabled", disconnectedAt: day(-2) })],
    }).find((i) => i.id.startsWith("app-credential"))!;
    expect(item.why).toContain("Disconnected on");
    expect(item.microsoft!.state).toBe("not_reported");
  });

  it("nothing without Identity: the caller passes no data", () => {
    expect(items({ graphConnections: [], credentialAlerts: [] })).toEqual([]);
  });
});

describe("the Graph connection itself", () => {
  it("a failed read and its own expiring secret are listed like Azure's", () => {
    const list = items({
      credentialAlerts: [],
      syncStates: [
        {
          connectionId: "g1",
          active: [],
          capabilities: {},
          lastFinished: {
            id: "j1",
            kind: "identity",
            status: "partial",
            finishedAt: day(-0.1),
            errorSummary: "No permission: groups",
          },
        },
      ],
      graphConnections: [
        graph({}),
        graph({ id: "g2", displayName: "Second", credentialExpiresAt: day(20) }),
      ],
    });
    expect(list.map((i) => i.kind).sort()).toEqual(["credential", "sync"]);
    expect(list.every((i) => i.href.startsWith("/connections"))).toBe(true);
  });

  it("the first threshold is the organization's setting", () => {
    const own = {
      credentialAlerts: [],
      graphConnections: [graph({ credentialExpiresAt: day(50) })],
    };
    expect(items(own)).toEqual([]);
    expect(items({ ...own, credentialAlertDays: 60 })).toHaveLength(1);
  });
});
