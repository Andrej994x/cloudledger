# Worker operations

The synchronization worker (`scripts/worker.ts`) is a separate Node.js 22 process. It:

- claims and runs sync jobs;
- recovers stale jobs;
- enqueues scheduled syncs;
- applies retention;
- delivers notification emails.

The Next.js app never runs jobs: it only queues them. This page describes the supported ways
to host the worker, its configuration, health signal and runbooks. **No hosting has been
deployed or load-tested**, and no vendor, price or quota is asserted here. Production hosting
remains deployment work (see [DEPLOYMENT_READINESS.md](./DEPLOYMENT_READINESS.md)).

## Hosting architecture

```mermaid
flowchart LR
  U["Browser"] --> W["Next.js app<br/>(any Node host or Vercel)"]
  W -- "request_sync (user client, RLS)" --> DB[("Supabase<br/>Postgres + Data API")]
  K["Worker<br/>container or VM"] -- "claim / heartbeat / finish<br/>(secret key)" --> DB
  K -- "read-only GET / documented POST queries" --> AZ["Azure Resource Manager<br/>login.microsoftonline.com"]
  K -- "EmailTransport" --> M["Email provider"]
  H["Host health check"] -. "GET /health" .-> K
```

The worker needs a process that can run a job for as long as it takes. One full synchronization
can make hundreds of Azure requests (at most 600 configuration reads alone). Two models are
supported:

| Model                                  | How it runs                                                                                     | Use when                                                                                   |
| -------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **Always-on (recommended)**            | One or more long-running containers or VMs: `pnpm worker` (image entrypoint without arguments). | Production: jobs start within 5 s, emails go out every 30 s, maintenance runs every 5 min. |
| **Bounded scheduled job**              | A scheduler starts `--once --max-seconds N` every few minutes.                                  | Low-volume or cost-sensitive deployments; the host supports scheduled jobs.                |
| Not supported: request-bound functions | Serverless HTTP functions (for example Vercel Functions) have duration limits.                  | —                                                                                          |

**Request-bound functions.** A job cut off mid-run loses its heartbeat. The job is then
recovered only after 10 minutes and retried, so a job longer than the platform limit never
finishes. Host the Next.js app on such a platform if you like, but not the worker.

**Bounded mode.** `--max-seconds N` stops claiming new jobs after N seconds. The job in
progress finishes, queued emails are delivered, and the process exits with code 0.

- Set the scheduler's own timeout to N plus the longest expected job.
- Set the interval to at most 5 minutes, so scheduled syncs and retention keep their cadence.
- Never let two runs overlap on a host that cannot run them side by side. Overlap is safe for
  the data (see Scaling), but it wastes capacity.

**Scaling.** Several workers may run at once:

- `claim_sync_job` uses `FOR UPDATE SKIP LOCKED`.
- Every claim gets a new `claim_generation`.
- Writes are fenced by the worker lease.
- Email claims use `SKIP LOCKED` with a 5-minute claim.

Add workers when the queue backs up (see Monitoring). Azure throttling is per tenant, so extra
workers do not speed up a single large tenant.

## Container image

`Dockerfile.worker` builds the worker image, using the same `tsx` runtime as `pnpm worker`.
`.dockerignore` sends only `package.json`, `pnpm-lock.yaml`, `tsconfig.json`,
`scripts/worker.ts` and `src/` to the build context.

```powershell
docker build -f Dockerfile.worker -t cloudledger-worker .
docker run --env-file worker.env -p 127.0.0.1:8081:8081 cloudledger-worker
docker run --env-file worker.env cloudledger-worker --once --max-seconds 840
```

The image:

- runs as the unprivileged `node` user;
- has no secrets baked in;
- declares a `HEALTHCHECK` against `/health`.

The image has not been built in the audit environment: that would require pulling
`node:22-slim`. Build and scan it in CI or on the deployment host before first use.

## Configuration

| Variable                                                          | Required              | Notes                                                                                                                                                      |
| ----------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`                                        | yes                   | Same project as the app.                                                                                                                                   |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`                            | yes                   | Used for the per-job lease client.                                                                                                                         |
| `SUPABASE_SECRET_KEY`                                             | yes                   | Secret. Only the app server and the worker may hold it.                                                                                                    |
| `CREDENTIAL_ENCRYPTION_KEYS`, `CREDENTIAL_ENCRYPTION_KEY_VERSION` | yes                   | Secret. Must include every key version stored credentials use (see key rotation).                                                                          |
| `NEXT_PUBLIC_APP_URL`                                             | yes                   | Base of links in notification emails.                                                                                                                      |
| `AZURE_MULTITENANT_CLIENT_ID`, `AZURE_MULTITENANT_CLIENT_SECRET`  | if consent is offered | Secret. Needed for connections created through admin consent.                                                                                              |
| `EMAIL_TRANSPORT`, `EMAIL_FROM`                                   | no                    | `none` drops queued emails as `transport_disabled`. A production provider implements `EmailTransport` (`src/lib/email`) at deployment (specification §27). |
| `WORKER_HEALTH_PORT`                                              | no                    | Turns on `GET /health` (off by default; the image sets 8081).                                                                                              |
| `WORKER_HEALTH_HOST`                                              | no                    | Default `127.0.0.1`; the image uses `0.0.0.0` so the orchestrator can probe it. Never expose the port publicly.                                            |
| `WORKER_MAX_JOB_MINUTES`                                          | no                    | Default 120. A single job running longer makes `/health` report `job_overrun`.                                                                             |

**Network egress.** Allow only the Supabase project, `login.microsoftonline.com`,
`management.azure.com` and the email provider. The transport refuses non-read requests
before they are sent, regardless of egress rules.

## Health signal

`GET /health` returns `200` with `{"status":"ok", …}` or `503` with `{"status":"unhealthy",
"reason": …}`. The body holds only:

- `uptimeSeconds`;
- `jobRunning`;
- `lastPollSecondsAgo`.

It carries no organization, job or connection data. Only `GET` and `HEAD` are answered.

| Reason              | Meaning                                                          | Host action                               |
| ------------------- | ---------------------------------------------------------------- | ----------------------------------------- |
| `queue_unreachable` | Three consecutive queue polls failed (database or network down). | Alert; restart only if the database is up |
| `poll_stale`        | No poll for 2 minutes while no job runs (loop stuck).            | Restart                                   |
| `starting`          | No poll completed within 2 minutes of start.                     | Restart; check configuration              |
| `job_overrun`       | One job has run longer than `WORKER_MAX_JOB_MINUTES`.            | Restart (see runbook)                     |
| `stopping`          | A stop signal was received; the current job is finishing.        | Wait for exit                             |

## Shutdown and deploys

`SIGTERM` and `SIGINT` stop new claims and wake the idle poll. The current job finishes, its
result is recorded, and the process exits.

- Give the host a stop grace period longer than a typical job.
- If the host kills the worker anyway, the job's heartbeat stops. After 10 minutes,
  `recover_stale_sync_jobs` re-queues it with back-off, and the fenced lease discards any late
  write from the killed worker.
- Rolling deploys are safe.

## Monitoring

Run these as `service_role` (for example in the Supabase SQL editor). They return counts only.

```sql
-- Queue depth and age of the oldest due job.
select count(*) filter (where status = 'queued' and run_after <= now()) as due,
       min(run_after) filter (where status = 'queued' and run_after <= now()) as oldest_due,
       count(*) filter (where status = 'running') as running,
       count(*) filter (where status = 'running' and heartbeat_at < now() - interval '2 minutes') as quiet_running
from public.sync_jobs;

-- Failed job rate over the last day.
select status, count(*) from public.sync_jobs
where finished_at > now() - interval '1 day' group by status;

-- Email outbox.
select count(*) filter (where sent_at is null and failed_at is null) as pending,
       count(*) filter (where sent_at is null and failed_at is null and attempts > 2) as retrying,
       count(*) filter (where failed_at > now() - interval '1 day') as failed_last_day,
       count(*) filter (where sent_at > now() - interval '1 day') as sent_last_day
from private.notification_email_outbox;
```

Alert on any of:

- `/health` returning 503 for more than 2 minutes;
- an oldest due job older than 15 minutes;
- `quiet_running` greater than 0 for 10 minutes;
- failed jobs above the usual rate;
- `retrying` emails greater than 0 for an hour.

Worker logs are single lines prefixed with `[worker <timestamp>]`. They never contain
credentials, tokens, provider response bodies or email addresses (F-240). Ship them with
request-body logging off.

## Runbooks

### Queue backs up

1. Check `/health` on each worker and the queue query above.
2. If the workers are healthy and busy, add a worker.
3. If the jobs wait on `run_after`, they are backing off after failures. Check the
   failed jobs' `error_summary` in the app's sync history.

### `job_overrun`

1. Restart the worker. The job is recovered after 10 minutes and retried with back-off.
2. If the same connection overruns again, check its tenant for Azure throttling (repeated
   `429` capability messages) and its resource count.

### `queue_unreachable`

1. Check the Supabase project status and the worker's egress.
2. Check that `SUPABASE_SECRET_KEY` is valid and has not been rotated away.
3. The worker resumes polling by itself once the database is reachable.

### Credentials cannot be decrypted

Jobs fail with a credential error after a key change.

1. Make sure `CREDENTIAL_ENCRYPTION_KEYS` lists every key version still referenced.
2. Run `pnpm credentials:rotate --check` from a trusted host with the same keys. It changes nothing
   and names the connections and key versions that cannot be opened. What to do about them:
   [CREDENTIAL_KEY_ROTATION.md](./CREDENTIAL_KEY_ROTATION.md), "Recovery".

### Emails not arriving

1. Check `EMAIL_TRANSPORT` on the worker (`none` drops emails as `transport_disabled`).
2. Check the outbox counts above.
3. Failures are recorded as short codes (`send_failed`). The provider's own logs hold the
   detail.

## Development-only scoped mode

For manual acceptance on a developer machine whose database also holds other connections (for
example test residue), the worker can be limited to **one connection**:

```powershell
corepack pnpm worker --scope-connection <connection id> --preflight   # check and report, then exit
corepack pnpm worker --scope-connection <connection id>               # work on that connection only
```

It is a testing aid, not a production feature.

**What it does in scoped mode:**

- **Jobs:** it claims only that connection's queued jobs (`claim_sync_job_scoped`). Another connection's job is never a fallback. A claimed job is marked `sync_jobs.scoped`.
- **Retries:** the retry lifecycle is unchanged. A finished job records its follow-up intent and queues its own retries (`schedule_sync_follow_up`). Maintenance runs only that connection's stale-job recovery and retry reconciler (`recover_stale_sync_jobs_scoped`, `schedule_pending_sync_follow_ups_scoped`).
- **Housekeeping:** none of the global steps run: no scheduled syncs, no marking of other connections as failed, no retention, no profile-picture sweep, no outbox clean-up.
- **Email:** none is sent, and the outbox is not touched. Notifications are still created, and their emails are queued as usual; they stay queued until a normal worker delivers or expires them.

**Which connections it accepts.** A scoped job runs the normal engine. The engine also writes records that belong to the connection's client or organization rather than to the connection (it retires client-wide recommendations and raises organization-wide budget alerts and their notifications). So the whole organization is the unit of isolation, and the database (`check_worker_scope`, called by every scoped function) accepts an Azure connection only if:

- it is **the only connection of its provider in its client and in its organization** (an Azure and a
  Microsoft Graph connection may stand side by side, because neither can write the other's data); and
- the organization's **audit trail shows this connection created and no other connection of its provider ever created or deleted there**. A deleted connection's subscription- and resource-bound data is deleted with it, but records not tied to a subscription or resource (for example client-wide recommendations) can remain. This rule keeps such leftovers out: every synchronized record in the organization then comes from this connection.

A **Microsoft Graph connection may be one of several** (one per directory; migration `20261225000300`): its job writes only rows of its own connection and tenant, which the database enforces. Its own creation must still be in the audit trail.

**While a scoped job runs**, no connection can be added to its organization: the insert is refused (SQLSTATE 55000). The scoped claim and that check lock the organization row, so a claim and a concurrent insert never both succeed. A connection added between jobs is allowed. If it is a second Azure connection, every later scoped call for Azure refuses, so the worker stops claiming (its queued retries stay queued).

**When it refuses to start** (exit code 2, before any job is claimed):

| Condition                                                                                          | Database calls made first                                         |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| A missing, repeated or malformed scope                                                             | None                                                              |
| `--preflight` without a scope                                                                      | None                                                              |
| Any unknown argument, so a mistyped flag never starts an unscoped worker                           | None                                                              |
| `NODE_ENV=production`                                                                              | None                                                              |
| A Supabase API URL, application URL or Mailpit URL that is not `127.0.0.1`, `localhost` or `[::1]` | None                                                              |
| An email transport other than the bundled local ones (`file`, `console`, `mailpit`, `none`)        | None                                                              |
| A connection that does not exist, is synthetic or is not Azure                                     | The read of that connection only                                  |
| A connection that is not alone in its client and organization, or whose organization had another   | The read of the connection and the read-only `check_worker_scope` |

The database functions apply the same rules (missing, unknown and synthetic scopes, sole connection, connection history). Only the service role may call them.

**Preflight** reads the connection, runs the read-only scope check, and reads its queued and running jobs and the number of other connections' active jobs. It writes nothing.

**Checking isolation after a run.** Compare a record-level fingerprint of the database taken before the run with one taken after: one hash per record of every table, leaving out the scoped organization's and connection's own records. Outside the scope, nothing may differ.

**Guarantees and limits:**

- **Guaranteed by the database while scoped mode runs:**
  - no other connection's job is claimed, recovered or retried;
  - no global housekeeping runs and no email is sent;
  - no connection joins the organization while a scoped job runs;
  - a connection whose organization is shared, or ever held another connection, is refused.
- **Within the scoped organization**, a run changes data as a normal run would: its resources, costs, findings, recommendations, budget alerts, notifications, queued emails, sync jobs and events, the connection's status, and the audit trail. Configuration that people entered there (budgets, policies, classification rules) is read, not changed.
- **Not covered:**
  - **Other writers:** the scope is an operator choice on a developer machine. It does not restrict what a privileged caller, the web application or a second worker would do. Run no other worker against the same database.
  - **Production guard:** it rests on the process environment (`NODE_ENV`, local URLs). Production deployments use a hosted Supabase URL, which is refused.
  - **Audit trail:** the connection-history rule trusts it, so an organization created before the audit trail recorded connections is refused, never accepted.
  - **Interrupted run:** a scoped job left `running` by a crash keeps new connections out of its organization until the scoped worker's stale-job recovery (10 minutes) requeues it.
- **Normal operation** (no `--scope-connection`) behaves as before, with these differences in how bad arguments are handled:
  - an unknown argument now stops the worker instead of being ignored;
  - every invalid or unknown argument exits with code **2** and a one-line `refused to start` message. Before, an invalid `--max-seconds` raised an uncaught error, which printed a stack trace and exited with code 1;
  - a flag value is now read only right after its flag: `--max-seconds 60` still works, and a lone `--` is ignored.

  The documented invocations (`--once`, `--max-seconds N`, and the image entrypoint without arguments) are unaffected. A supervisor that tells exit code 1 from 2 for invalid configuration sees 2 now.

### One organization (`pnpm worker:dev`)

For manual testing with real connections: a worker that keeps running and does whatever people ask for in **one
organization**, including clients and connections added while it runs. No restart is needed for those.

```powershell
corepack pnpm worker:dev start  --organization <organization id>   # work until stopped
corepack pnpm worker:dev status --organization <organization id>   # is it running, its queue, last results
corepack pnpm worker:dev stop   --organization <organization id>   # stop it after its current job
```

`start --once` works until no job is due and then exits. Ctrl+C in its terminal stops it too, after the current job.

- **What it takes:** queued jobs of that organization with the trigger `initial`, `manual` or `retry`, in the normal
  order (priority, then age), one at a time per connection. A check of the subscriptions queued before a Full Sync
  runs before it.
- **How it runs them:** exactly as the normal worker (`processNextJob`): the same reads, retries, lease and heartbeat.
- **What it never does:** take, recover or retry a job of another organization or of a synthetic connection, take a
  `scheduled` job, queue periodic synchronizations, apply retention, or send an email (queued emails stay in the outbox).
- **When it refuses to start** (exit code 2, nothing claimed): a missing, malformed, unknown or demo organization;
  `NODE_ENV=production`; a Supabase API, application or database URL that is not this machine; an API and a database URL
  that lead to different databases; a database that expects another worker version; or a second worker for the same
  organization. After a migration that changes the worker version, start it again.
- **Interrupted run:** if its process is killed during a job, the job stays "running" until it is recovered: at least
  10 minutes later, by a worker of the same organization. Use `stop` instead.
- **Where the limit is:** in the statements this worker sends (`src/lib/sync/organization-worker.ts`), not in new database
  functions, so nothing changes for a deployment. The normal worker has no such limit: do not run it (`pnpm worker`)
  against a database with other people's or test records.
- **Unlike `--scope-connection`,** it accepts several Azure connections, because the whole organization is its scope: the
  client- and organization-wide records a job writes stay inside it.

### One controlled Full Sync (`pnpm sync:controlled`)

For an owner-authorized acceptance run of exactly one job (`docs/progress/C2_C6_REAL_AZURE_PLAN.md`):

```powershell
corepack pnpm sync:controlled --connection <connection id> --job <authorized job id> --preflight
corepack pnpm sync:controlled --connection <connection id> --job <authorized job id>
```

- **What it accepts:** the same local-environment and sole-connection rules as scoped mode. Since
  Microsoft Graph Core an Azure connection must be the only one **of its provider** in its client and
  organization. Microsoft Graph connections can stand beside it and beside each other.
  The job must be the connection's queued, untouched (`attempts = 0`) manual job, a Full Sync for
  Azure or an identity synchronization for Microsoft Graph, and
  first in that connection's queue. Otherwise it refuses with exit code 2 and claims nothing.
  `SUPABASE_DB_URL` must be local.
- **What it does:** it claims and runs only that job with the single-attempt reader. There is
  no polling, maintenance, scheduled sync, retention, email delivery or follow-up scheduling.
- **Queue check:** before and after the run it fingerprints every other queued or running job
  (SHA-256 of kind, trigger, status, priority, `run_after`, attempts, claim generation, lock and
  follow-up fields) and reports whether they changed. Exit code 3 means the job ran but the
  rest of the queue changed.
- **Follow-ups:** a follow-up the job asks for is recorded on the job
  (`follow_up_state = 'pending'`) and printed, but it is not queued. A later regular Worker's
  maintenance would queue it, so none runs against that database until the owner has decided.
- **Exit codes:**
  - `0`: done, or preflight passed, and the queue is unchanged;
  - `2`: refused, or stopped by an error;
  - `3`: the queue changed;
  - `1`: the result was not recorded.

#### Only the list of subscriptions (`--subscriptions-only`)

For an approved read of the list alone, for example to confirm the tenant of a stored subscription:

```powershell
corepack pnpm sync:controlled --subscriptions-only --organization <organization id> --client <client id> --connection <connection id> --job <authorized job id> --preflight
corepack pnpm sync:controlled --subscriptions-only --organization <organization id> --client <client id> --connection <connection id> --job <authorized job id>
```

- **All four IDs are required and must belong together.** The job must be the connection's queued,
  untouched manual check of the list ("Look for subscriptions" in the connection details). Every rule above applies too.
- **It cannot become a synchronization.** A Full Sync job is refused here, and a check of the list is
  refused without the flag. The reader can send one `GET /subscriptions` and nothing else
  (`SubscriptionListTransport`): no second request, no retry, no other address.
- **It cannot change what is monitored.** A subscription found now waits for a choice. A connection that
  monitors new subscriptions automatically is refused.
- **A list with a further page stops there.** The page is not requested, nothing is stored, the job ends as
  failed with that reason, and the connection keeps its state.
- **A temporary failure changes only the job.** If Microsoft cannot be reached or limits the request, a connection that
  worked before keeps its state and times. A refused sign-in or list is recorded on the connection, and the next list
  that succeeds restores the state its sources had. This holds for every check of the list, also by a general worker.
- **What it stores:** name, state, offer and tenant of the returned subscriptions, the time of the check, and the
  record of the job.

## Verification status

What is covered:

- Scoped mode:
  - `tests/unit/worker-runtime.test.ts`, `tests/unit/scoped-worker.test.ts` and `tests/unit/worker-script-scope.test.ts`: the real script against a local request recorder, refusing before any database call, and preflight making reads only;
  - `tests/integration/c1-scoped-worker.test.ts`;
  - `supabase/tests/database/032_c1_scoped_worker.test.sql`.
- One organization (`pnpm worker:dev`): `tests/unit/organization-worker-args.test.ts` and
  `tests/integration/organization-worker.test.ts` (isolation, order, many claims at once, retries, recovery, one worker per
  organization, and the real command from start to stop).
- `tests/unit/worker-runtime.test.ts`: argument parsing, configuration defaults, every health
  state, the HTTP endpoint (status codes, method check, no tenant fields), the drain-once mode,
  the time budget, stop-signal handling and queue-failure reporting.
- A local process smoke run against an unreachable database:
  - healthy at start;
  - `503 queue_unreachable` after three failed polls;
  - `405` for POST;
  - clean exit when the budget ran out.

What has not been verified:

- building or running the container image;
- running the worker on any hosting platform;
- a scheduler-driven bounded deployment;
- behaviour under production load.
