# Authentication and security audit — scope and open items

Handoff for the final comprehensive authentication and security audits (Claude and Codex),
written when Phase 4 (two-step verification and session security) was merged to `main` in
pull request #42 on 2026-12-09 (merge commit; CI green on the final commit).
Phase 5 has not started. This document lists what is covered by automated tests, what still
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
| Tenant isolation, RBAC, credentials, read-only cloud access | 1–4   | [SECURITY.md](./SECURITY.md), [ROLE_PERMISSIONS.md](./ROLE_PERMISSIONS.md), [DATABASE.md](./DATABASE.md) |

Enforcement points to audit first: the RLS helpers in `private` (with `private.mfa_satisfied`),
`private.require_recent_mfa` and its callers, `public.check_request` /
`private.jwt_session_active`, the Storage policies on `avatars`, every call site of the secret-key
client (`src/lib/supabase/admin.ts`), and the Server Actions in `src/server`.

## Automated evidence (all passing locally and in CI at merge)

| Suite                   | Count at merge             | Authentication and security focus                                                                                                                                                |
| ----------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pgTAP                   | 346 assertions in 23 files | `001` invariants, `018` function grants, `019`–`021` auth/account, `023_mfa_enforcement` (all 6 roles at `aal1`/`aal2`, step-up, forged `amr`, downgraded sessions, invitations) |
| Integration             | 304 tests in 31 files      | `rls`, `permissions`, `tenant-isolation`, `account-settings`, `account-security`, `mfa-enforcement` (real Supabase Auth TOTP, lifecycle, drift, sessions)                        |
| Unit + component        | 845 tests                  | auth forms and callbacks, account actions, credential and consent actions with step-up, step-up store, MFA components, clock check                                               |
| End-to-end (Playwright) | 96 tests                   | `mfa.spec.ts` (setup, sign out/in, challenge, no skipping, step-up, Security tab), `auth`, `account-settings`, `role-routes`; every signed-in spec signs in with TOTP            |
| Gitleaks, `pnpm audit`  | CI                         | Secrets in history; production dependencies                                                                                                                                      |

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
- [ ] Password reset keeps the authenticator requirement (code before the new password; the
      `aal1` recovery session gets `insufficient_aal` from Supabase Auth and no organization
      rows: `tests/integration/password-recovery-mfa.test.ts`,
      `tests/e2e/password-recovery.spec.ts`); operator recovery runbook on the local stack.
- [ ] Google-only account with MFA: first password via the code step; Google disconnect
      requires `aal2`.
- [ ] `aal1` token from DevTools against the Data API returns no organization rows.
- [ ] No TOTP secret, code or token in browser console, server or worker logs.

Never performed and outside local testing: hosted Supabase configuration (TOTP, notifications,
SMTP, session time-box — [DEPLOYMENT_READINESS.md](./DEPLOYMENT_READINESS.md)), Microsoft sign-in
end to end, Google identity linking with a second real Google account, live Azure validation.

## Known limitations and residual risks

Platform (Supabase Auth) — details and mitigations in
[MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md#platform-limitations-and-residual-risks):

1. A TOTP code can be verified more than once within its window (replay ~30–60 s).
2. Removing an authenticator needs `aal2` but not a recent verification (the UI asks; email and
   audit log follow). A stolen `aal2` session could remove a factor through the API.
3. No per-session revocation (only other sessions or all sessions).
4. No new-device sign-in email.
5. Session time-box and inactivity timeout need a paid plan; not configured.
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
15. Content-Security-Policy header missing; no CAPTCHA on sign-up or password reset. Email
    templates are branded (Phase 5), but emailed one-time links can be used up by link
    scanners that open them first (Supabase-documented; [EMAIL.md](./EMAIL.md#known-limitations)),
    and no production SMTP, sender domain or SPF/DKIM/DMARC is configured yet.
16. Terms of Service and Privacy Policy are drafts pending legal review.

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
- Emails (Phase 5): HTML or header injection through every value that reaches an email
  (addresses, organization and inviter names, alert titles); `redirect_to` and `next`
  manipulation in emailed links; links or codes leaking to logs; misleading claims or expiry
  wording; the Mailpit transport's local-only guard.

Audit environment: use a disposable local stack (never the development database or hosted
Supabase), run `pnpm check:clock` first, and follow [TESTING.md](./TESTING.md) for the suites.
