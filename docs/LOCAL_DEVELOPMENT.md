# Local development

Everything runs locally: Next.js, a local Supabase stack in Docker and the sync worker. No
paid service, no cloud account and no hosted Supabase project are needed. Connecting a real
Azure tenant is optional.

## Prerequisites

| Tool         | Version                     | Notes                                                              |
| ------------ | --------------------------- | ------------------------------------------------------------------ |
| Node.js      | 22 or newer                 |                                                                    |
| pnpm         | 10.20 (pinned)              | Through Corepack: `corepack pnpm …` works without a global install |
| Docker       | Docker Desktop or Engine    | For the local Supabase stack                                       |
| Supabase CLI | 3.1 (project devDependency) | Invoked through the `pnpm db:*` scripts                            |

On Windows, if PowerShell's execution policy blocks `pnpm.ps1`, use `corepack pnpm …` or
`pnpm.cmd …` instead of changing the policy.

## First run

```powershell
corepack pnpm install
corepack pnpm db:start
```

`db:start` starts Postgres, Auth, the API and a local mail catcher, and applies every
migration. Create `.env.local` from [`.env.example`](../.env.example):

1. Copy the API URL, publishable key and secret key printed by `db:start` (or
   `npx supabase status`) into `NEXT_PUBLIC_SUPABASE_URL`,
   `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY`. Integration tests also
   need the local `SUPABASE_DB_URL` (the DB URL printed by `supabase status`).
2. Generate an encryption key and set `CREDENTIAL_ENCRYPTION_KEYS=1:<key>`:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```

3. `EMAIL_TRANSPORT=mailpit` (the default in `.env.example`) delivers invitation and alert
   emails to the local Mailpit inbox at <http://127.0.0.1:54324>, next to the Supabase Auth
   emails. It only accepts a local `MAILPIT_URL`. `file` writes them to `.email-outbox/`
   instead, `console` logs a redacted one-line summary, and `none` turns email off (queued
   notification emails are then dropped as `transport_disabled`, never reported as sent).
   Alert emails are sent by the worker (`pnpm worker`) for categories a member turned email
   on. No paid provider is needed; the production provider is configured at deployment
   ([EMAIL.md](./EMAIL.md)).

`.env.local` is git-ignored. Never commit it, and never put hosted-project keys in it while
running tests.

```powershell
corepack pnpm dev        # http://localhost:3000
```

- `/` landing page, `/demo` public demo (works without Supabase running).
- `/signup` creates an account. Confirmation emails from Supabase Auth arrive in the local
  mail catcher at <http://127.0.0.1:54324>, sent by "CloudLedger" with the branded templates
  from `supabase/templates/`. After editing `src/lib/email/auth-templates.ts`, run
  `corepack pnpm email:templates` and `docker restart supabase_auth_cloudledger` (Supabase Auth
  caches the files); after editing the email settings in `supabase/config.toml`, run
  `corepack pnpm db:stop` and `corepack pnpm db:start` (data is kept).

### Optional: a ready-made account

```powershell
$env:DEV_USER_EMAIL = "owner@cloudledger.test"
$env:DEV_USER_PASSWORD = "<choose a local password>"
corepack pnpm seed:dev
```

Creates (or reuses) a confirmed local account with a synthetic demo workspace. The script
refuses to run against a non-local Supabase URL and never prints the password.

## Synchronization worker

```powershell
corepack pnpm worker                        # continuous
corepack pnpm worker --once                 # drain the queue and exit
corepack pnpm worker --once --max-seconds 60  # bounded run
```

Set `WORKER_HEALTH_PORT=8081` to try the health endpoint (`http://127.0.0.1:8081/health`);
see [WORKER_OPERATIONS.md](./WORKER_OPERATIONS.md).

Without a real Azure connection there is nothing to sync; demo-workspace connections are
synthetic and are never queued. See [SYNCHRONIZATION.md](./SYNCHRONIZATION.md) and
[AZURE_CONNECTION_GUIDE.md](./AZURE_CONNECTION_GUIDE.md).

## Everyday commands

| Command                                                                                           | Purpose                                                                                                                   |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `pnpm check`                                                                                      | Format check, lint, typecheck, unit and component tests                                                                   |
| `pnpm test:integration:isolated`                                                                  | Database, RLS and sync-engine tests on a separate disposable stack (`pnpm test:stack up` first)                           |
| `node scripts/test-stack.mjs run pnpm build` then `node scripts/test-stack.mjs run pnpm test:e2e` | Production build for the disposable test stack and Playwright end-to-end tests (refused against any other stack or build) |
| `pnpm screenshots`                                                                                | Regenerates `public/screenshots` from the public demo (after a build)                                                     |
| `pnpm db:reset`                                                                                   | Recreates the **local** database from migrations                                                                          |
| `pnpm db:types`                                                                                   | Regenerates `src/types/database.ts` after a migration                                                                     |
| `pnpm credentials:rotate`                                                                         | Re-encrypts stored credentials with the current key version ([procedure](./CREDENTIAL_KEY_ROTATION.md))                   |
| `pnpm check:clock`                                                                                | Checks this computer's and local Supabase's clock against internet time (two-step verification needs < 30 s drift)        |

See [TESTING.md](./TESTING.md) for details.

## Project layout

```text
src/app              routes (/, /demo, /app, auth, API route handlers, metadata files)
src/features         page-level components shared by /demo and /app
src/components       design system (ui/), layout, shared widgets
src/lib/domain       pure business logic (costs, budgets, rules, topology, …)
src/lib/data         Repository interface, DemoRepository, LiveRepository, hooks
src/lib/cloud        Azure transport/auth/client and normalization
src/lib/sync         sync engine and worker
src/lib/encryption   AES-256-GCM cipher and credential vault
src/lib/demo         deterministic synthetic estate
src/server           Server Actions and server-only helpers
supabase/migrations  schema, grants, RLS, functions
tests/               unit, integration, e2e
scripts/             worker, credential rotation, dev seed
```

## Troubleshooting

| Symptom                                                                                             | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Environment validation error at startup                                                             | `.env.local` missing or incomplete; compare with `.env.example`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Sign-in says "Confirm your email address first"                                                     | Open the confirmation email in the mail catcher (port 54324)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `ERR_PNPM_OUTDATED_LOCKFILE` in CI                                                                  | Run `pnpm install` locally and commit `pnpm-lock.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Generated types check fails in CI                                                                   | Run `pnpm db:types` after changing migrations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Worker: "No credential is stored for this connection"                                               | The connection was created without completing the wizard; reconnect it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Authenticator app codes are always refused ("That code did not work") although automated tests pass | The computer's clock is off: local Supabase Auth runs in Docker on the host clock, the phone uses network time, and codes are accepted only within ±30 s. Run `pnpm check:clock`. On Windows, Settings → Time & language → Date & time → **Sync now** (or, as administrator, `w32tm /resync /force`); on a managed machine whose time service has no source, ask IT. Never type the time by hand (minute precision); after any change run the check again and compare with NTP (`w32tm /stripchart /computer:time.windows.com /samples:3 /dataonly`). If Docker still differs, restart Docker Desktop. Also delete authenticator-app entries from unfinished setups: each setup has its own secret. Do not widen the TOTP tolerance. |
| A tab loads again and again in `pnpm dev`, or the sign-in form does not react                       | The cause of the repeated loading is not known: it was seen only with `pnpm dev` and could not be reproduced. Close every tab of the application, stop `pnpm dev`, delete `.next/dev` and start it again. `localhost` and `127.0.0.1` both work (`allowedDevOrigins` in `next.config.ts`); any other address is refused by Next.js                                                                                                                                                                                                                                                                                                                                                                                                   |
