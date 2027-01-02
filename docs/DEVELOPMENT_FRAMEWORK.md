# Development framework: phases, acceptance and finding ownership

> **Status: authoritative.** Approved by the owner on 2026-12-13 (CBD-18). This is the single
> source of truth for how CloudLedger is developed, verified and accepted: readiness levels,
> finding classification, the phase lifecycle, the roadmap C0–C10 with acceptance criteria,
> and which phase owns each open finding. It replaces the process sections of the local
> core-business roadmap and phase acceptance protocol (see §10).

## 1. Sources of truth

| Topic                                                        | Authoritative document                                                                                       |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Product-wide core business methodology                       | [CORE_BUSINESS_METHODOLOGY.md](./CORE_BUSINESS_METHODOLOGY.md)                                               |
| Data and recommendation integrity (binding)                  | [DATA_INTEGRITY_CONTRACT.md](./DATA_INTEGRITY_CONTRACT.md)                                                   |
| Azure provider contracts and documentation maintenance       | [AZURE_PROVIDER_CONTRACTS.md](./AZURE_PROVIDER_CONTRACTS.md)                                                 |
| Development methodology, phase acceptance, finding ownership | This document                                                                                                |
| Testing methodology                                          | [TESTING.md](./TESTING.md)                                                                                   |
| Release readiness                                            | [DEPLOYMENT_READINESS.md](./DEPLOYMENT_READINESS.md#release-readiness-register)                              |
| Feature specification                                        | [PRODUCT_SPECIFICATION.md](./PRODUCT_SPECIFICATION.md)                                                       |
| Requirement evidence                                         | [REQUIREMENTS_TRACEABILITY.md](./REQUIREMENTS_TRACEABILITY.md)                                               |
| Security model and rules                                     | [SECURITY.md](./SECURITY.md), [PRODUCT_CONTRACT.md](./PRODUCT_CONTRACT.md)                                   |
| Phase evidence, owner decisions, detailed finding registers  | `docs/audit/core-business/` (local only, never committed; contains tenant-specific evidence)                 |
| Release audit history                                        | `docs/audit/consolidated/` (historical, unchanged) and [remediation/](./remediation/REMEDIATION_PROGRESS.md) |

## 2. Four readiness levels

These are separate. Passing one never implies another.

| Level                           | Meaning                                                                                                       | Decided by                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **Local functional acceptance** | The application works as specified on preserved recorded data (EV-N) and labelled synthetic scenarios (EV-S)  | Claude runs it ([TESTING.md](./TESTING.md#functional-acceptance)); owner accepts the report |
| **Live Azure acceptance**       | The provider behaves as CloudLedger assumes, shown by a controlled live run                                   | Owner authorization per run; prerequisites in §5 (C1-B)                                     |
| **Phase completion**            | A phase met its pre-agreed acceptance criteria, passed independent verification and was accepted by the owner | Owner, after independent verification                                                       |
| **Production readiness**        | Every release-readiness gate is closed or accepted in writing                                                 | Owner, at C10 exit                                                                          |

**Merge readiness** is a property of a phase's pull request: a phase is merged only after
its completion is accepted and every pre-merge requirement in §6 is met.

## 3. Finding classification

Every finding is classified **once, at intake**, by whoever raises it, and the class is
confirmed by the owner when it matters for a gate.

| Class                             | Definition                                                                                                                                                                                                                                            | Blocks                                                            |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| **Mandatory safety blocker**      | Can cause a write to customer cloud resources, a credential or personal-data leak, a cross-tenant effect, or a false pass, "healthy" or "compliant" result that hides real exposure — **and is reachable** in the scope being accepted, merged or run | The current phase, merge or run. **Never waived or bypassed**     |
| **Functional correctness defect** | A feature does not do what is specified                                                                                                                                                                                                               | The owning phase's exit                                           |
| **Data accuracy defect**          | A wrong stored or shown value or verdict (for example a false fail or a wrong total) that is not a safety blocker                                                                                                                                     | The owning phase's exit                                           |
| **Future-phase finding**          | Belongs to a later phase's scope                                                                                                                                                                                                                      | Nothing now; recorded against that phase in §6                    |
| **Non-blocking limitation**       | A documented, acceptable constraint                                                                                                                                                                                                                   | Nothing; listed in [KNOWN_LIMITATIONS.md](./KNOWN_LIMITATIONS.md) |
| **Optional improvement**          | Useful but not required                                                                                                                                                                                                                               | Nothing; backlog                                                  |

**Reachability.** A finding is a safety blocker only if it can occur in the scope at hand,
shown with evidence (code path plus plausible input). An input Azure rejects at creation
time is normally a data accuracy defect, not a blocker. When reachability cannot be shown
either way, the finding is recorded as PLAUSIBLE and the owner decides.

**Intake rule.** A new finding outside the phase's acceptance criteria is classified and
recorded. It does **not** extend the phase, unless it is a safety blocker reachable within
the phase. Every newly discovered edge case is not automatically a blocker.

**Improvement scope** keeps the existing classes: Must-have V1, Should-have V1, V2 backlog.
Nothing in Should-have or V2 is implemented without owner approval.

## 4. Phase lifecycle

1. **Entry.** The owner approves the start. Dependencies are accepted. The phase's
   **acceptance criteria are written and approved before any implementation or review**,
   together with the scope of its independent review.
2. **Investigation.** The existing implementation, documents and evidence are reviewed.
   Findings are classified (§3). Every phase covers six dimensions: functional
   correctness, data accuracy, functional gaps, business value, security and reliability,
   performance and usability.
3. **Plan approval.** The owner approves the Must-have scope and any Should-have items.
4. **Implementation.**
   - **One branch and one draft pull request per phase.**
   - A regression test for every fix. CI green on the head commit.
   - No merge without explicit owner approval. Auto-fix stays off; auto-merge is never
     enabled.
   - No parallel implementation workstreams without owner approval.
5. **Functional acceptance by Claude:** browser walkthroughs, database validation, business
   accuracy checks and before/after comparisons, per [TESTING.md](./TESTING.md#functional-acceptance).
   This is evidence, **not independent verification**.
6. **Owner validation,** where applicable, against a written checklist.
7. **Independent verification (Codex), mandatory for C1–C8,** within the permitted review
   scope: sanitized inputs only; no credentials, no live Azure, no hosted Supabase;
   read-only unless the owner authorizes otherwise. The reviewer checks the pre-agreed
   acceptance criteria, classifies every finding (§3) with its evidence and reachability,
   and records anything it could not establish as NOT VERIFIED. Codex does not review its
   own fixes; Claude does not mark a Codex finding resolved without re-verification.
8. **Remediation.** **Two remediation rounds** (fix, then independent re-verification) are
   the normal limit. A further round needs an explicit owner decision. A remaining
   mandatory safety blocker keeps the phase, merge or run blocked: it is never waived or
   bypassed, so the owner chooses between a further round and narrowing the scope so the
   blocker is not reachable.
9. **Exit.** A completion report shows evidence against each acceptance criterion. The
   owner gives explicit acceptance. **The next phase never starts automatically.**
10. **Reopening.** A closed phase reopens only for a reachable safety blocker or a
    regression caused by later work.

## 5. Roadmap C0–C10

Revised on 2026-12-14 for the V1 product contract ([PRODUCT_CONTRACT.md](./PRODUCT_CONTRACT.md),
CBD-28): Microsoft provides the technical intelligence; CloudLedger provides organization,
visibility and workflow. The project is not restarted; C0 and the C1 synchronization work stay
valid.

| Phase | Name                                                                                                                                                                                                                                                                     | Depends on                     | Live Azure                                                                             | Status (2026-12-22)                                                                                                                        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| C0    | Consolidation and environment stabilization                                                                                                                                                                                                                              | —                              | No                                                                                     | Closed (CBD-11)                                                                                                                            |
| C0.3  | Product scope and Microsoft source-of-truth alignment                                                                                                                                                                                                                    | C0                             | No                                                                                     | Decisions approved (CBD-28)                                                                                                                |
| C1    | Azure integration and synchronization, including the product simplification S0–S5 (CloudLedger security rules, recommendation rules, posture, forecast, anomalies and scores retired; Secure Score and controls added; Resource Health for every type Microsoft returns) | C0, C0.3                       | C1-B only                                                                              | Closed 2026-12-20 by owner acceptance, PR #54 merged. Live-provider limitations accepted and open (`docs/remediation/C1-B3.md#c1-closure`) |
| C2    | Inventory and infrastructure: relationships and history, **Resource Graph change history** (P-20)                                                                                                                                                                        | C1                             | Little                                                                                 | Accepted 2026-12-22 with documented non-blocking limitations (PR #55; `docs/progress/C1_C6_CLOSURE.md`)                                    |
| C3    | FinOps: actual costs, internal budgets, **Cost Management Forecast** (P-21)                                                                                                                                                                                              | C1                             | Little (fixtures preferred)                                                            | Accepted 2026-12-22 with documented non-blocking limitations (PR #55; `docs/progress/C1_C6_CLOSURE.md`)                                    |
| C4    | Microsoft security and recommendations display: Defender assessments, Secure Score, Advisor, **Defender plan coverage** (P-22)                                                                                                                                           | C1                             | Little                                                                                 | Accepted 2026-12-22 with documented non-blocking limitations (PR #55; `docs/progress/C1_C6_CLOSURE.md`)                                    |
| C5    | Governance and operations: customer governance requirements, **Azure Policy compliance through Resource Graph** (P-23), Resource and Service Health                                                                                                                      | C1, C2                         | Little                                                                                 | Accepted 2026-12-22 with documented non-blocking limitations (PR #55; `docs/progress/C1_C6_CLOSURE.md`)                                    |
| C6    | Cross-module consistency and reporting                                                                                                                                                                                                                                   | C2–C5                          | No                                                                                     | Accepted 2026-12-22 with documented non-blocking limitations (PR #55; `docs/progress/C1_C6_CLOSURE.md`)                                    |
| C7    | UI/UX professionalization                                                                                                                                                                                                                                                | C3–C6                          | No                                                                                     | C7.1 (responsiveness) in owner review; the rest not started, input in `docs/progress/UI_UX_BACKLOG.md`                                     |
| C8    | Final independent verification                                                                                                                                                                                                                                           | C1–C7                          | If a subscription is available; otherwise recorded evidence with the limitation stated | Not started                                                                                                                                |
| C9    | Code walkthrough and architecture review                                                                                                                                                                                                                                 | C8                             | No                                                                                     | Not started; scope approved at entry                                                                                                       |
| C10   | Hosting, CI/CD and release                                                                                                                                                                                                                                               | C9; release-readiness register | Release verification, if authorized                                                    | Not started; scope approved at entry                                                                                                       |

Each new Microsoft integration (P-20 to P-23) starts with its provider contract in
[AZURE_PROVIDER_CONTRACTS.md](./AZURE_PROVIDER_CONTRACTS.md): official documentation and the
date it was verified, API version, method, scopes, permissions, licensing and cost,
pagination, throttling, response semantics, supported types, freshness, retention, and partial
and unavailable states. Anything the documentation does not settle is NOT VERIFIED, with the
evidence needed. Each is then implemented and verified within its phase, and does not block
C1 acceptance.

C2–C6 were authorized on 2026-12-20 as one continuous cycle on `feature/c2-c6-azure-expansion`
(owner decisions OD-AZ-01..18 in `docs/analysis/azure-api-coverage/`); the resume point and
findings are in `docs/progress/C2_C6_TRACKER.md`. The real Azure acceptance was run on 2026-12-22
with owner authorization, and the owner accepted the Business Core with documented limitations
([C1_C6_CLOSURE.md](./progress/C1_C6_CLOSURE.md)). The Azure Portal comparison and the capabilities
for which Microsoft returned no data stay open.

Phases run one at a time unless the owner approves otherwise. (The earlier note that C2, C3
and C4 may run in parallel is superseded by this rule.)

### Acceptance criteria per phase

These summaries are the baseline. Each phase's entry step refines them into numbered,
testable criteria before work starts.

**C1 — Azure integration and synchronization** is accepted in two parts.

- **C1-A, local functional acceptance.**
  - Every module page shows the preserved normalized Azure evidence (EV-N) consistently with
    the database, with correct value states (integrity contract I-4 to I-7), scope,
    currency and freshness labels.
  - Labelled synthetic scenarios (EV-S) on the isolated stack show the documented
    behaviour: retry after 429, partial reads, unknown states, metrics alignment, no
    deletion or resolution from incomplete reads.
  - No change to the development database other than the authorized acceptance identity.
  - A report with expected and observed results, evidence class and outcome for each check.
- **C1-B, controlled live Azure acceptance**, only after every prerequisite holds:
  1. no reachable mandatory safety blocker (CX-VREM-F-03 corrected and independently checked);
  2. written per-run authorization (date, roles, secret expiry, budget ceiling, rollback
     owner);
  3. V-EXT-1 approvals for the tenant and subscription;
  4. CI green on the run's head commit;
  5. OD-C1-1 (no live requests) and OD-C1-2 (worker stopped) lifted **for that run only**, by
     owner record;
  6. scoped worker conditions and a fresh database baseline;
  7. an **active** subscription. The current lab subscription is Disabled and is not to be
     reactivated, upgraded or transferred.
- **C1 completion** needs C1-A and C1-B accepted (C1-B remains mandatory, CBD-19), CB-15 and CB-16 resolved or accepted on sufficient
  reconciliation evidence, independent verification of the complete phase, and owner
  acceptance. **Passing C1-A alone never makes C1 complete, live-verified or merge-ready.**
- **C1 closure (owner decision, 2026-12-20).** The owner accepted C1 for closure and merge
  on the recorded evidence and explicitly accepted the remaining live-provider coverage
  limitations as open, not as met: successful live cost ingestion and financial acceptance;
  populated live Defender, Secure Score and Resource Health data; real Azure Identity token
  refresh; per-organization queue fairness (observation). They stay open for future targeted
  verification (`docs/remediation/C1-B3.md#c1-closure`).
- **C1 merge** additionally needs F-12 (repeat-sync false deletion or resolution) and
  CX-VREM-F-03 corrected, because merging enables repeat syncs on real connections.

**C2 — Inventory.** Every recorded resource, tag and relationship is present or its absence
is explained; no invented relationships; denominators explained; resources without
properties shown as incomplete. Resource Graph change history (P-20) shown separately from
CloudLedger-observed differences, Activity Log events and audit events, with its documented
retention; no inferred change attribution.

**C3 — FinOps.** Every value state renders distinctly in KPI, table, chart, report and CSV;
order-independent formatting; budget utilization matches hand calculations to the cent; a
documented precision decision. The Cost Management Forecast (P-21) is shown as a Microsoft
estimate, never as actual cost and never mixed into actual totals.

**C4 — Microsoft security and recommendations.** Defender assessments, Secure Score and its
controls, and Advisor recommendations match recorded portal evidence with their original
meaning, state and severity or impact ("not provided" where Microsoft omits it); every
Microsoft item shown once per provider identity; no CloudLedger verdict, score or estimate;
Advisor savings shown per recommendation at Microsoft's precision with currency, period and
limitations, and no aggregate of savings estimates on any surface (OD-C03-15 as amended).
Defender plan coverage (P-22) explains absent Defender data without implying a verdict.

**C5 — Governance and operations.** Customer governance indicators reproducible, with visible
definitions and denominators, labelled as the organization's own; Azure Policy compliance
(P-23) shown as Microsoft's, never combined with customer results into a score; Resource
Health in Microsoft's own states for every type it returns.

**C6 — Cross-module and reporting.** No unexplained difference between surfaces for a fixed
scope and time; each report section shows its period and scope; each of the eight
notification categories has a working producer; audit semantics per CBD-05.

**C7 — UI/UX.** Every value state distinguishable without colour alone; no development
overlay errors in a scripted session; readable audit and change history; accessibility
checks pass. The [global data-state requirement](./progress/UI_UX_BACKLOG.md#global-c7-acceptance-requirement)
(owner decision, 2026-12-22) holds in all modules (19 with Identity), reports, print views and exports, and O-3 is
fixed early in the phase.

**C8 — Final independent verification.** An integrated independent review of C1–C7 and the
complete product scope; every high finding verified fixed or accepted in writing; no open
"never fabricate" violation; release readiness updated.

**C9 — Code walkthrough and architecture review.** A structured walkthrough of the codebase
with the owner: architecture and module boundaries, maintainability, dead code, test
quality, documentation accuracy. Findings are classified (§3). Any change introduced in C9
gets appropriate targeted re-verification of the C8 conclusions it touches (CBD-19).

**C10 — Hosting, CI/CD and release.** Production hosting and worker deployment, production
email, secrets management, deployment pipeline, mandatory provider documentation review
before release, and every release-readiness gate closed or accepted in writing. Any change
introduced in C10 gets appropriate targeted re-verification (CBD-19). Mandatory C10 acceptance
gates carried from C1 (CBD-24): synchronization-state queries verified at production scale, and
row-level security validated on the deployed database (CX-C1-R-04 residuals). The database migration
and the matching worker are released together
([compatibility requirement](./DEPLOYMENT_READINESS.md#migration-and-worker-compatibility)).

## 6. Finding ownership

Each open item has exactly one owning phase. Detailed registers stay in the local audit
folders; identifiers here match them.

| Phase   | Owned items                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **C1**  | CB-10 to CB-14, CB-70, CB-71 (remediated on PR #54; independent verification open); **CB-15, CB-16 (open; need reconciliation evidence)**; SYN-01 to SYN-15; **F-12 / CX-VREM2-01/02 (mandatory before merge)**; **CX-VREM-F-03 (safety blocker; approved minimal correction, not yet implemented; before C1-B and merge)**; F-240 (implemented; verification partly met); CX-VREM-F-04 (optional)                                                                                                                               |
| **C2**  | CB-20 to CB-24; INV-01 to INV-12; normalization of resources returned without properties (root cause of F-03 beyond the VM rule)                                                                                                                                                                                                                                                                                                                                                                                                 |
| **C3**  | CB-30 to CB-35; FIN-01 to FIN-14; F-504 / CX-VREM2-03 (late cost corrections); F-24 / CX-VREM3-01 (zero over partly covered subscriptions); F-170 / CX-VREM3-03; savings presentation review (individual Advisor estimates only, no aggregate; OD-C03-15 as amended); cost precision decision                                                                                                                                                                                                                                    |
| **C4**  | CB-40 to CB-46; SEC-01 to SEC-11; **F-08 full 20-rule Microsoft source review** (release gate preserved; the 20 rules are retired by OD-C03-02, and F-08 closes only on independent evidence that no CloudLedger rule verdict remains, with owner acceptance); CX-VREM-F-01 and F-02 (NSG input validation); R2-01a (broader public-source evaluation; current documented rule scope preserved); R2-01d (combined partial denies); rule-by-rule reconciliation; rule versions — all subject to the mandatory safety requirements |
| **C5**  | CB-50 to CB-52; GOV-01 to GOV-07; monitoring and health views                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **C6**  | CB-60 to CB-67; REP-01 to REP-13; NOT-01 to NOT-03; AUD-01 to AUD-04; F-103 / CX-VREM4-05 (dashboard posture provenance)                                                                                                                                                                                                                                                                                                                                                                                                         |
| **C7**  | CB-03, CB-21, CB-23, CB-32 (chart), CB-40 (presentation), CB-51 (labels), CB-62, CB-64, CB-70; display of unknown, unavailable and "unrecorded basis" states; B6 accessibility and visual items; O-1, O-2, O-3, LIM-POLICY-ID, CX-C2C6-R-01 and UX-FORECAST-TEXT (`docs/progress/UI_UX_BACKLOG.md`)                                                                                                                                                                                                                              |
| **C8**  | Independent verification of every CB finding, the B1–B6 backlog, R1–R7 and the V-REM residuals; R2-04 (fail-closed E2E build manifest; limitation); F-263 and F-264 (vendor)                                                                                                                                                                                                                                                                                                                                                     |
| **C9**  | Architecture and code-quality findings raised in the walkthrough                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **C10** | Release-readiness register items without another owner: B5 (hosting, worker deployment, production email), deployment checklist, legal drafts, load testing (F-530)                                                                                                                                                                                                                                                                                                                                                              |

C1 completion plan additions (CBD-21, CBD-22): **C1** also owns C1-13 (time-based staleness,
resolved before C1-B and merge), C1-14 (Disabled or excluded subscription read as complete),
C1-15 (metrics collection scope, per-resource collection state and the Metrics-tab reason) and
C1-16 (the capability freshness contract). **C5** owns the remaining monitoring presentation
(C1A-05 beyond the Metrics-tab reason). **C6** owns consistent freshness presentation on every
downstream surface, consuming the C1 freshness state, and C1-A findings C1A-14 and C1A-16 to
C1A-21.

Items that gate production but need work in more than one phase are tracked on the
[release-readiness register](./DEPLOYMENT_READINESS.md#release-readiness-register): OD-02,
V-EXT-1, V-EXT-2 / F-155, multi-worker fencing (F-253, F-501, F-290) and F-401.

## 7. Mandatory gates (never waived)

- Read-only cloud access; tenant isolation by RLS; encrypted credentials; demo isolation;
  the integrity contract.
- No live Azure request without a written per-run authorization; OD-C1-1 and OD-C1-2 stay
  in force until lifted for a specific run.
- Preserved test data (OD-C1-4, OD-17): no reset or deletion of existing data.
- OD-02, F-08, V-EXT-1, V-EXT-2, the B1–B6 and R1–R7 verification backlogs, and the owner-run
  checks excluded from automated review.
- Independent verification of C1–C8. Claude's own tests are never counted as independent
  verification.
- No safeguard weakened and no test skipped to obtain green CI.
- No merge, deployment or next phase without explicit owner approval.

## 8. Product evolution backlog (V2)

Not scheduled; each item needs an owner decision.

- Other cloud providers.
- Desired-state (infrastructure as code) drift.
- Azure Budgets, Cost Management alerts, reservations and savings plans (CBD-28).
- Defender security alerts and Defender regulatory compliance (CBD-28); Log Analytics.
- Resource Graph quota-header pacing (C1-BL-03).
- A non-blocking test that reports stale provider references or rule verification dates.

## 9. Current open owner decisions

| Decision                                                               | Needed before |
| ---------------------------------------------------------------------- | ------------- |
| An active lab subscription, its roles and budget, for C1-B.2 (OD-7)    | C1-B.2        |
| Per-run authorization for each C1-B run (C1-B.1, C1-B.2)               | Each C1-B run |
| Whether independent verification applies to C9 and C10 as whole phases | C9 entry      |

Decided on 2026-12-13 (CBD-21, CBD-22): C1-A accepted as completed local functional
acceptance with documented findings. The C1 completion plan and its bounded remediation round
R1 are approved. One configurable organization-level freshness threshold is evaluated
independently for each capability and is the authoritative user-facing freshness semantics.
C1-13 is resolved before C1-B and merge. The Disabled-subscription scenario C1-B.1 is accepted
in principle as an exception to the active-subscription prerequisite, for that scenario only;
it authorizes no live run. Active-subscription acceptance (C1-B.2) stays mandatory.

Decided on 2026-12-13 (CBD-19): C1-B remains a mandatory live acceptance requirement for
C1 completion; C1 owns capability-specific freshness contracts and C6 owns their consistent
presentation across modules; the C1-A plan, the acceptance identity (Viewer in the Manual
Testing organization), use and reset of the disposable test stack, and local CSV downloads
are approved.

## 10. Superseded guidance

Historical records are kept unchanged except for a banner pointing here.

| Earlier guidance (local only unless noted)                                  | Status                                                                                                              |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `04_PHASE_ROADMAP.md` (C0–C8): process, improvement classes, parallel C2–C4 | Process superseded by §3–§5. Its per-phase validation strategies stay valid as input to each phase's entry criteria |
| `10_PHASE_ACCEPTANCE_PROTOCOL.md`: lifecycle and Codex review rules         | Superseded by §4. Its evidence rules are carried into the integrity contract (I-11)                                 |
| `03_DATA_ACCURACY_CONTRACT.md` and CBD-06                                   | Superseded by [DATA_INTEGRITY_CONTRACT.md](./DATA_INTEGRITY_CONTRACT.md); §2a refinements carried over              |
| `C1/02_AZURE_PROVIDER_CONTRACTS.md`                                         | Summarized in [AZURE_PROVIDER_CONTRACTS.md](./AZURE_PROVIDER_CONTRACTS.md); remains the detailed evidence           |
| "One focused branch and draft PR per coherent change"                       | Replaced by one branch and one draft PR per phase                                                                   |
| CBD-17d finding categories (five)                                           | Extended to the six classes in §3 (functional correctness added)                                                    |
| `docs/audit/consolidated/` readiness verdicts (committed)                   | Historical. Current readiness is §2 and the release-readiness register                                              |
