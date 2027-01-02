<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# CloudLedger — guidance for contributors and automated reviewers

Start with these documents:

- `docs/PRODUCT_SPECIFICATION.md` — the full product specification.
- `docs/REQUIREMENTS_TRACEABILITY.md` — requirement → implementation → tests → status.
- `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/DATABASE.md` — design and threat model.
- `docs/PROGRESS.md` — implementation tracker and known gaps.
- `docs/DEVELOPMENT_FRAMEWORK.md` — readiness levels, finding classes, phase lifecycle,
  roadmap C0–C10, acceptance criteria and finding ownership (the source-of-truth map).
- `docs/PRODUCT_CONTRACT.md` — the binding V1 product contract: Microsoft provides the technical
  intelligence; CloudLedger provides organization, visibility and workflow.
- `docs/DATA_INTEGRITY_CONTRACT.md` — the binding data and recommendation integrity rules.
- `docs/CORE_BUSINESS_METHODOLOGY.md` — what each module derives and how correctness is shown.
- `docs/AZURE_PROVIDER_CONTRACTS.md` — every Azure source, its contract, verification status
  and review cycle.
- `docs/TESTING.md` — test types, when each is required, and functional acceptance.

Ground rules that every change must respect:

1. **Read-only cloud access.** Provider code may only issue `GET` requests (plus the documented
   `POST` query endpoints of Resource Graph and Cost Management, which are read operations).
   Nothing may create, modify or delete customer cloud resources. Microsoft Graph is `GET` only,
   the fixed requests of `src/lib/cloud/providers/graph/requests.ts`, through its own optional
   connection, permissions and transport, never through the Azure one. The customer may use one
   application for both services of one client (GR-11); the two connections stay separate
   (`docs/PRODUCT_CONTRACT.md` PC-15).
2. **Tenant isolation is enforced in the database.** Every public table has RLS and explicit
   grants (`supabase/migrations`). Application code uses the user-scoped Supabase client;
   the secret-key client (`src/lib/supabase/admin.ts`) is reserved for the worker,
   credential storage, demo seeding and storing re-encoded profile pictures, and every call
   site re-validates scope (see the call-site table in `docs/SECURITY.md`).
3. **Credentials** are AES-256-GCM encrypted (`src/lib/encryption`) and stored only in
   `private.cloud_credentials`. Never log, return or persist plaintext secrets.
4. **Demo isolation.** The public `/demo` runs entirely in the browser on deterministic
   synthetic fixtures (`src/lib/demo`). It never calls authenticated APIs.
5. **Never fabricate data.** Missing provider data is shown as unavailable, never as zero.
   Amounts in different currencies are never summed. This rule summarizes
   `docs/DATA_INTEGRITY_CONTRACT.md`, which is binding for every module.
6. **No CloudLedger technical conclusions.** CloudLedger does not generate security verdicts,
   recommendations, scores, forecasts, anomalies or savings estimates; Microsoft is the source
   of technical intelligence, attributed and unchanged, and provider state never overwrites the
   customer's workflow (`docs/PRODUCT_CONTRACT.md`). The one exception is PC-16: identity checks state
   facts from complete reads, without severity or score, with a fixed step for each check.

Commands: `pnpm check` (format, lint, types, unit tests), `pnpm test:integration:isolated`
(integration tests on a separate disposable stack, `pnpm test:stack up` first; plain
`pnpm test:integration` refuses any database not labelled disposable with the run's token),
`pnpm test:e2e`,
`pnpm build`.
