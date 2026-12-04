# Testing

| Suite               | Location                             | Runs against                       | Command                 | Count (2026-12-04) |
| ------------------- | ------------------------------------ | ---------------------------------- | ----------------------- | ------------------ |
| Unit                | `tests/unit/**/*.test.ts`            | Node, no I/O                       | `pnpm test`             | 216                |
| Component           | `tests/unit/**/*.test.tsx`           | jsdom + React Testing Library      | `pnpm test`             | 14                 |
| Database invariants | `supabase/tests/database/*.test.sql` | Local Postgres (pgTAP)             | `npx supabase test db`  | 8                  |
| Integration         | `tests/integration/*.test.ts`        | Local Supabase with real user JWTs | `pnpm test:integration` | 115                |
| End-to-end          | `tests/e2e/*.spec.ts`                | Production build + local Supabase  | `pnpm test:e2e`         | 16                 |

CI (`.github/workflows/ci.yml`) runs all of them on every pull request and push to `main`, in
three jobs: _lint, types, unit tests, build_; _migrations, RLS, integration and E2E tests_
(starts a fresh local Supabase from migrations, lints the schema, runs pgTAP, checks that
generated types are current, then integration, build and E2E); _secret and dependency
scanning_ (Gitleaks over the full history, `pnpm audit --prod --audit-level high`).

## What each suite proves

### Unit (`pnpm test`)

- **Domain engines** (`tests/unit/domain`): cost totals per currency, forecasts,
  month-over-month, anomaly detection, aggregation; budgets and thresholds; classification
  precedence; security rules and finding reconciliation; recommendations and savings;
  governance, health and Action Center; topology layout; configuration diff; CSV export with
  formula-injection protection.
- **Azure provider**: ARM normalization and relationship extraction from fixtures; the
  read-only transport guard, retries, `Retry-After`, pagination; Entra error mapping.
- **Security primitives**: AES-256-GCM round trip, IV uniqueness, tamper detection, AAD
  binding, unknown key version, rotation; `safeNext` open-redirect protection; input
  validation schemas.
- **Demo**: dataset determinism, size and integrity; `DemoRepository` behaviour.
- **Permissions**: UI matrix helpers.

### Component (`pnpm test`, jsdom)

`tests/unit/components`: missing data renders as "Data unavailable" or "No cost data", never 0;
multi-currency amounts are listed separately and never summed; severity and health badges carry
text labels (not colour only); error states are announced as alerts, offer retry and do not leak
non-`Error` values; form fields associate labels and announce errors; the data table renders a
caption, sorts with `aria-sort`, and shows an empty message.

### Database invariants (pgTAP)

Every public table has RLS; `anon` has no table or function privileges; clients cannot
truncate or write the audit log; nothing in `private` is granted to client roles; every
`security definer` function pins `search_path`; worker and credential functions are not
executable by client roles.

### Integration (`pnpm test:integration`)

Requires `pnpm db:start` and `.env.local`. Users are created through the local admin API; all
authorization assertions use those users' own JWTs, never the admin client.

- `rls.test.ts` (36 tests): anonymous access denied on every table and RPC; cross-organization
  reads, IDOR, inserts, updates and composite foreign keys; immutable ownership fields;
  restricted client access; role restrictions (finance vs security data, viewer writes, sync
  requests); escalation attempts (self-promotion, administrators changing roles, last owner);
  audit-log integrity; demo/real data separation; invitation acceptance; worker functions not
  callable by users; notification fan-out by permission.
- `permissions.test.ts`: the SQL and TypeScript permission matrices are identical (generated
  test per role).
- `live-admin.test.ts`: `LiveRepository` operations under RLS.
- `demo-workspace.test.ts`: demo workspace ownership and isolation; live/demo repository parity.
- `connections.test.ts`, `clients.test.ts`: connection management authorization; monitored
  subscription selection (who may change it, only `is_selected` writable, audit entries);
  client creation regression.
- `sync-engine.test.ts`: the real sync engine against the local database with a fake Azure
  reader fed from ARM fixtures — initial sync, created/changed/deleted resources, cost
  restatement, excluded subscriptions skipped without deleting their data, partial permissions (403 → `missing_permission`, connection `degraded`, data
  kept), tenant scoping, worker claim and completion.

### End-to-end (`pnpm test:e2e`)

Requires a production build (`pnpm build`) and the local stack. Playwright starts
`next start` on port 3100.

- `landing.spec.ts`: headline and CTAs, entering the demo without an account, no overflow at
  390 px, canonical/Open Graph tags, `robots.txt`, `sitemap.xml`, Open Graph image.
- `demo.spec.ts`: all 18 demo pages render with no page errors and **no requests to Supabase,
  `/api` or `/app`**; client scoping; browser-local changes and reset; account-level actions
  refused; CSV export; no horizontal overflow at 768 px and 390 px.
- `auth.spec.ts`: `/app` requires a session; generic error for wrong credentials; sign-up
  validation; first run — sign in, create an organization and a client, walk the Azure wizard
  to local validation (nothing is sent to Microsoft).
- `smoke.spec.ts`: health endpoint.

`screenshots.spec.ts` is not a test; it regenerates product screenshots
(`pnpm screenshots`).

## What is not automated

- **Live Azure.** All Azure behaviour is verified with fixtures and a fake reader. A live
  tenant test plan is in [AZURE_CONNECTION_GUIDE.md](./AZURE_CONNECTION_GUIDE.md#live-azure-integration-test-plan).
- **Visual review** beyond overflow checks: see [MANUAL_TESTING.md](./MANUAL_TESTING.md).
- **Accessibility** is checked manually (keyboard navigation, labels, contrast) rather than
  with an automated axe scan.
- **Load and performance** tests.

## Conventions

- Never mark a requirement as verified in
  [REQUIREMENTS_TRACEABILITY.md](./REQUIREMENTS_TRACEABILITY.md) without a named, passing test.
- Integration tests, the E2E user helper and `seed:dev` refuse to run against a non-local
  Supabase URL.
- Test passwords are test-only constants; no real credentials exist anywhere in the tests.
