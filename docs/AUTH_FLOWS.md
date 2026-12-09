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

`tests/unit/password-policy.test.ts` fails if the browser rules and `supabase/config.toml`
drift apart. The **strength meter** (`passwordStrength`) is guidance only: it estimates entropy
and penalises common passwords, the user's own name or email, repeats and sequences. Sign-in
does not apply the new-password rules, so older passwords keep working.

The sign-up and reset forms show the requirements live (with "(done)/(not yet)" for screen
readers), a strength label, and a live "Passwords match" status for the confirmation field.
Fields use `autocomplete="new-password"` (reset also carries a hidden `username` field) so
password managers offer to generate and save the password for the right account.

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
restarts its countdown from it. Unknown addresses get the same answer as known ones. The
hourly `email_sent` limit applies in hosted Supabase (not enforced by the local stack).

## Password recovery

- `/forgot-password` always answers "If an account exists for …" (no enumeration).
- The email link goes through `/auth/callback?flow=recovery` (PKCE) to `/reset-password`, which
  shows the account, the requirements, strength and confirmation, then a **Password updated**
  screen (the user stays signed in).
- Expired, invalid or already-used links → `/forgot-password?error=link`; a link opened in
  another browser → `/forgot-password?error=browser`; `/reset-password` without a recovery
  session → `/forgot-password?error=link`.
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
