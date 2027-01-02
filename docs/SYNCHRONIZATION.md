# Synchronization

Synchronization copies a read-only snapshot of each connected Azure tenant into CloudLedger:
subscriptions, resources and their relationships, health, security assessments, daily costs,
metrics, the activity log and Advisor recommendations. It runs in a separate worker process,
never in a browser request.

Code: `src/lib/sync/engine.ts` (stages), `src/lib/sync/worker.ts` (queue, retries,
maintenance), `scripts/worker.ts` (process loop). Tests: `tests/integration/sync-engine.test.ts`
drives the real engine against a local database with a fake Azure reader fed from ARM
fixtures; `tests/integration/sync-fencing.test.ts` and
`supabase/tests/database/002_sync_fencing.test.sql` cover job fencing.

## Lifecycle

```mermaid
stateDiagram-v2
  [*] --> queued: request_sync (UI) / enqueue_scheduled_syncs / new connection
  queued --> running: claim_sync_job (FOR UPDATE SKIP LOCKED)
  running --> succeeded: all capabilities OK
  running --> partial: some capabilities unavailable
  running --> failed: authentication or fatal error
  running --> queued: transient error, attempts < max_attempts (back-off)
  running --> queued: heartbeat lost > 10 min (recover_stale_sync_jobs)
  partial --> queued: follow-up job for capabilities that failed transiently (C1, at most 3)
  succeeded --> [*]
  partial --> [*]
  failed --> [*]
```

- **Eligibility.** A connection is synchronized only if it can authenticate
  (`private.connection_sync_blocker`): it is not synthetic, it has a directory (tenant) ID,
  and it has either an application ID with a stored encrypted credential (service principal)
  or a tenant verified from a Microsoft identity (multi-tenant consent, F-155).
- **Queueing.** `request_sync(connection, kind)` requires `sync.trigger` and refuses demo,
  disabled and ineligible connections (with the reason, for example "No credential is
  stored for this connection"). A unique index allows at most one queued or running job per
  connection and kind, so repeated clicks do not pile up, and a second unique index allows at
  most **one running job per connection** (C1): jobs of different kinds for the same
  connection run one after the other, so they never rewrite each other's capability status.
- **Scheduling.** Worker maintenance calls `enqueue_scheduled_syncs()` every 5 minutes; it
  queues a `full` sync for every active or degraded, eligible connection whose last finished
  synchronization (`last_sync_at`, whatever its outcome) is older than the organization's
  `sync_interval_hours` (1–168, enforced by a constraint; an
  unreadable value falls back to 24 hours rather than aborting scheduling for every tenant).
  An active or degraded connection that is not eligible is marked `error` with the reason
  instead of being queued, and is not scheduled again until it is fixed (for example by
  updating its credential).
- **Claiming.** `claim_sync_job(worker_id)` atomically takes the due job with the lowest
  priority number, then the oldest, skipping connections that already have a running job;
  several workers can run side by side. Every claim increments the job's `claim_generation`.
- **Fencing (lease).** All reads and writes of a claimed job go through a client that sends
  `x-cloudledger-lease: <job id>:<claim generation>`. A statement trigger
  (`private.enforce_sync_lease`, migration `20261207000100_sync_job_fencing`) on every table a
  sync writes rejects the write with `PT409` once the job is no longer `running` under that
  generation (recovered or re-claimed — even by a worker with the same id), and rejects estate
  writes with `PT410` once the job's connection is `disabled` (credential revoked); the job may
  still record its own failure. The check locks the job and connection rows `FOR SHARE`, so
  recovery and revocation are serialized against in-flight writes. The worker aborts the run on
  the first rejected write; a run whose lease was lost records nothing.
- **Heartbeat.** The worker updates `heartbeat_at` every 30 seconds (each beat awaited, matched
  on the claim generation); a beat that matches no row stops the run. Jobs without a heartbeat
  for 10 minutes are re-queued by `recover_stale_sync_jobs`.
- **Job retries.** A job that failed before any capability ran (for example Azure could not
  be reached) is queued again up to `max_attempts` (default 3) with back-off
  `min(3600, 60 × 2^attempts)` seconds. Permanent failures — no stored credential, invalid
  secret, tenant not found, consent missing — are not retried.
- **Capability follow-up (C1, CB-12).** When a finished `partial` or `failed` job has
  capabilities that failed, or are incomplete, for a **temporary** reason (HTTP 429, 529,
  408, 5xx or no response, after the transport's own retries), the worker records the
  **obligation** (`follow_up_capabilities`, `follow_up_wait_seconds` = the longest wait Azure
  asked for, `follow_up_state = 'pending'`) in the same fenced update that records the
  result, then calls `schedule_sync_follow_up(job)`. If the worker stops in between or the
  call fails, worker maintenance (`schedule_pending_sync_follow_ups`) acts on the pending
  obligation later. An obligation is settled by **later finalized jobs only**, never by the
  mere existence of a job (CX-C1-R-01), never by anything a job publishes while it still
  runs (CX-C1-R2-01), and it becomes final only on facts that can no longer change
  (CX-C1-R3-01). One set of database rules (`private.sync_capability_discharged`,
  `private.sync_capability_successor`, `private.sync_capability_awaited`) decides, for the
  scheduler and for the engine alike, per capability:
  - **covered** (final): a job of the connection that **started after the obligated job
    finished** has reached a final state (`succeeded`, `partial` or `failed`) and recorded a
    **definitive** result for the capability: present, not `skipped`, and not a temporary
    failure (the capability is not in that job's own `follow_up_capabilities`). A permanent
    failure (for example a missing permission) is definitive: retrying would not help. A
    connection check, a cancelled job, a retry that stopped as superseded and a job recovered
    after its worker stopped record no result and settle nothing. The capability status on
    the connection (written while a job runs) is not used;
  - **held by a later job** (waiting): such a later finalized job failed the capability for a
    temporary reason again (or skipped it during Azure's wait) and holds it in its own
    obligation, which is still open (`pending` or `scheduled`). One retry chain then serves
    both; the earlier obligation waits and is re-checked;
  - **waiting**: a queued or running job will attempt it (a narrower job of its kind or a
    full sync; an automatic retry only for its `retry_capabilities`). The obligation stays
    `scheduled` and worker maintenance re-checks it once that job can have run and finalized
    (`follow_up_check_after`);
  - **ended with its own chain** (final): no later job holds it any more, and a job of this
    obligation's **own** follow-up chain (`follow_up_of`) held it and its obligation ended.
    The chain's bounds are this obligation's bounds, so nothing more is queued
    (`not_scheduled`, `chain_ended`). A later job of **another** chain that ended (for
    example refused at depth 3) never ends this obligation;
  - **uncovered**: otherwise. One narrower job per affected kind (`costs`, `metrics`,
    `activity`, `security` or `inventory`) is queued with `trigger = 'retry'`,
    `follow_up_of`, `follow_up_depth` and `retry_capabilities` (the capabilities it exists
    for), within this obligation's own bounds.

  Evaluations lock the connection, then the job, in that order everywhere, so maintenance
  (several jobs of a connection in one transaction) and the worker's own evaluation never
  wait for each other in a cycle. When a chain ends, its earlier obligations settle one
  maintenance run per level (at most three).

  Bounds and outcomes (`follow_up_state` `pending`, `scheduled`, `covered` or `not_scheduled`,
  with `follow_up_note`):
  - a retry runs 15, 30 or 60 minutes after the job finished, after **Azure's longer wait**,
    and after the wait the capability currently records, never earlier; a wait over 24 hours
    queues nothing (`wait_too_long`), whether Azure reported it to this job or a later job
    recorded it on the capability;
  - a chain stops after three follow-ups (`depth_limit`); one intent queues retries at most
    three times (`rounds_exhausted`); no retry is queued more than 24 hours after the job, and
    an intent still open after 48 hours expires (`expired`);
  - nothing is queued for a disabled, synthetic or ineligible connection
    (`connection_not_eligible`);
  - Advisor has no narrower job and waits for the next full sync (`no_narrow_kind`, or
    `partly_no_narrow_kind` when other capabilities were queued);
  - a queued automatic retry that would run before the wait is moved later, never earlier,
    and records the capabilities of every intent that waits for it.

  Maintenance evaluates at most 100 due intents per run, oldest first; one that cannot be
  evaluated is postponed by an hour without stopping the others. The connection details show
  "Automatic retry queued, not before …" only next to the capabilities in the queued retry's
  `retry_capabilities`, only while it is queued; no error message promises a retry. Before any
  Azure request, an automatic retry asks the database (`sync_retry_superseded`, the same rule)
  whether every capability it was queued for got a definitive result from a later finalized
  job since it was queued (and since any still-open obligation that needs it finished); only
  then it finishes at once without any Azure request. A connection check, or a later job that
  failed the capability temporarily, never supersedes a retry (CX-C1-R2-04, CX-C1-R3-01). If
  the question cannot be answered, the retry runs.

- **One clock (C1, CX-C1-R2-01).** Lifecycle comparisons use database time: a job's
  `started_at` comes from `claim_sync_job`, and when a queued or running job is updated to a
  final state, the trigger `sync_jobs_finalized` sets its `finished_at` (the database's
  transaction time) and `finish_seq` (the organization's finish order), whatever time a worker
  reports. A job **inserted** already final (demo seeding, test fixtures; the application and
  the worker never do this) keeps the finish time it was given and gets the next number.
  Worker clocks only affect timing (a job's own attempt back-off, Azure's wait recorded on a
  capability, which decides when a capability is read again), never which obligation is
  settled. A job re-queued for another attempt keeps its first `started_at`, so its later
  read conservatively does not count for an obligation that finished between its attempts
  (at most one extra retry).

- **Azure's wait across jobs (C1, CX-C1-05).** A temporary failure that came with a
  `Retry-After` records `waitUntil` on the capability. Until then **no job reads that
  capability**, a manual one included: it is reported as `skipped` ("Not read in this run:
  Azure asked CloudLedger to wait until …"), its last result and data are kept, the job is
  `partial`, and a follow-up is planned for the end of the wait. Within a run, once a metrics
  request is answered with such a wait, **no further metrics request is sent in that run**: the
  resources not yet read keep their earlier status and stay first in the rotation, and the
  result says how many were not read (CX-V1-04). A temporary failure without a wait does not
  stop the run.
- **Throttling within a request (F-151).** The transport reads `Retry-After` (seconds or
  HTTP date) and the Cost Management headers
  `x-ms-ratelimit-microsoft.costmanagement-{qpu,entity,tenant}-retry-after` and
  `x-ms-ratelimit-microsoft.consumption-retry-after`, waits for the longest requested delay
  and never retries earlier (Microsoft: a request sent before the delay expires is not
  processed). A delay longer than 5 minutes is not waited out in place: the read fails with
  "Azure is limiting requests (throttling) and asked CloudLedger to wait N minutes; this read
  was postponed", the capability reports it, and a follow-up is planned (above).
- **Error messages (C1, CB-70).** Provider failures are shown as a plain sentence with a next
  step, built only from the HTTP status and an allowlisted Azure error code (F-240), for
  example "The connection's identity is not allowed to read this (HTTP 403,
  AuthorizationFailed). Grant the read-only role listed in the Azure connection guide." An
  unrecognized Azure code is left out rather than shown as "Other".

## Job kinds and stages

| Kind         | Capabilities                                                                                              |
| ------------ | --------------------------------------------------------------------------------------------------------- |
| `full`       | all 21 capabilities below                                                                                 |
| `inventory`  | inventory, resource health, Service Health, impacted resources, planned maintenance                       |
| `costs`      | costs, cost forecast                                                                                      |
| `security`   | Defender, Secure Score, Defender plans                                                                    |
| `metrics`    | metrics                                                                                                   |
| `activity`   | activity                                                                                                  |
| `changes`    | Resource Graph change history (C2)                                                                        |
| `governance` | locks, RBAC role assignments, Azure Policy (C2, C5)                                                       |
| `monitoring` | Monitor alerts, Backup items, Backup jobs, patch assessment, impacted resources, planned maintenance (C5) |
| `validate`   | none (authenticates and refreshes the subscription list)                                                  |
| `identity`   | Microsoft Graph connections only: users, groups, applications and their relations                         |

The narrow kinds `changes`, `governance` and `monitoring` exist for bounded retries; users and
the scheduler start `full` jobs. Existing connections get the C2–C6 capabilities on their next
Full Sync without any user action (worker contract 3; Microsoft Graph Core raised it to 4, the choice of subscriptions
to 5, the relations of a directory to 6, and their limits to 7).

A `full` job runs these stages in order. **Each stage fails in isolation**: an error is
recorded against its capability and the next stage still runs.

1. **Load context** — the connection must match the job's organization and client, be
   enabled and not synthetic. The credential is decrypted in memory.
2. **Discover subscriptions** — upserted by `(connection_id, external_id)`. The user's choice
   of monitored subscriptions (`is_selected`) is never overwritten.
3. **Inventory** — Azure Resource Graph (`resources`) for the selected subscriptions,
   normalized into provider-neutral resources and relationships, upserted by
   `(subscription_id, external_id_key)`.
   - **Changes:** each resource's configuration is compared with the previous snapshot
     (`compareSnapshots`); created, changed and deleted resources produce `resource_changes`
     with a field-level diff.
   - **Atomic commit (B2-W2, F-505):** the snapshot is first staged under the job's claim
     generation (`sync_stage_reset`, `sync_stage_rows` into `private.sync_snapshot_rows`), then
     `sync_commit_inventory` writes resource upserts, confirmed deletions, `missing_since`
     marks and the change events in **one transaction**, re-validating that every staged row
     belongs to the job's organization, client and connection. A failure while staging or
     inside the commit leaves the previous baseline untouched, so the next sync recomputes
     every change exactly once; if the commit succeeds but its response is lost, the replay
     finds the new baseline together with its events and records nothing twice. Only a
     running job can stage or commit, the worker lease must name its current generation, and
     rows staged by an older generation are never committed.
   - **Completeness (B2-W1, F-12):** Resource Graph results are read with every documented
     truncation signal (`$skipToken`, `resultTruncated`, fewer rows than `totalRecords`), a
     repeated-token check and a page bound. An incomplete snapshot is reported as **partial**
     and never infers a deletion.
   - **Deletions** need a complete snapshot **and** confirmation from Azure Resource Manager,
     because Resource Graph silently omits what the caller may not read and can lag behind
     ARM: a missing resource is deleted when ARM answers that its resource group does not
     exist (`ResourceGroupNotFound`), when ARM no longer lists the (top-level) resource or the
     top-level parent of a child resource, or — for a child whose parent ARM still lists — when
     it is absent from two consecutive complete snapshots. Otherwise it stays active with
     `missing_since` set; if ARM cannot be asked (403, network) the inventory is partial.
   - **Classification** rules assign projects and environments on every sync; manual
     assignments made by users always win and are never overwritten.
4. **Resource health** — `healthresources` availability status, recorded for every resource
   type the table returns (OD-C03-13; Microsoft documents the table for virtual machines only).
   A resource's state and `health_checked_at` change only when a signal for it arrives; one
   Microsoft never returned a status for has no Resource Health data and stays "unknown". Open
   health events are resolved only by a current "Available" signal. Resources that had a
   status but got none this time, and incomplete results, make the capability partial. When the read works but Azure published
   no status at all, the capability is `available` with the message "Access works, but Azure
   published no Resource Health status for these resources; their health is shown as
   unknown, not as healthy" (C1, CB-14): provider access and signal coverage are separate.
   **Service Health** (F-14) — Resource Graph `servicehealthresources`, type
   `Microsoft.ResourceHealth/events`: service issues, planned maintenance, health and security
   advisories, recorded per subscription (`source = service_health`, no resource). A service
   issue is open while Azure reports it Active; maintenance and advisories until their end
   time. Microsoft's status is stored as returned (`provider_status`) and its impact end date
   apart (`impact_end_at`); the end date is never shown as mitigation. Impacted services and
   regions are stored complete. An event without a readable start time is not recorded and makes the capability
   partial; open events Azure no longer reports are resolved only from a complete result.
   Emerging issues are not subscription-bound and are not available through Resource Graph.
   An empty complete answer is recorded with the message that Resource Graph reported no
   active Service Health event (CB-14).
   It is a separate capability (`service_health`): a refused read is shown as missing
   permission and does not affect Resource Health.
5. **Defender** — Microsoft Defender for Cloud assessments (`securityresources`, status
   Unhealthy). Microsoft's state is stored in `provider_status` (Unhealthy or Healthy) beside
   the customer's workflow, which synchronization never changes (OD-C03-18). Severity and
   description are Microsoft's, or "not provided"; nothing is defaulted. Records Microsoft no
   longer returns as Unhealthy in a read subscription are looked up among Healthy assessments:
   a Healthy result marks the record closed in Microsoft; a deletion confirmed by Azure
   Resource Manager is recorded as `resourceDeletedAt`; otherwise a **complete** read marks it
   `notReturnedSince`, and an incomplete or failed read changes nothing. Positive evidence
   (returned again, Unhealthy or Healthy) clears those markers. A new current finding that
   Microsoft rates High raises one `security_finding` notification.
6. **Secure Score** — Microsoft Secure Score items and controls (`securityresources`,
   capability `secure_score`, P-19), stored per subscription and score as returned: nothing is
   computed, averaged or summed. A complete read replaces a score's controls with the returned
   set and marks stored items it no longer returns `not_returned_since`; an incomplete read
   updates what it returned and keeps the rest as last observed (`controls_complete` false).

   CloudLedger's own configuration checks (the former `security` capability) are retired by
   the V1 product contract (CBD-28); their findings are archived, not evaluated (see
   [PRODUCT_CONTRACT.md](./PRODUCT_CONTRACT.md)).

7. **Costs** — two Cost Management queries per subscription, daily `ActualCost` by
   (resource, service) and (resource, charge type), joined exactly (F-01). See
   [COST_MANAGEMENT.md](./COST_MANAGEMENT.md). A malformed, inconsistent, cyclic or capped
   result, or HTTP 204, fails that subscription's cost read and keeps its data; a window is
   replaced atomically (F-02, F-03, F-156). Some subscriptions failing makes the capability
   partial (F-503); per-subscription coverage drives backfill after recovery (F-504).
8. **Metrics** — Azure Monitor metrics for at most 200 resources per run, **oldest attempt
   first** (`resources.metrics_attempted_at`, set on every attempt), so every resource is
   covered over successive runs. Resources whose last read failed for a temporary reason
   (`deferred`) take their turn by the same order: every attempt moves a resource to the back,
   so a resource that stays throttled, with or without a provider wait, cannot hold back the
   others (C1, CX-C1-02, CX-V1T-01).
   - **Windows (C1, CB-10).** Only complete UTC buckets are requested: daily points for the
     14 complete UTC days before today (`timespan` from 00:00 UTC 14 days ago to 00:00 UTC
     today) and hourly points for the 48 complete hours before the current hour. Because the
     window starts on a boundary, Azure's buckets start on UTC days and hours. Microsoft does
     not document how buckets align to an unaligned start or whether the end is inclusive, so
     a point is stored only if it starts on its boundary (F-510), lies inside the window and
     ends by the window end (the bucket still in progress is never stored), and is the first
     point for its bucket; misaligned and repeated points make the capability partial. Points
     outside the window are counted in the job statistics (`metric_points_outside_window`).
     A response in another grain than requested (`interval`, compared as a duration, so
     `PT60M` equals `PT1H`) is not used (Azure adjusts the grain only when asked to). Writes are upserts by (resource, metric, grain, bucket), so a
     repeated sync stores nothing twice.
   - **Outcome per resource (C1, CB-71, CX-C1-03).** `metrics_status` records the last
     attempt: `collected` (usable points stored), `no_data` (Azure answered with empty
     series), `rejected` (Azure returned points, or a response in another grain, but none
     could be used), `partial` (some metrics stored, others failed or were rejected),
     `deferred` (temporary failure such as throttling) or `failed` (any other failure, such
     as missing permission). `metrics_collected_at` changes only when points were stored.
     Only `no_data` counts as evidence for the "workloads without monitoring data"
     recommendation (CB-46).
   - **Diagnostics (C1, CB-11, CX-C1-01).** A resource whose read failed, or for which some
     metrics could not be used, is named in the capability message with its error class
     (`missing permission`, `temporary error or throttling`, `request rejected as not valid`,
     `not available`, …) and recorded as a job event whose `data` holds the resource id, name,
     type, outcome, error class, per-metric codes and rejected metrics. Per-metric codes come
     from a fixed allowlist (`ProviderError`, `NotReturned`, `InvalidRequest`,
     `IntervalAdjusted`): Azure's own per-metric `errorCode` text is never kept. These
     per-resource events are not written to the worker's console log.
   - **Worker console log (CX-C1-R-03).** Job events and messages are the tenant's own data,
     stored under RLS. The worker's console log is for operators and leaves tenant isolation,
     so it receives only lines built from fixed words, capability names, statuses, error
     classes and engine-made times (for example `metrics: partial (temporary)`,
     `costs: one subscription failed (missing permission)`): never a resource, subscription or
     tenant name and never message text.
     When Azure rejects a combined request as not valid (HTTP 400), each metric is read on its
     own so the others are still collected, and the rejected metric is reported per metric.
   - Coverage ("200 of 350 resources") and Azure's per-metric `errorCode` answers (HTTP 200
     with an error for one metric) make the capability partial (F-186, O-06). An empty series
     without an error means no data, never zero.
9. **Activity** — Activity Log events of the subscription since the last **complete** activity
   read, with one hour of overlap (7 days on the first run, at most 89 days back). All pages
   are read up to a page bound; a capped read is partial and is caught up in the next run
   (F-150). The endpoint returns events of every category, not only Administrative: stored
   events include Policy and Recommendation events (C1, CB-15). Every event except explicit
   `/read` operations is kept, including state-changing actions such as VM start,
   deallocate, restart or `listKeys` (F-152). Each stored row is **one event**, identified by
   `eventDataId` (inserts are idempotent, so the overlap stores nothing twice); the events of
   one operation (for example Started, then Succeeded) share `correlation_id`, which the
   portal uses to group them, so CloudLedger's event count is higher than the portal's
   operation count by design. Microsoft documents a typical latency of 3–20 minutes; an
   event that becomes visible more than an hour after its timestamp is not read by the
   overlap (see KNOWN_LIMITATIONS.md).
10. **Recommendations** — Azure Advisor only (`advisorresources`); CloudLedger's own rules
    were retired by the V1 product contract (CBD-28, OD-C03-04). Each record is identified by
    its Advisor recommendation id, lower-cased (`advisor:<id>`, or `advisor:sha256:<hex>` above
    300 characters), and only when that id lies under the subscription it was read from; other
    rows are counted (`advisor_unverified_identity`) and not stored. Impact, category, problem
    and solution are stored as Advisor returned them, or left empty: nothing is defaulted.
    Advisor's state (`properties.recommendationStatus`: New, InProgress, Completed, Postponed,
    Dismissed) is stored in `provider_status` beside the customer's workflow and never changes
    it (OD-C03-18); each change is recorded as a `provider_state` history row by the database
    trigger. A missing or undocumented state is stored as not reported, with the raw value in
    the evidence. A record Advisor did not return in a subscription that was read
    **completely** is marked `notReturnedSince`; a deletion confirmed by Azure Resource Manager
    is recorded as `resourceDeletedAt`. An incomplete, failed or unread subscription changes
    nothing. Savings estimates (`savingsAmount`, `annualSavingsAmount`, `savingsCurrency`)
    are captured as the exact JSON number text (a `JSON.parse` reviver with source-text
    access; the worker logs a warning at start if the runtime lacks it, and the values are
    then recorded as unavailable), validated as positive decimals with a three-letter
    currency, and stored individually in `advisor_savings_amount` and
    `advisor_annual_savings_amount` (exact `numeric`). An unusable value is kept in the
    evidence with its reason (`advisor_savings_unusable`). Estimates are never added together.
    Each run records `advisor_rows`, `advisor_records`, `advisor_opened` and
    `advisor_not_returned` in the job statistics (C1, CB-16).
    Lifecycle history of findings and recommendations is written by database triggers in the
    same statement as each status change (N-02); the worker only supplies the note.
11. **Budgets** — budget utilization is re-evaluated on actual spend (known days only) and
    newly crossed thresholds create notifications. Forecasts and anomaly detection are retired
    by the V1 product contract (PC-1, PC-10); `budget_alerts.forecast_amount` is no longer
    written and earlier values are kept as history.
12. **Finish** — connection status, capability statuses, `last_sync_at` (every finished run)
    and `last_successful_sync_at` (a run that was not `failed`, i.e. succeeded or partial) are
    updated; a sync summary is recorded in `sync_job_events`. Whether each capability's data
    is complete is its own `lastCompleteAt`.

### C2–C6 stages (Microsoft records)

A `full` job runs, in this order: inventory, resource health, Service Health, **impacted
resources**, **planned maintenance**, Defender, Secure Score, **Defender plans**, costs,
**cost forecast**, metrics, activity, **change history**, **locks**, **RBAC**, **Policy**,
**Monitor alerts**, **Backup items**, **Backup jobs**, **patch assessment**, Advisor. Each new
stage has its own capability status, freshness, coverage and the statistics
`requests_<capability>` and `ms_<capability>`, and fails in isolation like the C1 stages.

- **Microsoft records** (`provider_records`): snapshot sources (locks, RBAC, Defender plans,
  Policy, Backup items, patch assessment, impacted resources, maintenance) are staged and
  committed atomically per capability by `sync_commit_provider_records`; a record Microsoft
  no longer returns is marked not returned (`last_returned_at` kept), never deleted or
  "resolved". Event sources (change history, Backup jobs) are appended idempotently by
  Microsoft id. An incomplete read never marks anything as not returned.
- **Cost forecast** (`cost_forecasts`): the exact subscription-level
  `POST …/providers/Microsoft.CostManagement/forecast` (ActualCost, Custom period today →
  month end, Daily, `includeActualCost: false`); the transport guard allows no other forecast
  path. Values, dates, currencies and `CostStatus` are stored as returned, never added to
  actual cost or across currencies. Microsoft asks for at most one forecast read a day: a
  subscription whose forecast was already read in the current UTC day is skipped and its
  forecast kept (the run note says so). A failed forecast never touches actual costs; a
  Cost Management wait recorded by the actual-cost stage of the same run skips the forecast
  (shared QPU quota). HTTP 204 and offer errors are `unsupported`; 401/403 are
  `missing_permission`.
- **Monitor alerts** (`monitor_alerts`, history in `monitor_alert_history`): Microsoft's
  condition, state and severity are stored apart from CloudLedger's workflow (status,
  assignee, note), which a sync never overwrites. Newly observed Sev0/Sev1 fired alerts
  create one notification each (category `monitor_alert`, linking to Monitoring).
- **Shared quota waits** (`private.provider_quota_waits`): when Azure asks one connection to
  wait, the wait is recorded under a SHA-256 of the quota holder Microsoft documents —
  Resource Graph: tenant and application (per principal); Cost Management: tenant (per-tenant
  QPU quota). A Resource Graph wait is shared only after a 429 (throttling); a 5xx with a
  retry delay stays on its own capability (CX-C2C6-01). Other connections sharing that quota
  skip the scope's capabilities until it
  expires (recorded as skipped, last-known data kept, the message names the reason). A
  connection's own waits stay per capability, as in C1, with one addition: a Resource Graph
  **429** (throttling, `throttled` on the capability) makes the connection's other Resource
  Graph sources skip too, for the rest of the run and in later runs until the wait ends; a
  5xx of one source does not. Each skipped capability keeps its own status and data. ARM
  limits are not shared.
- **Forecast cadence:** a subscription's forecast is read at most once per UTC day; the day's
  successful read is recorded on the subscription (`cloud_subscriptions.forecast_read_at`),
  also when Microsoft returned no rows. A failed read is retried the same day.

### Identity job (Microsoft Graph)

A Microsoft Graph connection has one job kind, `identity`, on the same queue, lease and schedule. The
worker chooses the engine by the connection's provider (`src/lib/sync/identity-engine.ts`); an Azure
connection never gets this kind, and a Graph connection never gets an Azure one. This is the same with one
App Registration for both (GR-11): two connections, two jobs, and a failure of one does not reach the other.

1. **Sign-in and own permissions.** If the application can change something (GR-10), the job ends here
   and nothing is read.
2. **Four lists, independent of each other.** One failure does not stop the others.
3. **A list is stored only after it was read to its end** (`sync_stage_rows`, then
   `sync_commit_directory` in one transaction, which also stores the date of the read). A failed,
   incomplete or refused read keeps the last complete list. An empty user list is a failed read,
   because every tenant has at least one user.
4. **Objects missing from complete reads.** The first one without an object only remembers it (`missing_since`); the
   second sets `not_returned_since` (L-02). Never "deleted": reading to the last page does not prove one moment in time.
   **Relations** follow after the lists: owners, granted permissions, federated credentials and direct members, each with
   its own state (`sync_commit_directory_links`). A failed relation never stops a list. Differences between two complete
   reads become the history. [Details](./progress/IDENTITY_V1_EXPANSION.md).
5. **Throttling:** `Retry-After` is honoured. A longer wait is stored per tenant and application, shared
   by every connection that uses the same pair, and the unread lists are retried later. A postponed
   list keeps its data and date and is shown as not read again, not as current.
6. **Credential notices** are written after the commit (30 days or the organization's value, 7 days,
   expired; once each). The first read sends one summary. A daily check covers dates that pass between
   reads.
7. **When a person is needed.** The connection becomes `error`, and leaves the schedule, only when
   repeating cannot help: sign-in refused, a permission that allows changes, or all four lists refused.
   Failed reads of all lists and an unreachable Microsoft Entra ID leave it `degraded`, so the follow-up
   and the schedule try again.
8. **A job that ends without its engine** (the worker stopped for good, or failed outside it): when it
   becomes `failed`, the database marks the lists its last attempt did not store as not read (trigger
   `sync_jobs_unread_lists`; `private.directory_reads` records which attempt stored each list). While
   it can still be repeated, nothing changes. If the connection is locked at that moment, for example
   because it is being disconnected, the next maintenance run (`enqueue_scheduled_syncs`) marks them.

## Outcome and capability status

| Job status  | Meaning                                                                    | Connection status |
| ----------- | -------------------------------------------------------------------------- | ----------------- |
| `succeeded` | Every capability in the job completed                                      | `active`          |
| `partial`   | At least one capability failed, lacks permission or is incomplete          | `degraded`        |
| `failed`    | Nothing could be synchronized (authentication, configuration, fatal error) | `error`           |

Each capability is recorded as `available`, `partial` (ran, but the result is known to be
incomplete), `missing_permission`, `unsupported`, `error` or `unknown`, with a message,
`checkedAt` (this run), `lastCompleteAt` (when it last completed with a complete result) and,
after a temporary failure with a provider wait, `waitUntil`. The connections page shows the
last finished job's time, kind and outcome together, each capability's last read from the
last job that actually read it (a run that skipped it during Azure's wait is shown as "Not
read in the latest run", never as its last read), and a queued automatic retry only next to
the capabilities it was queued for (C1-11, CX-C1-06, CX-C1-R-04). All of this comes from
`connection_sync_states(organization, client)`, computed **per connection** in the database
with the caller's row-level security and no global row limits: every queued or running job
(at most one per kind), the last finished job, the last job with security posture totals, and
per capability its last read, whether the latest job that held it skipped it, and the retry
queued for it (CX-C1-R2-03). The dashboard's connection card, the action center's sync items
and the posture view use the same state, never a capped list of the newest jobs. The page
polls it every 5 seconds while a job is queued or running and every minute otherwise, and
refreshes the connection, its capabilities and the workspace data when its `cursor` (the
organization's finish order, advanced by every job that reaches a final state) changes or an
active job is no longer active, however many jobs finished between two looks (C1, CB-13,
CX-C1-10, CX-C1-R2-03). The history table below it shows the newest 200 jobs for reading only.
It labels each capability's count (Activity Log: individual events, not grouped operations).
**Pagination** (`ArmTransport.pages`) ends normally only when Azure returns no `nextLink`; a
repeated link, a malformed page or the page bound raises `IncompleteResultError` (F-150,
F-256). An incomplete subscription list fails discovery rather than silently skipping
subscriptions. The UI shows unavailable capabilities as
"data unavailable — missing permission" rather than as zero cost or zero findings.

## Running the worker

```powershell
pnpm worker                              # continuous: polls every 5 s, maintenance every 5 min
pnpm worker --once                       # process the queue until empty, then exit
pnpm worker --once --max-seconds 840     # bounded run for a scheduler
pnpm worker --scope-connection <id>      # development only: one connection, no housekeeping or email
```

`--max-seconds` stops claiming new jobs after the budget; the current job always finishes.
With `WORKER_HEALTH_PORT` set the worker serves `GET /health` (G-05). Hosting models, the
container image, monitoring queries and runbooks are in
[WORKER_OPERATIONS.md](./WORKER_OPERATIONS.md).

The worker also delivers notification emails every 30 s (G-03): `claim_notification_emails`
hands out due emails after re-checking that each recipient is still a member with the
notification's permission and client access and still wants email; the worker renders them
(`src/lib/email/templates.ts`) and sends them through `EMAIL_TRANSPORT`, then records the
outcome with `complete_notification_email`. Failures are retried with backoff (2–16 min) and
dropped after five attempts; alerts not sent within seven days expire. Delivery is at least
once: if recording the outcome fails, the claim expires after five minutes and the email may
be sent again.

The worker needs `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY` and the
`CREDENTIAL_ENCRYPTION_KEYS` used when the credentials were stored. `SIGINT`/`SIGTERM` stop it
after the current job (an idle poll is cut short). Logs never include credentials or tokens.

Maintenance (every 5 minutes): `recover_stale_sync_jobs(600)`, `enqueue_scheduled_syncs()`,
`schedule_pending_sync_follow_ups()`, then retention and credential notices in small turns for up to
30 seconds ([how](./DATABASE.md#retention)), and orphaned profile pictures. On a database without
migration `20261230000200` the worker uses `notify_expiring_credentials()` and `apply_retention()` as before.
