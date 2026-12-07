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

- **Queueing.** `request_sync(connection, kind)` requires `sync.trigger` and refuses demo or
  disabled connections. A unique index allows at most one queued or running job per
  connection and kind, so repeated clicks do not pile up.
- **Scheduling.** Worker maintenance calls `enqueue_scheduled_syncs()` every 5 minutes; it
  queues a `full` sync for every active, non-synthetic connection whose last success is
  older than the organization's `sync_interval_hours` (1–168, enforced by a constraint; an
  unreadable value falls back to 24 hours rather than aborting scheduling for every tenant).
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

## Job kinds and stages

| Kind        | Capabilities                                                            |
| ----------- | ----------------------------------------------------------------------- |
| `full`      | inventory, resource health, security, costs, metrics, activity, Advisor |
| `inventory` | inventory, resource health                                              |
| `costs`     | costs                                                                   |
| `security`  | security                                                                |
| `metrics`   | metrics                                                                 |
| `activity`  | activity                                                                |
| `validate`  | none (authenticates and refreshes the subscription list)                |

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
   - **Deletions** are inferred only when the inventory query was complete. A truncated
     result never marks resources as deleted.
   - **Classification** rules assign projects and environments on every sync; manual
     assignments made by users always win and are never overwritten.
4. **Resource health** — `healthresources` availability status.
5. **Security** — CloudLedger's configuration checks (`src/lib/domain/security-rules.ts`)
   plus Microsoft Defender for Cloud assessments (`securityresources`). Findings are
   reconciled: new ones open, fixed ones resolve automatically, and user triage (acknowledged,
   accepted risk, false positive) is preserved.
6. **Costs** — Cost Management query, daily `ActualCost` grouped by resource, service,
   meter category, resource group, location and charge type. See
   [COST_MANAGEMENT.md](./COST_MANAGEMENT.md).
7. **Metrics** — Azure Monitor metrics for up to 200 resources: daily points for 14 days and
   hourly points for 48 hours.
8. **Activity** — administrative activity-log events since the last successful sync, with
   one hour of overlap (7 days on the first run).
9. **Recommendations** — CloudLedger rules plus Azure Advisor (`advisorresources`).
   Recommendations that no longer apply are completed automatically, but only when their
   source answered; if Advisor was unavailable, its existing recommendations stay open.
10. **Budgets and anomalies** — budget utilization and forecasts are re-evaluated, threshold
    alerts and cost anomalies create notifications.
11. **Finish** — connection status, capability statuses and `last_successful_sync_at` are
    updated; a sync summary is recorded in `sync_job_events`.

## Outcome and capability status

| Job status  | Meaning                                                                    | Connection status |
| ----------- | -------------------------------------------------------------------------- | ----------------- |
| `succeeded` | Every capability in the job completed                                      | `active`          |
| `partial`   | At least one capability failed or lacks permission; the rest was stored    | `degraded`        |
| `failed`    | Nothing could be synchronized (authentication, configuration, fatal error) | `error`           |

Each capability is recorded as `available`, `missing_permission`, `unsupported`, `error` or
`unknown`, with the provider's message. The UI shows unavailable capabilities as
"data unavailable — missing permission" rather than as zero cost or zero findings.

## Running the worker

```powershell
pnpm worker          # continuous: polls every 5 s, maintenance every 5 min
pnpm worker --once   # process the queue until empty, then exit
```

The worker needs `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY` and the
`CREDENTIAL_ENCRYPTION_KEYS` used when the credentials were stored. `SIGINT`/`SIGTERM` stop it
after the current job. Logs never include credentials or tokens.

Maintenance (every 5 minutes): `recover_stale_sync_jobs(600)`, `enqueue_scheduled_syncs()`,
`apply_retention()`.
