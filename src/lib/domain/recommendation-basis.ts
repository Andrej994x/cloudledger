/**
 * The basis of each recommendation (F-08, CX-VREM4-04): the Microsoft documentation a
 * CloudLedger rule rests on and when it was verified, or a plain statement that no Microsoft
 * recommendation applies because the item is the organization's own policy, content supplied
 * by Azure Advisor, or a CloudLedger data-coverage notice.
 */

export interface BasisSource {
  title: string;
  url: string;
}

export type BasisKind =
  "microsoft_guidance" | "organization_policy" | "provider" | "cloudledger" | "unrecorded";

export interface RecommendationBasis {
  kind: BasisKind;
  /** What the basis is, in one or two sentences. */
  statement: string;
  /** Microsoft documentation; empty when no Microsoft recommendation applies. */
  sources: BasisSource[];
  /** When the sources were last read and checked (ISO date), or null without sources. */
  verifiedOn: string | null;
  /** Where CloudLedger's rule differs from or is narrower than the source, if anywhere. */
  differences: string | null;
}

const VERIFIED = "2026-12-13";

const ADVISOR_COST: BasisSource = {
  title: "Cost recommendations — Azure Advisor",
  url: "https://learn.microsoft.com/en-us/azure/advisor/advisor-reference-cost-recommendations",
};

const RULES: Record<string, RecommendationBasis> = {
  "cost.unattached_disk": {
    kind: "microsoft_guidance",
    statement:
      "Azure Advisor recommends reviewing unattached disks and deciding whether they are still needed.",
    sources: [ADVISOR_COST],
    verifiedOn: VERIFIED,
    differences:
      "Advisor excludes unattached replica disks of Azure Site Recovery; CloudLedger does not detect them, so check before deleting. Deletion is irreversible.",
  },
  "cost.unused_public_ip": {
    kind: "microsoft_guidance",
    statement:
      "Microsoft's FinOps networking guidance recommends removing idle (unattached) static public IP addresses, which incur costs whether or not they are associated.",
    sources: [
      {
        title: "FinOps best practices for Networking — Remove idle public IP addresses",
        url: "https://learn.microsoft.com/en-us/cloud-computing/finops/best-practices/networking",
      },
    ],
    verifiedOn: VERIFIED,
    differences:
      "Microsoft's guidance concerns static addresses. CloudLedger also lists dynamic addresses, which may not be billed while unassociated; its estimate is only what was actually billed to the address. CloudLedger calls an address unassociated only when Azure returned its own property set without an association (Azure omits ipConfiguration and natGateway when none exists) and no inventoried network interface lists it.",
  },
  "cost.stopped_not_deallocated": {
    kind: "microsoft_guidance",
    statement:
      "A virtual machine that is stopped but still allocated is billed for compute; a deallocated one is not (disks and networking are still charged).",
    sources: [
      {
        title: "States and billing status — Azure Virtual Machines",
        url: "https://learn.microsoft.com/en-us/azure/virtual-machines/states-billing",
      },
    ],
    verifiedOn: VERIFIED,
    differences: null,
  },
  "cost.underutilized_vm": {
    kind: "microsoft_guidance",
    statement:
      "Azure Advisor recommends shutting down underutilized virtual machines (judged on CPU and outbound network; memory is not used) or resizing them (judged on CPU, memory and outbound network), over a configurable look-back period.",
    sources: [
      {
        title: "Resize or shut down underutilized VMs — Azure Advisor",
        url: "https://learn.microsoft.com/en-us/azure/advisor/advisor-cost-recommendations",
      },
    ],
    verifiedOn: VERIFIED,
    differences:
      "CloudLedger uses daily CPU only (95th percentile below 10% and average below 5% over at least seven days of history), not memory or network, and suggests resizing only. Its result is an indication for review, not Advisor's recommendation, and it claims no savings amount.",
  },
  "cost.oversized_plan": {
    kind: "microsoft_guidance",
    statement:
      "Azure Advisor recommends right-sizing App Service plans with low CPU usage over the past seven days.",
    sources: [ADVISOR_COST],
    verifiedOn: VERIFIED,
    differences:
      "Advisor publishes no numeric threshold. CloudLedger flags Standard, Premium and Isolated plans whose daily CPU 95th percentile is below 15% over at least seven days; the threshold is its own and memory is not evaluated. Low usage can be intentional (for example reserved headroom).",
  },
  "operational.no_monitoring_data": {
    kind: "cloudledger",
    statement:
      "A CloudLedger data-coverage notice: platform metrics were not returned for these resources. No Microsoft recommendation applies.",
    sources: [],
    verifiedOn: null,
    differences: null,
  },
  "operational.stale_connection": {
    kind: "cloudledger",
    statement:
      "A CloudLedger data-freshness notice about this connection's synchronization. No Microsoft recommendation applies.",
    sources: [],
    verifiedOn: null,
    differences: null,
  },
};

const POLICY: RecommendationBasis = {
  kind: "organization_policy",
  statement:
    "Your organization's own governance policy, defined on the Governance page and applied by CloudLedger. It is not an Azure or Microsoft requirement.",
  sources: [],
  verifiedOn: null,
  differences: null,
};

const ADVISOR: RecommendationBasis = {
  kind: "provider",
  statement:
    "Supplied by Azure Advisor, which analyzes resource configuration and usage telemetry. CloudLedger shows Advisor's text, impact and estimate as returned and does not re-derive them.",
  sources: [
    {
      title: "Introduction to Azure Advisor",
      url: "https://learn.microsoft.com/en-us/azure/advisor/advisor-overview",
    },
  ],
  verifiedOn: VERIFIED,
  differences: null,
};

/** Shown when no basis is recorded, so an item never appears without one. */
function unrecorded(source: string): RecommendationBasis {
  return {
    kind: "unrecorded",
    statement: `No basis is recorded for this recommendation (source: ${source}). Treat it as unverified.`,
    sources: [],
    verifiedOn: null,
    differences: null,
  };
}

/** The basis of a CloudLedger rule, or undefined for an unknown rule. */
export function ruleBasis(ruleId: string): RecommendationBasis | undefined {
  if (ruleId.startsWith("governance.")) return POLICY;
  return RULES[ruleId];
}

/**
 * Every basis behind one recommendation: a merged item carries one per source (CloudLedger
 * rule and Azure Advisor).
 */
export function recommendationBasis(rec: {
  ruleId: string;
  sources: readonly string[];
}): RecommendationBasis[] {
  // Every source gets a basis, the CloudLedger rule first; one without a recorded basis says
  // so (never silently omitted).
  const sources = [...new Set(rec.sources.length ? rec.sources : ["cloudledger"])].sort(
    (a, b) => Number(b === "cloudledger") - Number(a === "cloudledger"),
  );
  return sources.map((s) =>
    s === "advisor"
      ? ADVISOR
      : s === "cloudledger"
        ? (ruleBasis(rec.ruleId) ?? unrecorded(s))
        : unrecorded(s),
  );
}
