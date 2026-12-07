> **AUDIT INCOMPLETE — CONSOLIDATED REGISTER (Claude consolidation, 2026-12-07).** Audited commit `0878430a60d197a721809aa51f391bb30bdaa59c`. This register indexes every finding raised by audit rounds 1–3 and every focused Codex sub-session up to the stop at 2026-12-07 08:40 CEST. The original finding texts are unchanged in their source files; this register only classifies, deduplicates and assigns batches. Where this register's wording differs from a source file, the source file is authoritative for evidence and reproduction.

# Consolidated findings register

## Classification vocabulary

| Class | Meaning |
|---|---|
| **Confirmed defect** | Reproduced by an independent test, probe or exact source/contract trace recorded in the source file. Live Azure occurrence may still be unverified (stated per row). |
| **Unverified concern** | Source-level gap with a plausible impact, not yet reproduced at runtime. Needs the verification listed in [03_VERIFICATION_BACKLOG.md](03_VERIFICATION_BACKLOG.md) before it is treated as a defect. |
| **Duplicate** | Same root cause as another ID; merged into the canonical ID shown. The duplicate's text and evidence remain valid supporting evidence. |
| **Release gate** | Acceptance condition, not a severity-counted defect (F-08). |
| **Observation** | Recorded in a session report or evidence but never filed as a finding (IDs `O-xx`, assigned by this consolidation). |
| **Accepted limitation / external blocker** | Not a product defect; see section "Limitations and external blockers". |

Batches: **B1** security and data integrity · **B2** Azure integration and synchronization · **B3** FinOps and domain engines · **B4** Microsoft rule compliance · **B5** missing and incomplete functionality · **B6** UI/UX, accessibility and performance. Details in [02_REMEDIATION_PLAN.md](02_REMEDIATION_PLAN.md).

Source abbreviations: **BL** = [`13_REMEDIATION_BACKLOG.md`](../13_REMEDIATION_BACKLOG.md) (rounds 1–3); `sX` = `../sessions/sX/FINDINGS.md`.

## 1. Counts

| | High | Medium | Low | Total |
|---|---|---|---|---|
| **Unique confirmed defects** | **35** | **28** | **4** | **67** |
| Unverified concerns | 1 (potential) | 4 | 1 | 6 |
| Duplicates (merged) | | | | 3 |
| Release gate | | | | 1 (F-08) |
| **Finding IDs issued** | | | | **77** |
| Observations not filed as findings | | | | 6 (O-01–O-06) |
| Requirement gaps without a finding ID | | | | 8 (G-01–G-08) |

No confirmed defect is rated Critical. That is not evidence that none exists: the security review, requirements traceability and functional matrix are incomplete (see [03_VERIFICATION_BACKLOG.md](03_VERIFICATION_BACKLOG.md)).

Per batch (unique confirmed, High/Medium/Low): **B1** 11/6/0 · **B2** 8/8/0 · **B3** 8/4/3 · **B4** 8/3/0 · **B5** 0/4/1 · **B6** 0/3/0 — plus the F-08 gate in B4. All six unverified concerns are in B1. (F-402 and F-531 sit in B3 because they are report-completeness defects.)

## 2. Register

### B1 — Security and data integrity

| ID | Title | Sev. | Class | Release-blocking | Source | Consolidation notes |
|---|---|---|---|---|---|---|
| F-09 | Members can forge selected audit events | Medium | Confirmed | Security gate | BL | Addendum s2-3: audit record can reference a client of another organization (RPC does not bind client to `p_org`). |
| F-10 | Concurrent last-owner race leaves organization ownerless | High | Confirmed | Yes | BL | — |
| F-20 | Environment budgets accept cross-tenant scope references | High | Confirmed | Yes | BL | Independently reproduced (s2-3); 10 other FK pairs rejected correctly. |
| F-21 | Failed invitation attempts do not count against the rate limit | Medium | Confirmed | Before production | BL | — |
| F-22 | One tenant can abort global retention/scheduler via settings | High | Confirmed | Yes | BL | — |
| F-155 | Admin-consent callback binds a browser-supplied Azure tenant without proving authority over it | High | Confirmed (mocked boundary; cross-tenant read not live-tested) | Yes | s1b-3 | Runtime re-test blocked by OpenAI safety filter; owner-run test required. |
| F-201 | Stale key rotation overwrites a replacement or restores a revoked credential | High | Confirmed | Yes | s2-2 | — |
| F-202 | Running sync reactivates a revoked connection | High | Confirmed | Yes | s2-2 | Shares fencing fix with F-501/F-253. |
| F-203 | Former members keep reading/deleting their org-scoped saved views and preferences | High | Confirmed | Yes | s2-3 | — |
| F-240 | Provider/worker errors reach logs, job events and connection status unsanitized | High | Confirmed (synthetic canary) | Yes | s2-4 | Addenda s2-6: demo-seed error logging, thrown cleanup errors, worker backoff stderr. |
| F-241 | CSV formula guard omits line-feed and full-width prefixes | Medium | Confirmed (bytes); spreadsheet execution unverified | Resolve or accept | s2-4 | Spreadsheet matrix is owner-run. |
| F-253 | Worker periodic heartbeat request is never executed | High | Confirmed | Yes | s2-6 | Distinct root cause from F-501 but same remediation workstream. Addenda: failure handling, retry timing. |
| F-254 | Connection actions report success/clean-up despite failed DB writes | Medium | Confirmed (mocked) | Resolve or accept | s2-6 | Addenda: thrown cleanup, zero-row cleanup. |
| F-255 | Failed demo seeding can leave a partially populated workspace | Medium | Confirmed (mocked) | No | s2-6 | Addendum: all 35 reached writes × error/throw. |
| F-401 | Auth forms submit passwords in URL query strings before hydration / without JS | High | Confirmed | Yes | s4 | Reset-password form has the same pattern (not separately reproduced). |
| F-403 | Report generation proceeds without its audit event | Medium | Confirmed | Yes (audit contract) | s4 | — |
| F-501 | Recovered sync job is not fenced from its former worker | High | Confirmed (runtime, disposable DB) | Yes | s5 | Canonical for F-290. |
| F-290 | Recovered sync jobs have no fencing against the original worker | — | **Duplicate → F-501** | — | s2-10 | s2-10 itself marked it superseded; adds same-worker-ID and stale-progress regression cases. |
| F-242 | Credential actions have an authorization check-to-use window | High (potential) | Unverified | If immediate revocation required | s2-4 | Addendum s2-6: control-flow ordering confirmed by mock; real interleaving owner-run. Needs a policy decision. |
| F-243 | Finding/recommendation assignees not constrained to the organization | Medium | Unverified | Resolve before accepting tenant integrity | s2-5 | — |
| F-263 | Next.js bundles a `ws` copy matching an affected upstream version | Medium | Unverified | Conditional | s2-7 | Fix depends on upstream Next release. |
| F-264 | Next.js bundles Picomatch generating advisory-affected regexes | Low | Unverified | No | s2-7 | Only trusted configuration patterns traced so far. |
| F-270 | Governance `updated_by` and invitation `accepted_by` accept caller-supplied identities | Medium | Unverified | No (attribution integrity) | s2-8 | Canonical for F-280. Owner-run SQL: `s2-9/evidence/owner-run-diagnostics.sql`. |
| F-280 | Governance updater and invitation acceptor can be unrelated accounts | — | **Duplicate → F-270** | — | s2-9 | Recorded as duplicate by s2-8. |
| F-271 | Connection INSERT accepts caller-supplied validation/credential timestamps | Medium | Unverified | No | s2-8 | Owner-run SQL: `s2-8/evidence/connection-owner-diagnostic.sql`. |

### B2 — Azure integration and synchronization

| ID | Title | Sev. | Class | Release-blocking | Source | Consolidation notes |
|---|---|---|---|---|---|---|
| F-01 | Cost query sends six group-bys; documented limit is two | High | Confirmed (contract); live response unverified | Yes | BL | Addendum s1b-5: dimension availability is billing-scope dependent. |
| F-02 | Incomplete/malformed cost result can prune valid history | High | Confirmed | Yes | BL | Addenda: s1b-2 (200-page cap returns plain array), s5-2 (cost-page-cap repeat). |
| F-03 | Missing cost amount coerced to zero | High | Confirmed | Yes | BL | — |
| F-07 | Missing provider properties given default meanings | High | Confirmed | Yes | BL | Addenda: s1a (normalizer creates `identity.type: None`), s1b-5 (ARG properties provider-specific). Feeds B4 rules. |
| F-12 | Partial Resource Graph snapshots cause false deletion | High | Confirmed | Yes | BL | Addenda broaden impact: s1b-2 (Defender findings and Advisor items falsely resolved; health stamped fresh), s1b-3 (HealthResources covers VMs only), s1b-5 (silent partial RBAC results). |
| F-150 | GET pagination stops with continuation outstanding and reports success | Medium | Confirmed | Yes (activity completeness) | s1b | — |
| F-151 | Retry-After capped at 60 s; Consumption retry header ignored | Medium | Confirmed | No | s1b | Addendum s1b-3: `x-ms-ratelimit-microsoft.consumption-retry-after` ignored. |
| F-152 | Activity sync discards state-changing `/action` events | Medium | Confirmed (source) | Yes, subject to scope decision | s1b | — |
| F-156 | Cost Query HTTP 204 misclassified as JSON error | Medium | Confirmed (contract + trace) | No | s1b-6 | Runtime test deferred to remediation (owner prohibited further transport probes). |
| F-185 | Advisor `recommendationStatus` ignored on import | Medium | Confirmed | Yes, subject to scope decision | s1b-5 | — |
| F-186 | Metric-level errors and partial collection reported as available | Medium | Confirmed | Yes | s1b-5 | Related to (not duplicate of) F-153. |
| F-188 | Defender failure hidden behind a successful security capability | Medium | Confirmed | Yes | s1b-5 | — |
| F-256 | Resource Graph pagination can loop without progress | Medium | Confirmed (mock) | No | s2-6 | — |
| F-503 | One failed subscription reported as successful cost sync | High | Confirmed (runtime) | Yes | s5 | — |
| F-504 | Partial initial sync permanently skips older cost history | High | Confirmed (runtime) | Yes | s5-2 | — |
| F-505 | Failed change-history write leaves new baseline without its event | High | Confirmed (runtime) | Yes | s5-2 | Addendum s5-2: multi-chunk failure loses 200 of 201 events. |

### B3 — FinOps and domain engines

| ID | Title | Sev. | Class | Release-blocking | Source | Consolidation notes |
|---|---|---|---|---|---|---|
| F-06 | Savings use unsupported fixed multipliers; overlapping savings summed | High | Confirmed | Yes | BL | Addenda: s1b (Advisor catalog), s1b-4 (overlapping rightsizing + reservation). |
| F-13 | Genuine zero-cost days treated as missing | High | Confirmed | Yes | BL | Addendum s5-3: `tests/unit/domain/costs.test.ts:61,:89` assert the defect. |
| F-24 | Missing cost days become zeros in charts and forecasts | High | Confirmed | Yes | BL | Addendum s5-3: `costs.test.ts:30` asserts the defect. Reproduced again by s5. |
| F-153 | Missing/failed metrics auto-complete rightsizing recommendations | **High** (consolidated) | Confirmed | Yes | s1b-2 | Canonical for F-507. Severity raised from Medium to High because F-507 reproduced it end-to-end with the real worker. |
| F-507 | Partial metric failures falsely resolve recommendations | — | **Duplicate → F-153** | — | s5-2 | Runtime proof for F-153. |
| F-154 | Estimated/incomplete cost presented as "actual billed" | Medium | Confirmed | No (financial acceptance) | s1b-2 | Addendum s1b-5: offer-specific caveats. |
| F-170 | Advisor merge drops its action and mismatches the savings basis | Medium | Confirmed | Yes | s1b-4 | `recommendations.test.ts:157` does not assert action/assumption preservation. |
| F-187 | Application Gateway successful requests charted as generic "Requests" | Low | Confirmed | No | s1b-5 | — |
| F-402 | Inventory exports and reports silently stop at 5,000 resources | High | Confirmed (runtime) | Yes | s4 | Addendum s5-3: 16,667-resource fixture, health report shows 5,000 unknown. |
| F-502 | Cost queries silently truncate at the 1,000-row Data API cap | High | Confirmed (runtime) | Yes | s5 | — |
| F-506 | Recommendation silently drops one currency of a resource's cost | High | Confirmed (runtime) | Yes | s5-2 | — |
| F-508 | Failed recommendation-history insert not recovered on retry | Medium | Confirmed (runtime) | No | s5-2 | Same transactional pattern as F-505. |
| F-509 | Automatic recommendation transitions recorded twice | Low | Confirmed (runtime) | No | s5-2 | — |
| F-510 | Seven same-day metric points counted as seven days | Medium | Confirmed (runtime) | No | s5-2 | — |
| F-511 | Demo cost aggregation loses micro-units at large totals | Low | Confirmed | No | s5-2 | — |
| F-531 | Optimization report omits recommendations beyond the 1,000-row cap | High | Confirmed (runtime) | Yes | s5-3 | Same fix pattern as F-402/F-502. |

### B4 — Microsoft rule compliance (and the F-08 gate)

| ID | Title | Sev. | Class | Release-blocking | Source | Consolidation notes |
|---|---|---|---|---|---|---|
| F-08 | Microsoft source attribution and rule-by-rule review incomplete | Gate | Release gate | Yes (gate) | BL | Security part: all 20 rules cataloged × 16 points (s1a-2 REPORT); **no rule can ship as-is**. Addenda: s1b (unattached-disk ASR exception), s1b-2 (demo App Service zone wording), s1b-4 (policy-origin labelling, synthetic provider labels). |
| F-04 | NSG plural source prefix falsely passes | High | Confirmed | Yes | BL | Addenda s1a, s1a-2 (priority, WinRM ports). |
| F-05 | Absent/null Key Vault purge protection reported as disabled | High | Confirmed | Yes | BL | Addendum s1a: null without soft-delete also fails. |
| F-11 | SQL TLS `None` misreported as allowing outdated TLS | High | Confirmed | Yes | BL | Addendum s1a. |
| F-15 | Several checks lack a live evidence collection path | Medium | Confirmed | Must not be advertised | BL | Addenda s1a, s1a-2 (official SQL firewall child shape would falsely pass). |
| F-19 | Null evidence produces passing checks | High | Confirmed | Yes | BL | Addendum s1a: expands to 12 rules + AKS `[null]` range; s1a-2: storage TLS null semantics. |
| F-25 | Role guidance recommends roles with non-read actions | Medium | Confirmed | F-08 gate | BL | Addenda: s1b (Cost Management Reader also grants `Microsoft.Support/*`), s1b-4 (demo prescribes Security Reader). |
| F-26 | Missing AKS private-cluster evidence asserted as public | High | Confirmed | Yes | BL | Addenda s1a, s1a-2. |
| F-101 | Incomplete VM network evidence can resolve a public-IP finding | High | Confirmed | Yes | s1a | — |
| F-102 | Unmatched accepted findings credit unrelated posture failures | High | Confirmed | Yes | s1a | — |
| F-103 | Posture provenance and missing connections disappear from populated views | Medium | Confirmed | Yes (product acceptance) | s1a | — |
| F-104 | Storage network rule ignores Network Security Perimeter | High | Confirmed | Yes (or deactivate) | s1a-2 | — |

### B5 — Missing and incomplete functionality

| ID | Title | Sev. | Class | Release-blocking | Source | Consolidation notes |
|---|---|---|---|---|---|---|
| F-14 | Monitoring page claims Azure Service Health ingestion | Medium | Confirmed | Must not advertise | BL | — |
| F-17 | Inventory saved views and column selection absent | Medium | Confirmed | Product decision | BL | — |
| F-18 | Map scopes and interactions incomplete | Medium | Confirmed | Product decision | BL | — |
| F-404 | Reports lack subscription/project/environment scopes | Medium | Confirmed | Product decision | s4 | — |
| F-375 | Hosting docs promise no per-visitor demo cost | Low | Confirmed | No | s3d | — |
| G-01 – G-08 | Requirement gaps without finding IDs | — | See section 4 | — | 02_REQUIREMENTS_AUDIT | — |

### B6 — UI/UX, accessibility and performance

| ID | Title | Sev. | Class | Release-blocking | Source | Consolidation notes |
|---|---|---|---|---|---|---|
| F-16 | Accessibility defects in shared controls and status colours | Medium | Confirmed (axe) | Public release | BL | S4 styled re-measurement invalid (environment); earlier styled evidence stands. |
| F-23 | Authenticated header overflows at 390 px | Medium | Confirmed | Mobile acceptance | BL | — |
| F-530 | Cost summaries time out (PostgreSQL 57014) on a 166,667-row year | Medium | Confirmed (runtime) | No (scale-dependent) | s5-3 | Generic plan does 166,667 `can_view_client` checks; RLS must remain enforced. |

## 3. Observations not filed as findings (assigned here)

| ID | Observation | Class | Batch | Where recorded |
|---|---|---|---|---|
| O-01 | `sync_job_events`, `budget_alerts`, `resource_changes` reference organization and parent (job/budget) through independent FKs; a rolled-back privileged probe stored an event whose organization differs from its job's. RLS reads through the job while retention filters by the event's organization. Writers are service-only. | Unverified concern (hardening) | B1 | `sessions/s5-3/REPORT.md:82`, `evidence/parent-scope.sql`; `sessions/s2-5/REPORT.md:23`; `sessions/s2-9/REPORT.md:15` |
| O-02 | Auth proxy builds new redirect responses without copying refreshed session cookies; effect on expiry/refresh unverified. | Unverified concern | B1 | `sessions/s2-4/STATUS.md` item 6; `sessions/s2-6/REPORT.md` |
| O-03 | Route-render matrix shows unresolved outcomes (`H?`: heading missing or timeout) for the restricted-client user on `/app/recommendations`, `/app/governance`, `/app/connections`, and for engineer/viewer on `/app/audit`. May be a test-timing artefact or a real failure. | Unverified (needs re-run) | B6 | `sessions/s4/REPORT.md` route matrix |
| O-04 | 13 React Flow parent-dimension console warnings on the demo map. | Observation (low) | B6 | `sessions/s4/REPORT.md:28` |
| O-05 | Existing unit tests assert defective behaviour or miss the defect: `tests/unit/domain/costs.test.ts:30`, `:61`, `:89` (F-24/F-13); `tests/unit/domain/recommendations.test.ts:157` (F-170). They will fail or must be rewritten when the defects are fixed. | Confirmed (test quality) | B3 | s5-3 addenda; s1b-4 F-170 |
| O-06 | Metric collection is limited to the first 200 candidate resources per run without a coverage signal. | Confirmed (covered by F-153/F-186 remediation) | B2 | s1b-2 F-153 description |

## 4. Requirement gaps without finding IDs (from the round-2 80-row assessment)

These are PARTIALLY IMPLEMENTED rows in [`02_REQUIREMENTS_AUDIT.md`](../02_REQUIREMENTS_AUDIT.md) not already covered by a finding. The 1,256 specification bullets have **not** been individually assessed (see verification backlog V-S3); further gaps are expected.

| ID | Requirement | Gap | Batch |
|---|---|---|---|
| G-01 | R8.4 | Subscription/project/environment scoping across all pages not established (client switching only). Related: F-18, F-404. | B5 |
| G-02 | R10.2, R11.1, R11.3 | Wizard validates sign-in and subscription access only; per-capability validation happens only during the first sync. | B5 |
| G-03 | R27 | Production email delivery not implemented (file/console transport only). | B5 |
| G-04 | R7.1, R10.1 | Provider-neutral extension incomplete; sync engine depends on `AzureReader`. | B5 |
| G-05 | R37 | Worker hosting and production operational architecture unresolved. | B5 |
| G-06 | R43 | Documentation and `docs/REQUIREMENTS_TRACEABILITY.md` mark requirements verified that have open defects (e.g. R16, R19). | B5 |
| G-07 | R40 | Test suite lacks negative, concurrency and partial-failure cases (the gaps that produced most findings above). | B5 (implemented per batch) |
| G-08 | R41 | Page-by-page visual review at the specified widths incomplete. | B6 |

## 5. Limitations and external blockers (not product defects)

| ID | Item | Type |
|---|---|---|
| L-01 | No live Azure validation: actual Azure responses, permissions, payload shapes and service behaviour are unverified for every Azure finding. | External blocker (authorization required) |
| L-02 | Microsoft sign-in (R9.4), Entra admin-consent/tenant validation (R11.2) and connected mode (R31.2) need real identity providers and tenants. | External configuration |
| L-03 | Hosted GitHub state (branch protection, PR history, Actions runs, visibility; R5.1) inaccessible from the audit environment. | Owner action |
| L-04 | Automated `pnpm audit` against the lockfile unavailable (no approved network); manual advisory review covered selected packages only. | Owner action |
| L-05 | Hand-crafted Server Action requests, forged cookies and other users' sessions excluded after the OpenAI safety intervention; consent-callback and transport runtime probes stopped. | Accepted audit restriction → owner-run tests |
| L-06 | Docker-backed `supabase test db` unavailable in the sandbox; direct pgTAP via psql used instead. | Environment limitation |
| L-07 | Cold-cache performance and production-scale measurements not possible; local numbers are not extrapolable. | Environment limitation |
| L-08 | §48 historical attestations (no deployment, purchases, paid services) need the owner's account records. | Owner action |
| L-09 | S4 visual/contrast measurements invalid: Turbopack could not resolve the `node_modules` junction and the webpack workaround served unstyled pages. | Audit-environment defect, not product |
| L-10 | F-241 exploitability needs real spreadsheet applications and locales. | Owner action |
| L-11 | R48 production hosting and future providers are out of V1 scope. | Accepted (out of scope) |
