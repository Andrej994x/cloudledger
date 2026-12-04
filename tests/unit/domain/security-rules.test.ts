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
import { rel, resource } from "../factories";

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
      outcome("storage.network_open", storage({ networkAcls: { defaultAction: "Allow" } })),
    ).toBe("fail");
  });

  it("flags SQL firewalls open to the internet and to all Azure services", () => {
    const sql = (rules: unknown[]) =>
      resource({ providerType: "microsoft.sql/servers", properties: { firewallRules: rules } });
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
        sourceAddressPrefix: "*",
        destinationPortRange: "3389",
      },
    };
    const range = {
      name: "range",
      properties: {
        access: "Allow",
        direction: "Inbound",
        sourceAddressPrefix: "Internet",
        destinationPortRange: "20-25",
      },
    };
    const internal = {
      name: "internal",
      properties: {
        access: "Allow",
        direction: "Inbound",
        sourceAddressPrefix: "10.0.0.0/8",
        destinationPortRange: "22",
      },
    };
    const deny = {
      name: "deny",
      properties: {
        access: "Deny",
        direction: "Inbound",
        sourceAddressPrefix: "*",
        destinationPortRange: "*",
      },
    };
    expect(outcome("nsg.management_ports_open", nsg([rdp]))).toBe("fail");
    expect(outcome("nsg.management_ports_open", nsg([range]))).toBe("fail");
    expect(outcome("nsg.management_ports_open", nsg([internal, deny]))).toBe("pass");
  });

  it("derives VM public exposure from verified relationships", () => {
    const vm = resource({
      id: "vm",
      providerType: "microsoft.compute/virtualmachines",
      category: "compute",
    });
    const nic = resource({ id: "nic", providerType: "microsoft.network/networkinterfaces" });
    const pip = resource({ id: "pip", providerType: "microsoft.network/publicipaddresses" });
    expect(outcome("vm.public_ip_exposure", vm, [], [])).toBe("not_applicable");
    expect(outcome("vm.public_ip_exposure", vm, [rel("nic", "vm")], [nic])).toBe("pass");
    expect(
      outcome("vm.public_ip_exposure", vm, [rel("nic", "vm"), rel("pip", "nic")], [nic, pip]),
    ).toBe("fail");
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

  it("persisted totals reproduce the score and combine across connections", () => {
    const a = [mk("critical", "fail"), mk("low", "pass"), mk("low", "unknown")];
    const b = [mk("low", "fail"), mk("critical", "pass"), mk("low", "not_applicable")];
    expect(combinePosture([postureStats(a)])).toEqual(postureScore(a));
    expect(combinePosture([postureStats(a), postureStats(b)])).toEqual(postureScore([...a, ...b]));
    expect(combinePosture([{}]).score).toBeNull();
  });

  it("credits findings accepted after the sync as passed", () => {
    const evals = [mk("critical", "fail"), mk("critical", "pass")];
    expect(combinePosture([postureStats(evals)]).score).toBe(50);
    const credited = combinePosture([postureStats(evals)], [{ severity: "critical" }]);
    expect(credited).toMatchObject({ score: 100, failed: 0, passed: 2 });
  });
});
