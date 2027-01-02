# Network-isolated acceptance fixture

`scripts/isolated-fixture.mjs` runs CloudLedger's Worker, application and Chromium with no
route to the internet, against the disposable test stack and a loopback mock of Microsoft
Entra ID and Azure Resource Manager. It is for multi-tenant and failure acceptance that must
not touch Azure, Microsoft sign-in or any developer data. It replaces the local-only harness
used in C1-B.2 (see `docs/CODEX_HANDOVER.md`).

## What it guarantees

- **Disposable data only.** It reuses `scripts/test-stack.mjs` (project `cloudledger-test` or `TEST_STACK_PROJECT`,
  database labelled with the run's token). The development database is never involved, and the
  integration and E2E guards stay active.
- **No way out.** The stack's six containers and the runner move to the internal Docker
  network `cloudledger-isolated` (`--internal`, isolated IPv4 gateway) and leave every other
  network. `verify` refuses to continue unless:
  - every container is on that network alone and the runner has no host mounts;
  - inside the runner there is no default route;
  - TCP to `192.0.2.1` fails with `ENETUNREACH`;
  - `management.azure.com`, `login.microsoftonline.com` and `challenges.cloudflare.com` do not
    resolve;
  - the stack's Auth health endpoint answers.

  `run` repeats the check before every command.

- **Nothing sensitive goes in.** The runner image holds dependencies and Chromium only. It
  receives the repository's tracked and unignored files (never `.env*`, `.test-stack/` or
  `docs/audit/`). Only after isolation does it receive the stack's generated settings file
  (local stack keys and a test-only encryption key).
- **Synthetic Microsoft.** `tests/isolated/mock-azure.ts` serves documented response shapes
  for:
  - subscriptions;
  - Resource Graph (inventory, health, Defender, Secure Score, Service Health, Advisor);
  - Cost Management;
  - Activity Log, metrics and ARM documents;
  - C2–C6: Resource Graph change history, Policy (assignments, summaries, states), Monitor
    alerts, Backup items and jobs, patch assessment, Service Health impacted resources and
    planned maintenance; ARM lists of locks, role assignments and definitions and Defender
    plans; and the subscription-level Cost Management forecast (POST only, refused unless
    `includeActualCost` is false).

  Each fixture connection is its own Entra tenant with its own secret, currency and amounts
  (`tests/isolated/azure-fixtures.ts`), so cross-tenant reads, cross-org writes and summed
  amounts are detectable. ARM refuses a token used for another tenant's subscription and
  counts it.

- **Synthetic Microsoft Graph.** `tests/isolated/mock-graph-server.ts` serves the directory lists, members of
  groups, owners, federated credentials, permissions and the application's own permissions for five tenants (`tests/isolated/graph-tenants.ts`), paged, with
  its own tokens per tenant and application. Names carry their tenant, and some object ids repeat in
  another tenant, so a wrong match is visible.

- **The production code path.** Workers run `processNextJob` with the real claim, lease,
  engine and `ArmTransport` (read-only allowlist included). Credentials are real AES-256-GCM
  envelopes. Only the token source (`tests/isolated/mock-entra.ts`, which uses the production
  `classifyAuthError`) and the final fetch (redirected to the loopback mock after the transport
  checked the `https://management.azure.com` request) are replaced, through
  `createAzureReaderFactory` in `src/lib/sync/worker.ts`.

CAPTCHA is off in this mode (`TEST_STACK_CAPTCHA=off`), because Auth cannot reach Cloudflare.
The CAPTCHA enforcement tests therefore skip here and run on the normal stack and in CI. MFA,
Terms acceptance and every permission stay on.

## Usage

Docker Desktop and the Supabase CLI are required, plus the variable the stack needs:
`SUPABASE_AUTH_CAPTCHA_SECRET`. Any value works, because CAPTCHA is off in this mode; the
public Turnstile test secret is the usual choice.

```powershell
node scripts/isolated-fixture.mjs up       # builds the image if needed, starts, builds the app, isolates, verifies
node scripts/isolated-fixture.mjs run "pnpm exec vitest run --project isolated"
node scripts/isolated-fixture.mjs run "pnpm exec playwright test -c tests/isolated/playwright.config.ts"
node scripts/isolated-fixture.mjs down     # removes runner and network, stops the stack
```

Other commands:

| Command                       | What it does                                                               |
| ----------------------------- | -------------------------------------------------------------------------- |
| `sync`                        | Copies changed files in again. The application build is not repeated.      |
| `verify`                      | Repeats the isolation checks.                                              |
| `copy-out <path> <host path>` | Retrieves evidence from the runner. In Git Bash, set `MSYS_NO_PATHCONV=1`. |

`image` needs network access (npm, Chromium). `up` builds the application without reaching
Google Fonts: Next.js reads the stylesheets in `tests/isolated/fonts/google-fonts.cjs`, which
use fonts already in the runner. A font added to `src/app/layout.tsx` needs its URL there.
A failed application build stops `up` with the build's exit status and the end of its log.
Nothing has network access after isolation.

The Playwright spec reads the organizations that the Vitest acceptance seeded
(`/tmp/cloudledger-isolated-state.json` in the runner), so run the Vitest acceptance first.
Each run seeds new organizations and cancels jobs left queued in the disposable database.

## Pieces

| File                                                                                                        | Purpose                                                                                                            |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `scripts/isolated-fixture.mjs`                                                                              | Orchestration: image, stack, build, network isolation, verification, cleanup                                       |
| `tests/isolated/Dockerfile`                                                                                 | Runner image (Node 22, pnpm, Chromium; no source)                                                                  |
| `tests/isolated/forward.mjs`                                                                                | Keeps the stack at its 127.0.0.1 ports inside the runner (the guards require local hosts)                          |
| `tests/isolated/verify-isolation.mjs`                                                                       | In-runner isolation proof (JSON)                                                                                   |
| `tests/isolated/azure-fixtures.ts`, `mock-azure.ts`, `mock-entra.ts`                                        | Synthetic Microsoft, with a scenario control: faults, revoked secrets, token lifetime, latency, cost overrides     |
| `tests/isolated/harness.ts`, `worker-process.ts`                                                            | Seeding of three organizations, concurrent Worker processes                                                        |
| `tests/isolated/multi-tenant.acceptance.test.ts`                                                            | Worker, queue, RLS, failure and recovery acceptance (`--project isolated`)                                         |
| `tests/isolated/scale.acceptance.test.ts`                                                                   | C2–C6 scale, quota-scope and forecast-recovery scenario (`--project isolated`, after the above)                    |
| `tests/isolated/graph-tenants.ts`, `graph-fixtures.ts`, `mock-graph-server.ts`, `tests/graph/mock-graph.ts` | Synthetic Microsoft Graph and its tenants                                                                          |
| `tests/isolated/graph.acceptance.test.ts`, `e2e/graph.spec.ts`                                              | Microsoft Graph Core acceptance                                                                                    |
| `tests/isolated/e2e/multi-tenant.spec.ts`                                                                   | Module pages, direct URLs, exports and the invitation API per user                                                 |
| `tests/isolated/e2e/onboarding.spec.ts`, `tests/isolated/front/`                                            | Connecting clients and directories through the real forms and sign-in, against a local HTTPS stand-in of Microsoft |

**MT-E (C2–C6).** A full sync of every connection must make the 12 C2–C6 capabilities available
with no unknown or cross-tenant request and no POST outside the read endpoints; each client
sees only its own Microsoft records, forecast (its own currency and values) and alerts; the
alert workflow survives a re-sync and cannot be changed by another organization's owner or
seen by a viewer without permission; a same-day sync makes no forecast call. A second
connection with the **same tenant, application and secret** honours the 900-second Cost
Management wait Azure asked of the first (costs and forecast skipped, inventory read), while
another identity's costs and forecast are read normally. The Playwright spec covers 28 module
routes and tabs per user, including the 10 C2–C6 tabs.

**SC (C2–C6 scale, `tests/isolated/scale.acceptance.test.ts`).** 10 organizations, 20
connections, 50 subscriptions (a large client of 1,520 resources over two Resource Graph pages,
small clients, two connections sharing a principal in one tenant, a principal shared by two
organizations, two applications in one tenant), 6 concurrent Worker processes with 5 ms mock
latency. SC-1 measures requests per kind and capability, job durations, queue waits, peak
memory per Worker, paging and retries; SC-2 checks data isolation and restricted access; SC-3 a
repeated Full Sync (idempotent, no same-day forecast call); SC-4 the quota scopes (Resource
Graph per principal, Cost Management per tenant), the wait of a connection's other Resource Graph sources after a 429, and a 5xx that is not shared; SC-5 forecast recovery after a wait and
after a 500, then same-day reuse; SC-6 the controlled Full Sync command (preflight and
refusals as a process, without any Azure request; then one authorized job against the mock,
with the rest of the queue fingerprinted unchanged). Evidence: `/tmp/cloudledger-isolated-scale.json` in the
runner. The mock pages Resource Graph results (`$skipToken`) and lets a principal shared by
several connections read all its subscriptions, each connection monitoring its own.

**GR (Microsoft Graph Core, `tests/isolated/graph.acceptance.test.ts`).** Five Azure and seven Graph
connections of three organizations in one queue: one tenant used by two clients and by two
organizations, a client with two tenants, and a client with Graph only. GR-A: three Worker processes
read each connection once, completely, and store only its own tenant. GR-B: who sees which directory
through signed-in users, manipulated connection, client and organization ids, and names of Azure
principals when the same object id exists in another tenant. GR-C: a revoked secret, a throttled list
and a refused list stay where they happened, Azure is untouched, and the next read recovers. GR-D: one
client uses one application for Azure and Graph; each is disconnected and connected again while the other
goes on in separate Worker processes.
`tests/isolated/e2e/graph.spec.ts` then opens 14 pages for seven users and searches each for names of
tenants the user may not see. It needs the data of GR, so run the Vitest acceptance first. Evidence:
`/tmp/cloudledger-isolated-graph-evidence.json` in the runner.

**ON (connecting real clients, `tests/isolated/e2e/onboarding.spec.ts`).** The path an operator takes
before real tenants are connected, through the real forms, server actions, `@azure/identity` sign-in,
credential storage and the restricted worker command (`scripts/dev-worker.ts --once`). Nothing of the
application is replaced: the names of the three Microsoft hosts point to a local HTTPS server
(`tests/isolated/front/`), inside the runner only. One client gets Azure and Microsoft Graph with one
App Registration, then a second directory with its own; a second client gets an independent tenant,
first with a permission missing. Directories hold more than 1,000 users and enterprise applications.
Checked: stored objects per connection and tenant; the same numbers on Identity, Dashboard,
Connections, Clients and the identity report for all clients and for each one; what a restricted
member, a member without the right and another organization see; a directory that was only detected is
never signed in to; a failed directory and a missing page of a list leave every other connection and
credential as they were; Microsoft was asked only for connected tenants and only with `GET`. It makes
its own organization and does not need the data of the others.

Findings that are not yet remediated are written as expected-to-fail tests (`it.fails`,
`test.fail`), so a fix makes them fail loudly until the marker is removed. MT-F1 to MT-F4 and the
independent review findings CX-B3-01 to CX-B3-03 are remediated and their tests pass
(`docs/remediation/C1-B3.md`).

## Limits

The mock reproduces documented shapes and the faults a test scripts. It is not evidence of how
Azure or Microsoft Graph behaves. Real-Azure claims still need the live acceptance described in `docs/TESTING.md`.
Token caching and refresh by `@azure/identity` are not exercised over time; the mock token source renews
in the last quarter of a token's life. ON signs in with the real `@azure/identity`, but to a local
server: how Microsoft Entra words a new error stays unknown until a real sign-in.
