<p align="center">
  <img src="src/app/icon.svg" width="72" height="72" alt="CloudLedger logo" />
</p>

<h1 align="center">CloudLedger</h1>

<p align="center"><strong>Your entire cloud estate. One clear view.</strong></p>

<p align="center">
  <a href="https://github.com/Andrej994x/cloudledger/actions/workflows/ci.yml"><img src="https://github.com/Andrej994x/cloudledger/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" />
  <img src="https://img.shields.io/badge/status-V1.0%20release%20candidate-orange" alt="V1.0 release candidate" />
</p>

CloudLedger is a **read-only, multi-client cloud intelligence platform** for managed service
providers and IT teams. It brings every client's cloud tenants into one place: inventory,
infrastructure maps, costs and budgets, security posture, health and change history, with
prioritized recommendations, and it never changes anything in the cloud.

![CloudLedger landing page](public/screenshots/landing-light.jpg)

> **Status — V1.0 local release candidate.** Everything below runs locally. Microsoft Azure
> is implemented, verified with automated tests on recorded Azure responses and **partly validated
> against one real Azure subscription** ([results](docs/progress/C1_C6_CLOSURE.md)). No hosted deployment exists yet, so there
> is no live URL. See [Known limitations](docs/KNOWN_LIMITATIONS.md).

## The problem

An MSP managing twenty clients has twenty Azure portals, twenty Cost Management views and
twenty Defender dashboards. Answering "what changed last night, what costs more than last
month, and what is exposed?" across all of them means hours of clicking. Ad-hoc scripts end up
with broad credentials and no access control between clients.

CloudLedger collects that information read-only, stores it per organization and client with
database-enforced isolation, and presents it in one consistent workspace.

## Features

| Area                        | What you get                                                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Clients & access**        | Organizations, clients, six roles, optional per-client access restrictions, invitations                                                |
| **Azure connections**       | Guided wizard (service principal or multi-tenant admin consent), least-privilege roles, encrypted credentials, rotation and revocation |
| **Microsoft Entra ID**      | Optional second connection through Microsoft Graph, read-only: users, groups, applications, expiring credentials, names in Azure RBAC  |
| **Inventory**               | Every resource across tenants with search, filters, details, tags, CSV export; unknown types kept, never dropped                       |
| **Projects & environments** | Rule-based classification by tags, resource groups, subscriptions and names; manual overrides win                                      |
| **Infrastructure maps**     | Layered dependency map (network, compute, data, identity, monitoring); verified vs inferred relationships                              |
| **FinOps**                  | Daily costs, month-over-month, month-end forecast, anomalies, budgets with thresholds; currencies never summed                         |
| **Security posture**        | CloudLedger configuration checks plus Microsoft Defender assessments; triage with history                                              |
| **Monitoring & changes**    | Resource health, metrics, configuration change history with field-level diffs, activity log                                            |
| **Recommendations**         | Waste and risk recommendations with estimated savings, plus Azure Advisor; one prioritized Action Center                               |
| **Governance**              | Tagging and configuration policies with client overrides                                                                               |
| **Reports & notifications** | Nine report types as print-ready pages, most also as CSV; in-app notifications with preferences; audit log                             |
| **Demo**                    | A public browser-only demo and a private demo workspace per user, both on synthetic data                                               |

| Dashboard                                            | Infrastructure map                                        |
| ---------------------------------------------------- | --------------------------------------------------------- |
| ![Dashboard](public/screenshots/dashboard-light.jpg) | ![Infrastructure map](public/screenshots/map-light.jpg)   |
| **Costs**                                            | **Security posture**                                      |
| ![Costs](public/screenshots/costs-light.jpg)         | ![Security posture](public/screenshots/security-dark.jpg) |

More screenshots (light and dark) are in [`public/screenshots`](public/screenshots).

## Try the public demo

Run the app locally (below) and open <http://localhost:3000/demo>. No account is needed. The
demo runs **entirely in your browser** on a deterministic synthetic estate for a fictional
MSP with three clients and about 120 Azure resources. Your changes stay in your browser;
_Reset Demo_ restores everything. It never contacts the database, an authenticated API or a
cloud provider, and an end-to-end test checks this on every pull request. Details:
[docs/DEMO_MODE.md](docs/DEMO_MODE.md).

## Architecture

```mermaid
flowchart LR
  B["Browser<br/>React UI"] -->|RLS-scoped queries| S[("Supabase<br/>Postgres + Auth")]
  B --> A["Next.js<br/>pages · Server Actions"]
  A --> S
  W["Sync worker"] -->|claim jobs| S
  W -->|read-only ARM API| Z["Azure"]
  A -->|verify access once| Z
```

- **One UI, two data sources.** `/demo` and `/app` render the same feature components through
  a `Repository` interface: a browser-only `DemoRepository`, or a `LiveRepository` on the user's
  own Supabase session.
- **Multi-tenancy in the database.** Every table has row-level security; policies check
  organization membership, role permissions and client access. The permission matrix lives in
  SQL and is mirrored in TypeScript only for the UI. A test proves the two are identical.
- **Multi-cloud ready, Azure first.** Provider code stops at a normalization boundary, so
  resources, relationships, costs and findings are provider-neutral. See
  [the extension guide](docs/CLOUD_PROVIDER_EXTENSION_GUIDE.md).
- **Separate worker.** Queued, resumable syncs with heartbeats, retries and per-capability
  results. A missing cost permission degrades a connection; it does not break it.

Read more: [Architecture](docs/ARCHITECTURE.md) · [Database](docs/DATABASE.md) ·
[Synchronization](docs/SYNCHRONIZATION.md) · [Worker operations](docs/WORKER_OPERATIONS.md) ·
[Cost management](docs/COST_MANAGEMENT.md).

## Technology

Next.js 16 (App Router) · React 19 · TypeScript (strict) · Tailwind CSS 4 · shadcn/ui on
Radix · TanStack Query & Table · React Hook Form + Zod · Recharts · React Flow · Supabase
(PostgreSQL 17, Auth, RLS) · Azure Resource Manager, Resource Graph, Cost Management, Monitor ·
Vitest · Playwright · pgTAP · GitHub Actions · Gitleaks.

## Security principles

- **Read-only by construction.** The Azure transport rejects any non-GET request, except the
  two documented query endpoints, before it reaches the network. The wizard asks only for
  Reader and Cost Management Reader.
- **Tenant isolation enforced by PostgreSQL**, tested with real user tokens in 36 cross-tenant
  and escalation tests plus pgTAP invariants.
- **Credentials:** AES-256-GCM with versioned keys and per-connection binding. They are stored
  in a schema no client can read, never logged and never returned.
- **Never fabricate data.** Unavailable data is shown as unavailable, never as zero.
  Currencies are never summed.
- **Two-step verification required** for every role that can see real cloud data (TOTP,
  Microsoft or Google Authenticator), enforced in the database; a fresh code for sensitive
  changes; session list and revocation. See [docs/MFA_AND_SESSIONS.md](docs/MFA_AND_SESSIONS.md).

Full threat model and controls: [docs/SECURITY.md](docs/SECURITY.md) ·
[docs/PRIVACY.md](docs/PRIVACY.md) · [docs/ROLE_PERMISSIONS.md](docs/ROLE_PERMISSIONS.md).

## Local setup

Requirements: Node.js 22, Docker, pnpm (via Corepack).

```powershell
corepack pnpm install
corepack pnpm db:start        # local Supabase in Docker, applies all migrations
# create .env.local from .env.example (see docs/LOCAL_DEVELOPMENT.md)
corepack pnpm dev             # http://localhost:3000
corepack pnpm worker          # optional: synchronization worker
```

Step-by-step instructions, the optional dev seed and troubleshooting:
[docs/LOCAL_DEVELOPMENT.md](docs/LOCAL_DEVELOPMENT.md).

## Azure integration

Connect a client tenant from **Connections → Add connection** with either:

- a **service principal** you create in the client's tenant, or
- **multi-tenant admin consent** to an application owned by the CloudLedger operator.

CloudLedger verifies access once, encrypts the secret and queues an initial sync. Required
roles, step-by-step instructions, error messages and the live validation plan are in
[docs/AZURE_CONNECTION_GUIDE.md](docs/AZURE_CONNECTION_GUIDE.md). The optional Microsoft Entra ID
connection has its own guide: [docs/ENTRA_CONNECTION_GUIDE.md](docs/ENTRA_CONNECTION_GUIDE.md).

## Testing

```powershell
corepack pnpm check              # format, lint, types, 1,446 unit and component tests
corepack pnpm test:stack up; corepack pnpm test:integration:isolated   # database, RLS, MFA, email and sync-engine tests (separate disposable local stack)
npx supabase test db             # 842 pgTAP assertions (security and data invariants)
node scripts/test-stack.mjs run corepack pnpm build   # build for the disposable test stack
node scripts/test-stack.mjs run corepack pnpm test:e2e   # Playwright end-to-end tests
```

All suites run in CI on every pull request. What each suite proves:
[docs/TESTING.md](docs/TESTING.md). Manual checklist:
[docs/MANUAL_TESTING.md](docs/MANUAL_TESTING.md). Requirement-by-requirement evidence:
[docs/REQUIREMENTS_TRACEABILITY.md](docs/REQUIREMENTS_TRACEABILITY.md).

How CloudLedger is developed, verified and accepted (phases C0–C10, finding ownership,
readiness levels): [docs/DEVELOPMENT_FRAMEWORK.md](docs/DEVELOPMENT_FRAMEWORK.md). Binding data
rules: [docs/DATA_INTEGRITY_CONTRACT.md](docs/DATA_INTEGRITY_CONTRACT.md). Module methodology:
[docs/CORE_BUSINESS_METHODOLOGY.md](docs/CORE_BUSINESS_METHODOLOGY.md). Azure sources:
[docs/AZURE_PROVIDER_CONTRACTS.md](docs/AZURE_PROVIDER_CONTRACTS.md).

## Current limitations

- Azure is only partly validated live: no real costs or forecast, and the portal comparison is pending.
- Microsoft Graph (Entra ID) is implemented but was never tested with the real service, and is not released.
- Azure is the only implemented cloud provider.
- No production deployment or production email provider yet; the worker's hosting models,
  health check and container image are documented in
  [docs/WORKER_OPERATIONS.md](docs/WORKER_OPERATIONS.md) but not deployed.
- No currency conversion; no CSP header or MFA yet.

The complete list is in [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md). Deployment
checklist: [docs/DEPLOYMENT_READINESS.md](docs/DEPLOYMENT_READINESS.md).

## Future provider support

AWS, Google Cloud, DigitalOcean and Hetzner are **planned**. The database and UI already
accept them; the first step is a provider-neutral reader interface for the sync engine. See
[docs/CLOUD_PROVIDER_EXTENSION_GUIDE.md](docs/CLOUD_PROVIDER_EXTENSION_GUIDE.md).

## Project summary (portfolio)

CloudLedger is a full-stack, multi-tenant SaaS release candidate built
with Next.js 16, React 19, TypeScript and Supabase. It aggregates cloud inventory, costs,
security posture and change history across many client tenants, with read-only access.

- **Authorization:** row-level security and security-definer functions in PostgreSQL. A
  six-role permission model with per-client restrictions, tested by integration tests that use
  real user tokens, plus pgTAP invariants.
- **Azure integration:** a read-only Azure provider (Resource Graph, Cost Management, Monitor,
  activity log, Advisor, Defender) with a guarded transport, retries and throttling handling.
  It also has an AES-256-GCM credential vault with key rotation, and a job-queue sync worker
  with per-capability failure isolation, change detection and idempotent cost ingestion.
  This is **verified against recorded Azure responses and partly against one real
  subscription**.
- **FinOps and security engines:** forecasts, robust anomaly detection, budgets, rule-based
  security checks and recommendations, as pure, unit-tested domain logic.
- **Product surface:** an interactive infrastructure map (React Flow), and a
  zero-backend public demo whose isolation is enforced by end-to-end tests.
- **Delivery:** CI with linting, type checks, unit, integration, E2E, secret scanning and
  dependency audit.

## License

[MIT](LICENSE). Microsoft, Azure and related marks are trademarks of the Microsoft group of
companies; CloudLedger is not affiliated with Microsoft.
