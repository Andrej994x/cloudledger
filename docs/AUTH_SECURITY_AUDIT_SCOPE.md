# Authentication and security audit — scope and open items

Handoff for the final comprehensive authentication and security audits (Claude and Codex).
Phase 4 (two-step verification and session security) was merged to `main` in pull request
#42, Phase 5 (branded authentication, security and invitation emails) in pull request #43 and
Phase 6 (authentication hardening: CAPTCHA, brute-force throttling, rate limits, headers,
monitoring, per-session sign-out) in pull request #44, all on 2026-12-09 (merge commits; CI
green on the final commits). Phase 7 has not started; the manual checks deferred from Phase 6
are listed below.
This document lists what is covered by automated tests, what still
needs manual or independent verification, and every known limitation the auditors should
challenge. It is not an audit result: CloudLedger has not been externally audited.

## Scope

| Area                                                        | Phase | Main documents                                                                                           |
| ----------------------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------- |
| Registration, password, recovery, invitations               | 2     | [AUTH_FLOWS.md](./AUTH_FLOWS.md)                                                                         |
| Google sign-in (PKCE)                                       | 2     | [GOOGLE_SIGN_IN.md](./GOOGLE_SIGN_IN.md)                                                                 |
| Account settings, deletion, ended sessions                  | 3     | [AUTH_FLOWS.md](./AUTH_FLOWS.md#account-settings)                                                        |
| Two-step verification (TOTP), step-up, sessions, recovery   | 4     | [MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md)                                                             |
| Authentication, security and invitation emails              | 5     | [EMAIL.md](./EMAIL.md)                                                                                   |
| CAPTCHA, throttling, rate limits, headers, monitoring       | 6     | [AUTH_HARDENING.md](./AUTH_HARDENING.md)                                                                 |
| Tenant isolation, RBAC, credentials, read-only cloud access | 1–4   | [SECURITY.md](./SECURITY.md), [ROLE_PERMISSIONS.md](./ROLE_PERMISSIONS.md), [DATABASE.md](./DATABASE.md) |

Enforcement points to audit first: the RLS helpers in `private` (with `private.mfa_satisfied`),
`private.require_recent_mfa` and its callers, `public.check_request` /
`private.jwt_session_active`, the Storage policies on `avatars`, every call site of the secret-key
client (`src/lib/supabase/admin.ts`), and the Server Actions in `src/server`. Phase 6 adds: the
Auth Hook functions `private.password_verification_attempt` and
`private.mfa_verification_attempt`, `public.revoke_my_session`, the invitation rate-limit
trigger, `src/proxy.ts` with `src/lib/security/csp.ts`, and `[auth.captcha]` in
`supabase/config.toml`.

## Automated evidence (all passing locally and in CI at merge)

| Suite                   | Count at merge             | Authentication and security focus                                                                                                                                                                                                                        |
| ----------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pgTAP                   | 346 assertions in 23 files | `001` invariants, `018` function grants, `019`–`021` auth/account, `023_mfa_enforcement` (all 6 roles at `aal1`/`aal2`, step-up, forged `amr`, downgraded sessions, invitations)                                                                         |
| Integration             | 312 tests in 33 files      | `rls`, `permissions`, `tenant-isolation`, `account-settings`, `account-security`, `mfa-enforcement` (real Supabase Auth TOTP, lifecycle, drift, sessions), `auth-emails` and `password-recovery-mfa` (real delivery to Mailpit, PKCE recovery at `aal1`) |
| Unit + component        | 909 tests                  | auth forms and callbacks, reset page, account actions, credential and consent actions with step-up, step-up store, MFA components, clock check, email templates and transport                                                                            |
| End-to-end (Playwright) | 98 tests                   | `mfa.spec.ts` (setup, sign out/in, challenge, no skipping, step-up, Security tab), `password-recovery.spec.ts`, `auth`, `account-settings`, `role-routes`; every signed-in spec signs in with TOTP                                                       |
| Gitleaks, `pnpm audit`  | CI                         | Secrets in history; production dependencies                                                                                                                                                                                                              |

Automated tests compute TOTP codes from the machine's own clock, so they cannot detect clock
drift between Supabase Auth and phones; `pnpm check:clock` covers that operationally.

## Manual verification status

Reported by the owner during Phase 4 manual testing (local stack):

- QR enrollment with Microsoft Authenticator succeeds once the machine clock is synchronized
  (two incidents traced to clock drift, documented in
  [MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md#clock-synchronization)).
- After Google sign-in, an account with a verified authenticator reaches the code step and the
  correct factor is challenged (confirmed from the Supabase Auth audit log).

Still to be performed (checklist: [MANUAL_TESTING.md §7a](./MANUAL_TESTING.md)):

- [ ] Sign-in challenge with Microsoft Authenticator after sign-out, with a synchronized clock.
- [ ] Google Authenticator via the setup key (no QR); two authenticators on one account.
- [ ] Viewer, Finance and Engineer: no organization data before setup; data after.
- [ ] Step-up after more than 10 minutes for each sensitive change (role, ownership, member
      removal, invitation, client access, connection create/replace/revoke/delete, Azure
      consent, account deletion) and cancel = nothing changed.
- [ ] Sessions: two browsers, "This session", sign out others (immediate data denial), sign
      out everywhere.
- [ ] Removing a backup and the last authenticator; notification emails; security activity.
- [x] Password reset keeps the authenticator requirement: code before the new password
      (owner, Phase 5 manual testing, 2026-12-09; automated in
      `tests/integration/password-recovery-mfa.test.ts` and `tests/e2e/password-recovery.spec.ts`).
- [ ] Operator recovery runbook (lost every authenticator) on the local stack.
- [ ] Google-only account with MFA: first password via the code step; Google disconnect
      requires `aal2`.
- [ ] `aal1` token from DevTools against the Data API returns no organization rows.
- [ ] No TOTP secret, code or token in browser console, server or worker logs.

Phase 5 emails (checklist: [MANUAL_TESTING.md §7b](./MANUAL_TESTING.md)). Passed (owner,
2026-12-09): email verification; password reset with an authenticator (fixed during manual
testing: the reset was refused by Supabase Auth at `aal1` and reported as an expired session);
password-changed, authenticator-added and organization-invitation emails. Still to be
performed:

- [ ] Verification resend (only the newest link works).
- [ ] Password reset for an account without an authenticator, and a reset link opened in
      another browser.
- [ ] Expired reset session → "Request a new link" reaches the reset request form.
- [ ] Reauthentication code (needs a session older than 24 h).
- [ ] Email change: both addresses confirm; the previous address gets the changed notice.
- [ ] Authenticator-removed email.
- [ ] Sign-in method linked and removed emails (needs a real Google account).
- [ ] "Didn't make this change?" links in each security notice.
- [ ] Escaping: an organization named `<b>Acme</b> & "Co"` in an invitation.
- [ ] Phone width, dark mode and plain-text part of every email in Mailpit.
- [ ] Real Gmail, Outlook and Apple Mail rendering, and SPF/DKIM/DMARC `pass` (needs the
      production SMTP provider; not configured).

Phase 6 (checklist: [MANUAL_TESTING.md §7c](./MANUAL_TESTING.md)). Passed (owner, 2026-12-09,
local development stack, confirmed from the Supabase Auth audit log and
`private.security_events`): sign-in with password and authenticator code through the
Turnstile check with CAPTCHA enforced; signing out one other session from Settings → Security
(the signed-out browser was refused with `session_not_found`). **Deferred to Phase 7** (all
covered by automated tests, still to be checked by hand):

- [ ] Turnstile on sign-up, forgot password, resend and account deletion; the visible challenge
      (test key `3x…FF`), the always-failing key (`2x…AB`), a missing site key and a blocked
      `challenges.cloudflare.com`.
- [ ] Password pause after 10 wrong passwords (identical message for unknown addresses), its
      end after 15 minutes, and reset or Google sign-in during it.
- [ ] Code pause after 5 wrong codes without sign-out; the entries in Security activity.
- [ ] Reset and resend answers for unknown and known addresses (residual 60 s signal).
- [ ] Signing out one of three sessions (the third keeps working).
- [ ] CSP, HSTS, `no-store` and `no-referrer` headers in DevTools; no CSP or Permissions-Policy
      console errors on the main pages.

A real Turnstile widget and the hosted Supabase settings (CAPTCHA secret, and on paid plans the
hooks, leaked-password protection and session limits) are untested until production setup.

Never performed and outside local testing: hosted Supabase configuration (TOTP, notifications,
SMTP, session time-box — [DEPLOYMENT_READINESS.md](./DEPLOYMENT_READINESS.md)), Microsoft sign-in
end to end, Google identity linking with a second real Google account, live Azure validation.

## Known limitations and residual risks

Platform (Supabase Auth) — details and mitigations in
[MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md#platform-limitations-and-residual-risks):

1. A TOTP code can be verified more than once within its window (replay ~30–60 s).
2. Removing an authenticator needs `aal2` but not a recent verification (the UI asks; email and
   audit log follow). A stolen `aal2` session could remove a factor through the API.
3. ~~No per-session revocation~~ — resolved in Phase 6 (`public.revoke_my_session`, which
   deletes the caller's own row in `auth.sessions`; audit that it cannot reach other users'
   sessions or the current one).
4. No new-device sign-in email.
5. Session time-box (7 days) and inactivity timeout (12 h) are configured locally since
   Phase 6; hosted projects need the Pro plan.
6. Recovery codes are experimental and unused; recovery is a second authenticator or an
   operator-assisted factor removal after out-of-band identity verification.
7. Already issued tokens stay cryptographically valid until expiry (1 h); the database refuses
   ended and downgraded sessions, but the Next.js proxy verifies tokens locally, so a page shell
   may render once before the redirect.
8. Email-change and identity-link callbacks create `aal1` sessions (the code is asked again).
9. `linkIdentity` has no assurance check (a linked Google sign-in still needs the code; unlink
   requires `aal2` in CloudLedger). Phase 3: a Google-only account that sets a password gets no
   email identity; first password and linking from sessions younger than 24 h need no fresh
   sign-in for accounts **without** MFA (notification email is the safeguard).
10. TOTP depends on synchronized clocks (±30 s); a drifting server clock locks users out.

Application-level items for the auditors to challenge:

11. The Azure consent callback runs with the secret key after an `aal2` check; the step-up
    (recent code) is enforced when consent starts, not again at the callback.
12. Service-role paths (credential vault, consent, connection check, demo seeding, avatar
    cleanup) re-validate scope in application code before secret-key work; review each.
13. Step-up triggers act on direct client writes; security-definer functions are trusted to
    validate their own operations (`accept_invitation`, `delete_own_account`,
    `create_organization`). Fixed during the final Phase 4 review: an admin could previously
    grant themselves client access without a recent code (migration
    `20261212000200_step_up_self_access.sql`, pgTAP `023`).
14. Demo-only users (no real organization) are not required to use MFA; setting up an
    authenticator makes it required for that account.
15. ~~Content-Security-Policy header missing; no CAPTCHA~~ — resolved in Phase 6 (nonce CSP
    with `strict-dynamic`; Turnstile enforced by Supabase Auth). Inline styles remain allowed
    (`style-src 'unsafe-inline'`).
16. Emails (Phase 5, [EMAIL.md](./EMAIL.md#known-limitations)): emailed one-time links can be
    used up by link scanners that open them first (Supabase-documented); no production SMTP,
    sender domain or SPF/DKIM/DMARC is configured, and the app's own emails have no production
    transport; rendering not yet checked in real Gmail, Outlook or Apple Mail (Gmail applies its
    own dark mode, Outlook on Windows shows square buttons); security-notice links use
    Supabase Auth's `site_url`, which must equal the app's public origin in production; the
    Google linked/removed emails are untested end to end; English only.
17. Password recovery for an account with an authenticator needs the authenticator (no bypass
    by email alone); a user who lost every authenticator depends on the operator runbook.
18. Terms of Service and Privacy Policy are drafts pending legal review.

Phase 6 items ([AUTH_HARDENING.md](./AUTH_HARDENING.md)):

19. Account enumeration residuals in Supabase Auth: a second reset or resend for an existing
    address within 60 s answers `429` (unknown: `200`); sign-in for unknown addresses skips
    bcrypt (timing). Mitigated by CAPTCHA, not removable from CloudLedger.
20. Targeted pause: anyone who knows an address can keep its password sign-in paused (10 wrong
    passwords per 15 minutes, each with a solved CAPTCHA). Reset and Google sign-in keep working;
    no permanent lockout exists by design.
21. Per-account throttling relies on Auth Hooks (Team plan on hosted), leaked-password checks and
    session limits on the Pro plan; without them only CAPTCHA and Supabase Auth's per-IP limits
    apply. Supabase Auth's MFA per-IP limit is not configurable. Free-plan compatibility was
    verified with hooks and session limits off: everything else passes (327/333 integration,
    104/105 E2E; the failures are exactly the hook tests), see
    [AUTH_HARDENING.md](./AUTH_HARDENING.md#supabase-free-compatibility-verified-2026-12-09).
22. The MFA hook answers `429` with an error object instead of `reject`, so the session survives
    (a reject signs the user out everywhere). The pause is per account, not per session.
23. Concurrent MFA challenges for one factor can deadlock inside Supabase Auth (`500`, observed
    locally with 8 parallel challenges; no data effect). Not caused by CloudLedger's hooks
    (the challenge endpoint runs none), but worth confirming against the hosted version.
24. CAPTCHA refusals happen before any hook runs, so they are recorded only in Supabase Auth's
    logs, not in `private.security_events`. Cloudflare's always-pass test secret accepts any
    token; it must never reach production (setup in
    [DEPLOYMENT_READINESS.md](./DEPLOYMENT_READINESS.md#authentication-hardening-in-production)).
25. Session cookies are readable by scripts (`@supabase/ssr` design, not `HttpOnly`); the nonce
    CSP is the mitigation. `next dev` relaxes the CSP (`'unsafe-eval'`, WebSockets); production
    does not.
26. `revoke_my_session` writes to `auth.sessions`, a Supabase-managed table (documented schema,
    no API alternative); a Supabase Auth schema change could break it (pgTAP 024 would fail).

## Suggested audit scenarios

- Forge or replay tokens: `aal1` vs `aal2`, `amr` timestamps, tokens after sign-out, after
  factor removal, after user deletion — against PostgREST, RPCs and Storage.
- Every table and RPC as each of the six roles at `aal1` and at stale `aal2`.
- Step-up bypass via alternative write paths (direct table writes, RPCs, batch upserts,
  cascades, `on conflict` updates).
- Cross-tenant access with valid `aal2` tokens; restricted client access.
- Open redirects in `next` parameters through `/mfa`, `/auth/callback`, `/login`.
- Secrets in logs, responses, error messages and the browser bundle.
- Recovery paths: anything that removes or skips a factor without operator action.
- Phase 6: call every Supabase Auth endpoint directly without, with a reused and with an expired
  CAPTCHA token; parallel password and code guesses across many IPs and sessions (counts must
  stay exact); compare response bodies, status codes and timing for unknown, existing, paused
  and unconfirmed accounts; try to revoke another user's session or the current one through
  `revoke_my_session`; insert invitations through the Data API past the limit; look for any page
  or script that runs without the nonce, any CSP violation, and sensitive pages cached by the
  browser or a proxy.
- Emails (Phase 5): HTML or header injection through every value that reaches an email
  (addresses, organization and inviter names, alert titles); `redirect_to` and `next`
  manipulation in emailed links; links or codes leaking to logs; misleading claims or expiry
  wording; the Mailpit transport's local-only guard.

Audit environment: use a disposable local stack (never the development database or hosted
Supabase), run `pnpm check:clock` first, and follow [TESTING.md](./TESTING.md) for the suites.
