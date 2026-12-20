# 06 — Architectural impact and dependencies (final V1 scope)

> Principle: reuse the C1 pipeline unchanged — `AzureReader` → provider → `SyncRun` stage per
> capability → staged rows → commit RPC → RLS tables → repository → pages. Retry, bounded
> follow-ups, leases, partial-read semantics, coverage labels and failure classification stay
> as they are. Contract facts are in `10`; table names below are proposals.

## 1. Reused components

| Component                                                                                                       | Where                                                    | Used by                                                                        |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Resource Graph paged query, `$skipToken`, throttling headers                                                    | `client.ts` (`resourceGraph`, `QUERIES`), `transport.ts` | change history, Policy, alerts, Backup, patch, impacted resources, maintenance |
| ARM paged GET (`nextLink`), Retry-After, token bucket                                                           | `transport.ts`                                           | Defender plans, RBAC, locks                                                    |
| Cost Management POST with QPU headers                                                                           | `transport.ts`, `cost-read.ts`                           | forecast                                                                       |
| Capability state, partial reads, transient follow-ups, permanent vs transient failure                           | `engine.ts`, `worker.ts`                                 | all                                                                            |
| Provider-item lifecycle (first/last observed, "not returned since", closed by Microsoft) separate from workflow | Advisor/Defender tables and `*_history`                  | alerts                                                                         |
| Snapshot replacement with "not returned since"                                                                  | inventory, secure score                                  | plans, RBAC, locks, Policy, Backup items, patch summaries                      |
| Append-only events with idempotent keys                                                                         | `provider_activity_events`, `health_events`              | change history, Backup jobs, alert observations                                |
| Exact numeric parsing                                                                                           | `parseJsonExact`                                         | forecast, patch counts                                                         |
| Coverage and freshness UI                                                                                       | `freshness.tsx`, capability status                       | all tabs                                                                       |

## 2. Per-integration design

| Integration               | Collector / capability                                    | Tables (proposal; all with `organization_id`, `connection_id`, subscription FK, RLS and grants like existing provider tables)                                                                     | Relationships                                                                                                         | Guard change                                                                                          | Worker / sync impact                                                    |
| ------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Change history            | New capability `change_history`; 2 Resource Graph queries | `provider_resource_changes` (change id unique per connection, target resource id, type, change type, timestamp, actor, actor type, client type, operation, correlation id, property changes JSON) | → `resources` by lowercased ARM id (nullable for deleted); → `provider_activity_events` by correlation id (soft link) | No                                                                                                    | +1–2 queries; window-bounded volume                                     |
| Activity Log presentation | None (read path only)                                     | —                                                                                                                                                                                                 | Existing                                                                                                              | No                                                                                                    | None                                                                    |
| Typed inventory views     | None                                                      | `saved_views` (existing)                                                                                                                                                                          | —                                                                                                                     | No                                                                                                    | None                                                                    |
| Defender plans            | New capability `defender_plans`, or a stage of `defender` | `defender_plan_states` (subscription, plan, tier, sub-plan, coverage status raw, extensions JSON, enablement time, observed at, not returned since)                                               | → `cloud_subscriptions`                                                                                               | No                                                                                                    | +1 GET per subscription                                                 |
| RBAC                      | New capability `rbac`                                     | `role_assignments`, `role_definitions`                                                                                                                                                            | assignment → definition by id; assignment scope → subscription / resource group / resource by prefix                  | No                                                                                                    | +2 paged GETs per subscription                                          |
| Locks                     | New capability `locks`                                    | `resource_locks` (lock id, scope, level, notes, owners)                                                                                                                                           | scope → resource or resource group by prefix                                                                          | No                                                                                                    | +1 GET per subscription                                                 |
| Policy compliance         | New capability `policy_compliance`                        | `policy_assignments` (+ set definitions, exemptions), `policy_states` (scope per OD-AZ-06)                                                                                                        | state → assignment, → `resources`                                                                                     | No                                                                                                    | +2–3 queries; volume cap with explicit partial state                    |
| Forecast                  | New stage of `costs`                                      | `cost_forecast_points` (subscription, date, cost, currency, CostStatus raw, retrieved at, run id)                                                                                                 | → `cloud_subscriptions`; never joined into `cost_records` totals                                                      | **Yes**: exact forecast path; add `x-ms-ratelimit-microsoft.consumption-retry-after` to retry headers | +1 POST per subscription per day; shares the tenant QPU quota with P-10 |
| Monitor alerts            | New capability `monitor_alerts`                           | `monitor_alerts` (alert id, essentials, Microsoft state fields), `monitor_alert_history` (observed transitions); workflow fields in the existing workflow pattern                                 | → `resources` by target id                                                                                            | No                                                                                                    | +1 query                                                                |
| Backup                    | New capability `backup`                                   | `backup_items` (both vault types: normalized columns + raw JSON), `backup_jobs`                                                                                                                   | item → `resources` by source resource id; job → item                                                                  | No                                                                                                    | +2 queries                                                              |
| Patch assessment          | New capability `patch_assessment`                         | `patch_assessments` (per-machine summary); optional `patch_assessment_updates`                                                                                                                    | → `resources` (VM or Arc machine)                                                                                     | No                                                                                                    | +1–2 queries                                                            |
| Impacted resources        | Stage of `service_health`                                 | `health_event_impacted_resources`                                                                                                                                                                 | → `health_events`, → `resources`                                                                                      | No                                                                                                    | +1 query                                                                |
| Planned maintenance       | Stage of `service_health`                                 | reuses `health_events` + impacted resources                                                                                                                                                       | as above                                                                                                              | No                                                                                                    | +0–1 query                                                              |

**Totals:** about 14 new tables and 8 new capabilities or stages. Each table gets a migration,
RLS, grants, pgTAP coverage, type regeneration and the retention review used in C1.

## 3. Tenant isolation

- Every row carries `organization_id` and `connection_id`; RLS mirrors existing provider tables,
  including restricted-client visibility through the connection's client.
- The Worker writes only within the leased job's connection, through the existing commit RPC
  pattern (one RPC per capability or a shared generic commit — decided at C2 entry).
- Personal-data columns (actor, caller, last modifier) follow OD-AZ-11.
- Cross-tenant and restricted-client tests are mandatory for each table (`07` §3).

## 4. Worker, queue and sync duration

Additional requests per full sync for a connection with S subscriptions:

| Kind                   | Requests                                                               |
| ---------------------- | ---------------------------------------------------------------------- |
| Resource Graph queries | ≈ 9–11 per connection (paged; per-principal quota, example 15 per 5 s) |
| ARM GETs               | ≈ 4 × S (plans, role assignments, role definitions, locks)             |
| Cost Management POST   | S per day (forecast)                                                   |

At S = 10 that is about 50 extra requests — well under the existing 600-request budget — and a
few seconds of extra runtime under throttling (ASSUMED until measured live). Recommendations:

1. Keep one job per connection; add new sources as capability stages so retries and follow-ups
   stay per capability.
2. Read slow-changing sources (role definitions, plans, locks) at most daily, controlled by
   capability-level freshness (no scheduler redesign).
3. Re-examine per-organization queue fairness (accepted C1 observation) before C5, when job
   length grows the most.

## 5. Read-only guard

Only one change: allow `POST /subscriptions/{uuid}/providers/Microsoft.CostManagement/forecast`.
Every other V1 source is a GET or the existing Resource Graph POST. These stay blocked and are
not needed: PolicyInsights `summarize`, `queryResults` and `triggerEvaluation`; Service Health
`fetchEventDetails`; Update Manager `assessPatches`; any PUT, PATCH or DELETE.

## 6. Dependencies

```
P-03 inventory ──► change history, locks, RBAC scopes, Backup, alerts, patch, impacted resources (resource mapping)
P-11 activity ───► Activity Log tab ──► correlation with change history
P-10 costs ──────► forecast (guard change) ──► Budgets display
P-07 Defender ───► plan coverage (explains missing Defender data)
P-06 service health ──► impacted resources ──► planned maintenance
Governance UI ───► Policy compliance (separate from customer requirements), locks
Monitoring UI ───► alerts, Backup, patch, impacted resources, maintenance
Action Center ───► alerts (plus existing Defender, Advisor, Service Health items)
```

## 7. Risks

| Risk                                                                                    | Mitigation                                                                                                |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Sample-based Resource Graph schemas (alerts, Backup, Policy, impacted resources) change | Contract tests on recorded responses; unknown or missing properties become "not returned", never defaults |
| Volume (Policy states, per-patch rows)                                                  | Caps with explicit partial state; summaries first                                                         |
| Personal data                                                                           | OD-AZ-11 before storing                                                                                   |
| Permission gaps behind Reader                                                           | Per-source `missing_permission` without failing the sync                                                  |
| Provider retention (7, 14, 30, 90 days)                                                 | Observation windows labelled; history only from stored observations                                       |
| Guard change                                                                            | Exact regex; positive and negative guard tests                                                            |
