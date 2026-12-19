# Database

PostgreSQL 17 on Supabase. Schema, grants, policies and functions are defined only in
version-controlled migrations (`supabase/migrations`); nothing is configured by hand.
`src/types/database.ts` is generated from the local database (`pnpm db:types`) and CI fails if
it is stale.

## Migrations

| Migration                                             | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261204000100_foundation.sql`                       | Profiles, organizations, members, clients, client members, invitations; permission matrix; RLS helpers; audit triggers                                                                                                                                                                                                                                                                                                                                                                            |
| `20261204000200_cloud_and_estate.sql`                 | Connections, encrypted credentials, subscriptions, sync jobs/events, environments, projects, classification, resources, relationships, changes, activity                                                                                                                                                                                                                                                                                                                                          |
| `20261204000300_intelligence.sql`                     | Costs, budgets and alerts, security findings, recommendations, metrics, health events, governance policies                                                                                                                                                                                                                                                                                                                                                                                        |
| `20261204000400_management.sql`                       | Notifications, preferences, audit log, reports, rate limits, invitations acceptance, retention, cost summary RPC                                                                                                                                                                                                                                                                                                                                                                                  |
| `20261204000500_invitation_token_privacy.sql`         | Hides invitation token hashes from clients (column-level grants)                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `20261204000600_connection_management.sql`            | `can_manage_connection()` for the connection wizard and credential lifecycle                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `20261204000700_clients_select_policy.sql`            | Fixes client creation through PostgREST (`INSERT … RETURNING` applies the SELECT policy)                                                                                                                                                                                                                                                                                                                                                                                                          |
| `20261204000800_subscription_selection_audit.sql`     | Audits including or excluding a subscription (`connection.subscriptions_selected`), written by a trigger                                                                                                                                                                                                                                                                                                                                                                                          |
| `20261207000100_sync_job_fencing.sql`                 | Remediation B1-W1: sync job claim generations and lease fencing on every sync-written table                                                                                                                                                                                                                                                                                                                                                                                                       |
| `20261207000200_credential_lifecycle.sql`             | Remediation B1-W2: transactional, re-authorized credential creation, replacement, revocation and rotation; single-call demo seeding                                                                                                                                                                                                                                                                                                                                                               |
| `20261207000300_tenant_isolation.sql`                 | Remediation B1-W3: membership-bound views and preferences, tenant-consistent budgets and child rows, server-derived attribution, consent connection functions                                                                                                                                                                                                                                                                                                                                     |
| `20261207000400_org_admin.sql`                        | Remediation B1-W4: per-organization serialization of owner changes, validated organization settings, per-tenant maintenance isolation, rate-limited invitation failures                                                                                                                                                                                                                                                                                                                           |
| `20261207000500_consent_binding.sql`                  | Remediation B1-W8 (F-155): one-time consent transactions, tenant bound only from a verified Microsoft identity, `consent_verified_at`, unverified consent connections disabled                                                                                                                                                                                                                                                                                                                    |
| `20261207000600_read_completeness.sql`                | Remediation B2-W1: `resources.missing_since` (unconfirmed deletions) and `metrics_collected_at` (metric rotation)                                                                                                                                                                                                                                                                                                                                                                                 |
| `20261207000700_transactional_snapshots.sql`          | Remediation B2-W2 (F-505): staged inventory snapshots (`private.sync_snapshot_rows`) committed atomically with deletions and change events by `sync_commit_inventory`                                                                                                                                                                                                                                                                                                                             |
| `20261207000800_cost_contract.sql`                    | Remediation B2-W3: `cost_records.charge_type` `mixed`, per-subscription cost coverage (`cost_history_from`, `cost_complete_at`), atomic `sync_commit_costs`                                                                                                                                                                                                                                                                                                                                       |
| `20261207000900_signal_semantics.sql`                 | Remediation B2-W4/W5: `recommendations.provider_status` (F-185), removal of injected property defaults (F-07), trigger-written atomic lifecycle history with `status_note` (N-02)                                                                                                                                                                                                                                                                                                                 |
| `20261207001000_complete_reads.sql`                   | Remediation B3-W1 (F-502): total order for `cost_summary`; `resource_daily_costs` and `latest_metric_times` aggregates (SECURITY INVOKER)                                                                                                                                                                                                                                                                                                                                                         |
| `20261207001100_resource_cost_breakdown.sql`          | Remediation B3-W2 (F-06, F-506): `resource_cost_breakdown` — trailing cost per resource, service and currency for recommendations (SECURITY INVOKER)                                                                                                                                                                                                                                                                                                                                              |
| `20261207001200_client_scoped_dedupe.sql`             | Remediation N-01: findings, recommendations and health events are unique per client                                                                                                                                                                                                                                                                                                                                                                                                               |
| `20261207001300_scoped_inventory_facets.sql`          | Remediation G-01: inventory facets honour the subscription, project and environment scope                                                                                                                                                                                                                                                                                                                                                                                                         |
| `20261207001400_report_scope.sql`                     | Remediation F-404: reports can be scoped to a subscription, project and/or environment                                                                                                                                                                                                                                                                                                                                                                                                            |
| `20261207001500_saved_view_updates.sql`               | Remediation F-17: saved views can be renamed and updated in place                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `20261207001600_connection_check.sql`                 | Remediation G-02: read-only per-capability check recorded at connection time                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `20261207001700_notification_email.sql`               | Remediation G-03, N-03: notification email outbox; workspace-relative notification links                                                                                                                                                                                                                                                                                                                                                                                                          |
| `20261208000100_cost_summary_scale.sql`               | Remediation F-530: `cost_summary` aggregates before joining clients                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `20261209000100_sync_eligibility.sql`                 | Only connections that can authenticate are scheduled or accepted by `request_sync`; ineligible active connections are marked `error` with the reason                                                                                                                                                                                                                                                                                                                                              |
| `20261209000200_private_function_grants.sql`          | Removes the default PUBLIC EXECUTE grant from the two settings helpers in `private`                                                                                                                                                                                                                                                                                                                                                                                                               |
| `20261210000100_oauth_profile_name.sql`               | New-user profiles fall back to the OAuth provider's `name` claim (Google sign-in); linking adds no user                                                                                                                                                                                                                                                                                                                                                                                           |
| `20261210000200_terms_acceptance.sql`                 | Terms of Service acceptance records (`private.terms_acceptances`, `accept_terms`)                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `20261210000300_invitation_outcomes.sql`              | `accept_invitation` reports specific outcomes (used, revoked, expired, already accepted)                                                                                                                                                                                                                                                                                                                                                                                                          |
| `20261211000100_account_settings.sql`                 | Account settings: `profiles.avatar_path`, private `avatars` Storage bucket and per-user Storage RLS, profile email follows Auth, `account_auth_methods`, `account_deletion_check`, `delete_own_account`                                                                                                                                                                                                                                                                                           |
| `20261211000200_session_checks.sql`                   | Tokens of ended sessions are refused: `private.jwt_session_active()`, Data API pre-request `public.check_request()` (401 `session_ended`), the same check in the avatar Storage policies                                                                                                                                                                                                                                                                                                          |
| `20261211000300_cost_summary_plan.sql`                | F-530 follow-up: `cost_summary` collects visible clients and subscriptions once per call (`= any(array(...))`), so its generic plan never evaluates the clients policy per cost row                                                                                                                                                                                                                                                                                                               |
| `20261212000100_mfa_session_security.sql`             | Phase 4: two-step verification gate `private.mfa_satisfied` in every permission helper, step-up `private.require_recent_mfa` (credentials, consent, connection delete, roles, members, invitations, client access, account deletion), downgraded sessions refused, `mfa_status`, `my_sessions`, `my_security_activity`, MFA on own profile and avatar Storage policies                                                                                                                            |
| `20261212000200_step_up_self_access.sql`              | Phase 4 review: step-up also for the caller's own `client_members` rows when written directly; only security-definer functions that validate the change themselves (`accept_invitation`) are exempt                                                                                                                                                                                                                                                                                               |
| `20261214000100_recent_sign_in_methods.sql`           | R1 (OD-09): `private.recent_sign_in` (recent `password`/`otp` sign-in); account deletion without MFA requires it                                                                                                                                                                                                                                                                                                                                                                                  |
| `20261215000100_terms_gate.sql`                       | R2 (OD-03): `private.current_terms_version`, `private.terms_accepted` in `private.mfa_satisfied` (RLS gate), membership trigger, `accept_terms(version)` (`terms_screen`), `terms_status`; sign-up records only the current version                                                                                                                                                                                                                                                               |
| `20261216000100_privileged_session_checks.sql`        | R3a: `private.session_max_age` (7 days on every plan, OD-07) and email-change cutoffs (`private.session_cutoffs`, OD-13) in `jwt_session_active`; consent transactions bound to the starting session and re-checked atomically (`lock_live_session`); `current_session`; user-scoped `reset_demo_workspace`                                                                                                                                                                                       |
| `20261217000100_avatar_server_uploads.sql`            | R4 (OD-10): no user insert policy on pictures (only the server stores them, so no user-minted signed upload URLs); `avatar_orphans` (service role) for the worker's sweep                                                                                                                                                                                                                                                                                                                         |
| `20261218000100_rate_limit_events.sql`                | R5 (A07-001, A07-002): invitation limits refuse by storing no row so the `rate_limited` event is kept; refused attempts are not counted; callers RLS refuses touch no counter; `rate_limited` shown in `my_security_activity`                                                                                                                                                                                                                                                                     |
| `20261219000100_identity_linked_activity.sql`         | R6 (R6-001): `identity_linked` (automatic linking, which Supabase Auth does not announce by email) shown in `my_security_activity`                                                                                                                                                                                                                                                                                                                                                                |
| `20261220000100_audit_actor_deleted_account.sql`      | R7 (R7-NEW-1): an audit entry written after its actor's account is gone records no `actor_id` and the label `deleted account`, so self-service deletion no longer fails when the account created rows in a surviving organization                                                                                                                                                                                                                                                                 |
| `20261221000100_r7_deletion_followups.sql`            | R7 follow-ups: `delete_own_account` marks its own transaction so the entries it writes are labelled `deleted account` (R7-NEW-1); the governance actor trigger stamps only an existing account and dangling `updated_by` values are cleared (R7-NEW-3); `my_sessions` omits sessions past the 7-day maximum age (R7-NEW-4)                                                                                                                                                                        |
| `20261222000100_c1_sync_reliability.sql`              | C1: `resources.metrics_attempted_at`/`metrics_status` (metric outcome; old markers kept only as attempts), `provider_activity_events.correlation_id`, `sync_jobs.follow_up_of`/`follow_up_depth`, one running job per connection (connections that already had several re-queue all but the first, as stale-job recovery does)                                                                                                                                                                    |
| `20261222000200_c1_review_remediation.sql`            | C1 review: metric outcomes `rejected` and `deferred`; durable follow-up intent on `sync_jobs` (`follow_up_capabilities`, `follow_up_wait_seconds`, `follow_up_state`, `follow_up_note`), `schedule_sync_follow_up(job)` and `schedule_pending_sync_follow_ups`; `claim_sync_job` skips connections with a running job and treats only that index's violation as a lost race                                                                                                                       |
| `20261222000300_c1_follow_up_coverage.sql`            | C1 re-verification: a follow-up intent is settled by whether the capability was read after the job (`covered`), waits for a queued or running job that reads it (`scheduled`, re-checked at `follow_up_check_after`), or gets a retry (at most 3 rounds, `follow_up_rounds`); automatic retries record `retry_capabilities`; helpers `private.try_timestamptz`, `private.kind_reads_capability`, `private.capability_read_after`                                                                  |
| `20261222000400_c1_retry_obligations.sql`             | C1 third remediation: `sync_jobs.finish_seq` and `private.sync_finish_counters` (per-organization finish order) and the trigger `sync_jobs_finalized` (finish time from the database clock); obligations settled only by later finalized jobs (`private.sync_capability_discharged`, `private.sync_capability_awaited`), `sync_retry_superseded(job)` for the engine; `connection_sync_states(organization, client)` (per-connection state, caller's RLS)                                         |
| `20261222000500_c1_obligation_successors.sql`         | C1 fourth remediation: obligations settle only on definitive results; a later temporary failure holds the capability while its own obligation is open (`private.sync_capability_successor`), an obligation ends with its own follow-up chain only (`private.sync_job_descends_from`, note `chain_ended`); `schedule_sync_follow_up` locks the connection before the job                                                                                                                           |
| `20261222000600_c1_scoped_worker.sql`                 | C1 manual acceptance: development-only scoped worker. `claim_sync_job_scoped`, `recover_stale_sync_jobs_scoped`, `schedule_pending_sync_follow_ups_scoped`, `claim_notification_emails_scoped`: the global functions restricted to one connection (or its organization), service role only, refusing a missing, unknown or synthetic scope. No existing function changes                                                                                                                          |
| `20261222000700_c1_scoped_worker_sole_connection.sql` | C1 scoped worker, CX-C1-SW-01: the scope check refuses a connection that shares its client or organization with another connection (the engine writes client- and organization-wide records)                                                                                                                                                                                                                                                                                                      |
| `20261222000800_c1_scoped_worker_lifecycle.sql`       | C1 scoped worker, CX-C1-SW-R1-01/02/03: `sync_jobs.scoped` marks scoped claims; no connection can be added to an organization while a scoped job runs there (trigger, organization row lock); the scope check also requires that the organization's audit trail records no other connection; `check_worker_scope` (read-only startup check); `claim_notification_emails_scoped` removed (the scoped worker sends no email)                                                                        |
| `20261223000100_v1_security_secure_score.sql`         | V1 product contract, part 1 (CBD-28 S1): Defender state in `security_findings.provider_status` beside the workflow, CloudLedger security checks archived (`retired_at`, `retired_reason`), generated `is_current`, `secure_scores` (P-19) with RLS, capability `security` replaced by `secure_score`, worker contract 2 on every claim function, before-image table `private.v1_migration_before_image`                                                                                           |
| `20261223000200_v1_recommendations_advisor.sql`       | V1 product contract, part 2 (CBD-28 S2): recommendations are Azure Advisor records only. CloudLedger-rule and merged records archived with history; Advisor records keyed by `advisor:<lower id>` (`private.advisor_identity_key`), earlier derived values moved to `legacy`, Advisor state in `provider_status`/`provider_status_at`, exact savings in `advisor_savings_amount`/`advisor_annual_savings_amount`, unique key among non-archived rows only, `is_current`, `provider_state` history |

## Tenancy model

```mermaid
erDiagram
  organizations ||--o{ organization_members : has
  profiles ||--o{ organization_members : "is member"
  organizations ||--o{ clients : manages
  clients ||--o{ client_members : "restricted access"
  organizations ||--o{ organization_invitations : sends
  clients ||--o{ cloud_connections : owns
  cloud_connections ||--o| cloud_credentials : "private schema"
  cloud_connections ||--o{ cloud_subscriptions : discovers
  cloud_connections ||--o{ sync_jobs : runs
  sync_jobs ||--o{ sync_job_events : logs
  cloud_subscriptions ||--o{ resources : contains
  resources ||--o{ resource_relationships : "source / target"
  resources ||--o{ resource_changes : history
  clients ||--o{ projects : groups
  organizations ||--o{ environments : defines
  resources }o--o| projects : "classified into"
  resources }o--o| environments : "classified into"
  cloud_subscriptions ||--o{ cost_records : bills
  clients ||--o{ budgets : tracks
  budgets ||--o{ budget_alerts : fires
  resources ||--o{ security_findings : has
  resources ||--o{ recommendations : has
  resources ||--o{ metric_records : measures
```

Every tenant-owned row carries `organization_id`, and every client-scoped row also carries
`client_id`. These columns are denormalized on purpose: RLS policies decide from the row's own
columns plus the caller's membership, without joins through other tenant tables. Composite
foreign keys and the `forbid_tenant_change` trigger keep them consistent and immutable.

### Access model

- `organization_members(role, client_access)` — `client_access = 'all'` or `'restricted'`.
- `client_members` — the clients a restricted member may see.
- `private.role_permissions(role)` — the permission list per role (see
  [ROLE_PERMISSIONS.md](./ROLE_PERMISSIONS.md)).
- Policies use `private.has_permission(org, permission)`, `private.can_access_client(client,
permission)` and `private.accessible_client_ids(permission)`, all `security definer` with
  a pinned `search_path`.

## Tables by area

| Area         | Tables                                                                                                                                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity     | `profiles` (1:1 with `auth.users`, created by trigger)                                                                                                                                                      |
| Tenancy      | `organizations`, `organization_members`, `clients`, `client_members`, `organization_invitations`                                                                                                            |
| Connections  | `cloud_connections`, `private.cloud_credentials`, `private.azure_consent_transactions`, `cloud_subscriptions`, `sync_jobs`, `sync_job_events`, `private.sync_snapshot_rows`, `private.sync_finish_counters` |
| Estate       | `resources`, `resource_relationships`, `resource_changes`, `provider_activity_events`, `saved_views`                                                                                                        |
| Organization | `projects`, `environments`, `classification_rules`                                                                                                                                                          |
| FinOps       | `cost_records`, `budgets`, `budget_alerts`                                                                                                                                                                  |
| Security     | `security_findings`, `security_finding_history`                                                                                                                                                             |
| Operations   | `metric_records`, `health_events`, `recommendations`, `recommendation_history`, `governance_policies`                                                                                                       |
| Management   | `notifications`, `notification_preferences`, `audit_logs`, `reports`, `private.rate_limits`                                                                                                                 |

Notable constraints:

- `resources` is unique on `(subscription_id, external_id_key)` (lower-cased provider ID), so
  re-syncs upsert rather than duplicate. Deleted resources are soft-deleted (`deleted_at`).
- `cost_records` is unique on `(subscription_id, usage_date, dedupe_key)`; the key is a SHA-256
  of the grouping dimensions, which makes cost ingestion idempotent and supports restatement.
- `security_findings` and `recommendations` are unique per client on
  `(organization_id, client_id, dedupe_key)` among rows that are not archived (`retired_at is
null`, V1), and `health_events` on
  `(organization_id, client_id, source, external_id)`, so the same Azure resource connected
  to two clients keeps separate rows per client (N-01).
- The key of a Microsoft record is its lower-cased Microsoft id with a source prefix
  (`defender:` or `advisor:`), otherwise `<source>:sha256:` and the SHA-256 of the id: Advisor
  keys up to 300 characters, Defender keys below 300 UTF-16 code units. An id is never cut to a prefix, so
  distinct long ids cannot share a key (CX-V1-05). Defender findings are matched by their full
  assessment id, so rows stored earlier under a key cut to 300 characters are still found and
  keep that key. Those keys were cut to exactly 300 UTF-16 code units and every new plain key is
  shorter in that unit, so none can equal one, whatever characters it contains (CX-V1T-02,
  CX-V1T2-01).
- `reports.scope` records a report's subscription, project and environment refinement
  (`{"subscriptionId", "projectId", "environmentId"}`). The `reports_validate_scope` trigger
  rejects unknown keys and non-UUIDs, a subscription or project without a client or of
  another client, and an environment of another organization; the audit entry carries the
  scope (F-404). `inventory_facets` takes the same optional refinements (G-01).
- `saved_views` belong to one user in one organization and are visible only to that user.
  The owner may select, insert, delete and update only `name` and `state`; the owner,
  organization and page of a view never change (F-17). The application validates `state`
  against a versioned schema before applying it.
- `private.notification_email_outbox` queues notification emails for members who turned
  email on for a category (filled by `private.notify`, unique per user, organization and
  dedupe key). Application users have no access to it (G-03).
- `notifications.link_path` is relative to the workspace (for example `/security`); the
  `/app` or `/demo` prefix is rejected by a check constraint (N-03).
- `cloud_connections.is_synthetic` marks demo-workspace connections; triggers forbid storing
  credentials for them, and the worker refuses to run them.

## V1 product contract migrations: recovery

The two V1 migrations (`20261223000100`, `20261223000200`) are non-destructive: no row is
deleted. Each runs in one transaction, refuses to start while a synchronization job is running
(stop the worker first), and copies every row it changes to `private.v1_migration_before_image`
(`table_name`, `row_id`, `before` as `jsonb`, `migrated_at`) before changing it. That table is
reachable by no API role.

- **Archived records** keep their workflow, assignee and history; `retired_at` and
  `retired_reason` (`cloudledger_rule_retired`, `merged_record_archived`,
  `advisor_identity_unverified`, `duplicate_advisor_identity` for recommendations;
  `cloudledger_check_retired` for findings) mark them, and `is_current` is false. Archived
  records are never relabelled as Microsoft records.
- **Kept Advisor records** keep their id, workflow and history; the values the earlier parser
  derived or defaulted are in `legacy` until Advisor is read again.
- **Rollback** is not a down migration and is never automatic. It is a manual procedure,
  authorized by the owner, on a stopped worker:
  1. **Check for later writes.** Any row this query returns means the database changed after
     the migration (a workflow change, a synchronization, a new job):

     ```sql
     with m as (select max(migrated_at) as at from private.v1_migration_before_image)
     select 'recommendations', r.id from public.recommendations r, m
      where r.updated_at > m.at or r.created_at > m.at
     union all select 'security_findings', f.id from public.security_findings f, m
      where f.updated_at > m.at or f.created_at > m.at
     union all select 'cloud_connections', c.id from public.cloud_connections c, m
      where c.updated_at > m.at
     union all select 'sync_jobs', j.id from public.sync_jobs j, m
      where greatest(j.created_at, j.started_at, j.finished_at, j.locked_at, j.heartbeat_at) > m.at
     union all select 'recommendation_history', h.id from public.recommendation_history h, m
      where h.created_at > m.at
     union all select 'security_finding_history', h.id from public.security_finding_history h, m
      where h.created_at > m.at
     union all select 'secure_scores', s.id from public.secure_scores s;
     ```

  2. **No later write:** restore the database backup taken before the migration (preferred),
     or restore each row's earlier columns from its first `before` image (keys of `before` are
     the earlier columns; triggers disabled for the session), delete the `retired` and
     `provider_state` history events created by the migration, then drop the new objects and
     recreate the earlier constraints and function bodies from the earlier migrations.
  3. **Later writes exist:** forward reconciliation. Compare each row with its `before` image
     and let the owner resolve every difference; nothing is overwritten automatically.

  To inspect single rows:

  ```sql
  select row_id, before from private.v1_migration_before_image
   where table_name = 'recommendations' and row_id = '<uuid>';
  ```

  The row restore (step 2) and the later-write check (step 1) are tested on a disposable
  database seeded with representative earlier data: restored rows equal the earlier rows
  exactly, and a workflow change or new job after the migration is reported. An earlier
  application build cannot run on the migrated schema: claim functions require worker
  contract 2, so an earlier worker claims no job.

## Database functions (RPC)

| Function                                                                                                                                                 | Caller                      | Purpose                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_organization`                                                                                                                                    | authenticated               | Creates an organization and its owner membership atomically                                                                                                                                                                                                                                                                              |
| `accept_invitation`                                                                                                                                      | authenticated               | Validates token hash, expiry, single use and matching email. Returns an outcome (`accepted`, `invalid`, `wrong_account`, `rate_limited`) instead of raising, so failed attempts count against the 20-per-hour limit                                                                                                                      |
| `current_permissions`                                                                                                                                    | authenticated               | The caller's permissions in an organization                                                                                                                                                                                                                                                                                              |
| `can_manage_connection`                                                                                                                                  | authenticated               | Authorization check used before admin-client credential operations                                                                                                                                                                                                                                                                       |
| `request_sync`                                                                                                                                           | authenticated               | Queues a sync (`sync.trigger`), de-duplicating queued/running jobs                                                                                                                                                                                                                                                                       |
| `cost_summary`, `inventory_facets`, `resource_daily_costs`, `latest_metric_times`                                                                        | authenticated               | Aggregations evaluated under the caller's RLS; set-returning ones have a total order so they can be paged (F-502)                                                                                                                                                                                                                        |
| `apply_classification`                                                                                                                                   | authenticated               | Re-applies classification rules (`classification.manage`)                                                                                                                                                                                                                                                                                |
| `create_notification`, `check_rate_limit`, `start_consent_connection`                                                                                    | authenticated               | Audit, notifications and rate limiting with server-side checks                                                                                                                                                                                                                                                                           |
| `claim_sync_job`, `recover_stale_sync_jobs`, `enqueue_scheduled_syncs`, `schedule_sync_follow_up`, `schedule_pending_sync_follow_ups`, `apply_retention` | service_role                | Worker queue and maintenance                                                                                                                                                                                                                                                                                                             |
| `create_service_principal_connection`, `replace_connection_credential`, `revoke_connection_access`, `can_create_connection`                              | authenticated               | Credential changes; permission re-checked in the same transaction                                                                                                                                                                                                                                                                        |
| `get_connection_credential`, `list_credentials_for_rotation`, `rotate_connection_credential` (compare-and-swap)                                          | service_role                | Credential vault                                                                                                                                                                                                                                                                                                                         |
| `seed_demo_workspace`                                                                                                                                    | service_role                | Writes a demo workspace's synthetic estate in one transaction                                                                                                                                                                                                                                                                            |
| `claim_notification_emails`, `complete_notification_email`                                                                                               | service_role                | Notification email outbox (G-03): claim due emails after re-checking each recipient's membership, permission, client access and email preference; record delivery, retry with backoff, drop after five attempts, expire after seven days                                                                                                 |
| `record_connection_check`                                                                                                                                | service_role                | Stores the read-only per-capability check made when a connection is created (G-02). Re-checks that the actor may manage the connection with the row locked; accepts known capabilities and statuses only, marked `connection_check`; never replaces a synchronization result                                                             |
| `azure_consent_begin`, `azure_consent_lookup`, `azure_consent_verified`                                                                                  | service_role                | One-time consent transaction (F-155): open, look up by state hash for the same user, record the verified identity                                                                                                                                                                                                                        |
| `complete_consent_connection`                                                                                                                            | service_role                | Consumes the verified F-155 transaction, binds its tenant, checks subscription scope; re-checks the acting user's permission                                                                                                                                                                                                             |
| `account_auth_methods`, `account_deletion_check`                                                                                                         | authenticated               | The caller's own sign-in methods (password set, providers) and organizations where the caller is the only owner (blocking when other members remain)                                                                                                                                                                                     |
| `delete_own_account`                                                                                                                                     | authenticated               | Deletes the caller: requires a TOTP verification (with two-step verification) or else a sign-in within 10 minutes (`amr`), the typed account email, no blocking last-owner organization and no remaining profile pictures; deletes organizations where the caller is the only member, removes other memberships (audited), then the user |
| `check_request`                                                                                                                                          | authenticated, service_role | PostgREST pre-request function (`pgrst.db_pre_request`): refuses an authenticated token whose `session_id` is no longer in `auth.sessions` (user deleted or signed out) with HTTP 401 `session_ended`                                                                                                                                    |
| `mfa_status`, `my_sessions`, `my_security_activity`                                                                                                      | authenticated               | The caller's assurance level and whether two-step verification is required; their own active sessions (current one marked) and their own Supabase Auth security events of the last 90 days (both need `aal2` when MFA applies). See [MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md)                                                         |

## Retention

`apply_retention()` deletes, per organization setting (`settings.retention_days`): metrics
(default 30 days), resource changes (180), sync job events (30), notifications (90); provider
activity events after 90 days. Cost records and audit logs are kept. Each organization is
processed in its own subtransaction; an organization whose settings cannot be read is skipped
(nothing is deleted on a guessed period) and returned in `failed_organizations`, which worker
maintenance logs.

## Organization settings

`organizations.settings` must match `private.valid_org_settings` (constraint
`organizations_settings_valid`): exactly `sync_interval_hours` (1–168), `stale_after_hours`
(2–336, greater than the interval) and `retention_days` with `metrics` (7–400), `changes`
(30–730), `sync_events` (7–365) and `notifications` (7–365), all whole numbers. The bounds
match the settings form (`src/lib/validation/settings.ts`). Migration
`20261207000400_org_admin` repaired existing invalid values to the column defaults.

## Working with the schema

```powershell
pnpm db:start      # start local Supabase and apply all migrations
pnpm db:reset      # LOCAL ONLY: recreate the local database from migrations
pnpm db:lint       # plpgsql_check / schema lint
pnpm db:types      # regenerate src/types/database.ts
npx supabase test db   # pgTAP security invariants
```

New migrations must keep RLS enabled on every new table, grant explicitly, and come with
integration tests for cross-tenant access. Never run a reset against a hosted project.
