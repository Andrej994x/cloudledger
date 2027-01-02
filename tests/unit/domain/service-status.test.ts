import { describe, expect, it } from "vitest";
import { azureHealth, graphHealth } from "@/lib/domain/access-health";
import {
  accessConfirmedAt,
  azureReads,
  connectionStatus,
  graphReads,
  lastSync,
  openReadsText,
  serviceStatus,
  syncActivity,
  syncBlockedReason,
  type ServiceState,
} from "@/lib/domain/service-status";
import {
  CAPABILITIES,
  type CapabilityStatus,
  type Connection,
  type ConnectionSyncState,
  type GraphConnection,
} from "@/lib/domain/types";
import { connection } from "../factories";

/**
 * One main state per service (owner request 2026-12-26, section 8). What the real test showed
 * must not come back: two different counts for the same reads, "partly read" beside "not read
 * yet", and a queued job described as if Azure was being asked.
 */
const NOW = new Date("2026-12-26T12:00:00Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const read = (hours = 1): CapabilityStatus => ({
  status: "available",
  checkedAt: ago(hours),
  lastCompleteAt: ago(hours),
});
/** What the small requests of the access check leave behind: access, no data. */
const checked = (status: CapabilityStatus["status"] = "available"): CapabilityStatus => ({
  status,
  source: "connection_check",
  checkedAt: ago(1),
});
const all = (s: CapabilityStatus) => Object.fromEntries(CAPABILITIES.map((k) => [k, s]));
const base = {
  id: "a",
  isSynthetic: false,
  status: "active",
  externalTenantId: "00000000-0000-4000-8000-0000000000d1",
  lastValidatedAt: ago(1),
  lastSyncAt: ago(1),
  lastSuccessfulSyncAt: ago(1),
} as const;
const azure = (o: Partial<Connection> = {}) =>
  connection({ ...base, capabilities: all(read()), ...o });
const LISTS = [
  "directory_users",
  "directory_groups",
  "directory_applications",
  "directory_service_principals",
  "directory_application_owners",
  "directory_service_principal_owners",
  "directory_granted_permissions",
  "directory_federated_credentials",
  "directory_group_members",
] as const;
const graph = (o: Partial<GraphConnection> = {}) =>
  ({
    ...azure(),
    provider: "microsoft_graph",
    permissionCheck: null,
    capabilities: Object.fromEntries(LISTS.map((k) => [k, read()])),
    ...o,
  }) as GraphConnection;

const idle: ConnectionSyncState = {
  connectionId: "a",
  active: [],
  lastFinished: null,
  capabilities: {},
} as unknown as ConnectionSyncState;
const job = (o: object) =>
  ({
    ...idle,
    active: [{ kind: "full", trigger: "manual", runAfter: ago(1), progress: 0, stage: null, ...o }],
  }) as unknown as ConnectionSyncState;

/** `"loading"` and not `undefined`: a default value would stand in for that one. */
const of = (
  c: Connection | GraphConnection,
  known: ConnectionSyncState | "loading" | null = idle,
  awaitsChoice = false,
) => {
  const sync = known === "loading" ? undefined : known;
  return c.provider === "microsoft_graph"
    ? serviceStatus(
        c,
        {
          health: graphHealth(c as GraphConnection),
          reads: graphReads(c as GraphConnection, NOW, 48),
          sync,
        },
        NOW,
      )
    : serviceStatus(
        c,
        {
          health: azureHealth(c as Connection, { total: 1, monitored: 1, waiting: 0 }),
          reads: azureReads(c as Connection, NOW, 48),
          sync,
          awaitsChoice,
        },
        NOW,
      );
};

describe("the main state", () => {
  it("a confirmed access is connected, never synced", () => {
    for (const s of [
      of(azure({ status: "pending", capabilities: all(checked()), lastSuccessfulSyncAt: null })),
      of(
        graph({
          status: "pending",
          capabilities: Object.fromEntries(LISTS.map((k) => [k, checked()])),
          lastSuccessfulSyncAt: null,
        }),
      ),
    ]) {
      expect(s.state).toBe("connected");
      expect(s.detail).toBe("Access confirmed. Not synced yet.");
    }
  });

  it("a refused check does not become a confirmed access", () => {
    const s = of(
      azure({
        status: "pending",
        capabilities: all(checked("missing_permission")),
        lastSuccessfulSyncAt: null,
      }),
    );
    expect(s.state).toBe("no_access");
    expect(s.label).toBe("No access");
    expect(s.detail).toMatch(/^Missing permission or consent\. No data was read yet\.$/);
  });

  it("everything refused by a synchronization is no access too, not a part of the data", () => {
    const refused = { status: "missing_permission", checkedAt: ago(1) } as CapabilityStatus;
    expect(of(azure({ capabilities: all(refused), lastSuccessfulSyncAt: null }))).toMatchObject({
      state: "no_access",
      detail: expect.stringMatching(/No data was read yet\.$/),
    });
    // What was read before the access was taken away stays, with its age.
    const s = of(azure({ capabilities: all({ ...refused, lastCompleteAt: ago(5) }) }));
    expect(s.state).toBe("no_access");
    expect(s.detail).toMatch(/Showing data from .+\.$/);
  });

  it("access to a part is connected, and says that it is a part", () => {
    const [first, ...rest] = CAPABILITIES;
    const s = of(
      azure({
        status: "pending",
        capabilities: {
          ...Object.fromEntries(rest.map((k) => [k, checked()])),
          [first!]: checked("missing_permission"),
        },
        lastSuccessfulSyncAt: null,
      }),
    );
    expect(s.state).toBe("connected");
    expect(s.detail).toMatch(/^Missing permission or consent\. Not synced yet\.$/);
    expect(s.detail).not.toMatch(/Access confirmed/);
  });

  it("data read before the secret changed is not called synced", () => {
    for (const c of [azure({ status: "pending" }), graph({ status: "pending" })]) {
      const s = of(c);
      expect(s.state).toBe("connected");
      expect(s.detail).toMatch(/^Not synced since it was reconnected\. Showing data from .+\.$/);
    }
  });

  it("a waiting job does not hide how the last one ended", () => {
    const s = of(azure({ status: "error" }), job({ status: "queued" }));
    expect(s.state).toBe("queued");
    expect(s.detail).toMatch(/^Waiting to start\. Last result: .+\.$/);
    const again = {
      ...job({ status: "queued" }),
      lastFinished: { status: "failed", kind: "full", finishedAt: ago(1) },
    } as unknown as ConnectionSyncState;
    expect(of(azure(), again)).toMatchObject({
      state: "queued",
      detail: "Waiting to start. The last sync did not finish.",
    });
  });

  it("counts only what a synchronization read, the same everywhere", () => {
    const [first, second, ...rest] = CAPABILITIES;
    const capabilities = {
      ...Object.fromEntries(rest.map((k) => [k, checked()])),
      [first!]: read(),
      [second!]: { status: "error", checkedAt: ago(1) } as CapabilityStatus,
    };
    const c = azure({ capabilities });
    expect(azureReads(c, NOW, 48)).toMatchObject({ total: CAPABILITIES.length, complete: 1 });
    const s = of(c);
    expect(s.state).toBe("partial");
    expect(s.detail).toMatch(new RegExp(`^1 of ${CAPABILITIES.length} sources up to date\\.`));
  });

  it("everything read is synced, without an addition", () => {
    expect(of(azure())).toEqual({ state: "synced", label: "Synced", detail: null });
    expect(of(graph())).toEqual({ state: "synced", label: "Synced", detail: null });
  });

  it("old data is stale, and says from when it is", () => {
    const s = of(azure({ capabilities: all(read(100)) }));
    expect(s.state).toBe("stale");
    expect(s.detail).toMatch(/^Last complete read .+ ago\.$/);
  });

  it("an old read with limits is not called a complete one", () => {
    const lists = Object.fromEntries(LISTS.map((k) => [k, read(100)]));
    const newer = { status: "partial", checkedAt: ago(80), limitedAt: ago(80) } as const;
    const s = of(graph({ capabilities: { ...lists, directory_group_members: newer } }));
    expect(s.state).toBe("stale");
    expect(s.detail).toMatch(/^Last read .+ ago\.$/);
  });

  it.each<[string, object, ServiceState, RegExp]>([
    ["queued", { status: "queued" }, "queued", /^Waiting to start$/],
    ["queued for later", { status: "queued", runAfter: ago(-2) }, "queued", /^Not before /],
    ["running", { status: "running", stage: "Reading costs" }, "syncing", /^Reading costs$/],
    ["checking", { status: "running", kind: "validate" }, "checking", /only the list/],
  ])("a job that is %s", (_, o, state, detail) => {
    const s = of(azure({ capabilities: {} }), job(o));
    expect(s.state).toBe(state);
    expect(s.detail).toMatch(detail);
  });

  it("a queued partial job does not hide what is known", () => {
    expect(of(azure(), job({ status: "queued", kind: "costs", trigger: "retry" })).state).toBe(
      "synced",
    );
  });

  it("the running job is shown, also when another one was queued earlier", () => {
    const [queued, running] = [
      job({ kind: "full", status: "queued", runAfter: ago(2) }).active[0]!,
      job({ kind: "costs", status: "running", stage: "Reading costs" }).active[0]!,
    ];
    const s = of(azure(), { ...idle, active: [queued, running] });
    expect(s).toMatchObject({ state: "syncing", detail: "Reading costs" });
  });

  it("subscriptions that wait for a choice come before a queued list check", () => {
    const s = of(
      azure({ capabilities: {}, lastSuccessfulSyncAt: null }),
      job({ status: "queued", kind: "validate" }),
      true,
    );
    expect(s.state).toBe("awaiting_selection");
  });

  it("a failed run keeps earlier data and says so; without data it says that", () => {
    const failed = {
      ...idle,
      lastFinished: { status: "failed", kind: "full", finishedAt: ago(1) },
    } as unknown as ConnectionSyncState;
    expect(of(azure(), failed)).toMatchObject({
      state: "failed",
      detail: expect.stringMatching(/Showing data from/),
    });
    expect(of(azure({ capabilities: {}, status: "error" })).detail).toMatch(/No data was read yet/);
  });

  it("a finished read of the list of subscriptions is not a synchronization of data", () => {
    const listed = {
      ...idle,
      lastFinished: { status: "succeeded", kind: "validate", finishedAt: ago(1) },
    } as unknown as ConnectionSyncState;
    const s = of(
      azure({ status: "pending", capabilities: all(checked()), lastSuccessfulSyncAt: null }),
      listed,
    );
    expect(s).toMatchObject({ state: "connected", detail: "Access confirmed. Not synced yet." });
  });

  it("disconnected wins over everything", () => {
    expect(of(azure({ status: "disabled" }), job({ status: "running" })).state).toBe(
      "disconnected",
    );
  });

  it("without an accepted sign-in nothing is called connected", () => {
    const s = of(
      azure({
        status: "pending",
        capabilities: {},
        lastValidatedAt: null,
        lastSyncAt: null,
        lastSuccessfulSyncAt: null,
      }),
    );
    expect(s.state).toBe("not_checked");
  });

  it("while the jobs are not known none is claimed", () => {
    expect(of(azure(), "loading")).toEqual({ state: "synced", label: "Synced", detail: null });
  });

  it("jobs that could not be loaded are said to be unknown", () => {
    const s = of(azure(), null);
    expect(s.state).toBe("synced");
    expect(s.detail).toBe("Current syncs could not be loaded.");
  });
});

describe("three answers: the connection, the last sync and the data", () => {
  const options = (c: Connection, sync: ConnectionSyncState | null = idle) => ({
    health: azureHealth(c, { total: 1, monitored: 1, waiting: 0 }),
    reads: azureReads(c, NOW, 48),
    sync,
  });
  const finished = (o: object) => ({ ...idle, lastFinished: { id: "j", ...o } }) as never;

  it("old, partial or failed data does not change an accepted connection", () => {
    const failed = finished({ kind: "full", status: "failed", finishedAt: ago(1) });
    for (const c of [
      azure(),
      azure({ capabilities: all(read(200)) }),
      azure({ status: "degraded", capabilities: { ...all(read()), costs: { status: "error" } } }),
    ])
      for (const sync of [idle, failed]) {
        const s = connectionStatus(c, options(c, sync), NOW);
        expect(s.label).toBe("Connected");
        expect(s.detail).toBe("Access last confirmed 1 hour ago");
      }
    const refused = azure({ status: "error" });
    expect(connectionStatus(refused, options(refused), NOW).state).toBe("failed");
    // The secret expired after the data was read: old data does not make the sign-in accepted.
    const expired = azure({
      status: "degraded",
      statusMessage:
        "The client secret has expired (AADSTS7000222). Create a new secret in Microsoft Entra and replace it here.",
    });
    expect(connectionStatus(expired, options(expired), NOW)).toMatchObject({
      state: "failed",
      detail: "Sign-in failed. Showing data from 1 hour ago.",
    });
  });

  it("access counts as confirmed by a check or by a sync that read something", () => {
    expect(accessConfirmedAt(azure({ lastValidatedAt: ago(90) }))).toBe(ago(1));
    expect(
      accessConfirmedAt(azure({ lastValidatedAt: null, lastSuccessfulSyncAt: null })),
    ).toBeNull();
  });

  it("the last sync keeps its own result; a partial one is never called successful", () => {
    const c = azure();
    expect(lastSync(c, finished({ kind: "full", status: "partial", finishedAt: ago(3) }))).toEqual({
      at: ago(3),
      status: "partial",
      kind: null,
    });
    // A job of a part says which part.
    expect(
      lastSync(c, finished({ kind: "costs", status: "succeeded", finishedAt: ago(2) })),
    ).toMatchObject({ kind: "costs" });
    // An access check reads no data: only the time of the sync before it is known.
    expect(
      lastSync(c, finished({ kind: "validate", status: "succeeded", finishedAt: ago(0) })),
    ).toEqual({ at: c.lastSyncAt, status: null, kind: null });
    expect(lastSync(c, undefined)).toBeUndefined();
    expect(lastSync(azure({ lastSyncAt: null }), idle)).toBeNull();
    // Jobs that could not be loaded do not say that there was no sync.
    expect(lastSync(azure({ lastSyncAt: null }), null)).toBe("not_loaded");
    expect(lastSync(c, null)).toEqual({ at: c.lastSyncAt, status: null, kind: null });
  });

  it("only a waiting or running sync is shown beside the connection", () => {
    expect(syncActivity(of(azure()))).toBeNull();
    expect(syncActivity(of(azure(), job({ status: "running" })))?.state).toBe("syncing");
  });

  it("every source is in exactly one of the numbers", () => {
    const c = azure({
      capabilities: {
        ...all(read(200)),
        inventory: read(),
        costs: { status: "error", checkedAt: ago(1) },
        metrics: { status: "partial", checkedAt: ago(1) },
        locks: checked(),
      },
    });
    const reads = azureReads(c, NOW, 48);
    expect(openReadsText(reads)).toBe("17 stale · 1 partly read · 1 unavailable · 1 not read yet");
    expect(reads.complete).toBe(1);
    expect(openReadsText(azureReads(azure(), NOW, 48))).toBeNull();
  });
});

describe("why Sync now cannot be used", () => {
  const reason = (o: Partial<Parameters<typeof syncBlockedReason>[0]>) =>
    syncBlockedReason({ status: "synced", sync: idle, requesting: false, provider: "azure", ...o });

  it("says it for each case, and nothing when it can", () => {
    expect(reason({})).toBeNull();
    expect(reason({ status: "disconnected" })).toMatch(/Reconnect/);
    expect(reason({ status: "awaiting_selection" })).toMatch(/Choose subscriptions/);
    expect(reason({ sync: undefined })).toMatch(/Checking/);
    expect(reason({ sync: null })).toMatch(/could not be loaded/);
    expect(reason({ requesting: true })).toMatch(/being requested/);
    expect(reason({ sync: job({ status: "running" }) })).toMatch(/already running/);
    expect(reason({ sync: job({ status: "queued" }) })).toMatch(/already queued/);
  });

  it("a waiting cost retry does not block a full one", () => {
    expect(reason({ sync: job({ status: "queued", kind: "costs", trigger: "retry" }) })).toBeNull();
  });

  it("Microsoft Graph has one kind of job, so any of them blocks", () => {
    expect(
      reason({
        provider: "microsoft_graph",
        sync: job({ status: "queued", kind: "identity" }),
      }),
    ).toMatch(/already queued/);
  });
});
