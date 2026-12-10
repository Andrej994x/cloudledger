# Two-step verification (MFA) and session security

Phase 4. CloudLedger requires an authenticator app (TOTP) for everyone who can see real cloud
data, asks for a fresh code before sensitive changes, and lets users see and end their
sessions. Enforcement lives in the database and in Supabase Auth; the redirects in the app are
the user experience on top of that.

Platform: Supabase Auth (GoTrue v2.197 locally, `@supabase/supabase-js` auth-js 2.119). Every
platform statement below was checked against the Supabase documentation and then exercised on
the local stack (probe scripts and the integration tests named here).

## What users see

| Situation                                              | Result                                                                                                                                                                                                                                               |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in (password or Google) with an authenticator     | `/mfa?next=…`: "Two-step verification", one 6-digit code, then the original destination.                                                                                                                                                             |
| Member of a real organization without an authenticator | `/mfa?next=…`: "Set up two-step verification" with QR code, setup key (grouped, copy button) and one code to finish. Works with Microsoft Authenticator, Google Authenticator and any RFC 6238 app (SHA-1, 6 digits, 30 s; issuer `CloudLedger`).    |
| Public demo, registration, onboarding                  | No authenticator needed. A new user creates an organization at `aal1`; the authenticator is requested immediately afterwards, before any organization data is shown. Accepting an invitation also works at `aal1`, the organization's data does not. |
| User whose only workspace is a demo workspace          | No authenticator needed (synthetic data). Setting one up anyway makes it required for that account.                                                                                                                                                  |
| Sensitive change > 10 minutes after the last code      | A "Confirm it's you" dialog asks for a new code, then repeats the operation once. Cancelling leaves nothing changed.                                                                                                                                 |
| Settings → Security                                    | Authenticator apps (add a backup, remove), active sessions (device, IP, last activity, "This session"), **Sign out other sessions**, **Sign out everywhere**, and the last 90 days of security activity.                                             |

Sensitive changes that need a code from the last 10 minutes (step-up): connecting Azure
(service principal and admin consent, also its callback), replacing or revoking credentials,
deleting connections, changing a member's role or client access (including granting or
transferring ownership), removing members, inviting members, adding an authenticator when one
exists, removing an authenticator, and deleting the account (which deletes the organizations
where the user is the only member; CloudLedger has no other organization deletion).

## Enforcement layers

```mermaid
flowchart TB
  B["Browser"] -->|"aal1 or aal2 JWT"| P["Next.js proxy + Server Components<br/>(redirect to /mfa — UX only)"]
  B --> API["Data API / Storage"]
  P --> SA["Server Actions & route handlers<br/>live session (current_session) / hasRecentMfa before Azure or secret-key work"]
  API --> CR["check_request (pre-request)<br/>ended or downgraded session → 401"]
  CR --> RLS["RLS policies → private.has_permission & co.<br/>+ private.mfa_satisfied(org)"]
  RLS --> TRG["Triggers & RPCs<br/>private.require_recent_mfa (step-up)"]
  SA --> RLS
```

1. **Database gate — `private.mfa_satisfied(org)`.** Inlined into every permission helper the
   RLS policies and RPCs use (`has_permission`, `accessible_client_ids`, `can_view_client`,
   `orgs_with_permission`, `orgs_with_permission_all_clients`, `shares_org_with`,
   `current_permissions`). It is true for non-`authenticated` callers (service role), for an
   `aal2` token, or for a demo organization. An `aal1` token of a Viewer — or any role — reads
   zero rows of a real organization and every write is refused. The account-level variant
   `private.account_mfa_ok()` guards the caller's own profile update and avatar Storage
   objects, and `private.require_account_mfa()` guards `my_sessions`,
   `my_security_activity` and `account_deletion_check`.
2. **Step-up — `private.require_recent_mfa()`.** Reads the signed `amr` claim and requires a
   `totp` (or future `webauthn`/`phone`) entry within 600 s (and at most 60 s in the future).
   It raises `mfa_step_up_required` (SQLSTATE 42501). Called from
   `lock_client_for_connection_manager` and `lock_manageable_connection` (all credential and
   consent RPCs), from the triggers `cloud_connections_step_up` (delete),
   `organization_invitations_step_up` (insert), `client_members_step_up` (insert/delete,
   including the caller's own rows; `accept_invitation` is exempt because it runs as a
   security-definer function that validates token and email itself — migration
   `20261212000200_step_up_self_access.sql`), from `guard_membership_change`
   (role/client-access updates, removing another member) and from `delete_own_account`.
   Triggers act only for direct user statements (`pg_trigger_depth() = 1`, `auth.uid()` set),
   so cascades and the worker are unaffected. A pending consent connection that was never
   bound to a tenant can be cleaned up without step-up (it gave no access).
3. **Downgraded sessions.** Removing an authenticator makes Supabase Auth set every session
   verified with it back to `aal1`, but already issued `aal2` tokens stay valid until they
   expire. `private.jwt_session_active()` (used by `public.check_request()` and the Storage
   policies) refuses an `aal2` token whose session row is `aal1`, like an ended session.
4. **Supabase Auth.** With a verified factor, an `aal1` session cannot enroll another factor,
   unenroll one, or change the password or email (`insufficient_aal`). Verifying a factor
   ends the user's other `aal1` sessions.
5. **Server code.** Server Actions that contact Azure or use the secret key check the
   assurance level first (`src/server/mfa.ts`: `hasAal2`, `hasRecentMfa`), so no Azure call is
   made and no secret is stored without recent MFA.
   - **Azure consent flow (R3a, A06-001):** confirmed with the database, not the token.
     - Before any secret-key or Microsoft call, the start action and both routes ask
       `public.current_session()` (user-scoped, so the pre-request check applies) whether the
       session is live and stored as `aal2`.
     - The consent transaction records the session that started it. Each service-role step
       (`azure_consent_begin`, `_lookup`, `_verified`, `complete_consent_connection`) re-checks
       that same session inside its own transaction, with the session row locked
       (`private.lock_live_session`, error `CL002 session_ended`).
     - A signed-out, over-age or downgraded session, or another session of the same user,
       cannot continue the flow.
   - **Demo reset (A06-003):** runs as the user (`public.reset_demo_workspace`), with live
     session, ownership and demo status re-checked atomically. Demo seeding confirms the live
     session before its secret-key writes. Sign-in methods cannot be linked or unlinked at all: manual linking
     is off (OD-06), because Supabase Auth has no assurance check on unlink.
6. **App.** `getLiveWorkspace`, `/onboarding` and `createOrganization` redirect to `/mfa`;
   login and the OAuth callback send users with a pending second step to `/mfa`; a
   `mfa_required` error from any query does the same; a `mfa_step_up_required` error opens the
   step-up dialog and retries once (`withStepUp`, `src/lib/mfa/step-up.ts`).

## Sessions

- **List:** `public.my_sessions()` reads the caller's rows of `auth.sessions` (created, last
  refresh, assurance level, user agent, IP, `is_current` from the token's `session_id`), at
  most 50, most recently active first. It needs `aal2` when MFA applies. Sessions past the
  7-day maximum age are not listed (the database already refuses them, R7-NEW-4). Sessions
  past Supabase Auth's inactivity timeout (paid plans) cannot be recognized in the database:
  they stay listed, unusable, until they expire or are signed out.
- **Revoke:** one specific session with the row's **Sign out** button
  (`public.revoke_my_session(id)`, Phase 6: own sessions only, never the current one, `aal2`
  where MFA applies, recorded as `session_revoked`), or Supabase Auth's
  `signOut({ scope: 'others' | 'global' })`. Revocation is immediate for data: `public.check_request()` refuses any token whose session row is gone
  (`401 session_ended`), the Storage avatar policies do the same, and the app sends the user
  to `/login?error=session_ended`.
- **Lifetime:**
  - With the paid settings (`[auth.sessions]`, Phase 6; hosted Pro plan), Supabase Auth ends a
    session after 7 days (time-box) or after 12 hours without activity.
  - On every plan, Free included, the database stops serving data to a session created more
    than 7 days ago (OD-07). `private.session_max_age()` is used by the pre-request check,
    the Storage policies and the privileged-path checks, and a unit test keeps it equal to the
    time-box.
  - Free limitations:
    - Supabase Auth still refreshes such a session, but no data is served with it.
    - There is no inactivity timeout. OD-07 covers only the maximum age, so an inactivity
      limit on Free is not implemented.
- **Email change (OD-13):**
  - When the address changes, a trigger on `auth.users` records the time
    (`private.session_cutoffs`). Every session created earlier is refused data at once (Data
    API and Storage), on every plan.
  - The callback that completes the change also calls Supabase Auth's
    `signOut({ scope: "others" })`, which revokes the other sessions' refresh tokens. The
    session from the confirmation link is new and keeps working.
  - Nothing in the `auth` schema is modified.
- **Refresh-token reuse (OD-08, A06-002):** the provider behavior observed locally does not
  match the documentation, so do not rely on family-wide reuse detection.
  - Supabase's documentation says that reusing a refresh token outside the two exceptions ends
    the whole session.
  - On the local Supabase Auth v2.197.0 stacks, reusing a non-parent ancestor after the 10 s
    interval was refused (`refresh_token_already_used`), but the current descendant still
    refreshed (A06-002, A and B).
  - Hosted behavior is unverified and remains an owner check (EXT-A06-AUTHCFG).
  - Compensating controls: sign out everywhere, per-session revocation, the database refusal
    of ended sessions, and the maximum session age.
- **Brute force:** 5 wrong authenticator codes in 15 minutes pause code entry for the account
  (HTTP 429, the session is kept); 10 wrong passwords pause password sign-in
  ([AUTH_HARDENING.md](./AUTH_HARDENING.md#rate-limiting-and-brute-force-protection)).
- **Security activity:** `public.my_security_activity()` returns the caller's own Supabase Auth
  audit events (sign-ins, sign-outs, password and email changes, authenticator setup,
  verification attempts and removal, sign-in methods added (R6) or removed) and, since Phase 6, wrong passwords and
  codes, pauses and signed-out sessions (`private.security_events`) for 90 days. IP addresses are shown;
  tokens and factor secrets are never part of these events.
- **Notifications:** Supabase Auth emails the account holder when an authenticator is added or
  removed (`[auth.email.notification.mfa_factor_enrolled|unenrolled]`), in addition to the
  Phase 3 notifications (password, email). The sign-in-method emails are configured but not
  sent in practice: Supabase Auth sends them only for manual linking, which is off (OD-06), so
  a method added by automatic linking appears only in Security activity (R6-001,
  [EMAIL.md](./EMAIL.md#known-limitations)).
- **Audit:** organization changes made after step-up are recorded by the existing audit
  triggers; authentication events are in Supabase Auth's audit log (shown above).

## Account recovery (no bypass)

CloudLedger adds no way to skip the second step. Supported recovery paths:

1. **A second authenticator** (Settings → Security → Add authenticator app; up to 10 per
   account). Users are encouraged to add one when they set up the first.
2. **Password reset** restores the password only, and only after the authenticator code. The
   recovery session is `aal1`: Supabase Auth refuses the new password (`insufficient_aal`) and
   the database withholds organization data until the code is verified on
   `/mfa?next=/reset-password`. The authenticator stays enrolled and is required again at the
   next sign-in. A person who lost every authenticator uses path 3.
3. **Operator-assisted reset** (lost all authenticators): after verifying the person's
   identity out of band (for example a call-back to a number on file and confirmation by
   another owner of their organization), an operator removes the factors with the Supabase
   Admin API `auth.admin.mfa.deleteFactor({ userId, id })` or the dashboard (Authentication →
   Users → user → factors). The user then sets up a new authenticator at the next sign-in.
   The removal is in Supabase Auth's audit log and the user receives the "authenticator
   removed" email. There is no self-service UI for this on purpose.

Supabase Auth's recovery codes (`recovery_code` factor) are marked **experimental** in auth-js
2.119 (`auth.experimental.recoveryCodes`), so CloudLedger does not use them yet.

## Platform limitations and residual risks

| Limitation (Supabase Auth)                                                                                                                                         | Consequence and mitigation                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A TOTP code can be verified more than once within its validity window (verified locally).                                                                          | An observed code could be replayed for ~30–60 s. The attacker also needs the password session; the code alone is not enough.                                                                                                                                                                           |
| Removing an authenticator needs only `aal2`, not a recent verification.                                                                                            | CloudLedger asks for a fresh code in the UI before removal, and Supabase Auth emails the user and logs `factor_unenrolled`. A stolen `aal2` session could remove a factor through the API directly.                                                                                                    |
| No API to revoke one specific other session; only `others` or `global`.                                                                                            | Phase 6: `public.revoke_my_session` deletes one of the caller's own `auth.sessions` rows (security definer, ownership and `aal2` checked, current session refused); refresh tokens go with it and `check_request()` refuses its access token at once. Relies on the documented `auth.sessions` schema. |
| No "new device sign-in" email.                                                                                                                                     | The Security activity list shows every sign-in with IP; authenticator and password changes are emailed.                                                                                                                                                                                                |
| Session time-box and inactivity timeout are paid-plan settings (`[auth.sessions]`).                                                                                | Phase 6: enabled locally (7 days, 12 hours); production needs the Pro plan (see DEPLOYMENT_READINESS). R3a: the 7-day maximum age is also enforced by the database on Free (no data for older sessions); Free has no inactivity timeout.                                                               |
| Recovery codes are experimental.                                                                                                                                   | Recovery uses a second authenticator and the operator runbook above.                                                                                                                                                                                                                                   |
| `aal2` tokens remain cryptographically valid until expiry after a downgrade.                                                                                       | Refused by `jwt_session_active` (database and Storage). The Next.js proxy verifies tokens locally, so a page shell can render once before the redirect; no data is returned.                                                                                                                           |
| Email-change callbacks and emailed-code confirmations create new `aal1` sessions.                                                                                  | The user is asked for the code again (`/mfa`).                                                                                                                                                                                                                                                         |
| Google first password (Phase 3): with a verified factor, Supabase Auth refuses `updateUser({ password })` at `aal1` (`insufficient_aal`), and allows it at `aal2`. | Re-investigated: a Google-only MFA user sets a first password from an `aal2` session, which closes the Phase 3 "fresh session < 24 h" gap for MFA accounts. Users without MFA (demo-only) keep the Phase 3 behaviour and the notification email.                                                       |
| Identity linking (Phase 3): `linkIdentity` and `unlinkIdentity` have no assurance-level check (A02-001).                                                           | Manual linking disabled in R1 (OD-06): both answer 404 `manual_linking_disabled`. Automatic same-email Google linking still yields an `aal1` session that needs the authenticator.                                                                                                                     |
| Service-role code paths bypass RLS.                                                                                                                                | Each such path (Azure consent routes, credential vault, account deletion avatar cleanup) checks `aal2`/recent MFA in application code first; the corresponding RPCs re-check in the database.                                                                                                          |

## Clock synchronization

TOTP depends on time. Supabase Auth accepts the code of the current 30-second step and one
step either side (not configurable; CloudLedger does not change it), and authenticator apps
use the phone's network time. The Supabase Auth server's clock must therefore be synchronized
(NTP). Hosted Supabase is; a local stack runs in Docker on the developer's clock.

Phase 4 manual testing hit exactly this: the Windows host had never synchronized (`w32tm`
source "Local CMOS Clock") and ran 95 s fast, so every Microsoft Authenticator code was
refused (`422 mfa_verification_failed`) while all automated tests passed — they compute codes
from the same drifted clock. `pnpm check:clock` compares this computer and the local stack
with internet time and fails above 10 s; `tests/integration/mfa-enforcement.test.ts` pins the
authenticator URI format (SHA-1, 6 digits, 30 s, issuer `CloudLedger`) and that a code 95 s
off is refused while one step off is accepted.

A second incident followed: right after an NTP sync, the clock was set by hand (the change
landed on an exact minute, `12:24:00.000`), leaving it 56 s **behind**. An enrollment made in
the minute before succeeded; every later sign-in code for that authenticator was refused. The
sign-in flow itself was correct — a new session challenges the registered, verified factor
(`tests/integration/mfa-enforcement.test.ts` › lifecycle, `tests/e2e/mfa.spec.ts` set up → sign
out → sign in). Always re-run `pnpm check:clock` after changing the time, and compare against
NTP with `w32tm /stripchart /computer:time.windows.com /samples:3 /dataonly`.

Each setup that is not finished gets a new secret, so an authenticator-app entry scanned during
an abandoned attempt never produces valid codes. The setup screen says so; delete such entries
in the app.

## Prepared for later (not implemented)

- **Organization security policies:** `private.mfa_satisfied(org)` is the single decision
  point. An `organizations.security_policy` column (for example `mfa_required`,
  `sso_required`, allowed methods, step-up window) can be read there without touching the
  policies or RPCs.
- **Enterprise SSO (SAML/OIDC):** Supabase SSO sessions carry `amr` method `sso/saml`; the gate
  can accept them for SSO-enforced organizations, and `require_recent_mfa` already accepts any
  method listed in its set.
- **Passkeys / WebAuthn:** Supabase Auth's `webauthn` factor produces `aal2` and an `amr`
  `webauthn` entry, which `require_recent_mfa` already accepts. The UI factor list is typed by
  `factor_type`.

## Tests

| Layer       | File                                                                                                                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database    | `supabase/tests/database/023_mfa_enforcement.test.sql` (71 assertions: all 6 roles at `aal1` and `aal2`, demo, onboarding, step-up for every sensitive change, forged `amr`, downgraded sessions, service role) |
| Integration | `tests/integration/mfa-enforcement.test.ts` (real Supabase Auth TOTP: roles, writes, Storage, step-up with an aged verification, sessions, revocation, downgrade, emails)                                       |
| Unit        | `tests/unit/mfa/step-up.test.ts`, MFA cases in `auth-forms`, `auth-callback`, `account-actions`, `credential-actions`, `consent-routes`                                                                         |
| Component   | `tests/unit/components/mfa.test.tsx`, `account-settings.test.tsx`                                                                                                                                               |
| End to end  | `tests/e2e/mfa.spec.ts` (setup with the setup key, challenge, no skipping, step-up, Security tab); every other signed-in spec signs in with TOTP                                                                |

Phase 6 (code throttling, per-session sign-out): `024_auth_hardening.test.sql`,
`tests/integration/auth-hardening.test.ts`, `tests/unit/components/security-settings.test.tsx`
and `tests/e2e/auth-hardening.spec.ts`.

Test-only helpers generate TOTP codes from the enrolled secret (`tests/support/totp.ts`); E2E
ages a session's verification in the local database to test step-up
(`tests/e2e/support/sessions.ts`, refuses non-local hosts).
