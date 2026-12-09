# Registration, verification, password recovery and invitations

How the email/password and Google flows behave for users, and where each rule is enforced.
Google specifics are in [GOOGLE_SIGN_IN.md](./GOOGLE_SIGN_IN.md); legal content still to be
approved is listed in [LEGAL_REVIEW.md](./LEGAL_REVIEW.md).

## Password policy

| Rule                       | Browser (guidance + validation)                      | Server (enforced)                                      |
| -------------------------- | ---------------------------------------------------- | ------------------------------------------------------ |
| ≥ 10 characters            | `PASSWORD_RULES` in `src/lib/validation/password.ts` | `minimum_password_length = 10` (Supabase Auth)         |
| lower + upper case + digit | same                                                 | `password_requirements = "lower_upper_letters_digits"` |
| ≤ 72 bytes (bcrypt limit)  | `passwordSchema`                                     | Supabase Auth                                          |

The same server-side rules apply to sign-up, reset, a change in settings and a Google user's
first password. Leaked-password protection (HaveIBeenPwned) is a hosted Pro-plan setting
([AUTH_HARDENING.md](./AUTH_HARDENING.md#password-security)).

`tests/unit/password-policy.test.ts` fails if the browser rules and `supabase/config.toml`
drift apart. The **strength meter** (`passwordStrength`) is guidance only: it estimates entropy
and penalises common passwords, the user's own name or email, repeats and sequences. Sign-in
does not apply the new-password rules, so older passwords keep working.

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

- Email sign-up requires an unchecked **Terms of Service / Privacy Policy** checkbox; the
  accepted `TERMS_VERSION` is sent as metadata and recorded by `handle_new_user` in
  `private.terms_acceptances`. Google shows a "By continuing with Google…" notice and the
  callback records acceptance through `accept_terms` (see LEGAL_REVIEW.md).
- After submitting, the form is replaced by **Check your email** with the destination address,
  tips and a **Resend** button that counts down from 60 s.
- An address that already has an account gets the **same** screen (no account enumeration).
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
  another browser → `/forgot-password?error=browser`; `/reset-password` without a recovery
  session → `/forgot-password?error=link`. A reset session that ended while the form was open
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

| Action                      | How it is secured                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name                        | Column-level update grant on `profiles.full_name`, RLS `id = auth.uid()`.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Profile picture             | Private Storage bucket `avatars` (2 MiB, PNG/JPEG/WebP). Storage RLS: read, insert and delete only in the caller's own folder (`<uid>/avatar-<random>.<ext>`); no update policy, so nothing is overwritten. The browser checks the file signature, center-crops to 256 px and re-encodes (drops metadata). `profiles.avatar_path` may only point into the owner's folder. Shown through 1-hour signed URLs; only the owner can read it.                                                     |
| Email                       | `updateUser({ email })` with `double_confirm_changes`: links go to the current and the new address and the email changes after both. The first link returns `notice=email_change_partial`, the second `email_changed`. A trigger copies the confirmed email to `profiles.email`.                                                                                                                                                                                                            |
| Password change             | `require_current_password`: Supabase Auth verifies `current_password` (`current_password_invalid` otherwise). `secure_password_change`: a session older than 24 h also needs the 6-digit code from `reauthenticate()`. Recovery sessions are exempt, so password reset is unchanged.                                                                                                                                                                                                        |
| First password (Google)     | Google-linked accounts confirm with a fresh Google sign-in first (`flow=reauth`, same-account check; a UI step). Supabase Auth asks for the emailed code only when the session is older than 24 h, and emails a "password was changed" notification. No email identity is created; the password works with the account email.                                                                                                                                                               |
| Connect / disconnect Google | Manual linking (`linkIdentity`). Disconnect goes through the `unlinkGoogle` Server Function: refused without a password on a confirmed email, or without an email identity for the account's own address (Supabase Auth keeps the account email only while another identity has it); Supabase Auth refuses to remove the only identity. The email/password method is never offered for removal (it is the recovery path).                                                                   |
| Delete account              | Typed email + reauthentication within 10 minutes: with two-step verification a code from the authenticator app (step-up), otherwise the password re-entered or a Google sign-in. `delete_own_account` re-checks the `amr` time, the email and last-owner status in the database; pictures are removed through the Storage API first. Organizations where the user is the only member are deleted; other memberships are removed (audited); then the user (sessions and identities cascade). |

Last-owner protection: `account_deletion_check` lists organizations where the caller is the
only owner. With other members the deletion is refused until ownership is transferred; the
dialog links to **Members & access**.

Callback outcomes on the settings page: `notice=email_changed | email_change_partial |
google_linked | reauthenticated` and `account_error=email_link | email_browser |
identity_in_use | link_cancelled | link_failed | reauth_cancelled | reauth_failed`. A Google
reauthentication that returns as a different account signs that session out
(`/login?error=reauth_mismatch`).

Security notifications (`[auth.email.notification.*]` in `supabase/config.toml`): Supabase Auth
emails the account holder when the password changes (also a first password), the email address
changes (to the old address), or a sign-in method is added or removed.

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
