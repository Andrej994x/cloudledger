# Deployment readiness

V1.0 is a **local release candidate**: no hosted deployment exists and no live URL is
published. This page lists what is ready and what a production deployment still needs. It is
a checklist, not a deployment guide for a specific host.

## Release-readiness register

Approved by the owner on 2026-12-13 (CBD-18). Production readiness is a separate level from
local acceptance, live Azure acceptance and phase completion
([DEVELOPMENT_FRAMEWORK.md](./DEVELOPMENT_FRAMEWORK.md#2-four-readiness-levels)).
**Production: NOT READY.** Every gate below must be closed, or accepted in writing by the
owner where acceptance is allowed, before the C10 release. Mandatory gates are never waived.

| Gate                                                 | Kind                                  | Owning phase              | Status (2026-12-13)                                                  |
| ---------------------------------------------------- | ------------------------------------- | ------------------------- | -------------------------------------------------------------------- |
| OD-02: MFA and step-up authentication verified       | Mandatory                             | C8 (verification)         | NOT VERIFIED                                                         |
| F-08: Microsoft documentation review of all 20 rules | Mandatory                             | C4                        | Open                                                                 |
| V-EXT-1: real Azure validation                       | Mandatory, owner-run                  | C1-B, C8                  | Open; no active lab subscription                                     |
| V-EXT-2 / F-155: multi-tenant consent                | Mandatory, owner-run                  | C8                        | Open                                                                 |
| B1–B6 independent verification backlog               | Mandatory                             | C8                        | Partly verified (V-REM); residuals open                              |
| R1–R7 authentication remediation verification        | Mandatory                             | C8                        | Awaiting independent verification                                    |
| Multi-worker fencing (F-253, F-501, F-290)           | Mandatory before more than one worker | C8 (verify), C10 (deploy) | Open                                                                 |
| F-401: credential forms without JavaScript           | Release requirement                   | C8                        | Open                                                                 |
| F-263, F-264: vendor items                           | Release requirement                   | C8                        | Open                                                                 |
| Phases C1–C9 accepted                                | Mandatory                             | Each phase                | C1–C6 accepted with limitations; C7–C9 not started                   |
| Provider contract register reviewed before release   | Mandatory                             | C10                       | Register established; first release review pending                   |
| Migration and worker released together (contract 5)  | Mandatory                             | C10                       | Open; [requirement](#migration-and-worker-compatibility)             |
| Microsoft Graph: conditions below                    | Mandatory before Graph is released    | C10                       | Open; [conditions](#microsoft-graph)                                 |
| Hosting, worker deployment, production email (B5)    | Mandatory                             | C10                       | Not started; checklist below                                         |
| Legal drafts (terms, privacy) approved               | Mandatory                             | C10                       | Drafts pending legal approval ([LEGAL_REVIEW.md](./LEGAL_REVIEW.md)) |
| External security review or penetration test         | Mandatory                             | C10                       | Not started                                                          |
| Load and performance testing (F-530)                 | Release requirement                   | C10                       | One scale test only                                                  |

## Ready

| Area             | State                                                                                                                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build            | `pnpm build` + `pnpm start` (Node.js 22); the landing page and all `/demo` pages are statically prerendered                                                                              |
| Configuration    | All settings via environment variables, validated at startup (`src/lib/env`); `.env.example` documents each one                                                                          |
| Database         | Migrations apply from scratch in CI; generated types are checked; pgTAP invariants pass                                                                                                  |
| Secrets          | Never in the repository (Gitleaks in CI); server-only variables never reach the browser                                                                                                  |
| Health           | `GET /api/health` returns `{"status":"ok"}`                                                                                                                                              |
| Security headers | Set for every route in `next.config.ts`                                                                                                                                                  |
| Worker           | Separate process with graceful shutdown, heartbeats, stale-job recovery, retries; `/health`, time-budgeted runs and `Dockerfile.worker` ([WORKER_OPERATIONS.md](./WORKER_OPERATIONS.md)) |
| Key rotation     | `pnpm credentials:rotate`, by [CREDENTIAL_KEY_ROTATION.md](./CREDENTIAL_KEY_ROTATION.md)                                                                                                 |
| CI               | Lint, types, unit, pgTAP, integration, build, E2E, secret and dependency scanning on every pull request                                                                                  |

## Required before going live

### Infrastructure

- ☐ A hosted Supabase project in the intended region; apply migrations with
  `supabase db push` after reviewing the plan. **Never** run `db reset` against it.
- ☐ Data API `max_rows` of at least 1,000 (the Supabase default; `supabase/config.toml`).
  Complete reads page by 1,000 rows and treat a shorter page as the last (F-502).
- ☐ Supabase Auth: site URL and redirect URLs for the production domain; email confirmation
  on; SMTP provider configured; password policy as in `supabase/config.toml`.
- ☐ Email (Phase 5, [EMAIL.md](./EMAIL.md#production-email-not-configured-yet)): custom SMTP
  for Supabase Auth with `rate_limit_email_sent` raised; every `supabase/templates/*.html`
  file and subject uploaded to the hosted project; security notifications enabled; a dedicated
  sender subdomain with SPF, DKIM and DMARC aligned (`p=none`, then `quarantine`/`reject`); click
  and open tracking off; seed test in Gmail, Outlook and Apple Mail.
- ☐ Public contact form ([EMAIL.md](./EMAIL.md#contact-form)): Resend domain and key, recipient, real
  Turnstile keys, one real message sent and answered, Privacy Policy updated. Without them the page
  says that the form is not available.
- ☐ Provider logos on the home page: written permission of Microsoft, AWS and Google, or remove them
  ([PUBLIC_SITE.md](./PUBLIC_SITE.md#providers)).
- ☐ Account settings (Phase 3): the hosted project must match `supabase/config.toml`; see
  [Account settings in production](#account-settings-in-production).
- ☐ Hosting for the Next.js server (any Node.js 22 host or a platform such as Vercel).
- ☐ Hosting for the worker as an always-on process (container or VM) with restart policy and
  a health check on `/health`, or a scheduler running bounded `--once --max-seconds` runs;
  not request-bound serverless functions
  ([WORKER_OPERATIONS.md](./WORKER_OPERATIONS.md#hosting-architecture)). Build and scan
  `Dockerfile.worker`. Network egress limited to Supabase, `login.microsoftonline.com`,
  `management.azure.com`, `graph.microsoft.com` (only for Microsoft Graph connections) and the email
  provider.
- ☐ Domain and TLS; set `NEXT_PUBLIC_APP_URL` (canonical URLs, sitemap, auth redirects,
  consent callback).

### Migration and worker compatibility

Mandatory for the hosting phase (C10); owner decision, 2026-12-22. Migration
`20261224000100_c2_c6_azure_expansion.sql` raises the worker contract to 3 and
`20261225000100_microsoft_graph_core.sql` to 4 and `20261226000100_subscription_choice.sql` to 5, so a worker built
before the newest of them cannot claim jobs once it is applied, and a newer worker cannot claim any before it is. All
three refuse to run while a synchronization is running.

- ☐ Release the migration and the matching worker together: stop the old workers, apply the
  migration, then start the new worker. Never run mixed worker versions.
- ☐ Confirm before the release that the worker's contract version matches the database, and after it
  that a job is claimed and finished.
- ☐ A rollback covers both: do not return to an older worker on the migrated database.
- ☐ Repeat this check for every later migration that changes the worker contract.

### Microsoft Graph

Implemented on 2026-12-25, not released. Before it is offered to customers:

- ☐ Live test with the owner's application passed
  ([plan](./progress/MICROSOFT_GRAPH_CORE_PLAN.md#74-live-test-plan-later-separate-approval)), and GR-02
  decided if Microsoft refuses `User.ReadBasic.All`.
- ☐ Legal review of the directory data, the public Privacy Policy and the data processing agreement
  ([LEGAL_REVIEW.md](./LEGAL_REVIEW.md)).
- ☐ Public website texts changed **in the same release, not earlier**: the FAQ
  (`src/features/landing/faq.tsx`) and Security & Trust (`src/features/landing/security-page.tsx`) say that
  CloudLedger asks for the Reader role only; `/privacy` does not mention directory data.
- ☐ Outgoing access from the web server **and** the worker to `graph.microsoft.com` (443); both already
  need `login.microsoftonline.com`.
- ☐ Migrations `20261225000100`, `20261225000200`, `20261225000300` and `20261226000100` and the matching worker released together (above).
- ☐ Migrations `20261230000100` (audit log by client) and `20261230000200` (maintenance in turns). They do not change the
  worker contract; old and new workers run before and after them.
- ☐ Migrations `20261231000100` to `20261231000300` before the matching application and worker (contract 6). They stop
  while a synchronization runs, so the worker is stopped first. A worker of contract 5 may run on the upgraded database; the
  new one refuses a database without them.
- ☐ Migration `20270101000100` before the matching application and worker (contract 7), in the same order. A worker of contract 6 gets no
  job afterwards, because it recorded a read with limits as a complete one.
- ☐ A general worker (or a schedule of its maintenance) runs in production: it alone deletes old history, directory rows,
  metrics and notifications. `pnpm worker:dev` never deletes. Check after the first day that
  `private.maintenance_turns` has no turn that is due for more than a few hours.
- ☐ Limits of the hosted Data API that were only measured locally: rows per answer (1,000), length of an address, and the
  statement time limit for `authenticated` with the largest expected directory (U-06).
- ☐ The permission reference `src/lib/cloud/providers/graph/app-permissions.json` compared with
  Microsoft's current one, as part of the register review.

### Secrets

- ☐ Generate a production `CREDENTIAL_ENCRYPTION_KEYS` value in a secret manager; back it up
  — losing it makes stored credentials unrecoverable (users would reconnect).
- ☐ `SUPABASE_SECRET_KEY` only on the web server and the worker.
- ☐ `AZURE_MULTITENANT_*` only if the consent flow is offered; register both production
  redirect URIs (`/api/azure/consent/signin` and `/api/azure/consent/callback`) and the
  delegated Azure Service Management `user_impersonation` permission (F-155).

### Security hardening

- ☑ Content-Security-Policy with nonces (Phase 6; derived from `NEXT_PUBLIC_SUPABASE_URL`, so a
  custom Supabase domain is picked up automatically).
- ☑ MFA for every role with access to real data (Phase 4).
- ☐ Authentication hardening configured on the hosted project (Phase 6): see
  [Authentication hardening in production](#authentication-hardening-in-production).
- ☐ Separate Supabase keys for the web server and the worker, if the platform supports it.
- ☐ Log shipping with redaction (the application never logs secrets; keep it that way at the
  platform level — no request body logging).
- ☐ Backups and point-in-time recovery on the database; restore drill.
- ☐ External security review / penetration test.

### Operations

- ☐ Monitoring: app `/api/health`, worker `/health`, queue depth and age, quiet running jobs,
  failed job rate and the email outbox (queries and alert thresholds in
  [WORKER_OPERATIONS.md](./WORKER_OPERATIONS.md#monitoring)).
- ☐ Email provider for invitations and alert emails (add an `EmailTransport` in
  `src/lib/email/index.ts`; `mailpit` is local-only).
- ☐ Retention settings reviewed with customers (see [PRIVACY.md](./PRIVACY.md)).
- ☐ Live Azure validation completed (partial; open items in the
  [closure](./progress/C1_C6_CLOSURE.md#4-outstanding-live-verification))
  ([test plan](./AZURE_CONNECTION_GUIDE.md#live-azure-integration-test-plan)).
- ☐ Status of every requirement re-checked in
  [REQUIREMENTS_TRACEABILITY.md](./REQUIREMENTS_TRACEABILITY.md).

## Authentication hardening in production

Phase 6 ([AUTH_HARDENING.md](./AUTH_HARDENING.md)). Everything is configured in
`supabase/config.toml` for the local stack; the hosted project needs the same settings. Dashboard
menu names can change; the Management API fields (`PATCH /v1/projects/{ref}/config/auth`) are
given in brackets.

### CAPTCHA (Cloudflare Turnstile)

Free on every plan. Order matters: deploy the site key first, then switch on enforcement, or
sign-ins fail until the new build is live.

1. Cloudflare dashboard → **Turnstile** → **Add widget**: name `CloudLedger`; hostnames: the
   production domain (and any staging domain); widget mode **Managed**; pre-clearance **No**.
2. Copy the **site key** into the web host's environment as `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
   (public; read at build time, so rebuild and deploy).
3. Copy the **secret key** into Supabase → Authentication → **Attack Protection** → enable
   **CAPTCHA protection**, provider **Turnstile by Cloudflare**, paste the secret, save
   [`security_captcha_enabled: true`, `security_captcha_provider: "turnstile"`,
   `security_captcha_secret`]. Store the secret only there (and in the secret manager); the app
   never needs it.
4. Check: sign in through the app works; `POST /auth/v1/token?grant_type=password` without
   `gotrue_meta_security.captcha_token` answers `400 captcha_failed`.

Never use Cloudflare's test keys (`1x00000000000000000000AA` /
`1x0000000000000000000000000000000AA`) in production: they accept any token.

### Supabase Auth settings

| Setting                               | Value                                                                                                                                                                                                                                                                                      | Plan | Management API                                                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- | -------------------------------------------------------------------------------------------------------------------- |
| Password verification attempt hook    | Postgres function `private.password_verification_attempt` (Authentication → Hooks)                                                                                                                                                                                                         | Team | `hook_password_verification_attempt_enabled`, `…_uri: pg-functions://postgres/private/password_verification_attempt` |
| MFA verification attempt hook         | Postgres function `private.mfa_verification_attempt`                                                                                                                                                                                                                                       | Team | `hook_mfa_verification_attempt_enabled`, `…_uri: pg-functions://postgres/private/mfa_verification_attempt`           |
| Prevent use of leaked passwords       | On (Attack Protection)                                                                                                                                                                                                                                                                     | Pro  | `password_hibp_enabled: true`                                                                                        |
| Session time-box / inactivity timeout | 7 days / 12 hours (Authentication → Sessions)                                                                                                                                                                                                                                              | Pro  | `sessions_timebox: 604800`, `sessions_inactivity_timeout: 43200`                                                     |
| Rate limits                           | Sign-ups 30 per 5 min per IP; token verifications 30; email sent per hour as SMTP allows (Authentication → Rate Limits). Password sign-in falls under the hosted token-endpoint limit; measure it on the deployed project before real data (AUTH_HARDENING.md, "Measured provider limits") | All  | `rate_limit_otp`, `rate_limit_verify`, `rate_limit_email_sent`, …                                                    |
| Email `max_frequency`                 | 60 s                                                                                                                                                                                                                                                                                       | All  | `smtp_max_frequency: 60`                                                                                             |
| Password requirements                 | 16 (UTF-8 bytes; Supabase counts bytes), lower + upper + digits                                                                                                                                                                                                                            | All  | `password_min_length: 16`, `password_required_characters`                                                            |

The migration `20261213000100_auth_hardening.sql` already grants the hook functions to
`supabase_auth_admin` only; apply it before enabling the hooks. On a plan without hooks the
hooks stay off: CAPTCHA still applies, the per-account pause does not, and password sign-in is
limited per IP only as far as the hosted service does so (not measured; none on the local stack)
(Free-plan compatibility verified, see
[AUTH_HARDENING.md](./AUTH_HARDENING.md#supabase-free-compatibility-verified-2026-12-09)).

### Operations

- Watch Supabase Auth logs for `captcha_failed` and `429` spikes (log drain on Pro, or the
  dashboard's Logs → Auth), and query `private.security_events` for `password_throttled`,
  `mfa_throttled` and `rate_limited` (operator SQL; the table is not exposed to the Data API).
- HSTS is sent with `includeSubDomains` and without `preload`; submitting the domain to the
  preload list is an owner decision once every subdomain serves HTTPS.

## Account settings in production

`supabase/config.toml` configures only the local stack. A hosted project needs the same
settings in the dashboard (Authentication, Storage) or through the Management API
(`PATCH /v1/projects/{ref}/config/auth`):

| Setting                                                                               | Local key                                                                                          | Why                                                                                                                            |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Storage enabled                                                                       | `[storage] enabled`                                                                                | Profile pictures; the private `avatars` bucket and its policies come from the migrations.                                      |
| Manual identity linking **off** (OD-06)                                               | `auth.enable_manual_linking = false`; API `security_manual_linking_enabled: false`                 | Blocks every direct link/unlink (A02-001); Sign-in methods is read-only.                                                       |
| Phone confirmations **on**, phone provider off (OD-05)                                | `[auth.sms] enable_confirmations = true`; dashboard Phone → "Confirm phone"                        | Makes a repeated email signup answer `200` instead of `422 user_already_exists`.                                               |
| Secure email change (both addresses confirm)                                          | `auth.email.double_confirm_changes`                                                                | An email change needs the current and the new address.                                                                         |
| Secure password change                                                                | `auth.email.secure_password_change`                                                                | Sessions older than 24 hours need the emailed code to change the password.                                                     |
| Require current password                                                              | `auth.email.require_current_password`                                                              | Supabase Auth verifies the current password on change.                                                                         |
| Security notifications: password changed, email changed, identity linked and unlinked | `[auth.email.notification.*]`; API `mailer_notifications_*_enabled`                                | The server-side safeguard for changes Supabase Auth allows without a fresh sign-in (see below).                                |
| JWT expiry 1 hour (default)                                                           | `auth.jwt_expiry`                                                                                  | Bounds how long a page shell can render for an ended session; data is refused at once.                                         |
| Redirect URLs                                                                         | `auth.additional_redirect_urls`                                                                    | `https://<domain>/auth/callback` (flow `email_change`) must be allowed.                                                        |
| Google provider                                                                       | `[auth.external.google]`                                                                           | Google client ID and secret; authorized redirect URI `<supabase>/auth/v1/callback` ([GOOGLE_SIGN_IN.md](./GOOGLE_SIGN_IN.md)). |
| SMTP                                                                                  | `[auth.email.smtp]`                                                                                | Confirmation, reauthentication codes and notifications; the built-in sender is rate limited and not for production.            |
| MFA: TOTP enroll and verify enabled                                                   | `[auth.mfa.totp] enroll_enabled, verify_enabled`                                                   | Two-step verification is mandatory for real organization data; without TOTP no member can reach it.                            |
| MFA: maximum factors per user 10                                                      | `auth.mfa.max_enrolled_factors`                                                                    | Room for a backup authenticator (the recovery path).                                                                           |
| Security notifications: authenticator added and removed                               | `[auth.email.notification.mfa_factor_enrolled]`, `[auth.email.notification.mfa_factor_unenrolled]` | Emails the account holder on every authenticator change.                                                                       |
| Session time-box / inactivity timeout (paid plans)                                    | `[auth.sessions] timebox, inactivity_timeout`                                                      | Recommended: e.g. 7-day time-box, 24-hour inactivity. Not available locally on the free tier.                                  |

After `supabase db push`, confirm that `20261212000100_mfa_session_security.sql` is applied
(`select private.mfa_satisfied(null)` exists) and that TOTP is enabled **before** inviting
users: once the migration is live, members without an authenticator are asked to set one up at
their next sign-in. Prepare the operator recovery runbook
([MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md#account-recovery-no-bypass)) and decide who may
remove a user's factors.

After `supabase db push`, check that the Data API session check is active:
`select rolconfig from pg_roles where rolname = 'authenticator'` must include
`pgrst.db_pre_request=public.check_request` (set by `20261211000200_session_checks.sql`, which
also reloads the PostgREST configuration).

**Supabase Auth limitations that remain** (documented in [SECURITY.md](./SECURITY.md)):

- A session younger than 24 hours can set a first password or link an identity without a
  fresh sign-in. The 24-hour window is fixed and no Auth Hook runs on these changes. The
  security notifications are the safeguard; the Google confirmation before a first password is
  a UI step.
- Setting a password on a Google-only account creates no email identity, so Google cannot be
  disconnected from it later.
- Access tokens are verified locally by the Next.js proxy (`getClaims`): after a deletion or
  sign-out elsewhere, a page shell may render once before the redirect to sign-in; the
  database returns no data for the ended session.

**Manual tests before production** (need a real Google account): see
[MANUAL_TESTING.md](./MANUAL_TESTING.md#account-settings-appsettingstabprofile).

## Public demo hosting

The public demo needs no backend at all: it is part of the same Next.js build and runs in the
visitor's browser, so a visitor causes no Supabase query, no worker job and no Azure call, and
no demo account or key is required (F-375). It is **not** free to serve: every visit still
loads the site's pages and assets from the host, which counts against the hosting plan's
bandwidth, request and function limits and may be billed beyond them. The marginal cost per
visitor depends on the chosen host, plan and traffic; check the provider's current usage
limits (for example [Vercel's plan limits](https://vercel.com/docs/limits)) before relying on a
free tier. No load or cost test has been run against a deployment.
