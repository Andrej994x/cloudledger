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
  connection and kind, so repeated clicks do not pile up.
- **Scheduling.** Worker maintenance calls `enqueue_scheduled_syncs()` every 5 minutes; it
  queues a `full` sync for every active or degraded, eligible connection whose last success
  is older than the organization's `sync_interval_hours` (1–168, enforced by a constraint; an
  unreadable value falls back to 24 hours rather than aborting scheduling for every tenant).
  An active or degraded connection that is not eligible is marked `error` with the reason
  instead of being queued, and is not scheduled again until it is fixed (for example by
  updating its credential).
- **Claiming.** `claim_sync_job(worker_id)` atomically takes the oldest due job; several
  workers can run side by side. Every claim increments the job's `claim_generation`.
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
- **Retries.** Transient failures (throttling, 5xx, network) are retried up to
  `max_attempts` (default 3) with back-off `min(3600, 60 × 2^attempts)` seconds, respecting
  Azure `Retry-After`. Permanent failures — no stored credential, invalid secret, tenant not
  found, consent missing — are not retried.
- **Throttling within a request (F-151).** The transport reads `Retry-After` (seconds or
  HTTP date) and the Cost Management headers
  `x-ms-ratelimit-microsoft.costmanagement-{qpu,entity,tenant}-retry-after` and
  `x-ms-ratelimit-microsoft.consumption-retry-after`, waits for the longest requested delay
  and never retries earlier (Microsoft: a request sent before the delay expires is not
  processed). A delay longer than 5 minutes is not waited out in place: the read fails with
  "Azure asked to wait N seconds … deferred to the next run", and the capability reports it.

## Job kinds and stages

| Kind        | Capabilities                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------- |
| `full`      | inventory, resource health, Service Health, security, Defender, costs, metrics, activity, Advisor |
| `inventory` | inventory, resource health, Service Health                                                        |
| `costs`     | costs                                                                                             |
| `security`  | security, Defender                                                                                |
| `metrics`   | metrics                                                                                           |
| `activity`  | activity                                                                                          |
| `validate`  | none (authenticates and refreshes the subscription list)                                          |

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
4. **Resource health** — `healthresources` availability status. Microsoft documents this
   table as covering virtual machines only, so other types are shown as "not reported". A
   resource's state and `health_checked_at` change only when a signal for it arrives; open
   health events are resolved only by a current "Available" signal. VMs without a signal and
   incomplete results make the capability partial.
   **Service Health** (F-14) — Resource Graph `servicehealthresources`, type
   `Microsoft.ResourceHealth/events`: service issues, planned maintenance, health and security
   advisories, recorded per subscription (`source = service_health`, no resource). A service
   issue is open while Azure reports it Active; maintenance and advisories until their end
   time. An event without a readable start time is not recorded and makes the capability
   partial; open events Azure no longer reports are resolved only from a complete result.
   Emerging issues are not subscription-bound and are not available through Resource Graph.
   It is a separate capability (`service_health`): a refused read is shown as missing
   permission and does not affect Resource Health.
5. **Security** — CloudLedger's configuration checks (`src/lib/domain/security-rules.ts`;
   per-rule sources, evidence and exceptions in [SECURITY_RULES.md](./SECURITY_RULES.md)).
   Before the rules run, evidence that Resource Graph does not return is collected read-only
   (`src/lib/cloud/providers/azure/security-evidence.ts`, F-15):

   | Evidence            | Resource types    | Read (GET unless noted)                                                  |
   | ------------------- | ----------------- | ------------------------------------------------------------------------ |
   | SQL firewall rules  | SQL servers       | `…/firewallRules` (api 2023-08-01, every page)                           |
   | SQL server auditing | SQL servers       | `…/auditingSettings/default` (2023-08-01)                                |
   | App Service config  | App Service sites | `…/config/web` (2023-12-01)                                              |
   | Diagnostic settings | Key vaults, NSGs  | `…/providers/Microsoft.Insights/diagnosticSettings` (2021-05-01-preview) |
   | Azure Backup items  | Virtual machines  | Resource Graph `recoveryservicesresources` (query POST)                  |

   At most 600 configuration reads run per synchronization, four at a time, checking the
   job's lease between batches. A read that fails (for example HTTP 403) or is skipped by
   the bound leaves the affected checks **unknown** with the reason — no finding is created,
   reopened or resolved from missing evidence — and the stage reports `partial` with one
   line per evidence kind. The evidence is used for evaluation only and is not stored on the
   resource. Findings are reconciled: new ones open, fixed ones resolve automatically, and
   user triage (acknowledged, accepted risk, false positive) is preserved. The run's posture
   totals and evaluation time are stored in the job's stats (`posture_*`), so an accepted
   finding is credited only against the evaluation that observed it (F-102).

6. **Defender** — Microsoft Defender for Cloud assessments (`securityresources`), a separate
   capability (F-188): its failure is shown as such and never hidden behind the local rules.
   Defender findings are resolved by absence only from a complete result.
7. **Costs** — two Cost Management queries per subscription, daily `ActualCost` by
   (resource, service) and (resource, charge type), joined exactly (F-01). See
   [COST_MANAGEMENT.md](./COST_MANAGEMENT.md). A malformed, inconsistent, cyclic or capped
   result, or HTTP 204, fails that subscription's cost read and keeps its data; a window is
   replaced atomically (F-02, F-03, F-156). Some subscriptions failing makes the capability
   partial (F-503); per-subscription coverage drives backfill after recovery (F-504).
8. **Metrics** — Azure Monitor metrics for at most 200 resources per run, **oldest collection
   first** (`resources.metrics_collected_at`), so every resource is covered over successive
   runs: daily points for 14 days and hourly points for 48 hours. Coverage ("200 of 350
   resources") and Azure's per-metric `errorCode` answers (HTTP 200 with an error for one
   metric) make the capability partial (F-186, O-06). An empty series without an error means
   no data, never zero. A point that does not start on a UTC day (daily) or hour (hourly) is
   not stored and makes the capability partial (F-510).
9. **Activity** — administrative activity-log events since the last **complete** activity
   read, with one hour of overlap (7 days on the first run, at most 89 days back). All pages
   are read up to a page bound; a capped read is partial and is caught up in the next run
   (F-150). The Administrative category records create, update, delete and **action**
   operations (Microsoft); every event except explicit `/read` operations is kept, including
   state-changing actions such as VM start, deallocate, restart or `listKeys` (F-152).
10. **Recommendations** — CloudLedger rules plus Azure Advisor (`advisorresources`).
    Recommendations that no longer apply are completed automatically, but only when their
    source answered completely; if Advisor was unavailable or incomplete, its existing
    recommendations stay open. Advisor's lifecycle state (`properties.recommendationStatus`,
    F-185) is respected: Completed, Postponed or Dismissed never creates or reopens an item
    and closes an open one (completed, or dismissed for Postponed/Dismissed) with the state
    recorded in `provider_status`; when Advisor reactivates it, it is reopened. Security
    recommendations are exempt (Microsoft supports only the Active state for them), a
    missing or undocumented state is treated as active and shown as "not reported", and a
    dismissal made in CloudLedger is never overridden.
    Lifecycle history of findings and recommendations is written by database triggers in the
    same statement as each status change (N-02); the worker only supplies the note.
11. **Budgets and anomalies** — budget utilization and forecasts are re-evaluated, threshold
    alerts and cost anomalies create notifications.
12. **Finish** — connection status, capability statuses and `last_successful_sync_at` are
    updated; a sync summary is recorded in `sync_job_events`.

## Outcome and capability status

| Job status  | Meaning                                                                    | Connection status |
| ----------- | -------------------------------------------------------------------------- | ----------------- |
| `succeeded` | Every capability in the job completed                                      | `active`          |
| `partial`   | At least one capability failed, lacks permission or is incomplete          | `degraded`        |
| `failed`    | Nothing could be synchronized (authentication, configuration, fatal error) | `error`           |

Each capability is recorded as `available`, `partial` (ran, but the result is known to be
incomplete), `missing_permission`, `unsupported`, `error` or `unknown`, with a message and
`lastCompleteAt` (when it last completed with a complete result).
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
`apply_retention()`.
