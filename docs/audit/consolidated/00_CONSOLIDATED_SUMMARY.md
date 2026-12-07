> **AUDIT INCOMPLETE — CONSOLIDATED INTERIM RESULT.** Audited commit `0878430a60d197a721809aa51f391bb30bdaa59c`. The broad parallel Codex audit was stopped at the owner's request on 2026-12-07 08:40 CEST. This consolidation was prepared by Claude without Codex. Codex findings are preserved unedited in their session folders; this document set indexes, deduplicates and plans them. **Not approved for remediation.**

# Consolidated audit result (interim)

## Documents

| File | Contents |
|---|---|
| [01_FINDINGS_REGISTER.md](01_FINDINGS_REGISTER.md) | Every finding ID with severity, classification, batch, source and deduplication; observations, requirement gaps, limitations |
| [02_REMEDIATION_PLAN.md](02_REMEDIATION_PLAN.md) | Six implementation batches with workstreams, components, dependencies, fixes, acceptance criteria and regression tests |
| [03_VERIFICATION_BACKLOG.md](03_VERIFICATION_BACKLOG.md) | Remaining independent verification, sized for one focused session at a time, plus owner-run and external items |

Sources consolidated: rounds 1–3 (`../01_…14_*.md`, `../tmp/`, `../screenshots/`), focused sessions `../sessions/s1a … s5-3` (22 folders with findings, 4 S3 folders prepared but never started), `../sessions/PROGRESS.md`.

## Headline numbers

| | High | Medium | Low | Total |
|---|---|---|---|---|
| Unique confirmed defects | 35 | 28 | 4 | **67** |
| Unverified concerns | 1 | 4 | 1 | 6 |

Plus the **F-08 Microsoft-documentation release gate**, 3 merged duplicates (F-280 → F-270, F-290 → F-501, F-507 → F-153; 77 IDs in total), 6 unfiled observations (O-01–O-06) and 8 requirement gaps (G-01–G-08). No Critical defect was confirmed; the audit cannot exclude one.

| Batch | Confirmed H/M/L | Main themes |
|---|---|---|
| B1 Security & data integrity | 11/6/0 (+6 unverified) | Stale workers write after reclaim; heartbeat never sent; revocation undone by running sync and by key rotation; consent callback trusts browser-supplied tenant; removed members keep access to saved views; passwords in URL before hydration; unsanitized provider errors; cross-tenant budget references; ownerless-organization race; tenant can stop global maintenance |
| B2 Azure integration & sync | 8/8/0 | Cost query exceeds API limits; partial/truncated reads treated as complete (false deletions, false resolutions, pruned cost history); partial cost sync reported as success; cost history never backfilled; change events lost on write failure |
| B3 FinOps & domain engines | 8/4/3 | Zero vs missing cost days; 1,000/5,000-row truncation in costs, reports and exports; unsupported savings multipliers; one currency silently dropped; recommendations auto-resolved on missing metrics |
| B4 Microsoft rules | 8/3/0 + F-08 gate | Null/missing evidence passes or fabricates failures; NSG, SQL TLS, AKS, Key Vault, storage perimeter, VM public IP rules; posture score credits unrelated acceptances; no Microsoft source links; least-privilege guidance |
| B5 Missing functionality | 0/4/1 | Service Health claim, saved views/columns, map and report scopes, hosting cost claim; gaps in global scoping, wizard capability checks, production email, worker hosting |
| B6 UI/UX, accessibility, performance | 0/3/0 | Accessibility defects, header overflow, cost-summary timeouts at scale |

## Readiness verdict (unchanged from round 3, strengthened)

- **Controlled live Azure validation: NOT READY — remediation of B1–B4 required first.**
- **Production: NOT READY.**
- **Audit completeness: INCOMPLETE.** Not finished: requirements traceability for the 1,256 specification bullets (V-S3), the full role × operation security matrix, the functional/accessibility matrix, parts of the engine and performance review, and all live-Azure and owner-run checks. See the verification backlog.

## Why the audit was stopped

The parallel Codex sessions repeatedly exhausted the ChatGPT usage limit within 20–30 minutes of each reset, and individual runs stopped after 3–16 minutes with work left. The owner chose incremental remediation with focused, one-at-a-time verification instead.

## Safety verification at consolidation (2026-12-07)

| Check | Result |
|---|---|
| Codex sessions, retry wrappers, timers | All stopped; no Codex, wrapper or sleep process left; no new session launched |
| Repository | HEAD `0878430a60d197a721809aa51f391bb30bdaa59c` unchanged; 0 tracked changes; only `docs/audit/` untracked; no commits, pushes or PRs |
| Application source, tests, migrations | Unchanged (`git diff` empty for `src`, `tests`, `supabase`, `scripts`, `package.json`, `pnpm-lock.yaml`) |
| Round 1 and round 2 evidence snapshots | SHA-256 verified: 19/19 and 20/20 files OK |
| Session evidence | All 26 session folders, run logs, snapshots and evidence preserved in place |
| `node_modules` junctions | 26 working-copy junctions all point to `C:\dev\CloudLedger\node_modules`; real folder intact (45 entries) |
| Disposable audit stacks | Stopped (containers and volumes kept, not deleted): `cloudledger-audit`, `-s4`, `-s5`, `-s5b` |
| Developer database | Restarted on 54321/54322; counts identical to the pre-audit baseline (`auth.users=427 orgs=169 clients=215 resources=2659 cost_records=101989 audit_logs=2449 migrations=8 last_audit=2026-12-04 20:34:56.005756+00`) |
| Azure, hosted Supabase, deployment, purchases | None at any point |
