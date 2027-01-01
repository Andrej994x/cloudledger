import { describe, expect, it } from "vitest";
import { buildActionItems, type ActionInputs } from "@/lib/domain/action-center";
import type { CredentialAlert, DirectoryObject } from "@/lib/domain/directory";
import type { DirectoryChange } from "@/lib/domain/directory-changes";
import type { DirectoryChecks } from "@/lib/domain/directory-findings";
import type { CapabilityStatus, Connection, GraphConnection } from "@/lib/domain/types";
import { connection } from "../factories";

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
  lastSecretEndAt: null,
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

it("an Azure and a Graph connection with one name can be told apart in every title (D2)", () => {
  const displayName = "Contoso Production";
  const failed = (connectionId: string, kind: string) => ({
    connectionId,
    active: [],
    capabilities: {},
    lastFinished: {
      id: `job-${connectionId}`,
      kind,
      status: "failed",
      trigger: "manual",
      createdAt: day(-0.2),
      finishedAt: day(-0.1),
      errorSummary: "HTTP 503",
      capabilityResults: {},
    },
  });
  const old = { lastSyncAt: day(-9), lastSuccessfulSyncAt: day(-9) };
  const list = items({
    credentialAlerts: [],
    connections: [
      connection({
        id: "a1",
        clientId: "c1",
        displayName,
        status: "active",
        credentialExpiresAt: day(6),
        capabilities: { inventory: complete(day(-9)) },
        ...old,
      }),
    ],
    graphConnections: [
      graph({
        displayName,
        credentialExpiresAt: day(7),
        capabilities: { directory_applications: complete(day(-9)) },
        ...old,
      }),
    ],
    syncStates: [failed("a1", "full"), failed("g1", "identity")] as never,
  });
  const titles = list.map((i) => i.title).filter((t) => t.includes(displayName));
  for (const service of ["Azure", "Microsoft Graph"])
    expect(titles.filter((t) => t.includes(`${displayName} (${service})`))).not.toEqual([]);
  expect(titles.filter((t) => !/Contoso Production \((Azure|Microsoft Graph)\)/.test(t))).toEqual(
    [],
  );
  expect(new Set(titles).size).toBe(titles.length);
  // Failures, old data and credentials of each of them.
  expect(titles.length).toBeGreaterThanOrEqual(4);
});

describe("CloudLedger's own application (F-03, L-08)", () => {
  const own = { applicationId: "APP-1", credentialExpiresAt: null } as const;
  const azure = (over: Partial<Connection> = {}) =>
    connection({
      id: "a1",
      clientId: "c1",
      displayName: "Contoso Azure",
      externalTenantId: "T1",
      applicationId: "app-1",
      authMethod: "service_principal",
      status: "active",
      isSynthetic: false,
      lastSyncAt: day(-0.1),
      lastSuccessfulSyncAt: day(-0.1),
      credentialExpiresAt: null,
      ...over,
    });
  const app = (over: Partial<ActionInputs> = {}) =>
    items({ graphConnections: [graph(own)], connections: [azure()], ...over }).find((i) =>
      i.id.startsWith("app-credential:"),
    )!;

  it("is named with the connections that use it, and no secret is said to be the stored one", () => {
    const { why } = app();
    expect(why).toContain(
      "CloudLedger signs in with this application for Contoso Azure and Contoso Entra ID.",
    );
    // One secret that ends is not the end of the connection while another one may be stored.
    expect(why).not.toMatch(/every client secret|stored secret/i);
  });

  it("only the end of the last secret is certain for the connection", () => {
    const at = (n: number) => app({ credentialAlerts: [alert({ lastSecretEndAt: day(n) })] }).why;
    expect(at(9)).toContain("Every client secret it has there ends by 02 Jan 2027");
    expect(at(-1)).toContain("Every client secret it has there has expired.");
    // Another one ends after the alert period.
    expect(at(200)).not.toContain("Every client secret");
  });

  it.each<[string, Partial<Connection>]>([
    ["another application", { applicationId: "app-2" }],
    ["another tenant with the same application id", { externalTenantId: "t2" }],
    ["another client", { clientId: "c2" }],
    ["a disconnected connection", { status: "disabled" }],
    [
      "CloudLedger's shared application, without a secret here",
      { authMethod: "multi_tenant_consent" },
    ],
  ])("%s is not taken for it", (_name, over) => {
    const { why } = app({
      graphConnections: [graph({ applicationId: "other" })],
      connections: [azure(over)],
    });
    expect(why).not.toContain("CloudLedger signs in");
  });

  it("one secret with one entered date for both services is one item", () => {
    const both = (azureDate: string, graphDate: string) =>
      items({
        credentialAlerts: [],
        connections: [azure({ credentialExpiresAt: azureDate })],
        graphConnections: [graph({ applicationId: "app-1", credentialExpiresAt: graphDate })],
      }).filter((i) => i.kind === "credential");
    const same = both(day(5), day(5));
    expect(same).toHaveLength(1);
    expect(same[0]).toMatchObject({
      id: "credential:a1",
      title:
        "Credentials for Contoso Azure (Azure) and Contoso Entra ID (Microsoft Graph) expire in 5 days",
    });
    // Two dates can be two secrets: both stay.
    expect(both(day(5), day(6))).toHaveLength(2);
  });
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
    // The two credentials belong to two objects, and each line says to which.
    const lines = item!.detail!.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/app registration/);
    expect(lines[1]).toMatch(/enterprise application/);
    expect(item!.why).toMatch(/as the end date, for the app registration/);
    expect(item!.href).toBe("/identity?tab=applications&connection=g1&object=o1");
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

  it("an expired credential is not called an outage", () => {
    const [expired] = items({ credentialAlerts: [alert({ firstEndAt: day(-3) })] });
    expect(expired!.why).toContain("Whether the application still works is not known");
    expect(items()[0]!.why).not.toContain("still works");
  });

  describe("connected again after it was disconnected (C-07)", () => {
    const old = graph({
      status: "disabled",
      disconnectedAt: day(-2),
      capabilities: {
        directory_applications: complete(day(-3)),
        directory_service_principals: complete(day(-3)),
      },
    });
    const again = (over: Partial<GraphConnection> = {}) => graph({ id: "g2", ...over });
    const both = [alert(), alert({ connectionId: "g2" })];
    const ids = (list: ReturnType<typeof items>) =>
      list.filter((i) => i.kind === "credential").map((i) => i.id);

    it("one item, from the newer read", () => {
      expect(ids(items({ graphConnections: [old, again()], credentialAlerts: both }))).toEqual([
        "app-credential:g2:app-1",
      ]);
    });

    it("the tenant id is compared without its letters' case", () => {
      const a = { ...old, externalTenantId: "AB-1" };
      const b = again({ externalTenantId: "ab-1" });
      expect(ids(items({ graphConnections: [a, b], credentialAlerts: both }))).toHaveLength(1);
    });

    it.each<[string, Partial<GraphConnection>]>([
      ["has not read the list yet", { capabilities: {} }],
      ["belongs to another client", { clientId: "c2" }],
      ["reads another tenant", { externalTenantId: "t2" }],
      ["is disconnected as well", { status: "disabled", disconnectedAt: day(-1) }],
    ])("the older one stays while the newer connection %s", (_what, over) => {
      expect(
        ids(items({ graphConnections: [old, again(over)], credentialAlerts: [alert()] })),
      ).toEqual(["app-credential:g1:app-1"]);
    });

    it("only the list that was read again is left out", () => {
      const app = alert().credentials[0]!;
      const list = items({
        graphConnections: [old, again({ capabilities: { directory_applications: complete() } })],
        credentialAlerts: [
          alert({
            credentials: [app, { ...app, type: "service_principal", keyId: "k2", endAt: day(9) }],
          }),
        ],
      });
      const item = list.find((i) => i.id === "app-credential:g1:app-1")!;
      expect(item.title).toContain("in 9 days");
      expect(item.detail!.split("\n")).toHaveLength(1);
      expect(item.href).toContain("view=enterprise");
    });
  });

  it("nothing without Identity: the caller passes no data", () => {
    expect(items({ graphConnections: [], credentialAlerts: [] })).toEqual([]);
  });
});

/** C-05: an unresolved expired credential stays, however long ago it ended. */
describe("credentials that expired before the period of the alerts", () => {
  const object = (n: number, over: Partial<DirectoryObject> = {}): DirectoryObject => ({
    id: `row-${n}`,
    connectionId: "g1",
    clientId: "c1",
    tenantId: "t1",
    type: "application",
    objectId: `object-${n}`,
    displayName: `App ${n}`,
    userPrincipalName: null,
    mail: null,
    appId: `app-${n}`,
    subType: null,
    origin: null,
    reads: {},
    highImpact: [],
    properties: { secretsReturned: true, certificatesReturned: true },
    firstSeenAt: day(-400),
    lastSeenAt: day(-0.1),
    notReturnedSince: null,
    credentials: [
      {
        kind: "secret",
        keyId: `key-${n}`,
        usage: null,
        displayName: `secret ${n}`,
        startAt: null,
        endAt: day(-200 - n),
        renewedByMicrosoft: false,
        notReturnedSince: null,
      },
    ],
    ...over,
  });
  const expired = (objects: DirectoryObject[] | null, over: Partial<ActionInputs> = {}) =>
    items({
      credentialAlerts: [],
      expiredApplications: [{ connectionId: "g1", type: "application", objects }],
      ...over,
    }).filter((i) => i.id.startsWith("app-credential-earlier"));

  it.each([31, 200, 1_500, 4_000])("stays %i days after the end date", (days) => {
    const one = object(1);
    const [item, ...rest] = expired([
      { ...one, credentials: [{ ...one.credentials[0]!, endAt: day(-days) }] },
    ]);
    expect(rest).toEqual([]);
    expect(item).toMatchObject({
      id: "app-credential-earlier:g1:application",
      kind: "credential",
      severity: null,
      title: "App 1: client secret expired more than 30 days ago",
      microsoft: { state: "active" },
      href: "/identity?tab=applications&connection=g1&filter=expired",
    });
    expect(item!.why).toContain("Whether the application still works is not known");
    expect(item!.detail).toContain("secret 1");
  });

  it("many of them are one item per list, with names, dates and how many more", () => {
    const [item, ...rest] = expired(Array.from({ length: 250 }, (_, i) => object(i)));
    expect(rest).toEqual([]);
    expect(item!.title).toBe(
      "250 app registrations with credentials that expired more than 30 days ago",
    );
    expect(item!.why).toContain("App 0, App 1, App 2 and 247 more");
    expect(item!.detail!.split("\n")).toHaveLength(21);
    expect(item!.detail).toContain("230 more applications in Identity");
  });

  it("app registrations and enterprise applications have their own item and link", () => {
    const list = items({
      credentialAlerts: [],
      expiredApplications: [
        { connectionId: "g1", type: "application", objects: [object(1)] },
        {
          connectionId: "g1",
          type: "service_principal",
          objects: [object(2, { type: "service_principal" })],
        },
      ],
    });
    expect(list.map((i) => i.href).sort()).toEqual([
      "/identity?tab=applications&connection=g1&filter=expired",
      "/identity?tab=applications&view=enterprise&connection=g1&filter=expired",
    ]);
  });

  it("nothing is listed twice: what the alerts still cover is theirs", () => {
    const recent = object(1);
    const covered = {
      ...recent,
      credentials: [{ ...recent.credentials[0]!, endAt: day(-29) }],
    };
    expect(expired([covered])).toEqual([]);
    // The period is the organization's setting.
    expect(expired([covered], { credentialAlertDays: 8 })).toHaveLength(1);
  });

  it.each<[string, Partial<DirectoryObject["credentials"][number]>]>([
    ["no longer returned by a complete read", { notReturnedSince: day(-1) }],
    ["renewed by Microsoft", { renewedByMicrosoft: true }],
    ["without an end date", { endAt: null }],
  ])("a credential %s is not one of them", (_what, over) => {
    const one = object(1);
    expect(expired([{ ...one, credentials: [{ ...one.credentials[0]!, ...over }] }])).toEqual([]);
  });

  it.each<[string, Partial<GraphConnection>, RegExp]>([
    [
      "a refused list",
      {
        capabilities: {
          directory_applications: {
            status: "missing_permission",
            checkedAt: day(0),
            lastCompleteAt: day(-9),
          },
        },
      },
      /whether it still applies is not known/,
    ],
    [
      "a disconnected directory",
      { status: "disabled", disconnectedAt: day(-2) },
      /Disconnected on/,
    ],
  ])("%s keeps the item and says that it is not confirmed", (_what, over, text) => {
    const [item] = expired([object(1)], { graphConnections: [graph(over)] });
    expect(item!.microsoft).toMatchObject({
      state: "not_reported",
      label: "Not confirmed by a current read",
    });
    expect(item!.why).toMatch(text);
  });

  it("a kind of credential the latest read left out is not called returned", () => {
    const [item] = expired([object(1, { properties: { secretsReturned: false } })]);
    expect(item!.microsoft!.state).toBe("not_reported");
    expect(item!.why).toContain("client secrets");
  });

  it("a list that could not be loaded makes no item here; the page names it", () => {
    expect(expired(null)).toEqual([]);
  });

  it("read again through a newer connection: not listed from the disconnected one", () => {
    const connections = [
      graph({ status: "disabled", disconnectedAt: day(-2) }),
      graph({ id: "g2" }),
    ];
    const both = ["g1", "g2"].map((connectionId) => ({
      connectionId,
      type: "application" as const,
      objects: [object(1, { connectionId })],
    }));
    expect(
      items({
        credentialAlerts: [],
        graphConnections: connections,
        expiredApplications: both,
      }).map((i) => i.id),
    ).toEqual(["app-credential-earlier:g2:application"]);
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

/** Checks beside the credentials: one line per directory, never one per application. */
describe("app registrations without an owner and newly granted permissions", () => {
  const checks = (over: Partial<DirectoryChecks> = {}) =>
    new Map([
      ["g1", { applications: 5, ownersRead: 5, noOwner: 2, ...over } as unknown as DirectoryChecks],
    ]);
  const grant = (n: number, over: Partial<DirectoryChange> = {}) =>
    ({
      id: `c${n}`,
      clientId: "c1",
      connectionId: "g1",
      area: "granted_permission",
      action: "added",
      objectType: "service_principal",
      objectId: `sp-${n}`,
      objectName: `Tool ${n}`,
      details: { permission: "Directory.ReadWrite.All" },
      highImpact: true,
      names: {},
      readFrom: day(-3),
      detectedAt: day(-n),
      ...over,
    }) as DirectoryChange;
  const list = (over: Partial<ActionInputs>) => items({ credentialAlerts: [], ...over });

  it("owners from an earlier read are not called what Microsoft returns now", () => {
    const at = day(-20);
    const old = { status: "error", checkedAt: at, lastCompleteAt: at };
    const [item] = list({
      directoryChecks: checks(),
      graphConnections: [
        graph({
          capabilities: { directory_applications: old, directory_application_owners: old },
        } as unknown as Partial<GraphConnection>),
      ],
    }).filter((i) => i.id.startsWith("app-owner"));
    expect(item!.microsoft).toMatchObject({ state: "not_reported" });
    expect(item!.why).toMatch(/Data of .*: the latest synchronization did not read it again\.$/);
  });

  it("one line per directory with the way to the list", () => {
    const [item, ...rest] = list({ directoryChecks: checks() });
    expect(rest).toEqual([]);
    expect(item).toMatchObject({
      id: "app-owner:g1",
      kind: "identity",
      severity: null,
      href: "/security?tab=identity&check=no_owner&connection=g1",
      since: null,
    });
    expect(item!.title).toMatch(/^2 app registrations without an owner in /);
  });

  it("an incomplete read gives a minimum with what is missing; none read gives no item", () => {
    expect(list({ directoryChecks: checks({ ownersRead: 3 }) })[0]!.why).toContain(
      "Known for 3 of 5 app registrations.",
    );
    expect(list({ directoryChecks: checks({ ownersRead: 0, noOwner: 0 }) })).toEqual([]);
    expect(list({ directoryChecks: checks({ noOwner: 0 }) })).toEqual([]);
  });

  it("nothing about a disconnected directory", () => {
    expect(
      list({
        graphConnections: [graph({ status: "disabled" })],
        directoryChecks: checks(),
        newGrants: [grant(1)],
      }),
    ).toEqual([]);
  });

  it("many new permissions are one item that names the first applications", () => {
    const [item, ...rest] = list({ newGrants: Array.from({ length: 30 }, (_, i) => grant(i + 1)) });
    expect(rest).toEqual([]);
    expect(item!.title).toMatch(/^30 high-impact permissions newly granted in /);
    expect(item!.why).toContain("Tool 1, Tool 2, Tool 3 and 27 more");
    expect(item!.detail!.split("\n")).toHaveLength(20);
    expect(item!.detectedAt).toBe(day(-1));
    expect(item!.href).toContain("&area=high_impact&action=added");
  });
});
