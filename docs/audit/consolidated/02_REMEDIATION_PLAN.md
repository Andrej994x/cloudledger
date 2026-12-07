> **PROPOSED PLAN — NOT APPROVED, NOT STARTED.** Consolidated by Claude on 2026-12-07 from the findings in [01_FINDINGS_REGISTER.md](01_FINDINGS_REGISTER.md). No source, test or migration has been changed. Each finding's full evidence, reproduction, acceptance criteria and regression list remain in its source file; this plan groups them into implementation work and states the batch-level fix, dependencies, acceptance criteria and tests.

# Consolidated remediation plan

## How the batches fit together

```
B1 security & data integrity ──┬──> B2 Azure integration & sync ──> B3 FinOps & domain engines ──┐
  (fencing, actor binding,     │      (completeness model,            (uses completeness model)   ├──> B5 missing functionality
   transactional writes)       │       transactional snapshots)                                    │
                               └──> B4 Microsoft rules (needs B2's unknown-preserving normalization)┘
B6 UI/UX, accessibility & performance: accessibility/UI items are independent; F-530 follows B3's aggregation changes.
```

Two pieces of shared infrastructure are built once and reused:

1. **Attempt fencing and transactional writes (B1-W1).** Every sync claim gets a unique generation; all job-owned writes (progress, estate data, changes, history, connection status, finalization) are accepted only for the current generation, and state + its event are committed atomically or through an idempotent outbox. Needed by F-501, F-253, F-202, F-505, F-508, F-509.
2. **Completeness model (B2-W1).** Every provider read returns `complete | partial | unavailable` with scope (capability × subscription × date range or resource × metric), reasons and continuation state. Deletion, pruning, auto-resolution, budgets, forecasts and coverage claims are allowed only on complete evidence. Needed by F-02, F-12, F-150, F-153, F-186, F-188, F-503, F-504, F-13, F-24, F-101 and the B4 rules.

General rules for every batch: work on a feature branch per batch, fix defects test-first (each finding's regression list becomes failing tests before the fix), rewrite the existing tests that assert defective behaviour (O-05), keep RLS enforced, never sum currencies, never call Azure for real, use only local disposable databases.

---

## Batch 1 — Security and data integrity

**Scope:** 11 High + 6 Medium confirmed, 6 unverified concerns, observations O-01 and O-02.

### B1-W1 Sync attempt fencing and lease integrity
- **Findings:** F-501 (High), F-253 (High), F-202 (High); duplicate F-290 → F-501.
- **Components:** `src/lib/sync/worker.ts`, `src/lib/sync/engine.ts` (progress, finishConnection, all estate writes), `scripts/worker.ts`, `supabase/migrations/…management.sql` (`claim_sync_job`, `recover_stale_sync_jobs`), connection status updates.
- **Dependencies:** none; foundation for B2-W2 and B3-W4.
- **Proposed fix:** new migration adding `claim_generation` to jobs; `claim_sync_job` issues a new generation, recovery invalidates it atomically; all job-owned writes go through RPCs or predicates that require the current generation; zero affected rows = lease lost → abort and surface. Execute the heartbeat (`await` the builder) and handle its errors. Revocation becomes a monotonic connection generation/state that finalization cannot overwrite; revoke cancels queued and in-flight work.
- **Acceptance:** after recovery/reclaim no write from an older generation changes domain data, progress, connection status or completion (same and different worker IDs); heartbeats renew while a stage runs past the stale threshold; a revoked connection stays revoked under every finalization ordering and no new job is accepted until re-authorized.
- **Regression tests:** barrier-controlled two-worker tests on the local DB (pause at subscription fetch, before inventory deletion, before cost pruning, at completion; both resume orders); fake-timer heartbeat test with the real PostgREST client; revocation at each stage for both auth methods; zero-row finalization.

### B1-W2 Credential lifecycle integrity
- **Findings:** F-201 (High), F-254 (Medium), F-255 (Medium), F-242 (unverified, High potential).
- **Components:** `src/lib/encryption/vault.ts`, `scripts/rotate-credentials.ts`, vault RPCs in `…cloud_and_estate.sql`, `src/server/connection-actions.ts`, `src/server/demo-workspace.ts`, `src/lib/demo/seed.ts`.
- **Dependencies:** B1-W1 (connection generation) for F-242.
- **Proposed fix:** rotation uses compare-and-swap on an immutable credential revision; revocation writes a tombstone/revision so stale rotation cannot resurrect it. Connection actions check every write's error and affected rows, reconcile partial state and report actual outcome. Demo provisioning in a single transaction (or durable provisioning state with verified cleanup). **Decision needed for F-242:** must membership/role removal immediately block in-flight credential mutations? If yes, bind actor + membership generation into the transactional credential RPC.
- **Acceptance / tests:** as listed in F-201, F-254, F-255 and F-242 — deterministic interleavings of rotate vs replace/revoke; injected failures at cleanup, status, audit and enqueue writes; every demo seed stage failure leaves no partial workspace; (if adopted) removal committed before use rejects the stale mutation.

### B1-W3 Tenant isolation and actor binding at the database boundary
- **Findings:** F-203 (High), F-20 (High), F-09 (Medium, incl. cross-org client addendum), F-270 (unverified; F-280 duplicate), F-271 (unverified), F-243 (unverified), O-01.
- **Components:** RLS policies for `saved_views`, `notification_preferences`; `budgets` scope constraints; `record_audit_event` and `private.write_audit`; invitation and governance policies; `cloud_connections` insert policy; `assigned_to` columns; parent-scope FKs on `sync_job_events`, `budget_alerts`, `resource_changes`.
- **Dependencies:** none. Unverified items first get their owner-run diagnostics (V-DB-1) so fixes target confirmed behaviour; the fix pattern is the same either way.
- **Proposed fix:** add current-membership checks to self-only policies; mutually exclusive budget scope columns plus tenant-aware composite constraints that also hold when `client_id` is null; move sensitive audit events into the operations that perform them and bind `p_client` to `p_org`; derive `updated_by`/`accepted_by` from `auth.uid()` in triggers and require `accepted_by` null before acceptance; require null event timestamps on connection insert; enforce assignee eligibility (current member with client access); composite (organization, parent) constraints for O-01 tables. Validate and repair existing rows in each migration.
- **Acceptance:** removed members read/delete zero rows with the same JWT; foreign or nonexistent scope IDs rejected for every budget scope; viewers cannot forge allowlisted events; attribution columns always equal the actor; foreign/removed users cannot be assignees; mismatched parent/org pairs rejected; all valid controls still succeed.
- **Regression tests:** pgTAP + integration across six roles, restricted-client member, two-organization member, before/after removal with the same session; the owner-run SQL already written in `s2-8`, `s2-9`, `s2-10` evidence converted into committed tests.

### B1-W4 Organization administration and abuse resistance
- **Findings:** F-10 (High), F-22 (High), F-21 (Medium).
- **Components:** `guard_membership_change`, `organizations.settings` validation, `apply_retention`, `enqueue_scheduled_syncs`, `accept_invitation` rate limiting, `src/lib/sync/worker.ts` maintenance.
- **Proposed fix:** serialize membership changes per organization (row lock / advisory lock) and re-check owner count; JSON schema CHECK/trigger for settings with bounds; per-tenant error isolation in maintenance; count failed invitation attempts in a separately committed rate-limit boundary.
- **Acceptance / tests:** concurrent self-removal/demotion never leaves zero owners; malformed settings rejected and a pre-existing bad tenant cannot block other tenants; 25+ invalid tokens hit the limit while identity and replay checks still pass.

### B1-W5 Credential confidentiality and sensitive output
- **Findings:** F-401 (High), F-240 (High), F-241 (Medium), O-02.
- **Components:** `src/features/auth/auth-forms.tsx` (login, signup, reset), `src/lib/cloud/providers/azure/transport.ts`, engine logging and connection status, `src/lib/sync/worker.ts`, `src/lib/demo/seed.ts`, `src/lib/domain/csv.ts`, auth proxy/middleware.
- **Proposed fix:** credential forms use `method="post"` with a server action (or render inert until hydrated) so native submission can never use GET; map provider/unexpected errors to allowlisted codes and safe messages before logging, persisting or returning; extend CSV neutralization to LF and full-width prefixes with a documented supported-spreadsheet matrix; copy refreshed cookies onto redirect responses (verify O-02 first).
- **Acceptance / tests:** intercepted requests show no secret fields in URLs for all three forms (JS disabled, delayed, failing); synthetic secret markers never reach console, job events, connection status, notifications or responses; CSV fixtures for every prefix class; session refresh with redirect keeps the session.

### B1-W6 Audit completeness
- **Findings:** F-403 (Medium) (plus F-09 in W3).
- **Proposed fix:** report generation/export records its audit event durably as part of a trusted operation; block or clearly fail when it cannot; align page wording.
- **Acceptance / tests:** forced insert failure and timeout on HTML/CSV/print paths never yield an unaudited report; success produces exactly one correctly scoped event.

### B1-W7 Dependencies (lower priority)
- **Findings:** F-263 (unverified, Medium), F-264 (unverified, Low).
- **Proposed fix:** upgrade Next.js to a release whose bundled `ws` and Picomatch contain the upstream fixes (verify bundle provenance); keep patterns configuration-only.
- **Acceptance / tests:** bundled versions documented as fixed; bounded isolated backpressure/regex tests; owner-run `pnpm audit` clean or triaged (V-EXT-3).

---

## Batch 2 — Azure integration and synchronization

**Scope:** 8 High + 8 Medium confirmed; O-06.

### B2-W1 Completeness model for provider reads
- **Findings:** F-12 (High, incl. Defender/Advisor/health addenda), F-02 (High), F-150 (Medium), F-256 (Medium), F-186 (Medium), F-188 (Medium), O-06.
- **Components:** `src/lib/cloud/providers/azure/transport.ts` (`pages`), `client.ts` (Resource Graph, activity, costs, metrics, Defender, Advisor), `src/lib/sync/engine.ts` (stage wrapper, capability status), `src/lib/domain/types.ts` (capabilities), connections page.
- **Dependencies:** B1-W1 (fenced writes).
- **Proposed fix:** typed results with completeness, scope and reasons; honour `resultTruncated` and every continuation; detect repeated/cyclic tokens and enforce page/time bounds that yield `partial`, never a plain array; per-metric `errorCode` handling; separate Defender (and Advisor, Health) capability states; metric coverage per resource, with no silent 200-resource cap.
- **Acceptance:** an incomplete or uncertain snapshot never deletes resources, resolves Defender findings, completes Advisor items, stamps fresh health or claims full coverage; partial results are visible per capability and scope.
- **Regression tests:** truncation with and without token, partial RBAC visibility, cyclic tokens, 1,001 pages, >5,000 activity events, HTTP-200 metric errors, Defender 403/timeout with successful local rules, >200 metric candidates.

### B2-W2 Transactional snapshots and change history
- **Findings:** F-505 (High, incl. multi-chunk addendum).
- **Dependencies:** B1-W1.
- **Proposed fix:** stage each snapshot and commit resource updates, deletion decisions and change events together under the current generation (or a durable idempotent outbox).
- **Acceptance / tests:** failure injected before/after any resource chunk, deletion update or change insert leaves the previous consistent baseline or a retryable event; after retry exactly one event per change (201-resource multi-chunk case).

### B2-W3 Cost ingestion contract
- **Findings:** F-01 (High), F-03 (High), F-156 (Medium), F-503 (High), F-504 (High).
- **Components:** `client.ts` `dailyCosts`, `transport.ts` response handling, `engine.ts` `syncCosts`, `finishConnection`, `last_successful_sync_at`.
- **Dependencies:** B2-W1.
- **Proposed fix:** redesign the Cost Management query within the documented two-group-by limit (multiple queries or a supported export) without double counting; reject null/malformed amounts (distinct from numeric zero); treat 204 as typed `unavailable`; track success and coverage per capability × subscription × date range; backfill owed ranges after recovery and periodically reconcile older restatements; mark mixed subscription outcomes as partial.
- **Acceptance / tests:** request-contract assertion; null/empty/invalid/zero/negative amounts; 204 alone and mixed with 200; one-403/one-success subscription run reports partial and keeps prior rows; first-run 403 then recovery fetches the full 90 days; late corrections beyond ten days handled or labelled.

### B2-W4 Normalization that preserves unknowns
- **Findings:** F-07 (High).
- **Proposed fix:** normalizer keeps absent/null provider properties as unknown (no synthesized `identity.type: None`, no inferred missing public-IP association).
- **Acceptance / tests:** omitted vs explicit fields for identity, public IP and other derived properties produce unknown vs known states end-to-end. Prerequisite for B4.

### B2-W5 Activity, Advisor import and throttling
- **Findings:** F-152 (Medium), F-185 (Medium), F-151 (Medium, incl. Consumption header).
- **Proposed fix:** stop classifying `/action` operations as reads by suffix; map Advisor `recommendationStatus` to inactive/active provider state kept separate from local workflow; honour the longest applicable Retry-After (standard, HTTP-date, Cost Management and Consumption headers) or defer the job.
- **Acceptance / tests:** start/deallocate/restart events persisted; Completed/Dismissed/Postponed rows never create or reopen active items; no retry before a valid server delay; oversized delays deferred visibly.

---

## Batch 3 — FinOps and domain engines

**Scope:** 8 High + 4 Medium + 3 Low confirmed; O-05.

### B3-W1 Zero versus unavailable cost data
- **Findings:** F-13 (High), F-24 (High), O-05.
- **Components:** `src/lib/domain/costs.ts`, `budgets.ts`, `src/features/costs/costs-page.tsx`, `src/features/shared/insights.ts`, `tests/unit/domain/costs.test.ts`.
- **Dependencies:** B2-W3 completeness metadata.
- **Proposed fix:** carry day-level availability; plot unknown days as gaps; exclude unknown days from forecasts and data-through dates; explicit zero is a valid observation.
- **Acceptance / tests:** known-zero days, missing interior/trailing days, credits, partial capability, mixed currencies; rewrite the three assertions that currently encode the defects.

### B3-W2 Complete retrieval and aggregation
- **Findings:** F-502 (High), F-531 (High), F-402 (High).
- **Components:** `src/lib/data/live-repository.ts` (`costSummary`, `resourceDailyCosts`, `listRecommendations`), `src/lib/data/fetch-all.ts`, `report-view.tsx`, inventory export, worker budget evaluation, `supabase/config.toml` max rows.
- **Proposed fix:** server-side aggregation by day × currency; stable complete pagination (or aggregate RPCs) for every grouped/list consumer; completeness metadata propagated to every view and export; complete server-side CSV export.
- **Acceptance / tests:** 999/1,000/1,001 and >5,000 rows; tied sort keys; failed later page; report figures equal direct authorized SQL; restricted-client scope enforced.

### B3-W3 Savings estimates and recommendation merge
- **Findings:** F-06 (High), F-506 (High), F-170 (Medium).
- **Components:** `src/lib/domain/recommendations.ts`, `engine.ts` recommendation stage, recommendations page, reports, Action Center.
- **Proposed fix:** suppress unsupported fixed-multiplier amounts (or derive from priced targets with stated assumptions); per-currency savings collections; never sum overlapping savings; merged recommendations keep each source's action, amount and assumptions.
- **Acceptance / tests:** absent price, reservations, overlapping rightsizing + reservation, two/three currencies in both orders, merge in both input orders with differing actions.

### B3-W4 Recommendation lifecycle on incomplete evidence
- **Findings:** F-153 (High, consolidated with F-507), F-510 (Medium), F-508 (Medium), F-509 (Low).
- **Dependencies:** B1-W1 (transactional writes), B2-W1 (per-resource metric coverage).
- **Proposed fix:** auto-resolve only when that rule's own evidence for that resource is complete and negative; count distinct validated daily buckets; commit state + history atomically with a single history writer (worker or trigger, not both).
- **Acceptance / tests:** 0–6 current samples, failed/skipped/capped resources, same-day points, injected history failure + retry, exact one event per transition.

### B3-W5 Financial presentation and metric semantics
- **Findings:** F-154 (Medium), F-187 (Low), F-511 (Low).
- **Proposed fix:** describe ActualCost as estimated until invoiced, with offer caveats; label gateway `TotalRequests` as successful requests; exact decimal/integer arithmetic in the demo aggregator.
- **Acceptance / tests:** wording render tests for current and closed periods; label tests; permutation tests against an exact decimal oracle.

---

## Batch 4 — Microsoft rule compliance (F-08 gate)

**Scope:** 8 High + 3 Medium confirmed plus the F-08 gate.

- **Gate decision required first:** for each of the 20 security rules (catalog in `sessions/s1a-2/REPORT.md`), choose **correct** or **deactivate** for V1. No rule can ship unchanged. Product-wide recommendation/governance texts (catalog in `sessions/s1b-4/REPORT.md`) follow the same decision.
- **Dependencies:** B2-W4 (unknown-preserving normalization) and B2-W1 (completeness) before rule fixes; F-15 depends on new collectors in B2 style.

### B4-W1 Evaluate only explicit, recognized evidence
- **Findings:** F-19 (12 rules + AKS `[null]`), F-05, F-26, F-04, F-11, F-104, F-101.
- **Components:** `src/lib/domain/security-rules.ts`, `src/lib/cloud/normalization/azure.ts` (relationships), `src/lib/sync/engine.ts` reconciliation.
- **Proposed fix:** validate type and recognized enum for every rule input; null/missing/malformed → unknown; unknown never creates or resolves a finding; NSG evaluates singular + plural prefixes and priority/protocol; SQL TLS `None` described accurately (or rule disabled); AKS requires explicit private/public state and validated ranges; storage `SecuredByPerimeter` handled separately (or scoped to firewall only); VM public-IP pass requires complete NIC association evidence.
- **Acceptance / tests:** the S1a rule matrix (`sessions/s1a/evidence/rule-cases.jsonl`, `edge-cases.jsonl`, `lifecycle-score.*`, `s1a-2/evidence/perimeter.*`) becomes the regression suite: every null/missing/malformed case yields unknown and no lifecycle transition; explicit values keep correct outcomes.

### B4-W2 Posture score integrity and provenance
- **Findings:** F-102 (High), F-103 (Medium).
- **Proposed fix:** credit accepted/false-positive findings only against matching, currently failing evaluations in the same scope; label the score as CloudLedger-defined with method, coverage, unknown counts and missing connections everywhere it appears, including reports.
- **Acceptance / tests:** stale, unmatched, duplicate and cross-connection accepted records never change unrelated counts; populated/partial/stale states show provenance on dashboard, security page and reports.

### B4-W3 Evidence collection and source attribution
- **Findings:** F-15 (Medium), F-25 (Medium, incl. Cost Management Reader and Security Reader addenda), F-08 gate addenda (ASR exception, App Service zone wording, policy-origin labelling).
- **Proposed fix:** add read-only collectors for SQL firewall child rules, backup protection and diagnostic settings (normalize official nested shapes) or mark those checks unsupported in connected mode; add a documentation-reference field to every rule and recommendation with the Microsoft Learn URL; correct least-privilege guidance (state extra actions of built-in roles, offer a scoped custom role); label user-defined policies as such; fix synthetic demo texts.
- **Acceptance / tests:** every shown rule/recommendation carries a verified source link and date; unsupported checks are labelled; wording tests for role guidance.

---

## Batch 5 — Missing and incomplete functionality

**Scope:** 4 Medium + 1 Low confirmed; gaps G-01–G-07. **Most items need a product decision first: implement for V1, or formally descope and correct claims.**

| Item | Decision needed | If implemented: fix | Acceptance / tests |
|---|---|---|---|
| F-14 Service Health claim | Implement Service Health ingestion or label it unavailable | Truthful labelling now; optional read-only Service Health reader | Connected and demo modes distinguish Resource Health from Service Health |
| F-17 Saved views & columns | Implement or descope | Scoped saved-view CRUD (with B1-W3 membership policy) and column visibility | Create/load/update/delete, isolation, persistence, accessibility |
| F-18 Map scopes & controls | Implement or descope | Resource-group/project/environment scope, full-screen, expand/collapse | Scope selection, keyboard operation, large-graph limits |
| F-404 Report scopes | Implement or descope | Subscription/project/environment scope parameters enforced in queries and exports | Each scope, cross-client IDs rejected, CSV/print consistency |
| G-01 Global scoping (R8.4) | Confirm required scope set | Shared scope context across pages | Scope persists across pages without re-login |
| G-02 Connect-time capability validation (R10.2/R11.x) | Confirm wizard requirement | Per-capability probe in the wizard (read-only) | Each capability reported before completion |
| G-03 Production email (R27) | Choose provider | Real transport behind configuration | Delivery, failure and retry tests with a fake transport |
| G-04 Provider-neutral engine (R7.1/R10.1) | Confirm V1 need | Provider interface for the sync engine | Engine runs against a non-Azure fake provider |
| G-05 Worker hosting (R37) | Choose hosting | Documented worker deployment and operations | Runbook reviewed; no deployment in this phase |
| G-06 Documentation accuracy (R43) | — | Update `docs/REQUIREMENTS_TRACEABILITY.md`, README and guides to the real status after each batch | Doc review per batch |
| F-375 Demo hosting cost claim | — | Qualify the claim | Doc review |
| G-07 Test depth (R40) | — | Delivered inside B1–B4 as each finding's regression tests | Coverage of negative, concurrency and partial-failure paths |

---

## Batch 6 — UI/UX, accessibility and performance

**Scope:** 3 Medium confirmed; O-03, O-04, G-08.

| Item | Proposed fix | Acceptance / tests |
|---|---|---|
| F-16 Accessibility defects | Valid tab/tabpanel relationships; no focus inside hidden charts; accessible names match labels; status colour tokens ≥ 4.5:1 | axe clean on representative routes in both themes; keyboard and screen-reader checks |
| F-23 Header overflow at 390 px | Header controls shrink, wrap or collapse | No horizontal overflow at 320–390 px on all `/app` routes, both themes |
| F-530 Cost summary timeouts | Profile the authorized plan; avoid per-row `can_view_client` evaluation (e.g. pre-filter accessible clients once, supporting indexes, or scoped pre-aggregation); keep RLS enforced | Year-long report on the 166,667-row fixture completes without 57014 and under an agreed latency target; unauthorized rows still inaccessible; before/after plans recorded |
| O-03 Unresolved route outcomes | Re-run the role route matrix with hydration waits; fix any real failures | Every route × role shows a defined outcome |
| O-04 React Flow warnings | Give the map container explicit dimensions | No console warnings on `/demo/map` |
| G-08 Visual QA (R41) | Page-by-page review at 1440/1280/768/390 in a correctly styled environment | Screenshot set reviewed |

Dependencies: F-530 after B3-W2 (aggregation changes). F-16/F-23/O-03/O-04 can be scheduled any time without blocking other batches.

---

## Suggested order and checkpoints

1. **B1** (W1 → W2 → W3 → W4 → W5 → W6 → W7). Checkpoint: one focused Codex verification session on B1 (see V-REM-1 in the verification backlog).
2. **B2** (W1 → W4 → W2 → W3 → W5). Checkpoint: V-REM-2.
3. **B3** (W1 → W2 → W3 → W4 → W5). Checkpoint: V-REM-3.
4. **B4** after the correct/deactivate decision for each rule. Checkpoint: V-REM-4 (F-08 gate review).
5. **B5** after product decisions.
6. **B6** (accessibility items may run earlier in parallel if desired).

Each batch ends with `pnpm check`, `pnpm test:integration` on the local stack, `pnpm build`, an updated traceability document, and a PR for review. Nothing is merged or deployed without your approval.
