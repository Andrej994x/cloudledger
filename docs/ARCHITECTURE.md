# Architecture

CloudLedger is a single Next.js application backed by Supabase (PostgreSQL, Auth, Row Level
Security) plus a separate Node.js synchronization worker. Cloud access is read-only and
goes through a small, auditable provider layer.

```mermaid
flowchart LR
  subgraph Browser
    UI["React UI<br/>(features/*)"]
    DemoRepo["DemoRepository<br/>synthetic fixtures + localStorage"]
    LiveRepo["LiveRepository<br/>user-scoped Supabase client"]
  end
  subgraph Next["Next.js server"]
    Pages["App Router pages<br/>/ · /demo · /app · auth"]
    Actions["Server Actions<br/>src/server/*"]
    Routes["Route handlers<br/>/api/health · /api/invitations · /api/azure/consent/signin · /api/azure/consent/callback"]
    Proxy["proxy.ts<br/>session refresh + auth redirects"]
  end
  subgraph Supabase
    Auth["Supabase Auth"]
    DB[("PostgreSQL<br/>RLS on every public table")]
    Vault[("private.cloud_credentials<br/>AES-256-GCM ciphertext")]
  end
  Worker["Sync worker<br/>scripts/worker.ts"]
  Azure["Azure Resource Manager<br/>(GET + 2 query POSTs)"]

  UI --> DemoRepo
  UI --> LiveRepo --> DB
  UI --> Actions
  Actions --> DB
  Actions -->|verify access once| Azure
  Routes --> DB
  Proxy --> Auth
  Worker -->|claim_sync_job| DB
  Worker -->|decrypt in memory| Vault
  Worker --> Azure
```

## Layers

| Layer                | Location                                   | Responsibility                                                                                        |
| -------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Routes               | `src/app`                                  | Thin pages; `/demo/*` and `/app/*` render the same feature components                                 |
| Features             | `src/features/*`                           | Page-level React components (inventory, map, costs, …); data via the repository hooks only            |
| Repository           | `src/lib/data`                             | `Repository` interface with two implementations: `DemoRepository` and `LiveRepository`                |
| Domain engines       | `src/lib/domain`                           | Pure, unit-tested logic: classification, costs, forecasts, anomalies, budgets, security rules, etc.   |
| Provider layer       | `src/lib/cloud`                            | Azure transport, auth and read client; normalization of ARM documents into provider-neutral records   |
| Sync engine / worker | `src/lib/sync`, `scripts/worker.ts`        | Job claiming, per-capability stages, persistence, notifications                                       |
| Server               | `src/server`                               | Server Actions (organization, invitations, connections, demo workspace) and Azure access verification |
| Security primitives  | `src/lib/encryption`, `src/lib/supabase/*` | AES-256-GCM envelope, user-scoped and admin Supabase clients                                          |
| Database             | `supabase/migrations`                      | Schema, grants, RLS policies, security-definer functions, triggers                                    |

## One UI, two data sources

The public demo and the authenticated application share every feature component. A
`WorkspaceProvider` supplies a `Repository`:

- **`DemoRepository`** builds a deterministic synthetic estate in the browser
  (`src/lib/demo`, seeded PRNG) and keeps visitor changes in `localStorage`. It has no
  Supabase client and no network access to authenticated APIs; account-level actions throw
  `DemoActionUnavailableError`. See [DEMO_MODE.md](./DEMO_MODE.md).
- **`LiveRepository`** uses the signed-in user's Supabase session. Every query is subject to
  RLS; the UI permission matrix only hides controls, it never authorizes.

Server-only modules (the admin client, the credential vault, Azure authentication, the sync
worker, server environment, email) import the `server-only` package, so importing one into a
client bundle fails the build. An ESLint rule additionally forbids shared UI components
(`src/components`) from importing those modules. Feature components call Server Actions
(`"use server"` files) but never the admin client directly.

## Request paths

- **Reads** (`/app`): browser → `LiveRepository` → PostgREST with the user's JWT → RLS.
  PostgREST returns at most `max_rows` (1,000) rows per request and drops the rest silently,
  so every read that must be complete pages over a total order (`src/lib/data/read-all.ts`,
  F-502/F-531); the worker does the same. Whole-estate reads in the browser
  (`fetchAllResources`) are complete up to 50,000 resources; above that, every page, report
  and export that uses them says it is partial and a CSV is named `…-partial` (F-402).
- **Writes**: either PostgREST under RLS (budgets, findings, recommendations, clients,
  projects, …) or a Server Action when the write needs server-only material (cloud
  credentials, invitation emails, demo-workspace seeding). Server Actions re-check the user's
  permission through the database (`can_manage_connection`, `has_permission`) before using the
  admin client.
- **Synchronization**: the UI calls `request_sync` (permission `sync.trigger`); the worker
  claims the job with `claim_sync_job` (`FOR UPDATE SKIP LOCKED`) and runs it. See
  [SYNCHRONIZATION.md](./SYNCHRONIZATION.md).

## Cloud provider abstraction

Provider-specific code stops at the normalization boundary. The Azure client returns ARM
documents; `src/lib/cloud/normalization/azure.ts` converts them into provider-neutral
resources, relationships, costs, findings and metrics, which is all the rest of the system
sees. Adding a provider means adding a transport, a read client and a normalizer — see
[CLOUD_PROVIDER_EXTENSION_GUIDE.md](./CLOUD_PROVIDER_EXTENSION_GUIDE.md).

## Important trade-offs

| Decision                                                   | Why                                                                                                         | Cost                                                                               |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Authorization in PostgreSQL (RLS + security-definer funcs) | One enforcement point that the API, the UI and future clients cannot bypass; tested directly with real JWTs | Policies must be written carefully (e.g. `INSERT … RETURNING` also applies SELECT) |
| Browser-only public demo                                   | Zero cost per visitor, no shared privileged account, no way to reach real data                              | Demo data model must stay in step with the live model (parity tests cover this)    |
| Separate worker process instead of serverless functions    | Long, resumable syncs with heartbeats and retries; no paid scheduler needed locally                         | Must be run as a process (`pnpm worker`); production hosting is not part of V1.0   |
| Per-capability sync stages with isolated failures          | A missing Cost Management role should not hide inventory; status is `partial`, not `failed`                 | More states to present (capability status per connection)                          |
| Data unavailable ≠ zero                                    | A missing permission or an API outage must never look like "no cost" or "no findings"                       | UI has explicit unavailable states everywhere                                      |
| No currency conversion                                     | Exchange rates would fabricate numbers; amounts are grouped per currency                                    | Multi-currency estates show several totals                                         |
| `cacheComponents` disabled                                 | Nearly all `/app` routes are per-user; marketing pages are static anyway                                    | No partial prerendering for the app shell                                          |
