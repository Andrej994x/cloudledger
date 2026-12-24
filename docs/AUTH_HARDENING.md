# Authentication hardening (Phase 6)

What protects CloudLedger's sign-in, registration, recovery and invitation flows against
automated abuse, where each control is enforced, how it was verified, and what depends on a
paid Supabase plan or on configuration outside this repository.

Design rules: every control is enforced on the **server** (Supabase Auth, Postgres or the
Next.js server), never only in the browser. Official provider features are used where they
exist (Supabase Auth CAPTCHA, Auth Hooks, rate limits and session settings; Cloudflare
Turnstile). State that must be shared between app instances lives in Postgres, never in
process memory. No control locks an account permanently.

References: [Supabase Auth CAPTCHA](https://supabase.com/docs/guides/auth/auth-captcha),
[Auth Hooks](https://supabase.com/docs/guides/auth/auth-hooks),
[Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits),
[Password security](https://supabase.com/docs/guides/auth/password-security),
[Sessions](https://supabase.com/docs/guides/auth/sessions),
[Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/) and its
[testing keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/), OWASP
[Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html),
[Credential Stuffing Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Credential_Stuffing_Prevention_Cheat_Sheet.html),
[Content Security Policy](https://cheatsheetseries.owasp.org/cheatsheets/Content_Security_Policy_Cheat_Sheet.html)
and [HTTP Headers](https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html).

## Coverage at a glance

| Threat                                   | Control                                                                                                                                                                                                                                                        | Enforced by                                                                     |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Scripted sign-up, sign-in, reset, resend | Cloudflare Turnstile token required on every request                                                                                                                                                                                                           | Supabase Auth (`[auth.captcha]`), verified with Cloudflare on the server        |
| Credential stuffing, password spraying   | CAPTCHA per attempt + per-account pause after 10 wrong passwords in 15 min (paid plans) + Supabase Auth per-IP limits where the hosted service applies them (see "Measured provider limits")                                                                   | Supabase Auth + Password Verification Attempt hook (Postgres)                   |
| Brute force of authenticator codes       | Per-account pause after 5 wrong codes in 15 min (429, session kept) + Supabase Auth's per-IP MFA limit                                                                                                                                                         | MFA Verification Attempt hook (Postgres) + Supabase Auth                        |
| Email bombing (resend, reset)            | CAPTCHA + one email per address per 60 s (`max_frequency`) + hourly `email_sent` limit                                                                                                                                                                         | Supabase Auth                                                                   |
| Invitation spam                          | 30 invitations per inviter per hour and 100 per organization per hour, on every insert path                                                                                                                                                                    | Postgres trigger on `organization_invitations`                                  |
| Account enumeration                      | Identical answers for unknown, wrong-password and paused accounts; sign-up answers `200` for known addresses (`[auth.sms] enable_confirmations = true`), but the Auth API still differs in `identities` and per-address intervals (provider limitation, OD-05) | Supabase Auth + the hooks' fixed messages + UI copy                             |
| Weak or breached passwords               | 16–72 UTF-8 bytes with ASCII upper, lower and digit on every password path (bytes, not characters); HaveIBeenPwned check on hosted Pro only                                                                                                                    | Supabase Auth (`[auth]` password settings)                                      |
| XSS, clickjacking, mixed content         | Nonce-based CSP with `strict-dynamic`, `frame-ancestors 'none'`, HSTS, `nosniff`, `X-Frame-Options`                                                                                                                                                            | Next.js proxy (`src/proxy.ts`) + `next.config.ts`                               |
| CSRF                                     | `SameSite=Lax` session cookies, Server Actions' Origin check, JSON-only API with Origin check, OAuth `state`; CSP `form-action 'self'`                                                                                                                         | Browser + Next.js + `src/server/http.ts`                                        |
| Cached or leaked sensitive pages         | `Cache-Control: private, no-store` on session pages and `no-store` on APIs; `Referrer-Policy: no-referrer` on pages whose URL carries a token                                                                                                                  | Next.js proxy + `next.config.ts`                                                |
| Stolen session on one device             | Sign out one specific session (plus "others" and "everywhere"); 7-day time-box and 12-hour inactivity limit                                                                                                                                                    | `public.revoke_my_session` + `check_request()`; Supabase Auth `[auth.sessions]` |
| Undetected attacks                       | Wrong passwords, wrong codes, pauses, rate-limit hits and session revocations recorded; shown to the account holder; Supabase Auth logs CAPTCHA failures/429s                                                                                                  | `private.security_events` + Supabase Auth logs                                  |

## CAPTCHA (Cloudflare Turnstile)

**Server side (mandatory).** `supabase/config.toml` enables `[auth.captcha]` with provider
`turnstile`; the secret comes from `SUPABASE_AUTH_CAPTCHA_SECRET` (gitignored `supabase/.env`
locally, the dashboard in production). Supabase Auth then refuses, with
`400 captcha_failed`, every request to these endpoints that does not carry a token Cloudflare
accepts:

| Endpoint                          | CloudLedger flow                                                 |
| --------------------------------- | ---------------------------------------------------------------- |
| `POST /signup`                    | Registration                                                     |
| `POST /token?grant_type=password` | Password sign-in; password re-entry before account deletion      |
| `POST /recover`                   | Password reset request                                           |
| `POST /resend`                    | Verification-email resend                                        |
| `POST /otp`                       | Magic link / email code (not offered in the UI; still protected) |

Not covered by design: refreshing a session, PKCE code exchange, verifying emailed links,
MFA challenge/verify and every call that already needs a signed-in session (`/user`,
reauthentication). Google sign-in is protected by Google. A token is single-use and valid for
300 s, so the forms request a new one after every attempt.

The public contact form is not part of Supabase Auth. It uses the same widget with its own action, and
the app verifies the token itself ([EMAIL.md](./EMAIL.md#contact-form)).

What bounds abuse of the endpoints without CAPTCHA (A07-NV-2, reviewed in R5). These are the
current design; they are recorded for the owner, not accepted risks:

| Endpoint                                 | What bounds abuse                                                                                                                                        |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /verify` (emailed links and codes) | The code or token must come from an email to the address; `token_verifications` per IP; codes expire                                                     |
| `POST /reauthenticate`, `PUT /user`      | A valid session is required; `aal2` where an authenticator exists; one email per address per 60 s                                                        |
| `GET /authorize` (Google), PKCE exchange | Google authenticates the person; the PKCE verifier exists only in the browser that started the flow                                                      |
| MFA challenge and verify                 | A password session is required; per-account pause after 5 wrong codes (hook, paid plans only; on Free only the per-IP limit applies, see OD-12/A05-NV-5) |

**Browser side.** `src/features/auth/captcha.tsx` (`useCaptcha`) loads Cloudflare's script
once, renders the widget in `interaction-only` mode (invisible unless Cloudflare wants a
click), keeps the submit button disabled until a token exists ("Running a quick security
check…"), resets the widget after each request, and shows a clear error if the check cannot
load. A check never waits forever (R5, A07-NV-2): if the script has not loaded after 15 s, or
the widget has produced no token after 30 s without asking for an interaction, or Cloudflare
reports an error, the form shows the error with a "Try the security check again" button that
loads and renders the check afresh. Once Cloudflare asks for an interaction there is no time
limit. It is used on sign-in, sign-up, forgot password, the verification-email resend button
and the password confirmation before account deletion. Without
`NEXT_PUBLIC_TURNSTILE_SITE_KEY` the widget is skipped; the server still refuses the request,
so a missing site key is a visible configuration error, never a bypass.

**Keys.** Local development and CI use Cloudflare's published test keys (not credentials):
site key `1x00000000000000000000AA` with secret `1x0000000000000000000000000000000AA`
(always passes). Cloudflare's always-fail secret `2x0000000000000000000000000000000AA`
refuses every token (verified locally: even the dummy token is answered `400 captcha_failed`,
`invalid-input-response`, so Supabase Auth really asks Cloudflare). Production needs a real widget (see
[DEPLOYMENT_READINESS.md](./DEPLOYMENT_READINESS.md#captcha-cloudflare-turnstile)).

## Rate limiting and brute-force protection

### Measured provider limits (R5, A07-003)

The repository used to state that password sign-in is limited to 30 per IP per 5 minutes
(`sign_in_sign_ups`). That is not what the local stack does, and Supabase's current reference
lists password grants under the token endpoint limit instead (150 per 5 minutes, token bucket).
What was measured, on the disposable Free-configuration stack B on 2026-12-10:

- **Version and configuration:** Supabase Auth (GoTrue) v2.197.0 from the Supabase CLI. The
  CLI turns `sign_in_sign_ups = 30` into `GOTRUE_RATE_LIMIT_OTP=30`; `token_refresh = 150` into
  `GOTRUE_RATE_LIMIT_TOKEN_REFRESH=150`. No rate-limit header is configured.
- **Result:** 383 wrong-password grants from one client within about 15 seconds were all
  answered `400 invalid_credentials`, none `429`. The same held with a constant
  `X-Forwarded-For`, `X-Real-IP` or `CF-Connecting-IP` header.
- **Conclusion:** on the local stack no per-IP limit applies to password sign-in. Each attempt
  still needs a CAPTCHA token. On paid plans the per-account pause applies as well. On Free,
  the CAPTCHA is the only bound measured here.
- **Hosted service:** not measured. Contacting it is outside this remediation. Whether and how
  the hosted limit applies (rate, burst, scope) must be checked on the deployed project before
  real data is connected (EXT-A07-HOSTED).

Evidence: `docs/audit/authentication/remediation/r5-impl/runs/password-grant-limit-b.log`
(local, excluded from Git).

Every limit below is held in Supabase Auth or in Postgres, so it applies across any number of
app instances, browsers and IP addresses. None of them is an in-memory counter.

| Flow                            | Limits                                                                                                                                                                                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sign-in (password)              | CAPTCHA per request; **per account: 10 wrong passwords in 15 min pause password sign-in for that account** (hook, paid plans); per-IP limits of the hosted service (not measured, see below)                                                                       |
| Registration                    | CAPTCHA per request; `sign_in_sign_ups` per IP; `email_sent` per hour (hosted)                                                                                                                                                                                     |
| Password recovery, email resend | CAPTCHA per request; one email per address per 60 s (`max_frequency`); `email_sent` per hour (hosted)                                                                                                                                                              |
| MFA verification                | **Per account: 5 wrong codes in 15 min pause code entry (429)**; Supabase Auth's own per-IP MFA limit (fixed, not configurable)                                                                                                                                    |
| Emailed links and codes         | `token_verifications = 30` per IP per 5 min                                                                                                                                                                                                                        |
| Organization invitations        | **30 per inviter per hour, 100 per organization per hour**, for the API route, direct Data API inserts, bulk inserts and upserts alike (trigger). Hours are clock hours (fixed windows), so up to twice a limit can pass in the minutes around the turn of an hour |
| Invitation acceptance           | 20 per user per hour, failed attempts included (`accept_invitation`, unchanged)                                                                                                                                                                                    |
| Credential validation           | 15 per user per hour (`check_rate_limit`, unchanged)                                                                                                                                                                                                               |

**Per-account throttling (Auth Hooks).** Supabase Auth calls two Postgres functions in
`supabase/migrations/20261213000100_auth_hardening.sql`:

- `private.password_verification_attempt` runs after every password check. It records a
  wrong password (`password_failed`). With 10 uncleared failures in the last 15 minutes it
  returns `reject` with the message `Invalid login credentials` — exactly what an unknown
  address or a wrong password gets — so even the correct password is refused until the
  oldest failure leaves the window. A successful sign-in clears the account's failures. The
  first refusal per minute is recorded as `password_throttled`.
- `private.mfa_verification_attempt` does the same for authenticator codes with a threshold
  of 5. While paused it returns an error with HTTP 429 instead of `reject`, because a reject
  would sign the user out of every session (Supabase Auth behaviour); the app explains the
  pause (`MFA_THROTTLED`).

Both functions take a per-account advisory lock, so concurrent attempts from many machines
are counted exactly (integration test: 15 parallel guesses from independent clients → exactly
10 counted). The pause is **temporary by construction**: there is no lock flag, only a sliding
window, so it ends at most 15 minutes after the last counted failure; password reset by email
and Google sign-in keep working during a password pause. Thresholds live in
`private.auth_throttle_policy()`.

Trade-off: an attacker who knows an address can keep that account's _password_ sign-in
paused by sending 10 wrong passwords every 15 minutes (each needing a solved CAPTCHA). The
owner can still reset the password or use Google; OWASP prefers such a temporary, per-account
pause over permanent lockout. The pause does not reveal that the account exists (identical
answers).

### When a hook fails (R5, A07-NV-4)

Observed on the disposable stack A (Supabase Auth v2.197.0, both hooks on) on 2026-12-10, by
temporarily replacing each hook function and restoring the saved definition afterwards:

| Hook result                                        | Password hook                                                     | MFA hook                                                |
| -------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------- |
| Raises an error                                    | Every password sign-in fails with 500, correct passwords included | Every code entry fails with 500, correct codes included |
| Returns an unexpected JSON object                  | Treated as "continue": no pause, sign-in works                    | Treated as "continue": no pause, codes work             |
| Returns null                                       | Treated as "continue"                                             | Treated as "continue"                                   |
| Returns a `decision` of the wrong type (R7 review) | Every password sign-in fails with 500                             | Not tested (OD-02)                                      |

So a hook that errors locks everyone out of that sign-in step: it fails closed, which is an
availability risk. A hook that answers without a decision (null, or an object without
`decision`) silently turns the per-account pause off: it fails open. A decision of the wrong type
fails closed like an error. The hook functions are covered by pgTAP (`024_auth_hardening`) and by
integration tests on stack A, which fail in both cases. Operators should alert on 500
responses from `/token` and `/factors/*/verify` (Supabase Auth logs). Evidence:
`docs/audit/authentication/remediation/r5-impl/runs/hookfail-a.log` (local).

## Account enumeration

| Flow                   | Answer for an unknown address                | Answer for an existing account                                                   |
| ---------------------- | -------------------------------------------- | -------------------------------------------------------------------------------- |
| Sign-in                | `400 invalid_credentials`                    | Same body for a wrong password and for a paused account (byte-identical, tested) |
| Sign-up                | "Check your email"                           | Same screen (Supabase Auth returns an obfuscated user)                           |
| Password reset, resend | `200 {}`                                     | `200 {}` for the first request                                                   |
| Invitation acceptance  | Generic outcomes, only to the token's holder | Unchanged (Phase 2)                                                              |

Residual signals (Supabase Auth behaviour, not changeable from CloudLedger):

- A **second** reset or resend request for an existing address within 60 s gets
  `429 over_email_send_rate_limit`; an unknown address gets `200` again (verified on the local
  stack). Each probe needs a solved CAPTCHA, which makes this impractical at scale.
- Sign-in for an unknown address skips the bcrypt comparison and answers measurably faster.
  Supabase Auth's per-IP limit and the CAPTCHA bound how many timing samples an attacker gets.
- **Sign-up** (R7 review, A01-002; same on the hooks-on and Free stacks): a new address and an
  existing unconfirmed one cannot be told apart, but an existing **confirmed** address can be,
  in three ways:
  - the API body has `identities: []` and an empty `role` (the app shows the same screen);
  - a second sign-up within 60 s answers `200` again, while a new address gets
    `429 over_email_send_rate_limit` (the reverse of the reset signal above);
  - it answers faster (measured locally at about 20 ms against about 83 ms), because no
    confirmation email is sent.

  Each attempt needs a solved CAPTCHA. Supabase Auth offers no setting that removes these
  signals; accepting them is an owner decision (OD-05), not taken here.

## Password security

| Rule                                                  | Where                                                                                                                                                           |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ≥ 16 UTF-8 bytes, ASCII upper + lower + digit (OD-04) | Supabase Auth (`minimum_password_length`, `password_requirements`) on sign-up, reset, change and admin create; the UI counts bytes the same way (AUTH_FLOWS.md) |
| ≤ 72 UTF-8 bytes                                      | Supabase Auth (bcrypt) and `passwordSchema`                                                                                                                     |
| Current password to change it                         | `secure_password_change` + the account settings form (Phase 3)                                                                                                  |
| Breached passwords (HaveIBeenPwned)                   | **Hosted Pro plan only** (dashboard → Authentication → Attack Protection); the local stack cannot enable it                                                     |
| Strength guidance                                     | `passwordStrength` meter (guidance only)                                                                                                                        |

The same server-side policy applies to every way a password is set: sign-up, reset, change
in settings and a Google user's first password (`tests/unit/password-policy.test.ts` keeps
the browser rules and `config.toml` in step). Sign-in does not apply the rules, so older
passwords keep working until changed.

## Security headers, cookies and CSRF

| Header / property           | Value                                                                                                                                                                                                                                                                                   | Where                                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `Content-Security-Policy`   | Per-request nonce: `script-src 'self' 'nonce-…' 'strict-dynamic' https://challenges.cloudflare.com`; `connect-src` self + Supabase; `frame-src` Turnstile; `object-src 'none'`; `base-uri 'none'`; `form-action 'self'`; `frame-ancestors 'none'`; `upgrade-insecure-requests` on HTTPS | `src/proxy.ts`, `src/lib/security/csp.ts` |
| CSP for API responses       | `default-src 'none'; frame-ancestors 'none'`                                                                                                                                                                                                                                            | `next.config.ts`                          |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains` (no `preload`: submitting the domain is an owner decision)                                                                                                                                                                                        | `next.config.ts`                          |
| `X-Frame-Options`           | `DENY` (with `frame-ancestors 'none'`)                                                                                                                                                                                                                                                  | `next.config.ts`                          |
| `Referrer-Policy`           | `strict-origin-when-cross-origin`; `no-referrer` on `/auth/*`, `/invite/*`, `/reset-password`                                                                                                                                                                                           | `next.config.ts`, proxy                   |
| `Cache-Control`             | `private, no-store, max-age=0` on every session page (`/app`, `/login`, `/signup`, `/mfa`, `/onboarding`, `/invite`, `/auth/*`, reset pages); `no-store` on `/api/*`                                                                                                                    | proxy, `next.config.ts`                   |
| `Permissions-Policy`        | camera, microphone, geolocation, payment, usb, serial, hid disabled                                                                                                                                                                                                                     | `next.config.ts`                          |
| Others                      | `X-Content-Type-Options: nosniff`, `Cross-Origin-Opener-Policy: same-origin`, no `X-Powered-By`                                                                                                                                                                                         | `next.config.ts`                          |

**Nonce CSP.** The proxy creates a 128-bit nonce per request and passes it to Next.js, which
adds it to its own scripts; the root layout passes it to `next-themes`. Consequence: every page
is rendered per request (no static HTML), which Next.js documents for nonce CSP. Inline styles
remain allowed (React `style` attributes and the toast and chart libraries set them at
runtime; style injection cannot run script under this policy). `next dev` additionally allows
`'unsafe-eval'` and WebSockets for its overlay and hot reload; production does not. An E2E test
injects a script and an `onerror` handler into a served page and asserts that neither runs.

**Cookies.** `@supabase/ssr` session cookies are `Path=/`, `SameSite=Lax` and `Secure` whenever
`NEXT_PUBLIC_APP_URL` is HTTPS (`src/lib/supabase/cookies.ts`). They are not `HttpOnly` by the
library's design (the browser client reads the session); CSP is the mitigation against
script access. Access tokens expire after 1 hour, and refresh tokens rotate (reuse interval 10 s).
Do not rely on reuse detection ending the whole session: locally, reuse of an older token was
refused but the current descendant kept working (A06-002, OD-08; see MFA_AND_SESSIONS.md).

**CSRF.** Reviewed; no change needed. `SameSite=Lax` keeps the session cookie off cross-site
POSTs; Next.js Server Actions compare `Origin` with the host; the one state-changing API route
(`POST /api/invitations`) refuses anything but `application/json` (415) and a foreign `Origin`
(403) via `rejectCrossSite` (`src/server/http.ts`); the Azure consent `GET` routes are bound to
a one-time `state` stored for the browser and the user. CSP `form-action 'self'` stops injected
forms from posting elsewhere. Supabase's own endpoints use bearer tokens, not cookies.

## Sessions

- **Time-box 7 days, inactivity 12 hours** (`[auth.sessions]`): Supabase Auth refuses to
  refresh older sessions, so a session ends at most one access-token lifetime (1 h) after
  either limit. Hosted: Pro plan. On every plan the database also refuses data to sessions
  older than 7 days (`private.session_max_age()`, OD-07). On Free, Auth still refreshes them.
- **Email change** ends the data access of every earlier session (OD-13; MFA_AND_SESSIONS.md).
- **Sign out one session** (Settings → Security → Sessions → "Sign out" on a row):
  `public.revoke_my_session(id)` deletes only a session of the caller's own (never the current
  one, which uses the normal sign-out), requires `aal2` where MFA applies, and records
  `session_revoked`. The revoked browser is refused at once by `check_request()`
  (`401 session_ended`) and its refresh token is deleted with the session. This uses the
  documented `auth.sessions` table from a `security definer` function; Supabase Auth has no
  API for revoking one specific session.

## Security monitoring

`private.security_events` (not exposed to the Data API, no client grants) records, per
account: `password_failed`, `password_throttled`, `mfa_failed`, `mfa_throttled`,
`rate_limited` (first refused request per window, with the action name and limit) and
`session_revoked`.

Invitation refusals (R5, A07-001) are kept even though the invitation is refused. The limit
trigger refuses an invitation over the limit by storing no row instead of raising an error,
because an error would roll the event back with the refused insert. The refused attempt is not
counted, so the limits stay exact under concurrency. A caller RLS refuses anyway (no
`members.manage`, or an `invited_by` other than themselves) gets RLS's error and touches no
counter. The invitation route answers 429 when no row was stored; a direct Data API insert over
the limit returns no row. It stores no passwords, codes, tokens, IP addresses or email addresses —
only the user id, time, kind and a small detail object (≤ 512 bytes; for example the factor
type). Rows are deleted after 90 days by `apply_retention()`.

The account holder sees these events, `rate_limited` included (R5, A07-002), with their
Supabase Auth audit events in **Settings → Security → Security activity**
(`public.my_security_activity`). The function returns the caller's own events only: time and
kind, plus the IP address Supabase Auth recorded for its own audit events (R7 correction).
CloudLedger's security events carry no IP address, and their detail object is never returned. Operators query the table
with the secret key or SQL.

What Supabase Auth records itself (container logs locally, **Logs → Auth** in the dashboard):
CAPTCHA refusals (`error_code: captcha_failed`, endpoint and request id), Auth rate-limit
refusals (`429`), hook results (`run_hook`) and paused code entries (`429` with the hook
message). CAPTCHA failures cannot be written to the database: Supabase Auth refuses them
before any hook runs. Alerting on these logs (log drains, Pro plan) is an operations item in
[DEPLOYMENT_READINESS.md](./DEPLOYMENT_READINESS.md).

## Plan dependencies (hosted Supabase)

| Feature                                                  | Free | Needed plan  | Without it                                                                                                                                                                    |
| -------------------------------------------------------- | ---- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CAPTCHA (Turnstile)                                      | ✓    | —            | —                                                                                                                                                                             |
| Auth rate limits, `max_frequency`, password requirements | ✓    | —            | —                                                                                                                                                                             |
| Leaked password protection (HaveIBeenPwned)              | ✗    | Pro          | Password rules only                                                                                                                                                           |
| Session time-box and inactivity timeout                  | ✗    | Pro          | The database refuses data to sessions older than 7 days (OD-07), but there is no inactivity timeout. Auth refresh continues. "Sign out" per session and everywhere still work |
| Password and MFA Verification Attempt hooks              | ✗    | Team         | No per-account pause; CAPTCHA still applies; per-IP limits only as the hosted service applies them (not measured; none on the local stack, see "Measured provider limits")    |
| Log drains for alerting                                  | ✗    | Pro (add-on) | Logs viewable in the dashboard only                                                                                                                                           |

Plans and prices change; check [supabase.com/pricing](https://supabase.com/pricing) before
deciding. Everything is enabled in the local stack and CI.

### Supabase Free compatibility (verified 2026-12-09)

Rechecked after the R1–R6 remediation on 2026-12-10; the counts below are from that run.

CloudLedger runs on the Free plan without code changes. The migration only creates tables,
functions, grants and a trigger (no extensions, no plan-gated features); the hook functions
simply stay unused while the hooks are off. On Free, enable CAPTCHA, the rate limits,
`max_frequency` and the password requirements; leave the hooks, leaked-password protection and
session limits off.

Verified on a disposable local stack configured like Free (both hooks disabled, no
`[auth.sessions]` limits, CAPTCHA on):

| Suite       | Result                                                                                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Integration | 398 of 405 pass after R6; the 6 failures are exactly the tests that assert the hooks' per-account pause, and 1 test needs a local mock OAuth provider (skipped) |
| End-to-end  | 114 of 115 pass after R6; the failure is the test that expects the paused-code message                                                                          |
| Still works | CAPTCHA refusal on every endpoint, sign-in and MFA, `check_rate_limit` and invitation limits under concurrency, per-session sign-out, CSP, security activity    |

What a Free project loses: the per-account pause (sign-in is then limited by CAPTCHA and by
whatever per-IP limit the hosted Supabase Auth applies, which was not measured; the local stack
applies none to password sign-in, see "Measured provider limits". Repeated wrong codes are then
limited by Supabase Auth's own MFA limit), the
`password_failed`/`mfa_failed`/`*_throttled` security events, leaked-password checks and the
12-hour inactivity timeout. The 7-day session limit still applies: the database enforces it on
every plan (OD-07). CI keeps every feature on, so those 7 tests run there.

## Investigated limitations

| Topic                                                              | Finding                                                                                                                                                                                                                              | Decision                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Email link scanners                                                | Some mail security gateways open links before the user does, consuming one-time links (Supabase-documented). Supabase's mitigation is to send a code (`{{ .Token }}`) or a link to an app page that verifies only on a button click. | Not changed. CloudLedger's links use PKCE, which binds the exchange to the requesting browser; a scanner can still consume the link. The UI explains expired links and sends a new one. A code-entry option is a candidate for a later phase ([EMAIL.md](./EMAIL.md#known-limitations)).                           |
| Lost authenticator recovery                                        | Supabase recovery codes are still experimental.                                                                                                                                                                                      | Unchanged: second authenticator or operator runbook ([MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md#account-recovery-no-bypass)). The password reset still requires the code.                                                                                                                                         |
| Google account linking                                             | `linkIdentity` / `unlinkIdentity` have no assurance-level or usable-method check and no hook runs on them (A02-001).                                                                                                                 | **Manual linking disabled** (OD-06): both answer 404 `manual_linking_disabled` for every client. Automatic linking of a same-email Google sign-in is unaffected and Supabase Auth emails "sign-in method linked".                                                                                                  |
| First password without reauthentication                            | A session younger than 24 h can set a first password through the Auth API; no hook on any plan runs on password updates.                                                                                                             | The app asks for a recent emailed code (or a recent authenticator code with MFA) first, a UI step (OD-09). Accounts with MFA need `aal2` (Supabase Auth). The direct-API gap is a **provider limitation, not accepted**: recorded for an owner decision; the password-changed notification email is the safeguard. |
| Session expiration                                                 | Time-box and inactivity need Pro on hosted.                                                                                                                                                                                          | **Enabled locally (7 days / 12 hours)**; production setting documented.                                                                                                                                                                                                                                            |
| Individual session revocation                                      | No Supabase Auth API.                                                                                                                                                                                                                | **Implemented** (`revoke_my_session`).                                                                                                                                                                                                                                                                             |
| `before_user_created` hook (disposable-address or domain blocking) | Available but would block real customers' domains without a policy decision.                                                                                                                                                         | Not used.                                                                                                                                                                                                                                                                                                          |

## Tests

| Suite                                                                                           | What it proves                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `supabase/tests/database/024_auth_hardening.test.sql`                                           | Hook grants (only `supabase_auth_admin`), thresholds, clearing, sliding window, one `rate_limited` event per window, invitation trigger (31st stores no row, 30 kept, one `rate_limited` event; R5), `revoke_my_session` (own only, not current, refresh tokens removed, `aal2` required, anonymous refused), activity, retention      |
| `tests/integration/auth-hardening.test.ts`                                                      | Real Supabase Auth: CAPTCHA refused on each endpoint by direct API call; password pause, byte-identical enumeration check, reset and recovery; MFA pause with 429 and kept sessions; exact counting under concurrent attempts from independent clients; `check_rate_limit` and invitation limits under concurrency; per-session revoke |
| `tests/unit/security-headers.test.ts`                                                           | CSP builder, nonce format, proxy headers per route, `next.config.ts` headers                                                                                                                                                                                                                                                           |
| `tests/unit/components/captcha.test.tsx`, `auth-forms`, `account-settings`, `security-settings` | Widget lifecycle, token passed to every protected call, reset after each attempt, `captcha_failed` message, per-session sign-out UI                                                                                                                                                                                                    |
| `tests/e2e/auth-hardening.spec.ts`                                                              | Production build: nonce on every script, no CSP violations, injected script blocked, caching and referrer headers, real Turnstile widget, server refusal without token, signing out one of three browsers, MFA pause message                                                                                                           |
