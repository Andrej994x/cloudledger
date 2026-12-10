# Registration, verification, password recovery and invitations

How the email/password and Google flows behave for users, and where each rule is enforced.
Google specifics are in [GOOGLE_SIGN_IN.md](./GOOGLE_SIGN_IN.md); legal content still to be
approved is listed in [LEGAL_REVIEW.md](./LEGAL_REVIEW.md).

## Password policy

| Rule                                          | Browser (guidance + validation)                      | Server (enforced)                                      |
| --------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------ |
| ≥ 16 UTF-8 bytes                              | `PASSWORD_RULES` in `src/lib/validation/password.ts` | `minimum_password_length = 16` (Supabase Auth)         |
| ASCII lowercase + uppercase letter + digit    | same                                                 | `password_requirements = "lower_upper_letters_digits"` |
| ≤ 72 UTF-8 bytes (bcrypt reads 72 bytes only) | `passwordSchema`                                     | Supabase Auth                                          |

**Lengths are UTF-8 bytes, not characters (OD-04, A01-003).** Supabase Auth measures a password
in bytes (Auth v2.197.0, `checkPasswordStrength`), and no Supabase setting or hook on any plan
counts characters, so CloudLedger defines the rule in bytes and the browser counts exactly the
same way. A basic Latin letter, digit or symbol is 1 byte; accented letters take 2 bytes, most
other scripts 3, emoji and other supplementary characters 4. The number of characters needed
therefore varies (16 basic characters; as few as 7 when most are 4-byte characters), and the
byte rule says nothing about a password's entropy: the strength meter guides that. Spaces count
and nothing is trimmed or normalized (a combining accent is its own bytes).

The same server-side rule applies to sign-up, password reset, a change in settings, a Google
user's first password and administrative creation; `tests/integration/auth-identity-r1.test.ts`
checks every path at the 15/16 and 72/73-byte boundaries with 1- to 4-byte characters, combining
marks and trailing spaces against the browser schema. Leaked-password protection
(HaveIBeenPwned) is a hosted Pro-plan setting
([AUTH_HARDENING.md](./AUTH_HARDENING.md#password-security)).

`tests/unit/password-policy.test.ts` fails if the browser rules and `supabase/config.toml`
drift apart. The **strength meter** (`passwordStrength`) is guidance only: it estimates entropy
and penalises common passwords, the user's own name or email, repeats and sequences.

**Policy upgrade (10 → 16 bytes).** Supabase Auth checks the policy when a password is set, not
at sign-in, so existing shorter passwords keep working. A password sign-in reports such a
password (`weakPassword`); the app then asks once, inside the app, for a new password
(`src/features/auth/password-policy-notice.tsx`). Nothing forces the change: a hosted
deployment that must retire old passwords needs an owner decision (for example a reset campaign).

The sign-up and reset forms show the requirements live (with "(done)/(not yet)" for screen
readers), a strength label, and a live "Passwords match" status for the confirmation field.
Fields use `autocomplete="new-password"` (reset also carries a hidden `username` field) so
password managers offer to generate and save the password for the right account.

## Bot and brute-force protection (Phase 6)

Sign-in, sign-up, forgot password, the verification resend and the password confirmation
before account deletion run an invisible Cloudflare Turnstile check; the button stays disabled
("Running a quick security check…") until it passes, and Supabase Auth refuses any request
without a valid token. After 10 wrong passwords in 15 minutes password sign-in for that account
is paused (the message is the same as for a wrong password and mentions the pause); after 5
wrong authenticator codes code entry is paused. Details:
[AUTH_HARDENING.md](./AUTH_HARDENING.md).

## Registration

- **Terms of Service / Privacy Policy (OD-03).** Every account must have accepted the
  current version (`private.current_terms_version()`, mirrored by `TERMS_VERSION`) before any
  product page, organization data or new membership:
  - Email sign-up requires an unchecked checkbox. The form then sends the version as
    metadata, and `handle_new_user` records it (method `signup_metadata`) only if it is
    exactly the current version. A missing, malformed, obsolete or future version records
    nothing.
  - Everyone else is sent to **/accept-terms** after signing in, before `/app`, `/onboarding` or
    an invitation: new Google accounts, accounts whose sign-up recorded nothing, and existing
    accounts after the Terms change. That screen has an unchecked box, and the acceptance is
    recorded by `accept_terms` (method `terms_screen`) before the user continues. An error
    leaves the user on the screen with a retry, and nothing is reported as accepted.
  - The Google callback records nothing: a URL parameter is not an acceptance.
  - The database enforces the rule. `private.terms_accepted()` is part of
    `private.mfa_satisfied`, so every RLS permission helper returns no organization data
    without it. A trigger refuses the caller's own new membership (`create_organization`,
    `accept_invitation`) with `terms_not_accepted`.
  - Account settings and account deletion stay available without an acceptance.
  - See LEGAL_REVIEW.md.
- After submitting, the form is replaced by **Check your email** with the destination address,
  tips and a **Resend** button that counts down from 60 s.
- An address that already has an account gets the **same** screen. The Auth API itself is not
  fully uniform (OD-05, provider limitation, not accepted on the owner's behalf):
  - with `[auth.sms] enable_confirmations = true` (phone sign-in stays disabled) Supabase Auth
    answers a repeat signup for a confirmed address with `200` and a placeholder user instead
    of `422 user_already_exists`;
  - but the placeholder has an empty `identities` list, while a new address returns one
    identity;
  - an unconfirmed address gets its own user record back (and a resent confirmation email),
    and a repeat within 60 s of the last email is answered `429`;
  - `tests/integration/auth-identity-r1.test.ts` pins these signals. Removing them needs a
    server-controlled signup (OD-05 option 2), which is an owner decision.
- Submits are single-flight: Enter + click or double clicks send one request.

## Email verification

| Situation                                         | Result                                                                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Link opened in the same browser                   | `/auth/callback?flow=signup` → `/auth/verified` (signed in) → **Continue** to `next` (onboarding or the invitation) |
| Link opened in another browser (no PKCE verifier) | The address is verified; `/login?notice=verified` keeps `next`                                                      |
| Expired, invalid or already-used link             | `/verify-email?error=link` explains it and sends a new link (keeps `next`)                                          |
| Sign-in before verifying                          | Explained on the sign-in form with **Resend verification email**                                                    |

## Resend rate limiting

Supabase Auth enforces `[auth.email] max_frequency = "60s"` per address for verification and
reset emails, answering `429` with the remaining seconds; the UI shows that wait time and
restarts its countdown from it. The first request gets the same answer for unknown and known
addresses; a second request within 60 s is answered `429` only for an existing account
(Supabase Auth behaviour, verified locally; each request needs a CAPTCHA token, see
[AUTH_HARDENING.md](./AUTH_HARDENING.md#account-enumeration)). The
hourly `email_sent` limit applies in hosted Supabase (not enforced by the local stack).

## Password recovery

- `/forgot-password` always answers "If an account exists for …" (no enumeration).
- The email link goes through `/auth/callback?flow=recovery` (PKCE) to `/reset-password`, which
  shows the account, the requirements, strength and confirmation, then a **Password updated**
  screen (the user stays signed in).
- **Accounts with an authenticator** verify a code first: the recovery session is `aal1`
  (`amr: recovery`), and Supabase Auth refuses to change the password of such an account from
  it (`insufficient_aal`, 401). `/auth/callback` and `/reset-password` therefore send the
  session to `/mfa?next=/reset-password`; after the code the same recovery continues to the
  form (no current password is asked for). A wrong code leaves the session at `aal1`, and the
  form maps a late `insufficient_aal` to "Confirm with your authenticator app", never to an
  expired session. Accounts without an authenticator go straight to the form.
- Expired, invalid or already-used links → `/forgot-password?error=link`; a link opened in
  another browser → `/forgot-password?error=browser`; `/reset-password` without a session →
  `/forgot-password?error=link`. `/reset-password` admits only a session started from an
  emailed link or code (`amr` method `recovery` for the PKCE recovery link this app sends, `otp`
  for a code or token-hash link, or `magiclink`; Supabase Auth lets such a session set a new
  password without the current one). An ordinary password or
  Google session is sent to **Settings → Account**, where the change form asks for the current
  password (A03-001); `current_password_required` on the reset form is treated as an expired
  reset session. A reset session that ended while the form was open
  ("Your reset session has expired") ends the local session before "Request a new link" opens
  `/forgot-password?error=session`; otherwise the auth pages would send the still-signed-in
  browser into the app.
- Redirect targets are fixed paths or `safeNext()` (same-site relative paths only).

## Invitations

`/invite/<token>` reveals nothing before sign-in. Signed out, it offers **Sign in to accept**
and **Create an account** (both keep the invitation as `next`, for email/password and Google).
Signed in, **Accept invitation** calls `accept_invitation`, which now reports:

| Outcome                                    | Shown as                                                                                        |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `accepted`                                 | "You've joined <workspace>", the role, **Continue**                                             |
| `already_accepted`                         | "You're already a member of <workspace>" (same user reopening the link)                         |
| `wrong_account`                            | Different address + **Sign in with a different account** (signs out, returns to the invitation) |
| `expired` / `revoked` / `used` / `invalid` | Specific explanation; ask an administrator for a new invitation                                 |
| `rate_limited`                             | Too many attempts, **Try again**                                                                |

Another account never learns the workspace of a used invitation. An existing member who
accepts another invitation keeps their current role (no escalation, no duplicate membership).
Covered by `supabase/tests/database/020_registration.test.sql` and the integration suites.

## Account settings

**Settings → Account** (`/app/settings?tab=profile`, live workspaces only; the demo keeps a
fictional profile). Everything acts on the signed-in user's own account.

| Action                  | How it is secured                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Name                    | Column-level update grant on `profiles.full_name`, RLS `id = auth.uid()`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Profile picture         | Private Storage bucket `avatars` (2 MiB, PNG/JPEG/WebP). Storage RLS: read and delete only in the caller's own folder (`<uid>/avatar-<random>.<ext>`). Users have no insert or update permission, so they cannot write pictures or mint signed upload URLs (R4, A04-001). The browser checks the file and prepares a 256 px image. The server (`uploadAvatar`) then confirms the live session, validates the signature and decoder, re-encodes to WebP (metadata dropped, OD-11) and stores the result in the user's folder with the secret key. The worker sweeps pictures no profile points at (OD-10). `profiles.avatar_path` may only point into the owner's folder. Shown through 1-hour signed URLs; only the owner can read it.                                                                                                                                                                             |
| Email                   | `updateUser({ email })` with `double_confirm_changes`: links go to the current and the new address and the email changes after both. The first link returns `notice=email_change_partial`, the second `email_changed`. A trigger copies the confirmed email to `profiles.email`. Once the change is complete, every session created before it gets no data, and the other sessions are signed out (OD-13). A change to an address that already has an account is refused with `email_exists`, which tells a signed-in user that the address is registered (A04-004; provider limitation, no setting changes it; recorded for an owner decision, not accepted).                                                                                                                                                                                                                                                     |
| Password change         | `require_current_password`: Supabase Auth verifies `current_password` (`current_password_invalid` otherwise). `secure_password_change`: a session older than 24 h also needs the 6-digit code from `reauthenticate()`. Recovery sessions are exempt, so password reset is unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| First password (Google) | The form first asks for a confirmation that proves the user (OD-09): with two-step verification an authenticator code from the last 10 minutes (step-up), otherwise a 6-digit code emailed to the account address (`signInWithOtp` for existing accounts only, CAPTCHA-protected; `verifyOtp` starts a new `otp` session). This is a UI step. What Supabase Auth enforces for any client is narrower: a valid session, `aal2` when an authenticator is set up, and the emailed reauthentication code only for a session older than 24 h. A direct Auth API call from a younger session can set a first password without a fresh confirmation (provider limitation, recorded for an owner decision); Supabase Auth emails a "password was changed" notification. No email identity is created; the password works with the account email.                                                                           |
| Sign-in methods         | Read-only (OD-06). Manual linking is off (`enable_manual_linking = false`), so Supabase Auth answers both `linkIdentity` and `unlinkIdentity` with 404 `manual_linking_disabled` for every client and assurance level. Google is connected automatically when the user signs in with Google using the account's verified email address. A sign-in method cannot be removed by the user or by support: Supabase Auth has no server-side unlink, and identity rows are never edited directly.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Delete account          | Typed email + confirmation within 10 minutes (OD-09): with two-step verification a code from the authenticator app (step-up); otherwise the password re-entered, or, for an account without a password, a code emailed to the account address. A Google sign-in does not confirm: Google may reuse its session without asking for credentials, and Supabase Auth does not record when Google authenticated the user. `delete_own_account` re-checks it in the database (`private.recent_sign_in`: an `amr` entry `password` or `otp` from the last 10 minutes), plus the email and last-owner status; every picture is removed through the Storage API first, page by page until the folder is empty (the database refuses the deletion while any remains). Organizations where the user is the only member are deleted; other memberships are removed (audited); then the user (sessions and identities cascade). |

Last-owner protection: `account_deletion_check` lists organizations where the caller is the
only owner. With other members the deletion is refused until ownership is transferred; the
dialog links to **Members & access**.

Callback outcomes on the settings page: `notice=email_changed | email_change_partial` and
`account_error=email_link | email_browser`. The Google linking (`flow=link`) and Google
"reauthentication" (`flow=reauth`) callbacks were removed in R1.

Security notifications (`[auth.email.notification.*]` in `supabase/config.toml`): Supabase Auth
emails the account holder when the password changes (also a first password), the email address
changes (to the old address), or a sign-in method is added (automatic Google linking).

Ended sessions: once a user is deleted or a session signed out, the Data API answers
`401 session_ended` for that session's tokens (`public.check_request()`), and the avatar Storage
policies refuse them. Pages and queries that receive it go to `/auth/session-ended`, which signs
out locally only if the session really has ended, and then to `/login?error=session_ended`.

Covered by `supabase/tests/database/021_account_settings.test.sql`,
`tests/integration/account-settings.test.ts`, `tests/unit/account/*`,
`tests/unit/components/account-settings.test.tsx`, `profile-picture.test.tsx` and
`tests/e2e/account-settings.spec.ts`.

## Two-step verification and sessions

Phase 4 adds TOTP two-step verification after the password or Google sign-in:

1. `signInWithPassword` (or the OAuth callback) creates an `aal1` session.
2. `getAuthenticatorAssuranceLevel()` reports `nextLevel: aal2` when the user has a verified
   authenticator: the login form and `/auth/callback` send the user to `/mfa?next=<safe path>`.
3. `/mfa` asks for a code (`mfa.challengeAndVerify`) or, for a member of a real organization
   without one, sets up an authenticator (QR code, setup key, one code). The session becomes
   `aal2` and the user continues to `next`.

Registration, email confirmation, password recovery, onboarding and the public demo work
without an authenticator; organization data does not. Account changes that Supabase Auth
guards (password, email, authenticators) need an `aal2` session once a factor is verified.
After a password reset the authenticator is still required.

Settings → Security lists authenticators, active sessions and security activity, and signs out
other sessions or all sessions (`/login?notice=signed_out_everywhere`). Design, enforcement,
recovery and platform limits: [MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md).
