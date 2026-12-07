import { describe, expect, it } from "vitest";
import {
  dedupeRecommendations,
  evaluateRecommendations,
  staleRecommendationIds,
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
        resourceMonthlyCost: new Map([["d", { amount: 80, currency: "EUR" }]]),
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
    ])
      expect(evaluateRecommendations(inputs({ resources: [pip(props)] }))).toEqual([]);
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

  it("reports stale and never-synchronized connections, but not disabled ones", () => {
    const stale = connection({ id: "a", lastSuccessfulSyncAt: "2026-12-01T00:00:00Z" });
    const never = connection({ id: "b", lastSuccessfulSyncAt: null });
    const disabled = connection({ id: "c", status: "disabled", lastSuccessfulSyncAt: null });
    const fresh = connection({ id: "d" });
    const out = evaluateRecommendations(inputs({ connections: [stale, never, disabled, fresh] }));
    expect(out.map((d) => d.dedupeKey).sort()).toEqual([
      "operational.stale_connection:a",
      "operational.stale_connection:b",
    ]);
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
    expect(dedupeRecommendations([base, usd])[0]).toMatchObject({
      estimatedMonthlySavings: 40,
      savingsCurrency: "EUR",
    });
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
});
