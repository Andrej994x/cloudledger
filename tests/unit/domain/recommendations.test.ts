import { describe, expect, it } from "vitest";
import {
  cpuEvidenceResources,
  dailyValues,
  dedupeRecommendations,
  evaluateRecommendations,
  recommendationOrigin,
  staleRecommendationIds,
  type ResourceCost,
  type RecommendationDraft,
  type RecommendationInputs,
} from "@/lib/domain/recommendations";
import { budget, client, connection, dailyCpu, policy, resource } from "../factories";

const inputs = (overrides: Partial<RecommendationInputs>): RecommendationInputs => ({
  today: "2026-12-04",
  clients: [client()],
  connections: [connection()],
  resources: [],
  relationships: [],
  budgets: [budget()],
  policies: [],
  metrics: [],
  resourceMonthlyCost: new Map(),
  staleAfterHours: 48,
  ...overrides,
});

const rules = (drafts: RecommendationDraft[]) => drafts.map((d) => d.ruleId).sort();

const cost = (currency: string, byService: Record<string, number>): ResourceCost => ({
  currency,
  amount: Object.values(byService).reduce((a, b) => a + b, 0),
  byService,
});

describe("cost recommendations", () => {
  it("finds unattached disks with savings from attributed cost only", () => {
    const disk = resource({
      id: "d",
      providerType: "microsoft.compute/disks",
      properties: { diskState: "Unattached" },
    });
    const [withCost] = evaluateRecommendations(
      inputs({
        resources: [disk],
        resourceMonthlyCost: new Map([["d", [cost("EUR", { Storage: 80 })]]]),
      }),
    );
    expect(withCost).toMatchObject({
      ruleId: "cost.unattached_disk",
      priority: "high",
      estimatedMonthlySavings: 80,
      savingsCurrency: "EUR",
    });
    const [noCost] = evaluateRecommendations(inputs({ resources: [disk] }));
    expect(noCost!.estimatedMonthlySavings).toBeNull();
    expect(noCost!.limitations).toMatch(/could not be estimated/);
    const attached = { ...disk, properties: { diskState: "Attached" } };
    expect(evaluateRecommendations(inputs({ resources: [attached] }))).toEqual([]);
  });

  it("never picks one currency of a resource billed in several (F-506)", () => {
    const disk = resource({
      id: "d",
      providerType: "microsoft.compute/disks",
      properties: { diskState: "Unattached" },
    });
    for (const order of [
      [cost("EUR", { Storage: 100 }), cost("USD", { Storage: 200 })],
      [cost("USD", { Storage: 200 }), cost("EUR", { Storage: 100 })],
    ]) {
      const [rec] = evaluateRecommendations(
        inputs({ resources: [disk], resourceMonthlyCost: new Map([["d", order]]) }),
      );
      expect(rec).toMatchObject({ estimatedMonthlySavings: null, savingsCurrency: null });
      expect(rec!.evidence.monthlyCost).toEqual({ EUR: 100, USD: 200 });
      expect(rec!.limitations).toMatch(/several currencies \((EUR, USD|USD, EUR)\)/);
      expect(rec!.limitations).toMatch(/never combined/);
    }
  });

  it("estimates a stopped VM from its own compute charges, not a fixed share (F-06)", () => {
    const vm = resource({
      id: "vm",
      providerType: "microsoft.compute/virtualmachines",
      category: "compute",
      status: "PowerState/stopped",
    });
    const run = (costs: ResourceCost[]) =>
      evaluateRecommendations(
        inputs({ resources: [vm], resourceMonthlyCost: new Map([["vm", costs]]) }),
      )[0]!;
    const priced = run([cost("EUR", { "Virtual Machines": 70, Bandwidth: 30 })]);
    expect(priced).toMatchObject({ estimatedMonthlySavings: 70, savingsCurrency: "EUR" });
    expect(priced.evidence.computeMonthlyCost).toEqual({ EUR: 70 });
    expect(priced.limitations).toMatch(/Virtual Machines \(compute\) charges/);
    const noCompute = run([cost("EUR", { Bandwidth: 30 })]);
    expect(noCompute.estimatedMonthlySavings).toBeNull();
    expect(noCompute.limitations).toMatch(/No Virtual Machines charges/);
    expect(run([]).estimatedMonthlySavings).toBeNull();
  });

  it("claims no amount for rightsizing without a priced target size (F-06)", () => {
    const vm = resource({
      id: "vm",
      providerType: "microsoft.compute/virtualmachines",
      category: "compute",
      status: "PowerState/running",
    });
    const plan = resource({
      id: "plan",
      providerType: "microsoft.web/serverfarms",
      sku: "P1v3",
      properties: { sku: { tier: "PremiumV3" } },
    });
    const out = evaluateRecommendations(
      inputs({
        resources: [vm, plan],
        metrics: [...dailyCpu("vm", Array(14).fill(2)), ...dailyCpu("plan", Array(14).fill(3))],
        resourceMonthlyCost: new Map([
          ["vm", [cost("EUR", { "Virtual Machines": 300 })]],
          ["plan", [cost("EUR", { "Azure App Service": 120 })]],
        ]),
      }),
    );
    expect(rules(out)).toEqual(["cost.oversized_plan", "cost.underutilized_vm"]);
    for (const rec of out) {
      expect(rec.estimatedMonthlySavings).toBeNull();
      expect(rec.limitations).toMatch(/not estimated by CloudLedger/);
    }
    expect(out.find((r) => r.resourceId === "vm")!.evidence.monthlyCost).toEqual({ EUR: 300 });
  });

  it("counts distinct, day-aligned CPU buckets as days (F-510)", () => {
    const vm = resource({
      id: "vm",
      providerType: "microsoft.compute/virtualmachines",
      category: "compute",
      status: "PowerState/running",
    });
    // Seven points within one UTC day: one day of evidence, not seven.
    const sameDay = Array.from({ length: 7 }, (_, h) => ({
      resourceId: "vm",
      metric: "cpu_percent" as const,
      granularity: "P1D" as const,
      t: `2026-12-03T0${h}:00:00.000Z`,
      value: 1,
    }));
    expect(dailyValues(sameDay, "cpu_percent")).toEqual([1]);
    expect(evaluateRecommendations(inputs({ resources: [vm], metrics: sameDay }))).toEqual([]);
    // Six aligned days plus a misaligned seventh: still insufficient.
    const six = dailyCpu("vm", Array(6).fill(1));
    const shifted = { ...six[0]!, t: "2026-11-20T12:00:00.000Z" };
    expect(
      evaluateRecommendations(inputs({ resources: [vm], metrics: [...six, shifted] })),
    ).toEqual([]);
    expect(cpuEvidenceResources([...six, shifted]).has("vm")).toBe(false);
    expect(cpuEvidenceResources(dailyCpu("vm", Array(7).fill(50))).has("vm")).toBe(true);
  });

  it("flags a public IP as unassociated only when its property set was returned (F-07)", () => {
    const pip = (properties: Record<string, unknown>) =>
      resource({ providerType: "microsoft.network/publicipaddresses", properties });
    const returned = { publicIPAllocationMethod: "Static", provisioningState: "Succeeded" };
    const [unused] = evaluateRecommendations(inputs({ resources: [pip(returned)] }));
    expect(unused).toMatchObject({ ruleId: "cost.unused_public_ip", confidence: "medium" });
    expect(unused!.limitations).toMatch(/confirm in the Azure portal/);
    expect(
      rules(
        evaluateRecommendations(
          inputs({ resources: [pip({ ...returned, ipConfiguration: null })] }),
        ),
      ),
    ).toEqual(["cost.unused_public_ip"]);
    for (const props of [
      { ...returned, ipConfiguration: { id: "x" } },
      { ...returned, natGateway: { id: "n" } },
      {}, // nothing returned: unknown
      { ipConfiguration: null }, // no evidence the property set was returned
      { publicIPAllocationMethod: "Static" },
      { publicIPAllocationMethod: "Sometimes", provisioningState: "Succeeded" }, // unrecognized
    ])
      expect(evaluateRecommendations(inputs({ resources: [pip(props)] }))).toEqual([]);
  });

  it("does not call a public IP unassociated when a NIC lists it (CX-VREM-R-02)", () => {
    const address = resource({
      providerType: "microsoft.network/publicipaddresses",
      properties: { publicIPAllocationMethod: "Static", provisioningState: "Succeeded" },
    });
    const nic = resource({ providerType: "microsoft.network/networkinterfaces" });
    const relationships = [
      {
        id: "rel",
        clientId: address.clientId,
        sourceId: address.id,
        targetId: nic.id,
        type: "attached_to",
        evidence: "ipConfigurations.publicIPAddress",
      },
    ] as unknown as RecommendationInputs["relationships"];
    expect(evaluateRecommendations(inputs({ resources: [address, nic], relationships }))).toEqual(
      [],
    );
  });

  it("flags VMs that are stopped but still allocated", () => {
    const vm = resource({
      providerType: "microsoft.compute/virtualmachines",
      category: "compute",
      status: "PowerState/stopped",
    });
    const out = evaluateRecommendations(inputs({ resources: [vm], metrics: dailyCpu(vm.id, [1]) }));
    expect(rules(out)).toEqual(["cost.stopped_not_deallocated"]);
    const deallocated = { ...vm, status: "PowerState/deallocated" };
    expect(
      evaluateRecommendations(inputs({ resources: [deallocated], metrics: dailyCpu(vm.id, [1]) })),
    ).toEqual([]);
  });

  it("requires at least 7 days of CPU history before suggesting right-sizing", () => {
    const vm = resource({
      id: "vm",
      providerType: "microsoft.compute/virtualmachines",
      category: "compute",
      status: "PowerState/running",
    });
    expect(
      evaluateRecommendations(
        inputs({ resources: [vm], metrics: dailyCpu("vm", [2, 2, 2, 2, 2, 2]) }),
      ),
    ).toEqual([]);
    const idle = evaluateRecommendations(
      inputs({ resources: [vm], metrics: dailyCpu("vm", Array(14).fill(2)) }),
    );
    expect(idle[0]).toMatchObject({ ruleId: "cost.underutilized_vm", confidence: "medium" });
    const busy = evaluateRecommendations(
      inputs({ resources: [vm], metrics: dailyCpu("vm", Array(14).fill(40)) }),
    );
    expect(busy).toEqual([]);
  });
});

describe("governance and operational recommendations", () => {
  it("aggregates missing owner tags, unclassified environments and missing budgets per client", () => {
    const res = [
      resource({ tags: { owner: "" } }),
      resource({ tags: { owner: "ana" }, environmentId: "env" }),
    ];
    const out = evaluateRecommendations(
      inputs({ resources: res, policies: [policy()], budgets: [] }),
    );
    expect(rules(out)).toEqual([
      "governance.missing_budget",
      "governance.missing_required_tag",
      "governance.unclassified_environment",
      // the fixtures are storage accounts, which publish platform metrics
      "operational.no_monitoring_data",
    ]);
    expect(out.find((d) => d.ruleId === "governance.missing_required_tag")!.evidence).toMatchObject(
      { missing: 1, total: 2 },
    );
  });

  // C1-13: the freshness contract. A capability is stale when its last complete result is
  // older than the threshold at the evaluation time; never collected is not stale.
  it("reports connections with stale capabilities, not never-collected or disabled ones (C1-13)", () => {
    const complete = (at: string) => ({ status: "available" as const, lastCompleteAt: at });
    const stale = connection({
      id: "a",
      capabilities: {
        inventory: complete("2026-12-04T09:00:00Z"),
        costs: complete("2026-12-01T00:00:00Z"),
      },
    });
    const never = connection({ id: "b", capabilities: { inventory: { status: "error" } } });
    const disabled = connection({
      id: "c",
      status: "disabled",
      capabilities: { costs: complete("2026-11-01T00:00:00Z") },
    });
    const fresh = connection({
      id: "d",
      capabilities: { costs: complete("2026-12-04T09:00:00Z") },
    });
    // Partial after an old complete result: still stale (a partial read refreshes nothing).
    const partial = connection({
      id: "e",
      capabilities: {
        advisor: {
          status: "partial",
          lastCompleteAt: "2026-12-01T00:00:00Z",
          checkedAt: "2026-12-04T09:00:00Z",
        },
      },
    });
    const out = evaluateRecommendations(
      inputs({
        connections: [stale, never, disabled, fresh, partial],
        now: new Date("2026-12-04T10:00:00Z"),
      }),
    );
    const staleOut = out.filter((d) => d.ruleId === "operational.stale_connection");
    expect(staleOut.map((d) => d.dedupeKey).sort()).toEqual([
      "operational.stale_connection:a",
      "operational.stale_connection:e",
    ]);
    const a = staleOut.find((d) => d.dedupeKey.endsWith(":a"))!;
    expect(a.explanation).toBe(
      "The last complete costs data is older than 48 hours; the oldest is 3 days old.",
    );
    expect(a.evidence).toMatchObject({
      staleCapabilities: [{ capability: "costs", lastCompleteAt: "2026-12-01T00:00:00Z" }],
    });
  });

  it("uses the actual evaluation time, not noon of the day (C1-13)", () => {
    const conn = connection({
      id: "t",
      capabilities: { costs: { status: "available", lastCompleteAt: "2026-12-02T11:00:00Z" } },
    });
    const at = (now: string) =>
      evaluateRecommendations(inputs({ connections: [conn], now: new Date(now) })).filter(
        (d) => d.ruleId === "operational.stale_connection",
      ).length;
    // 48 h threshold: stale strictly after 2026-12-04T11:00Z.
    expect(at("2026-12-04T11:00:00Z")).toBe(0);
    expect(at("2026-12-04T11:00:01Z")).toBe(1);
  });
});

describe("deduplication", () => {
  const base: RecommendationDraft = {
    dedupeKey: "k",
    ruleId: "cost.underutilized_vm",
    concern: "cost.rightsize_vm",
    clientId: "client-1",
    subscriptionId: "sub-1",
    resourceId: "vm",
    category: "cost",
    priority: "medium",
    title: "t",
    explanation: "e",
    evidence: { avgCpu: 2 },
    recommendedAction: "a",
    estimatedMonthlySavings: 40,
    savingsCurrency: "EUR",
    confidence: "low",
    limitations: null,
    sources: ["cloudledger"],
  };

  it("keeps both actions and explains the amount with its own source's limitations (F-170)", () => {
    const custom = {
      ...base,
      recommendedAction: "Resize to a smaller size.",
      limitations: "Savings assume a ~40% cheaper size.",
    };
    const advisor = {
      ...base,
      ruleId: "advisor.cost",
      estimatedMonthlySavings: 90,
      recommendedAction: "Resize to Standard_D2s_v5.",
      limitations: "Savings estimated by Azure Advisor.",
      sources: ["advisor"],
    };
    const [merged] = dedupeRecommendations([custom, advisor]);
    expect(merged!.recommendedAction).toBe(
      "CloudLedger: Resize to a smaller size.\nAzure Advisor: Resize to Standard_D2s_v5.",
    );
    expect(merged).toMatchObject({ estimatedMonthlySavings: 90, savingsCurrency: "EUR" });
    expect(merged!.evidence.savingsSource).toBe("advisor");
    expect(merged!.limitations!.startsWith("Savings estimated by Azure Advisor.")).toBe(true);
    // Identical actions are not repeated.
    expect(
      dedupeRecommendations([
        custom,
        { ...advisor, recommendedAction: custom.recommendedAction },
      ])[0]!.recommendedAction,
    ).toBe("Resize to a smaller size.");
  });

  it("merges the same concern from CloudLedger and Advisor", () => {
    const advisor = {
      ...base,
      ruleId: "advisor.cost",
      priority: "high" as const,
      confidence: "high" as const,
      estimatedMonthlySavings: 55,
      sources: ["advisor"],
      evidence: { impact: "High" },
    };
    const merged = dedupeRecommendations([base, advisor]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      priority: "high",
      confidence: "high",
      estimatedMonthlySavings: 55,
      sources: ["advisor", "cloudledger"],
    });
    expect(merged[0]!.evidence).toMatchObject({ avgCpu: 2, "advisor.impact": "High" });
  });

  it("never combines savings in different currencies", () => {
    const usd = {
      ...base,
      sources: ["advisor"],
      estimatedMonthlySavings: 500,
      savingsCurrency: "USD",
    };
    const [merged] = dedupeRecommendations([base, usd]);
    expect(merged).toMatchObject({ estimatedMonthlySavings: 40, savingsCurrency: "EUR" });
    expect(merged!.limitations).toMatch(/estimated savings in USD; currencies are never combined/);
  });

  it("keeps different resources apart", () => {
    expect(dedupeRecommendations([base, { ...base, resourceId: "vm2" }])).toHaveLength(2);
  });

  it("completes only open items of evaluated rules whose condition cleared", () => {
    const existing = [
      { id: "1", status: "open" as const, dedupeKey: "a", ruleId: "cost.unattached_disk" },
      { id: "2", status: "open" as const, dedupeKey: "b", ruleId: "cost.unattached_disk" },
      { id: "3", status: "dismissed" as const, dedupeKey: "c", ruleId: "cost.unattached_disk" },
      { id: "4", status: "open" as const, dedupeKey: "d", ruleId: "advisor.cost" },
    ];
    expect(
      staleRecommendationIds(existing, new Set(["a"]), new Set(["cost.unattached_disk"])),
    ).toEqual(["2"]);
  });

  it("retires a CPU-based item only with sufficient CPU evidence for its resource (F-153)", () => {
    const existing = [
      {
        id: "1",
        status: "open" as const,
        dedupeKey: "a",
        ruleId: "cost.underutilized_vm",
        resourceId: "measured",
      },
      {
        id: "2",
        status: "open" as const,
        dedupeKey: "b",
        ruleId: "cost.underutilized_vm",
        resourceId: "unmeasured",
      },
    ];
    const evidence = cpuEvidenceResources(dailyCpu("measured", Array(14).fill(60)));
    expect(
      staleRecommendationIds(
        existing,
        new Set(),
        new Set(["cost.underutilized_vm"]),
        (r) => r.resourceId != null && evidence.has(r.resourceId),
      ),
    ).toEqual(["1"]);
  });
});

describe("F-08 addenda: exceptions and origin", () => {
  it("unattached disks carry the Site Recovery replica exception (Advisor excludes replicas)", () => {
    const disk = resource({
      id: "d",
      providerType: "microsoft.compute/disks",
      properties: { diskState: "Unattached" },
    });
    const [rec] = evaluateRecommendations(inputs({ resources: [disk] }));
    expect(rec!.explanation).toMatch(/Azure Site Recovery replica disks are unattached by design/);
    expect(rec!.recommendedAction).toMatch(/not an Azure Site Recovery replica/);
    expect(rec!.recommendedAction).toMatch(/irreversible/);
    expect(rec!.limitations).toMatch(/does not identify Azure Site Recovery replica disks/);
    expect(rec!.limitations).toMatch(/could not be estimated/);
    expect(rec!.confidence).toBe("medium");
  });

  it("governance items name the organization policy, not Microsoft", () => {
    const res = [resource({ tags: {} }), resource({ tags: {} })];
    const out = evaluateRecommendations(
      inputs({
        resources: res,
        budgets: [],
        policies: [policy({ requiredTags: ["cost-center"], requireEnvironment: true })],
      }),
    ).filter((d) => d.ruleId.startsWith("governance."));
    expect(out.length).toBeGreaterThanOrEqual(2);
    for (const d of out) {
      expect(d.limitations).toMatch(/Organization policy defined in CloudLedger/);
      expect(d.evidence.policy).toMatchObject({ kind: "organization_policy" });
      expect(recommendationOrigin(d)).toBe(
        "Your organization's governance policy (applied by CloudLedger)",
      );
    }
    const tag = out.find((d) => d.ruleId === "governance.missing_required_tag")!;
    expect(tag.explanation).toMatch(
      /cost-center tag, which your organization's governance policy requires/,
    );
    // The ownership rationale belongs to an owner tag only.
    expect(tag.explanation).not.toMatch(/ownership/);
  });

  it("labels provider and synthetic demo origins", () => {
    expect(recommendationOrigin({ ruleId: "advisor:x", sources: ["advisor"] })).toBe(
      "Azure Advisor",
    );
    expect(
      recommendationOrigin({ ruleId: "cost.unattached_disk", sources: ["advisor", "cloudledger"] }),
    ).toBe("Azure Advisor, CloudLedger rule");
    expect(
      recommendationOrigin({ ruleId: "advisor:x", sources: ["advisor"] }, { demo: true }),
    ).toMatch(/^Azure Advisor — synthetic demo data/);
  });
});
