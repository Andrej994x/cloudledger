import { describe, expect, it } from "vitest";
import {
  ACCESS_STATE_LABEL,
  azureHealth,
  azureSourcesHealth,
  failedCheckHealth,
  graphHealth,
  graphSourcesHealth,
  type AccessHealth,
} from "@/lib/domain/access-health";
import type { DirectoryCapabilities, PermissionCheck } from "@/lib/domain/directory";
import {
  AZURE_TENANT_NOT_FOUND,
  SIGN_IN_MESSAGE,
  signInReason,
  type SignInReason,
} from "@/lib/domain/sign-in";
import {
  CAPABILITIES,
  type Capability,
  type CapabilityStatus,
  type Connection,
  type GraphConnection,
} from "@/lib/domain/types";

/**
 * One understandable state per service (GR-11 UX): what Microsoft answered, "possible cause" only
 * where Microsoft did not name one, and never a success that was not read.
 */
type S = CapabilityStatus;
const synced = (status: S["status"], message?: string, more: Partial<S> = {}): S => ({
  status,
  ...(message ? { message } : {}),
  ...more,
});
const checked = (status: S["status"], message?: string) =>
  synced(status, message, { source: "connection_check" });
const REFUSED = "Microsoft refused access (HTTP 403, Authorization_RequestDenied)";
const THROTTLED = "Microsoft Graph is limiting requests (throttling, HTTP 429)";

const lists = (s: (k: string) => S): DirectoryCapabilities => ({
  directory_users: s("users"),
  directory_groups: s("groups"),
  directory_applications: s("applications"),
  directory_service_principals: s("service_principals"),
});
const azureCaps = (over: Partial<Record<Capability, S>> = {}): Partial<Record<Capability, S>> => ({
  ...(Object.fromEntries(CAPABILITIES.map((c) => [c, synced("available")])) as Record<
    Capability,
    S
  >),
  ...over,
});
const azure = (o: Partial<Connection> = {}, subscriptions: number | null = 1) => {
  const c = {
    status: "active" as Connection["status"],
    statusMessage: null,
    // Every finished run sets the first, also one that read nothing; the second only one that read.
    lastSyncAt: "2026-12-25T10:00:00Z",
    lastSuccessfulSyncAt: "2026-12-25T10:00:00Z",
    capabilities: azureCaps(),
    ...o,
  };
  return azureHealth(
    c,
    subscriptions === null ? null : { total: subscriptions, monitored: subscriptions, waiting: 0 },
  );
};
const graph = (o: Partial<GraphConnection> = {}) =>
  graphHealth({
    status: "active",
    statusMessage: null,
    permissionCheck: null,
    capabilities: lists(() => synced("available")),
    ...o,
  });
const WRITE: PermissionCheck = {
  result: "write",
  checkedAt: "2026-12-25T10:00:00Z",
  write: ["User.ReadWrite.All"],
  extraRead: [],
  unclear: [],
  missing: [],
};

describe("the state of a service", () => {
  const cases: [string, () => AccessHealth, AccessHealth["state"]][] = [
    ["Azure read completely", () => azure(), "ok"],
    ["Graph read completely", () => graph(), "ok"],
    [
      "Azure refused one source",
      () =>
        azure({
          status: "degraded",
          capabilities: azureCaps({ costs: synced("missing_permission", "HTTP 403") }),
        }),
      "missing_access",
    ],
    [
      "Graph refused one list",
      () =>
        graph({
          status: "degraded",
          capabilities: lists((k) =>
            k === "groups" ? synced("missing_permission", REFUSED) : synced("available"),
          ),
        }),
      "missing_access",
    ],
    [
      "Azure sign-in rejected",
      () => azure({ status: "error", statusMessage: SIGN_IN_MESSAGE.credential_rejected }),
      "sign_in_failed",
    ],
    [
      "Graph secret expired",
      () => graph({ status: "error", statusMessage: SIGN_IN_MESSAGE.secret_expired }),
      "sign_in_failed",
    ],
    [
      "Azure throttled everywhere",
      () =>
        azure({
          status: "degraded",
          capabilities: {
            inventory: synced("error", "Azure is limiting requests (throttling, HTTP 429)", {
              throttled: true,
            }),
          },
        }),
      "temporary",
    ],
    [
      "Graph throttled everywhere",
      () => graph({ status: "degraded", capabilities: lists(() => synced("error", THROTTLED)) }),
      "temporary",
    ],
    [
      "Entra ID unreachable",
      () => graph({ status: "degraded", statusMessage: SIGN_IN_MESSAGE.unreachable }),
      "temporary",
    ],
    [
      "Azure partly read",
      () => azure({ status: "degraded", capabilities: azureCaps({ costs: synced("partial") }) }),
      "partial",
    ],
    [
      "Graph partly read",
      () =>
        graph({
          status: "degraded",
          capabilities: lists((k) =>
            k === "users" ? synced("error", THROTTLED) : synced("available"),
          ),
        }),
      "partial",
    ],
    ["Azure never read", () => azure({ status: "pending", capabilities: {} }), "not_checked"],
    ["Graph never read", () => graph({ status: "pending", capabilities: {} }), "not_checked"],
    ["Azure disconnected", () => azure({ status: "disabled" }), "disconnected"],
    ["Graph disconnected", () => graph({ status: "disabled" }), "disconnected"],
    [
      "Graph with a permission that allows changes",
      () => graph({ status: "error", permissionCheck: WRITE }),
      "refused",
    ],
  ];
  it.each(cases)("%s", (_name, make, state) => {
    const h = make();
    expect(h.state).toBe(state);
    expect(h.title).toBe(ACCESS_STATE_LABEL[state]);
    expect(h.summary).not.toBe("");
  });

  it("names the refused sources, the right kind of approval and only possible causes", () => {
    const a = azure({ capabilities: azureCaps({ inventory: synced("missing_permission") }) });
    expect(a.summary).toMatch(/refused access to inventory\. Needed: the Reader role/);
    expect(a.causes.join(" ")).toMatch(/role is not assigned/);
    expect(a.causes.join(" ")).not.toMatch(/consent/i);
    const g = graph({
      capabilities: lists((k) =>
        k === "users" ? synced("available") : synced("missing_permission", REFUSED),
      ),
    });
    expect(g.summary).toContain("Group.ReadBasic.All and Application.Read.All");
    expect(g.summary).toContain("1 of the 1 other sources were read");
    expect(g.causes.join(" ")).toMatch(/Delegated one does not count/);
    expect(g.causes.join(" ")).toMatch(/Admin consent was not granted/);
    expect(g.causes.join(" ")).not.toMatch(/Reader/);
    // GR-02: the state never asks for a broader permission.
    expect(JSON.stringify(g)).not.toContain("User.Read.All");
    expect(g.detail).toContain(REFUSED);
  });

  it("refused costs alone name the narrower cost role as a second step", () => {
    const h = azure({ capabilities: azureCaps({ costs: synced("missing_permission") }) });
    expect(h.summary).toContain("Cost Management Reader if costs stay unavailable");
  });

  it("a check is not a read: confirmed access never says the data was read", () => {
    for (const h of [
      azureSourcesHealth({ inventory: checked("available") }, 2),
      graphSourcesHealth(
        lists(() => checked("available")),
        null,
      ),
    ]) {
      expect(h.state).toBe("not_checked");
      expect(h.title).toBe("Access confirmed, not read yet");
      expect(h.summary).toMatch(/nothing is known about the data/);
    }
  });

  it("after a new secret the earlier results are not shown as current", () => {
    for (const h of [azure({ status: "pending" }), graph({ status: "pending" })]) {
      expect(h.state).toBe("not_checked");
      expect(h.summary).toMatch(/since the connection or its secret changed/);
    }
  });

  it("no visible subscription is a fact only after a synchronization or from the check", () => {
    const none = {
      state: "missing_access",
      summary: expect.stringContaining("returned no subscription") as string,
    };
    expect(azure({ status: "degraded", capabilities: {} }, 0)).toMatchObject(none);
    expect(azureSourcesHealth({}, 0)).toMatchObject(none);
    // The stored list is empty before the first synchronization, whatever the check found (CX-Z-01).
    const fresh = { status: "pending", lastSuccessfulSyncAt: null } as const;
    expect(azure({ ...fresh, capabilities: { inventory: checked("available") } }, 0)).toMatchObject(
      {
        state: "not_checked",
        title: "Access confirmed, not read yet",
      },
    );
    expect(azure({ ...fresh, capabilities: {} }, 0).state).toBe("not_checked");
    // The list of subscriptions is still loading, or it could not be read.
    expect(azure({ status: "degraded", capabilities: {} }, null).state).toBe("not_checked");
    expect(
      azure({ status: "degraded", capabilities: { inventory: synced("error", "HTTP 503") } }, 0)
        .state,
    ).toBe("temporary");
  });

  it.each([
    ["Azure Resource Manager could not be reached (network error)", "temporary"],
    ["Azure returned an unexpected answer", "failed"],
  ])(
    "a synchronization that stopped before the list proves no absence (CX-Q-01): %s",
    (m, state) => {
      const stopped = { statusMessage: m, capabilities: { inventory: checked("available") } };
      // `status` is error after the stop, and pending once the secret was replaced.
      for (const lastSuccessfulSyncAt of [null, "2026-12-24T10:00:00Z"])
        expect(azure({ ...stopped, status: "error", lastSuccessfulSyncAt }, 0)).toMatchObject({
          state,
          detail: m,
        });
      expect(azure({ ...stopped, status: "pending" }, 0).state).toBe("not_checked");
    },
  );

  it.each([
    ["only checked", checked("available")],
    ["without any result", undefined],
    ["unknown", synced("unknown")],
  ])("a source %s beside read ones is never part of a complete read (CX-Z-02)", (_n, rest) => {
    const g = graph({
      capabilities: {
        ...lists(() => rest as S),
        directory_users: synced("available"),
      },
    });
    expect(g.state).toBe("partial");
    expect(g.summary).toMatch(/^1 of 4 sources were read completely\. Not read yet: /);
    const a = azure({ capabilities: { inventory: synced("available"), costs: rest as S } });
    expect(a).toMatchObject({ state: "partial" });
    expect(a.summary).toContain(`Not read yet: ${CAPABILITIES.length - 1} sources`);
  });

  it("a stopped connection with good earlier results is not shown as read", () => {
    const h = azure({ status: "error", statusMessage: "No credential is stored." });
    expect(h).toMatchObject({ state: "failed", detail: "No credential is stored." });
  });

  it("an answer without a recognizable reason is not explained away", () => {
    const h = graph({ capabilities: lists(() => synced("error", "HTTP 400")) });
    expect(h.state).toBe("failed");
    expect(h.summary).toMatch(/do not name one reason/);
    expect(h.causes.length).toBeGreaterThan(0);
  });

  it("a source Microsoft does not offer is not a problem of the access", () => {
    expect(azure({ capabilities: azureCaps({ defender: synced("unsupported") }) }).state).toBe(
      "ok",
    );
  });
});

describe("a failed sign-in", () => {
  const reasons = Object.keys(SIGN_IN_MESSAGE) as SignInReason[];
  it.each(reasons)("%s is recognized from its stored message", (reason) => {
    expect(signInReason(SIGN_IN_MESSAGE[reason])).toBe(reason);
    expect(signInReason(`Access removed. ${SIGN_IN_MESSAGE[reason]}`)).toBe(reason);
  });
  it("other messages are not sign-in failures", () => {
    expect(signInReason(AZURE_TENANT_NOT_FOUND)).toBe("tenant_not_found");
    for (const m of [null, "", REFUSED, "Azure could not be reached (network error)"])
      expect(signInReason(m)).toBeNull();
  });

  it.each(["azure", "graph"] as const)(
    "%s: a cause Microsoft named is stated, otherwise only possible causes",
    (service) => {
      const of = (r: SignInReason) =>
        failedCheckHealth(service, { reason: "x", message: SIGN_IN_MESSAGE[r] });
      expect(of("secret_expired")).toMatchObject({ state: "sign_in_failed", causes: [] });
      for (const r of ["secret_rejected", "credential_rejected", "unknown"] as const) {
        expect(of(r).causes.length).toBeGreaterThan(0);
        expect(of(r).checks.length).toBeGreaterThan(0);
      }
      expect(of("unreachable").state).toBe("temporary");
    },
  );

  it("a refused check, a limit, a write permission and anything else", () => {
    const of = (reason: string, message: string, permissions?: PermissionCheck) =>
      failedCheckHealth("graph", { reason, message, ...(permissions ? { permissions } : {}) });
    expect(of("permission", REFUSED).state).toBe("missing_access");
    expect(of("unavailable", THROTTLED).state).toBe("temporary");
    expect(of("permission", "x", WRITE)).toMatchObject({ state: "refused", causes: [] });
    expect(of("other", "Unexpected.").state).toBe("failed");
  });
});
