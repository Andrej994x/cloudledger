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

export type BasisKind = "microsoft_guidance" | "organization_policy" | "provider" | "cloudledger";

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
    differences: null,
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
    statement: "Azure Advisor recommends resizing or shutting down underutilized virtual machines.",
    sources: [
      {
        title: "Resize or shut down underutilized VMs — Azure Advisor",
        url: "https://learn.microsoft.com/en-us/azure/advisor/advisor-cost-recommendations",
      },
    ],
    verifiedOn: VERIFIED,
    differences:
      "Advisor uses CPU, memory and outbound network over a configurable look-back period; CloudLedger uses daily CPU only, so its result is an indication for review, not Advisor's recommendation.",
  },
  "cost.oversized_plan": {
    kind: "microsoft_guidance",
    statement:
      "Azure Advisor recommends right-sizing App Service plans with low CPU usage over the past seven days.",
    sources: [ADVISOR_COST],
    verifiedOn: VERIFIED,
    differences:
      "Advisor publishes no numeric threshold; CloudLedger's CPU threshold is its own. Low usage can be intentional (for example reserved headroom).",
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
  const sources = rec.sources.length ? rec.sources : ["cloudledger"];
  const out: RecommendationBasis[] = [];
  if (sources.includes("cloudledger")) {
    const own = ruleBasis(rec.ruleId);
    if (own) out.push(own);
  }
  if (sources.includes("advisor")) out.push(ADVISOR);
  return out;
}
