# Data and recommendation integrity contract

> **Status: binding.** Approved by the owner on 2026-12-13 (CBD-18). It applies to every
> current and future module, page, report, export, notification and API response.
> `AGENTS.md` rule 5 is a summary of this document. It replaces the local C0 data-accuracy
> contract, keeping that contract's approved refinements (CBD-06) and the evidence rule of
> CBD-17d. Where another document conflicts with this one, this one wins until the owner
> decides otherwise.

Read with [PRODUCT_CONTRACT.md](./PRODUCT_CONTRACT.md) (binding, 2026-12-14): CloudLedger
generates no technical conclusions or estimates of its own; where this contract mentions
CloudLedger checks, scores, forecasts or anomalies, they are retired (OD-C03-02 to 09) and
survive only as archived history (PC-13).

Related: [CORE_BUSINESS_METHODOLOGY.md](./CORE_BUSINESS_METHODOLOGY.md) (how each module
applies these rules), [AZURE_PROVIDER_CONTRACTS.md](./AZURE_PROVIDER_CONTRACTS.md) (what each
provider source documents), [DEVELOPMENT_FRAMEWORK.md](./DEVELOPMENT_FRAMEWORK.md) (how
violations are classified and owned).

## 1. Rules

### I-1 No fabrication

CloudLedger never fabricates provider data, costs, metrics, findings, recommendations,
savings or compliance results. A value either comes from a source in I-2 or is shown as
unavailable, unknown or unsupported. Synthetic data is allowed only under I-11.

### I-2 Traceability

Every derived conclusion must be traceable to one or more of:

1. **Authorized provider data:** the capability read that produced it, its scope and its
   time.
2. **Factual calculation:** a documented deterministic calculation (count, total, share,
   comparison, coverage, difference between observations) over the values in 1 or 4. No
   CloudLedger technical rule, score or estimate qualifies (`PRODUCT_CONTRACT.md` PC-1).
3. **Current authoritative documentation:** the Microsoft Learn reference recorded in the
   provider contract register.
4. **Explicitly defined organizational policy:** the policy record (budget, required tag,
   classification rule, governance policy, triage decision) and who set it.

A conclusion that cannot name its inputs this way is not shown as a conclusion.

### I-3 Three kinds of result, never merged

| Kind                                | Examples                                                                                                                                            | Labelled as                                                      |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **Microsoft-provided**              | Advisor recommendations, Defender assessments, Resource and Service Health, Cost Management amounts, Azure Monitor metrics, Activity Log events     | The Microsoft service, for example "Azure Advisor"               |
| **CloudLedger factual calculation** | Totals and shares per currency, coverage and freshness, counts, observed snapshot differences (never an aggregate of savings estimates)             | The calculation and its coverage (no verdict, score or estimate) |
| **Organization policy**             | Budgets and thresholds, required tags, classification rules, governance policies, notification preferences, accepted risk and false-positive triage | "Your organization's policy"                                     |

These are never combined into one unlabelled verdict or score. A Microsoft result is never
presented as a CloudLedger calculation, an organization policy result is never presented as a
Microsoft or Azure compliance result, and records of retired CloudLedger checks and rules are
archived history, never current results and never Microsoft records (PC-13).

### I-4 Value dimensions

A value is described along five dimensions that may apply at the same time (CBD-06):

| Dimension     | Values                                                     |
| ------------- | ---------------------------------------------------------- |
| Availability  | available / missing / unsupported / unknown                |
| Freshness     | fresh / stale, with an effective timestamp                 |
| Completeness  | complete / incomplete, with coverage "x of y"              |
| Sync outcome  | succeeded / partial / failed, for the run that produced it |
| Numeric state | actual zero / rounded non-zero / exact value               |

Every surface (KPI, table, chart, report, CSV, notification) must be able to express each
dimension that applies. Exports carry the state in a column rather than encoding it as a
number.

### I-5 Missing is not zero, and unknown is not either

- Only a value the source confirmed as zero for a covered scope and period is shown as zero.
- Missing values are shown as "unavailable" with the reason, and as gaps in charts.
- Unknown, unsupported and not-applicable values are excluded from denominators, and the
  surface says so and reports them as coverage.
- A total that includes incomplete or missing parts is labelled "incomplete: x of y days or
  resources received". It is never called a lower bound ("at least"), because credits,
  refunds and negative charges exist.
- HTTP 204 is classified per endpoint, only with endpoint-specific evidence. Until then it is
  "unknown: no content returned".

### I-6 Absence is not evidence

The absence of a record, property or signal never means "none", "healthy", "compliant",
"not exposed" or "deleted".

**The only exception (CBD-17d):** a property's omission may be read as its documented
meaning when all of the following hold:

1. authoritative Microsoft documentation states what the omission means;
2. the resource documents the rule needs were returned;
3. each document's property set is present and readable; and
4. the documents agree with each other.

A document missing entirely, a missing or empty property set, or an unreadable or
unrecognized value is never covered by the exception. Such evidence gives **unknown**.

### I-7 Individual evidence versus capability completeness

Owner decision, 2026-12-13:

- A valid individual record received in an incomplete capability read may be stored and
  shown. The capability is then marked incomplete, with its coverage.
- An incomplete result never establishes absence, resolution, deletion, retirement or
  complete coverage. It never resolves or closes a finding, recommendation, health event or
  resource, and never lets a total or score be presented as complete.
- An unknown rule result never opens, reopens or resolves a finding.

### I-8 Currencies

Amounts in different currencies are never summed, averaged or ranked against each other.
CloudLedger has no exchange-rate source. Savings estimates are never summed at all
(`PRODUCT_CONTRACT.md` PC-10, OD-C03-15 as amended): each estimate is shown on its own.

### I-9 Estimates and recommendations

- Forecasts and savings shown are Microsoft's own estimates (Cost Management, Azure Advisor),
  labelled as estimates with Microsoft's basis and limitations (for example Advisor's retail
  prices). CloudLedger computes no forecast, anomaly or savings estimate (PC-10).
- Advisor savings estimates are shown individually, never aggregated: they can overlap or be
  alternatives, so even an exact sum is not an achievable saving. Each keeps its amount at the
  precision Microsoft returned, its currency, its period only where official Microsoft documentation establishes it (otherwise "Period not specified by Microsoft", never inferred from a field name), Microsoft identity and limitations.
- Recommendations are Microsoft's (Azure Advisor) and show Microsoft's identity, impact,
  state and action. Values Microsoft does not provide are "not provided", never defaulted.

### I-10 Precision

- Source precision is preserved end to end.
- Where storage limits it (for example `cost_records.cost` is `numeric(18,6)`), the
  limitation is documented for users and exports.
- Display rounding is explicit (for example `<$0.01`) and never changes stored values.
- Sums are computed per currency from stored precision and rounded only for display.

### I-11 Synthetic data and evidence classes

- The public demo runs entirely in the browser on deterministic synthetic fixtures and never
  calls authenticated APIs.
- Synthetic connections are never synchronized.
- Test fixtures carry a `provenance` value and live in a folder for their class.
- Test data lives only on labelled disposable stacks. The integration and E2E guards refuse
  any other database.
- Synthetic data is never presented, named or cited as Azure data, or as a recorded Azure
  response. Raw responses are never reconstructed from stored records.

| Class    | What it is                                                                  | May be used to claim                                                     |
| -------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **EV-P** | Recorded portal evidence: ground-truth transcriptions and owner screenshots | What Azure showed at capture time                                        |
| **EV-N** | Recorded normalized records: rows CloudLedger stored after processing Azure | What CloudLedger stored and derived; input for downstream reconciliation |
| **EV-R** | Recorded raw API responses, sanitized                                       | Real payload shape and precision. **None exist yet.**                    |
| **EV-S** | Synthetic fixtures modelled on Microsoft documentation                      | How CloudLedger handles a documented shape; **not** what Azure returns   |

A claim about Azure behaviour needs EV-P, EV-R or a cited Microsoft page. Until then it is
**NOT VERIFIED**, however many synthetic tests pass.

### I-12 Read-only access and secrets

- Provider code issues only reads (`AGENTS.md` rule 1). Nothing creates, modifies or deletes
  customer cloud resources.
- Connections use least-privilege read roles, and for Microsoft Graph least-privilege read
  permissions. Roles with write actions are refused. For Microsoft Graph this covers the application
  permissions Microsoft returns; what the check cannot see is stated beside its result (GR-10).
- Secrets never appear in logs, job events, messages, audit rows, exports or script output.
- Personal data from providers (for example Activity Log caller identities or directory names) is handled
  under [PRIVACY.md](./PRIVACY.md) and never copied into reports or audit evidence.

### I-13 Time and scope

- Provider event time, ingestion time and sync job time are kept separately.
- Every figure states its scope: organization, client, subscription, project, environment or
  resource.
- Every report section states its period ("from–to") or its effective time ("as of").
- Scope filters apply consistently, including to organization-level records.

## 2. Checklist for a new or changed module

Before a module is accepted (see [DEVELOPMENT_FRAMEWORK.md](./DEVELOPMENT_FRAMEWORK.md)):

1. Each shown value names its source kind (I-3) and its inputs (I-2).
2. Each value state in I-4 that can occur has a distinct rendering in the UI, reports and
   CSV, with a test.
3. Missing, unknown, unsupported and incomplete inputs have tests showing that no
   conclusion, resolution or deletion follows from them (I-5 to I-7).
4. Amounts are per currency, and estimates are labelled (I-8, I-9).
5. Provider fields the module relies on are listed in the provider contract register, with
   their evidence class.
6. Synthetic fixtures are labelled and isolated (I-11).

## 3. Open items

| Item                                                                                                                                                       | Owner                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Freshness thresholds: the former placeholders (26 hours per sync, 72 hours for costs) are replaced by the freshness contract below (C1-13, C1-16, CBD-22). | C1 owns the capability-specific freshness contracts; C6 owns consistent cross-module presentation (CBD-19) |
| HTTP 204 classification per endpoint                                                                                                                       | C1 (contract), C3 (costs)                                                                                  |
| Cost precision: Microsoft sources disagree (8 or 15 decimals); storage keeps 6                                                                             | C3                                                                                                         |
| Rule versions: rules record sources and a verification date but no version number                                                                          | C4 (see provider contract register §4)                                                                     |

**Cost read state (F-01, CBD-31).** Every cost surface (Dashboard tiles, daily spend and spend
by client; Clients and client details; a resource's Costs tab; Projects & Environments; Costs;
Budgets; the Cost and Executive reports; cost CSV exports) uses one cost read model
(`src/lib/domain/cost-read.ts`) for the scope shown (organization, client, connection,
subscription; project and environment scopes stand on the client's connections). It
distinguishes never read, failed, throttled (HTTP 429), partial, unavailable and complete
reads, stale complete reads and a failed latest attempt after a complete read. An empty result
is "None returned" only after a complete read of every connection in scope with every selected
subscription's cost history complete; otherwise the surface names the read state and never
shows zero, "no spend" or a free resource. Amounts of an incompletely read scope carry a note,
and their exports are marked partial. Currencies are never combined.

**Metric arrival (F-03, CBD-31).** Monitoring, the Operational health report and its export use
one definition (`metricArrival` in `src/lib/domain/health.ts`) for the resources CloudLedger
reads platform metrics for: not read yet, latest read failed or returned nothing usable, no
data points returned, stale (newest point older than the organization's `stale_after_hours`)
and recent, with an incomplete latest read noted. Resources outside the collection scope or in
a state that emits no metrics are excluded from the denominator. Missing or stale metrics say
nothing about health. Resource Health counts state how many resources Resource Health
reported on (F-07).

**Freshness contract (C1, approved CBD-22).** Freshness is evaluated per capability at read
time, from the time of that capability's last complete result, against the organization's
configurable `stale_after_hours`, at the time of evaluation. It does not depend on a running
worker or sync. A capability without a complete result is never stale and never zero, and is
shown by what happened (F-02, CBD-31): "Not read yet" when no synchronization read it (the
connect-time check is not a read); otherwise the latest attempt is named ("Partial read; data
from it is stored", "Latest read failed", "Latest read not permitted", or "No complete read
yet"), with the stored time of that attempt when one exists and never an invented one. An
unsupported capability is not applicable. Partial or failed
attempts do not refresh freshness. A subscription that was not read (for example Disabled)
makes the capability partial, and its stored data ages normally. Provider data latency sets
the coverage end ("data through"), which is completeness, not freshness. C1 owns the state
calculation; C6 owns its presentation on every downstream surface.
