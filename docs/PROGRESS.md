# CloudLedger V1.0 — Implementation Progress

This tracker is updated as work lands. Requirement-level evidence lives in
[REQUIREMENTS_TRACEABILITY.md](./REQUIREMENTS_TRACEABILITY.md).

| Milestone             | Scope                                                                      | Status      |
| --------------------- | -------------------------------------------------------------------------- | ----------- |
| M0 Foundation         | Preflight, repository, toolchain, CI baseline, local Supabase              | In progress |
| M1 Identity & tenancy | Auth, organizations, roles, clients, RLS, security tests                   | Not started |
| M2 Cloud integration  | Provider contracts, Azure auth, wizard, encryption, sync engine            | Not started |
| M3 Infrastructure     | Inventory, details, projects, environments, classification, maps           | Not started |
| M4 Intelligence       | Costs, budgets, security, monitoring, changes, recommendations, governance | Not started |
| M5 Management         | Dashboard, reports, notifications, audit, settings, onboarding, auth demo  | Not started |
| M6 Public experience  | Landing page, public demo, dataset, tour, screenshots, SEO                 | Not started |
| M7 Quality            | Tests, security review, performance, visual QA, a11y, docs, CI             | Not started |

## Environment preflight (2026-12-04)

| Tool         | Result                                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------------------- |
| Node.js      | v22.17.0                                                                                                    |
| npm          | 10.9.2                                                                                                      |
| pnpm         | Not installed globally; used through Corepack (`corepack pnpm`, pinned `pnpm@10.20.0` via `packageManager`) |
| Git          | 2.43.0                                                                                                      |
| GitHub CLI   | 2.103.3, authenticated (scopes: repo, workflow)                                                             |
| Docker       | Engine 25.0.3 (Docker Desktop)                                                                              |
| Supabase CLI | 3.1.0 (project devDependency, run through `npx`/`pnpm exec`)                                                |
| Supabase MCP | Connected, read-only; remote project has no tables or migrations yet                                        |

## Decisions log

| Date       | Decision                                                            | Rationale                                                                                                            |
| ---------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 2026-12-04 | Next.js 16.4 (App Router), React 19.3, TypeScript 5.9, Tailwind 4.3 | Newest releases older than two weeks; TypeScript 7 (native) skipped until the ESLint/tooling ecosystem catches up.   |
| 2026-12-04 | `cacheComponents` disabled                                          | Almost every application route is per-user and authorization-dependent; marketing pages are static anyway.           |
| 2026-12-04 | TanStack Table 8, React Flow 12                                     | Mature majors with well-understood APIs; newer majors were released recently.                                        |
| 2026-12-04 | shadcn/ui components vendored by hand                               | The shadcn CLI could not run through `pnpm dlx` on this machine; components follow shadcn conventions on `radix-ui`. |
