import { describe, expect, it } from "vitest";
import {
  combinePosture,
  evaluateResources,
  findingDedupeKey,
  getPath,
  postureScore,
  postureStats,
  reconcileFindings,
  ruleById,
  SECURITY_RULES,
} from "@/lib/domain/security-rules";
import { resource, type rel } from "../factories";

const outcome = (
  ruleId: string,
  r: ReturnType<typeof resource>,
  rels = [] as ReturnType<typeof rel>[],
  extra: ReturnType<typeof resource>[] = [],
) => {
  const e = evaluateResources([r, ...extra], rels).find(
    (x) => x.rule.id === ruleId && x.resource.id === r.id,
  );
  return e?.outcome.result;
};

const storage = (properties: Record<string, unknown>) =>
  resource({ providerType: "microsoft.storage/storageaccounts", properties });

describe("security rule catalogue", () => {
  it("has unique ids and complete explanations", () => {
    const ids = SECURITY_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of SECURITY_RULES) {
      expect(r.description.length).toBeGreaterThan(10);
      expect(r.risk.length).toBeGreaterThan(10);
      expect(r.remediation.length).toBeGreaterThan(10);
      expect(r.appliesTo.length).toBeGreaterThan(0);
      expect(ruleById(r.id)).toBe(r);
    }
  });

  it("reads properties case-insensitively", () => {
    expect(getPath({ NetworkAcls: { DefaultAction: "Allow" } }, "networkAcls.defaultAction")).toBe(
      "Allow",
    );
    expect(getPath({ a: 1 }, "a.b")).toBeUndefined();
  });
});

describe("rule evaluation", () => {
  it("reports unknown — never pass — when evidence is missing", () => {
    expect(outcome("storage.public_blob_access", storage({}))).toBe("unknown");
    expect(outcome("storage.public_blob_access", storage({ allowBlobPublicAccess: true }))).toBe(
      "fail",
    );
    expect(outcome("storage.public_blob_access", storage({ allowBlobPublicAccess: false }))).toBe(
      "pass",
    );
  });

  it("detects outdated TLS", () => {
    expect(outcome("storage.min_tls", storage({ minimumTlsVersion: "TLS1_0" }))).toBe("fail");
    expect(outcome("storage.min_tls", storage({ minimumTlsVersion: "TLS1_2" }))).toBe("pass");
  });

  it("treats disabled public network access as closed regardless of the default action", () => {
    expect(
      outcome(
        "storage.network_open",
        storage({ publicNetworkAccess: "Disabled", networkAcls: { defaultAction: "Allow" } }),
      ),
    ).toBe("pass");
    expect(
      outcome(
        "storage.network_open",
        storage({ publicNetworkAccess: "Enabled", networkAcls: { defaultAction: "Allow" } }),
      ),
    ).toBe("fail");
  });

  it("flags SQL firewalls open to the internet and to all Azure services", () => {
    const sql = (rules: unknown[]) =>
      resource({
        providerType: "microsoft.sql/servers",
        properties: { publicNetworkAccess: "Enabled", _cloudledger: { sqlFirewall: { rules } } },
      });
    const open = sql([{ name: "all", startIpAddress: "0.0.0.0", endIpAddress: "255.255.255.255" }]);
    expect(outcome("sql.firewall_open_to_internet", open)).toBe("fail");
    const azure = sql([
      { name: "AllowAllWindowsAzureIps", startIpAddress: "0.0.0.0", endIpAddress: "0.0.0.0" },
    ]);
    expect(outcome("sql.firewall_open_to_internet", azure)).toBe("pass");
    expect(outcome("sql.allow_azure_services", azure)).toBe("fail");
    expect(
      outcome("sql.firewall_open_to_internet", resource({ providerType: "microsoft.sql/servers" })),
    ).toBe("unknown");
  });

  it("detects management ports open to the internet, including ranges", () => {
    const nsg = (rules: unknown[]) =>
      resource({
        providerType: "microsoft.network/networksecuritygroups",
        properties: { securityRules: rules },
      });
    const rdp = {
      name: "rdp",
      properties: {
        access: "Allow",
        direction: "Inbound",
        priority: 300,
        protocol: "Tcp",
        sourceAddressPrefix: "*",
        sourcePortRange: "*",
        destinationAddressPrefix: "*",
        destinationPortRange: "3389",
      },
    };
    const range = {
      name: "range",
      properties: {
        access: "Allow",
        direction: "Inbound",
        priority: 310,
        protocol: "*",
        sourceAddressPrefix: "Internet",
        sourcePortRange: "*",
        destinationAddressPrefix: "*",
        destinationPortRange: "20-25",
      },
    };
    const internal = {
      name: "internal",
      properties: {
        access: "Allow",
        direction: "Inbound",
        priority: 100,
        protocol: "Tcp",
        sourceAddressPrefix: "10.0.0.0/8",
        destinationPortRange: "22",
      },
    };
    const deny = {
      name: "deny",
      properties: {
        access: "Deny",
        direction: "Inbound",
        priority: 4000,
        protocol: "*",
        sourceAddressPrefix: "*",
        destinationPortRange: "*",
      },
    };
    expect(outcome("nsg.management_ports_open", nsg([rdp]))).toBe("fail");
    expect(outcome("nsg.management_ports_open", nsg([range]))).toBe("fail");
    expect(outcome("nsg.management_ports_open", nsg([internal, deny]))).toBe("pass");
    // Azure returns sourcePortRange and destinationAddressPrefix; without them an allow from
    // the whole internet is unknown, not a definite fail (CX-VREM-R2-01c).
    const incomplete = {
      ...rdp,
      properties: {
        ...rdp.properties,
        sourcePortRange: undefined,
        destinationAddressPrefix: undefined,
      },
    };
    expect(outcome("nsg.management_ports_open", nsg([incomplete]))).toBe("unknown");
  });

  it("derives VM public exposure from the NIC's IP configurations", () => {
    const nicId =
      "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Network/networkInterfaces/nic";
    const vm = resource({
      id: "vm",
      providerType: "microsoft.compute/virtualmachines",
      category: "compute",
      properties: { networkProfile: { networkInterfaces: [{ id: nicId }] } },
    });
    const nic = (publicIPAddress?: unknown) =>
      resource({
        id: "nic",
        externalId: nicId,
        providerType: "microsoft.network/networkinterfaces",
        properties: {
          ipConfigurations: [
            { properties: { privateIPAllocationMethod: "Dynamic", publicIPAddress } },
          ],
        },
      });
    expect(outcome("vm.public_ip_exposure", vm, [], [])).toBe("unknown");
    // Resource Graph documents alone never pass (CX-R2-01); the NIC's ARM document does.
    expect(outcome("vm.public_ip_exposure", vm, [], [nic()])).toBe("unknown");
    const armVm = resource({
      ...vm,
      properties: {
        ...vm.properties,
        _cloudledger: {
          network: {
            readAt: "2026-12-13T00:00:00.000Z",
            networkInterfaces: [nicId],
            nics: {
              [nicId.toLowerCase()]: { ipConfigurations: nic().properties.ipConfigurations },
            },
          },
        },
      },
    });
    expect(outcome("vm.public_ip_exposure", armVm, [], [nic()])).toBe("pass");
    expect(outcome("vm.public_ip_exposure", vm, [], [nic({ id: `${nicId}-pip` })])).toBe("fail");
  });

  it("skips deleted resources", () => {
    expect(
      evaluateResources(
        [storage({ allowBlobPublicAccess: true }), resource({ deletedAt: "2026-12-01T00:00:00Z" })],
        [],
      ),
    ).toHaveLength(
      SECURITY_RULES.filter((r) => r.appliesTo.includes("microsoft.storage/storageaccounts"))
        .length,
    );
  });
});

describe("finding lifecycle reconciliation", () => {
  const r = storage({ allowBlobPublicAccess: true });
  const evalFor = (props: Record<string, unknown>) =>
    evaluateResources([{ ...r, properties: props }], []).filter(
      (e) => e.rule.id === "storage.public_blob_access",
    );
  const key = findingDedupeKey("storage.public_blob_access", r);

  it("creates a finding with a validated portal link", () => {
    const [a] = reconcileFindings(evalFor({ allowBlobPublicAccess: true }), new Map());
    expect(a?.kind).toBe("create");
    if (a?.kind === "create")
      expect(a.draft.portalUrl).toMatch(
        /^https:\/\/portal\.azure\.com\/#\/resource\/subscriptions\//,
      );
  });

  it("observes, reopens and resolves by dedupe key", () => {
    expect(
      reconcileFindings(
        evalFor({ allowBlobPublicAccess: true }),
        new Map([[key, { id: "f", status: "open" }]]),
      )[0],
    ).toMatchObject({ kind: "observe", id: "f" });
    expect(
      reconcileFindings(
        evalFor({ allowBlobPublicAccess: true }),
        new Map([[key, { id: "f", status: "resolved" }]]),
      )[0],
    ).toMatchObject({ kind: "reopen" });
    expect(
      reconcileFindings(
        evalFor({ allowBlobPublicAccess: false }),
        new Map([[key, { id: "f", status: "in_progress" }]]),
      )[0],
    ).toMatchObject({ kind: "resolve" });
  });

  it("never resolves on missing evidence and preserves accepted risk", () => {
    expect(reconcileFindings(evalFor({}), new Map([[key, { id: "f", status: "open" }]]))).toEqual(
      [],
    );
    expect(
      reconcileFindings(
        evalFor({ allowBlobPublicAccess: false }),
        new Map([[key, { id: "f", status: "accepted_risk" }]]),
      ),
    ).toEqual([]);
  });
});

describe("postureScore", () => {
  const mk = (
    severity: "critical" | "low",
    result: "pass" | "fail" | "unknown" | "not_applicable",
  ) => ({
    rule: { ...SECURITY_RULES[0]!, severity },
    outcome: { result },
  });

  it("weights failures by severity and reports coverage", () => {
    const s = postureScore([
      mk("critical", "fail"),
      mk("low", "pass"),
      mk("low", "unknown"),
      mk("low", "not_applicable"),
    ]);
    expect(s.assessed).toBe(2);
    expect(s.failed).toBe(1);
    expect(s.unknown).toBe(1);
    expect(s.notApplicable).toBe(1);
    expect(s.coverage).toBeCloseTo(2 / 3);
    expect(s.score).toBeLessThan(20);
  });

  it("is null when nothing could be assessed", () => {
    expect(postureScore([mk("low", "unknown")]).score).toBeNull();
    expect(postureScore([]).score).toBeNull();
  });

  const snap = (stats: Record<string, number>, clientId = "c1") => ({ clientId, stats });
  const AT = "2026-12-07T10:00:00.000Z";

  it("persisted totals reproduce the score and combine across connections", () => {
    const a = [mk("critical", "fail"), mk("low", "pass"), mk("low", "unknown")];
    const b = [mk("low", "fail"), mk("critical", "pass"), mk("low", "not_applicable")];
    expect(combinePosture([snap(postureStats(a))])).toEqual({
      ...postureScore(a),
      acceptedCounted: 0,
    });
    expect(combinePosture([snap(postureStats(a)), snap(postureStats(b), "c2")])).toEqual({
      ...postureScore([...a, ...b]),
      acceptedCounted: 0,
    });
    expect(combinePosture([snap({})]).score).toBeNull();
  });

  describe("accepted findings (F-102)", () => {
    const evals = [mk("critical", "fail"), mk("critical", "pass")];
    const stats = postureStats(evals, AT);
    const accepted = (
      p: Partial<{ id: string; clientId: string; lastObservedAt: string }> = {},
    ) => ({
      id: "f1",
      clientId: "c1",
      severity: "critical" as const,
      lastObservedAt: AT,
      ...p,
    });

    it("credits an acceptance observed failing in the same snapshot, once", () => {
      expect(combinePosture([snap(stats)]).score).toBe(50);
      expect(combinePosture([snap(stats)], [accepted(), accepted()])).toMatchObject({
        score: 100,
        failed: 0,
        passed: 2,
        acceptedCounted: 1,
      });
    });

    it("ignores stale, other-client and unmatched acceptances", () => {
      const stale = accepted({ lastObservedAt: "2026-12-01T10:00:00.000Z" });
      const otherClient = accepted({ clientId: "c2" });
      for (const a of [stale, otherClient])
        expect(combinePosture([snap(stats)], [a])).toMatchObject({ score: 50, failed: 1 });
    });

    it("never credits more than the snapshot's failures, nor snapshots without an evaluation time", () => {
      const onlyPass = postureStats([mk("critical", "pass")], AT);
      expect(combinePosture([snap(onlyPass)], [accepted()])).toMatchObject({
        score: 100,
        passed: 1,
        failed: 0,
      });
      expect(combinePosture([snap(postureStats(evals))], [accepted()])).toMatchObject({
        score: 50,
        failed: 1,
      });
      // The previous behavior: an unrelated acceptance turned a failing estate into 100.
      expect(
        combinePosture(
          [snap(stats)],
          [accepted({ id: "x", lastObservedAt: "2026-11-01T00:00:00Z" })],
        ).score,
      ).toBe(50);
    });
  });
});
