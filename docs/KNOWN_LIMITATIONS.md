# Known limitations (V1.0 release candidate)

CloudLedger V1.0 is a locally runnable release candidate. This page lists what it does not
do yet, so nothing is mistaken for a feature.

## Cloud integration

- **Azure has not been validated against a live tenant.** The provider, wizard and sync engine
  are tested with recorded ARM fixtures, a fake reader and the real local database. The live
  test plan is in [AZURE_CONNECTION_GUIDE.md](./AZURE_CONNECTION_GUIDE.md#live-azure-integration-test-plan).
- **Azure only.** AWS, Google Cloud, DigitalOcean and Hetzner are planned; the data model
  accepts them but no provider code exists. See
  [CLOUD_PROVIDER_EXTENSION_GUIDE.md](./CLOUD_PROVIDER_EXTENSION_GUIDE.md).
- The sync engine consumes an Azure-specific reader interface; a provider-neutral interface is
  the first step for a second provider.
- Service principals authenticate with client secrets only (no certificates, no workload
  identity federation).
- Inventory reads at most 50,000 resources per connection per sync; if Azure returns more,
  the sync records truncation and does **not** infer deletions.
- Metrics are collected for at most 200 resources per sync (14 days daily, 48 hours hourly).
- Activity log: administrative (management-plane) events only.
- Defender for Cloud and Advisor data appear only when the tenant produces them (for example,
  Defender plans enabled).
- Resource relationships are derived from configuration (verified) and naming/placement
  (inferred, labelled); network flow data is not used.

## FinOps

- **No currency conversion.** Multi-currency estates show one total per currency.
- Forecasts are a simple, explainable run-rate estimate, not a seasonal model.
- Budgets are internal to CloudLedger; Azure budgets are neither read nor created.
- Amortized cost, reservations utilization and savings-plan coverage are not shown
  (`ActualCost` only).

## Platform

- **No production deployment.** Hosting, domains, a production Supabase project, production
  email and production scheduling are out of scope for V1.0. See
  [DEPLOYMENT_READINESS.md](./DEPLOYMENT_READINESS.md).
- The worker is a long-running Node.js process that polls the queue, or a bounded scheduled run
  (`--once --max-seconds`). It has a `/health` endpoint and a container definition
  (`Dockerfile.worker`), but the image has not been built here and no hosting has been
  deployed. Horizontal scaling works (`SKIP LOCKED`, fenced leases) but has not been
  load-tested. See [WORKER_OPERATIONS.md](./WORKER_OPERATIONS.md).
- Email: invitations and notification emails (per-category preference, G-03) go through the
  provider-independent `EmailTransport`; only local transports (`mailpit`, `file`, `console`)
  are bundled. A production email provider, Supabase Auth custom SMTP, the sender domain and
  SPF/DKIM/DMARC are configured at deployment ([EMAIL.md](./EMAIL.md)). Emailed one-time links
  can be used up by link scanners that open them first; rendering was verified in Mailpit and a
  browser, not yet in real Gmail, Outlook and Apple Mail inboxes. Links in security notices use
  Supabase Auth's `site_url`, which must equal the app's public origin. Password recovery for
  an account with an authenticator requires the authenticator code before the new password.
- No scheduled or emailed reports; reports are generated on demand as CSV or a print-optimized
  page (use the browser's "Save as PDF").
- English only; dates and numbers follow the browser locale.
- Cost records and audit logs are kept indefinitely (no retention setting yet).

## Security

- **Authentication hardening (Phase 6, [AUTH_HARDENING.md](./AUTH_HARDENING.md)).** In
  production, leaked-password protection and session time-box/inactivity need the Supabase Pro
  plan and per-account password/code throttling (Auth Hooks) the Team plan; CAPTCHA needs a
  Cloudflare Turnstile widget (free) configured in Supabase. Supabase Auth reveals an existing
  address when a second reset or resend request arrives within 60 s (`429`), and answers
  unknown addresses slightly faster at sign-in; CAPTCHA limits both. An attacker can keep one
  account's password sign-in paused (10 wrong passwords per 15 minutes, each with a solved
  CAPTCHA); reset and Google sign-in keep working. CAPTCHA refusals are logged only by Supabase
  Auth. Session cookies are not `HttpOnly` (`@supabase/ssr` design); CSP is the mitigation.
  Every page is rendered per request because of the nonce CSP.
- **Two-step verification (Supabase Auth limits).** A TOTP code can be verified more than once
  within its 30–60 s window; removing an authenticator needs a verified session but not a
  recent code (CloudLedger asks for one in the UI, and Supabase Auth emails the user); other
  sessions can be signed out one by one (Phase 6) or all together; there is no new-device
  sign-in email; Supabase recovery codes are experimental and not used (recovery: a second
  authenticator, or an operator-assisted reset after identity verification). Details in
  [MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md).
- **Account settings limits.** A Google-only account that sets a password keeps Google as its
  only linked identity (Supabase Auth does not create an email identity for it), so Google
  cannot be disconnected from that account; the password still works. Supabase Auth lets a
  session younger than 24 hours set a first password or link an identity without a fresh
  sign-in (fixed in Supabase Auth, no hook); CloudLedger asks for a Google confirmation in the
  UI and relies on Supabase Auth's security notification emails as the server-side safeguard. Profile pictures are
  visible only to their owner (other members see initials). Pictures are served with the type
  they were stored with; the local Storage service sends no `X-Content-Type-Options: nosniff`
  header, and the hosted service's headers have not been checked. Pictures stored since R4 are
  re-encoded WebP, so their type is always true. Pictures uploaded before R4 keep their
  original bytes until the user replaces them. Connecting Google and the Google
  confirmation before deletion need a real Google account and are not covered by automated
  tests (the callback handling is unit-tested).
- Microsoft sign-in (Supabase `azure` provider) is wired but has not been tested end to end.
- **Google sign-in: account linking is pending manual verification before production.**
  Linking a Google sign-in to an existing, confirmed email/password account with the same email
  has not been exercised with a real Google account, because it needs a second Google test user.
  It relies on Supabase Auth's automatic identity linking, and is covered only at the database
  level (pgTAP 019) and by the provider's documented behaviour. Everything else was verified
  end to end locally. See [GOOGLE_SIGN_IN.md](./GOOGLE_SIGN_IN.md#verification-status).
- **Terms of Service and Privacy Policy are drafts** pending legal approval. Acceptance of the
  current version is recorded and required before product access, including for existing users
  after a version change. See [LEGAL_REVIEW.md](./LEGAL_REVIEW.md).
- Emailed one-time links can be consumed by link scanners that open them first
  ([EMAIL.md](./EMAIL.md#known-limitations)).
- No external penetration test or certification.

## Quality

- Accessibility is reviewed manually (keyboard, labels, contrast, reduced motion); there is
  no automated axe scan in CI.
- No load or performance test suite.
- Visual QA was done at 1440, 1280, 768 and 390 px in Chromium; other browsers were not
  systematically tested.
