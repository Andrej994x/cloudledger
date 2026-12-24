# Email

Phase 5. Every email CloudLedger sends (authentication, security notifications, invitations
and alert emails) uses one branded, self-contained design. This document covers the design
system, the template inventory, how templates are built and checked, local delivery, and what
a production deployment must configure.

## Who sends what

| Sender                                                                                                     | Emails                                                                                                                     | Rendered by                                                         | Local delivery                                                                                 |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Supabase Auth                                                                                              | Email verification, password reset, email change, reauthentication code, invite, magic link and the security notifications | Supabase Auth (Go `html/template`) from `supabase/templates/*.html` | Mailpit (http://127.0.0.1:54324), always                                                       |
| The app (`src/lib/email`)                                                                                  | Organization invitations (`/api/invitations`)                                                                              | `src/lib/email/templates.ts`                                        | `EMAIL_TRANSPORT`: `mailpit` (default in `.env.example`), `file` (`.email-outbox/`), `console` |
| The worker (`scripts/worker.ts`; the development-only scoped mode sends none and leaves the outbox queued) | Alert emails (notification preferences)                                                                                    | `src/lib/email/templates.ts`                                        | Same `EMAIL_TRANSPORT`                                                                         |
| The public contact form (`/api/contact`)                                                                   | One plain-text message to the owner                                                                                        | `src/server/contact.ts`                                             | Mailpit; see [Contact form](#contact-form)                                                     |

Both renderers share `src/lib/email/layout.ts`, so all emails look the same. The contact form is
the exception: its message goes to the owner, not to a customer, and is plain text.

## Design system (`src/lib/email/layout.ts`)

- **Brand.** The CloudLedger mark (rounded square in primary `#3346d3` with two ledger lines)
  is built from table cells next to the word mark. No image files are used, so the logo shows
  even when a client blocks images. The colours and type follow `src/app/globals.css`: ink
  `#0f172a`, muted `#5b6475`, page `#f6f7f9`, system font stack.
- **Structure.** Each email has the logo, a white card with a heading, content blocks
  (paragraph, button, code, details table, notice, fallback link) and a footer. The footer
  says why the recipient got the email, notes that CloudLedger staff never ask for passwords,
  codes or links, and repeats the product line.
- **Client compatibility.**
  - Layout is a table with inline styles in a 600 px column that widens to 100 % below 620 px.
  - The `lang`, `viewport`, `color-scheme` and `x-apple-disable-message-reformatting` meta
    tags are set.
  - There are no HTML comments, because Supabase Auth's template engine strips them. That
    means no Outlook conditional comments either: the button is a coloured, padded table cell
    holding a padded link, which renders in Outlook on Windows, Gmail and Apple Mail.
- **Dark mode.**
  - Apple Mail, Outlook for Mac and iOS use `@media (prefers-color-scheme: dark)`.
  - Outlook.com uses the `[data-ogsc]` overrides.
  - Gmail applies its own colour inversion and ignores both. The light design stays readable
    when Gmail inverts it.
- **Accessibility.**
  - Every action is a real text link.
  - The button's link is repeated as plain text for copying.
  - Layout tables have `role="presentation"`, and contrast meets WCAG AA.
  - The verification code is large monospaced text.
- **No external dependencies or tracking.** There are no images, web fonts, external CSS,
  scripts or tracking pixels, and no link rewriting. A unit test fails if `<img`, `src=`,
  `url(`, `<link`, `<script` or `@import` appear.

## Template inventory

Supabase Auth email types are those listed in the Supabase documentation (Auth → Email
templates). Subjects live in `AUTH_TEMPLATES` and are mirrored in `supabase/config.toml`; a
unit test keeps the two in sync.

| Event                                   | Supabase name                        | Subject                                                    | Links and values                                                                                                                                                             |
| --------------------------------------- | ------------------------------------ | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Email verification (sign-up, resend)    | `template.confirmation`              | Confirm your email address for CloudLedger                 | `{{ .ConfirmationURL }}` (button and text), `{{ .Email }}`; lifetime from `otp_expiry`                                                                                       |
| Password reset                          | `template.recovery`                  | Reset your CloudLedger password                            | `{{ .ConfirmationURL }}`, `{{ .Email }}`; lifetime; same-browser and authenticator note                                                                                      |
| Email change confirmation               | `template.email_change`              | Confirm your new CloudLedger email address                 | `{{ .ConfirmationURL }}`, `{{ .Email }}` (current), `{{ .NewEmail }}`; both-addresses rule from `double_confirm_changes`                                                     |
| Reauthentication code                   | `template.reauthentication`          | Your CloudLedger verification code                         | `{{ .Token }}` (never in the subject); lifetime                                                                                                                              |
| Account invitation (operator, Supabase) | `template.invite`                    | You have been invited to CloudLedger                       | `{{ .ConfirmationURL }}`, `{{ .Email }}`. The app does not send it; branded in case an operator does.                                                                        |
| Sign-in code                            | `template.magic_link`                | Your CloudLedger sign-in code                              | `{{ .Token }}` (never in the subject), `{{ .Email }}`; code only, no link. Confirms account deletion or a first password for accounts without a password (OD-09).            |
| Password changed                        | `notification.password_changed`      | Your CloudLedger password was changed                      | `{{ .Email }}`; links to `/forgot-password` and Settings → Security                                                                                                          |
| Email address changed                   | `notification.email_changed`         | Your CloudLedger email address was changed                 | `{{ .OldEmail }}`, `{{ .Email }}`; sent to the previous address                                                                                                              |
| Sign-in method linked                   | `notification.identity_linked`       | A sign-in method was added to your CloudLedger account     | `{{ .Provider }}` shown as "Google", "Email and password" or the raw name. **Not sent for automatic linking**, the only kind this app allows (R6-001, see Known limitations) |
| Sign-in method removed                  | `notification.identity_unlinked`     | A sign-in method was removed from your CloudLedger account | `{{ .Provider }}`                                                                                                                                                            |
| Authenticator added                     | `notification.mfa_factor_enrolled`   | An authenticator was added to your CloudLedger account     | `{{ .FactorType }}` shown as "Authenticator app"; no factor secret or name                                                                                                   |
| Authenticator removed                   | `notification.mfa_factor_unenrolled` | An authenticator was removed from your CloudLedger account | `{{ .FactorType }}`                                                                                                                                                          |
| Organization invitation (app)           | `invitationEmail()`                  | Join {organization} on CloudLedger                         | `/invite/{token}`, organization, inviter, role, exact expiry (UTC)                                                                                                           |
| Alert email (app)                       | `notificationEmail()`                | CloudLedger: {alert title}                                 | Link into `/app`, organization, severity                                                                                                                                     |

The only supported type left out is `notification.phone_changed`: phone sign-in is disabled
(`[auth.sms] enabled = false`). Supabase documents no other email types. Supabase Auth has no
emails for new-device sign-ins, failed sign-in attempts or session revocation, so CloudLedger
does not claim to send them.

Every security notification includes a "Didn't make this change?" box with concrete steps: reset
the password, use Sign out everywhere and review authenticators in Settings → Security, and
tell the organization owner or administrator. The email-change notification goes to the
previous address, which can no longer sign in, so it tells the reader to contact the owner or
administrator straight away.

## How templates are built

- `src/lib/email/auth-templates.ts` holds the content of every Supabase Auth email as
  structured blocks.
- `pnpm email:templates` renders them with the shared layout into `supabase/templates/*.html`.
  These files are committed and ignored by Prettier.
- `pnpm email:templates --check` fails if a committed file is out of date. The unit test
  `tests/unit/email/auth-templates.test.ts` does the same check in CI.
- **Expiry wording is derived, not hardcoded.** The generator reads `[auth.email] otp_expiry`
  and `double_confirm_changes` from `supabase/config.toml`, so "expires in 1 hour" and the
  both-addresses rule always match the configuration. Change either setting, regenerate, and
  the test confirms the result.
- **Applying changes locally.**
  - A changed `config.toml` takes effect after `pnpm db:stop && pnpm db:start`, which keeps
    the data.
  - Supabase Auth caches template files, so after regenerating, restart its container:
    `docker restart supabase_auth_cloudledger`.

## Security properties

- **Escaping.** Supabase Auth renders templates with Go `html/template`, which escapes every
  value for its context (text, attribute, URL). `tests/integration/auth-emails.test.ts`
  confirms this on the real stack: an address containing an apostrophe arrives as `&#39;`.
  Static text is HTML-escaped when the files are generated. Application emails escape every
  value (`escapeHtml`), and subjects are reduced to one line (`safeSubject`, which blocks
  header injection).
- **Only allowed variables.** A unit test fails if a template uses a variable outside
  `ALLOWED_ACTIONS`. No template uses `{{ .Data }}` (user metadata, which users can edit),
  `{{ .TokenHash }}` or `{{ .RedirectTo }}`, and `{{ .Token }}` appears only in the
  reauthentication email.
- **Links are not built from user input.**
  - Auth links are `{{ .ConfirmationURL }}`, unchanged. Supabase Auth builds them with the
    token, the type and a `redirect_to` it has checked against `site_url` and
    `additional_redirect_urls`.
  - Other links are fixed paths on `{{ .SiteURL }}`.
  - Application links are built from `NEXT_PUBLIC_APP_URL`.
  - The callback route still restricts `next` to same-site paths (`safeNext`).
  - The integration tests open the sign-up, recovery, email-change and operator-invite links
    and check where they land, that they work once, and that a foreign `redirect_to` is not
    used. Sign-in and reauthentication emails carry codes, which are checked once-only and,
    for the sign-in code, refused after expiry (see [Tests](#tests)).
- **No secrets or extra personal data.**
  - Emails contain the recipient's own address. The email-change emails show both addresses,
    because the change concerns both.
  - Emails never contain a user's name from metadata, an IP address, a factor secret or
    friendly name, a password, or a reauthentication code in the subject.
  - The Mailpit transport never logs message bodies or provider responses.
- **Local-only test transport.** `EMAIL_TRANSPORT=mailpit` refuses any `MAILPIT_URL` other
  than `127.0.0.1`, `localhost` or `[::1]`.

## Production email (not configured yet)

Nothing in this repository configures a production email provider, and no hosted project was
changed. Before production:

1. **Custom SMTP for Supabase Auth (required).**
   - Supabase's built-in sender only delivers to project team members, is heavily
     rate-limited and is not meant for production.
   - Configure a provider (for example Postmark, Amazon SES, Resend or SendGrid) in the
     dashboard (Authentication → Emails → SMTP), or with the Management API: `smtp_host`,
     `smtp_port`, `smtp_user`, `smtp_pass` (from a secret store), `smtp_admin_email`,
     `smtp_sender_name`.
   - Raise `rate_limit_email_sent` to the expected volume.
2. **Templates, subjects and notifications on the hosted project.** Copy each
   `supabase/templates/*.html` file and its subject from `supabase/config.toml` into the
   dashboard (Authentication → Emails → Templates). Alternatively, use the Management API
   (`mailer_subjects_*`, `mailer_templates_*_content`) and enable the notifications
   (`mailer_notifications_*_enabled`). Keep `otp_expiry` and secure email change the same as
   in `config.toml`, or regenerate the templates for the hosted values.
3. **Sender domain.** Send from a dedicated subdomain, such as `no-reply@auth.<your-domain>`,
   kept separate from marketing mail so its reputation stays independent. Set
   `EMAIL_FROM` for the app's own emails to an address on the same verified domain.
4. **DNS records for the sending domain.**
   - **SPF:** a TXT record that authorizes only the provider's servers, for example
     `v=spf1 include:<provider> -all`. There is a 10-DNS-lookup limit.
   - **DKIM:** publish the provider's DKIM public key or keys (CNAME or TXT) and turn on
     signing; use 2048-bit keys where offered.
   - **DMARC:** a TXT record at `_dmarc.<domain>`. Start with
     `v=DMARC1; p=none; rua=mailto:<reports-address>`, monitor the reports, then move to
     `p=quarantine` and finally `p=reject` once SPF and DKIM align.
   - Optionally MTA-STS and TLS-RPT for the receiving domain.
5. **Turn off click and open tracking** with the provider. Tracking rewrites links, which
   breaks the auth links and would add tracking pixels.
6. **App emails.** Implement an `EmailTransport` (SMTP or the provider's API) in
   `src/lib/email/index.ts` and select it with `EMAIL_TRANSPORT`. Only `mailpit`, `file`,
   `console` and `none` exist today.
7. **Site URL and redirects.** Set `site_url` and `additional_redirect_urls` to the production
   origin only, so `{{ .SiteURL }}` links and `redirect_to` checks point at production.
8. **Test before launch.** Use a seed-list check (Gmail, Outlook.com, Microsoft 365, Apple
   iCloud) for delivery, rendering in light and dark mode, and SPF, DKIM and DMARC `pass` in
   the received headers.

## Contact form

`/#contact` on the public site. The browser posts to `/api/contact`; the server checks and sends.
Nothing is stored, and neither the message nor an address is logged.

**Order of the checks** (`src/app/api/contact/route.ts`): same-site JSON only → configuration
complete → at most 10 attempts per visitor and hour → body at most 32 KB → address and message
(10 to 4,000 characters) → Turnstile token verified with Cloudflare (`siteverify`: genuine, unused,
made for the action `contact` and for the host of `NEXT_PUBLIC_APP_URL`) → at most 80 messages a day
in total → delivery. If Cloudflare cannot be reached, nothing is sent.

**The email** is plain text. The sender is `CONTACT_FROM_EMAIL`, an address on a domain of ours; the
visitor's address is only the `Reply-To`, because sending _from_ it would fail SPF and DMARC. The
visitor's address is not verified, and the message says so.

**Local.** With `EMAIL_TRANSPORT=mailpit` the form delivers to Mailpit (http://127.0.0.1:54324) and
uses Cloudflare's public test keys. No real email leaves the computer.

**Production (not configured, no real email has been sent yet).**

1. Create an account at [Resend](https://resend.com) and add a sending domain. Publish the SPF and
   DKIM records it shows, and DMARC as in step 4 above. Wait until the domain is verified.
2. Create an API key with the permission _Sending access_, limited to that domain.
3. Create a Turnstile widget for the production host name. Supabase Auth and the contact form use
   the same widget, so the same secret goes to both places.
4. Set these variables in the secret store of the host, never in Git:

   | Variable                         | Value                                                               |
   | -------------------------------- | ------------------------------------------------------------------- |
   | `CONTACT_EMAIL_PROVIDER`         | `resend`                                                            |
   | `RESEND_API_KEY`                 | The key of step 2 (secret)                                          |
   | `CONTACT_TO_EMAIL`               | The mailbox that receives the messages                              |
   | `CONTACT_FROM_EMAIL`             | For example `CloudLedger <contact@mail.your-domain>`, on the domain |
   | `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Site key of the widget (public; set before the build)               |
   | `TURNSTILE_SECRET_KEY`           | Secret of the same widget (secret)                                  |

   If one is missing, or a Cloudflare test key is used in production, the page says that the form is
   not available and the log names the variable, without its value.

5. Send one message through the form and answer it, to check delivery and `Reply-To`.
6. Name the contact messages, the email provider and Cloudflare in the Privacy Policy.

**Before a domain exists**, Resend accepts `onboarding@resend.dev` as the sender, but only delivers to
the address of the Resend account itself. This is enough for a first real test.

**Limits are per server process.** They are in memory, reset with a restart, and each instance counts
for itself. They use the last `x-forwarded-for` entry, so the host's proxy must write it. With several
instances add a limit in front of the app (for example at the CDN) or move them to the database.

## Known limitations

| Limitation                                                                                                                                                                                                                                                                                                                                                                                                                                       | Effect and mitigation                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Link scanners that open links before the user does (for example Microsoft Defender Safe Links) can use up a one-time `{{ .ConfirmationURL }}`; Supabase documents this.                                                                                                                                                                                                                                                                          | The user sees "link invalid or expired" and requests a new one. Re-investigated in Phase 6 ([AUTH_HARDENING.md](./AUTH_HARDENING.md#investigated-limitations)): the documented fixes (a confirmation page with a button, or entering a code) change the auth flows and remain a later-phase item. |
| Gmail ignores `prefers-color-scheme` and inverts colours itself.                                                                                                                                                                                                                                                                                                                                                                                 | Readable, but not the exact dark palette.                                                                                                                                                                                                                                                         |
| Outlook on Windows ignores `border-radius` and `max-width`.                                                                                                                                                                                                                                                                                                                                                                                      | Square button corners; the 600 px table width attribute keeps the layout.                                                                                                                                                                                                                         |
| Supabase Auth caches template files.                                                                                                                                                                                                                                                                                                                                                                                                             | Restart the Auth container after regenerating locally; hosted templates update when saved.                                                                                                                                                                                                        |
| Rendering was checked in Mailpit and in a browser (desktop, mobile, dark mode), not in real Gmail, Outlook or Apple Mail inboxes.                                                                                                                                                                                                                                                                                                                | Part of the manual checklist and the production seed test.                                                                                                                                                                                                                                        |
| English only.                                                                                                                                                                                                                                                                                                                                                                                                                                    | The app is English only.                                                                                                                                                                                                                                                                          |
| **No email when a sign-in method is linked automatically (R6-001).** Supabase Auth v2.197.0 sends the identity-linked email only for manual linking, which is off (OD-06). Linking happens only automatically (for example Google sign-in with the same verified address), and then no email is sent. The removed email cannot occur: unlinking is not possible. Observed with a local mock OpenID Connect provider (`email-matrix-r6.test.ts`). | The link is recorded in Supabase Auth's audit log and shown in **Settings → Security → Security activity** as "Sign-in method added" (R6). Whether the app should send its own email is an open owner decision. The templates stay configured in case linking is used manually later.             |
| Links in security notices ("Reset your password", Settings → Security) use `{{ .SiteURL }}`, Supabase Auth's `site_url`, not the app's `NEXT_PUBLIC_APP_URL`.                                                                                                                                                                                                                                                                                    | Set both to the app's public origin in production (step 7 above). Locally both are `http://localhost:3000`; CI serves the app on :3100, and the tests read `site_url` from `config.toml`.                                                                                                         |
| Manual checks so far (owner, 2026-12-09): verification, password reset with an authenticator, password-changed, authenticator-added and invitation emails.                                                                                                                                                                                                                                                                                       | The rest of [MANUAL_TESTING.md §7b](./MANUAL_TESTING.md) (resend, reauthentication code, email change, authenticator removed, Google link/unlink, escaping, real clients) is open for the audits.                                                                                                 |
| **Supabase Auth emails are HTML only (A09-001).** They have no `text/plain` alternative part; mail clients that show only plain text, and some filters, handle them worse.                                                                                                                                                                                                                                                                       | Kept by owner decision OD-14. A Send Email hook that sends multipart mail would remove it. The app's own emails (invitations, notifications) have both parts. `email-matrix-r6.test.ts` pins both behaviours in the raw MIME.                                                                     |
| Invitations and alert emails have no production transport yet. The contact form has one, not configured.                                                                                                                                                                                                                                                                                                                                         | Invitations still return the link to the inviter (`emailSent: false`) if sending fails.                                                                                                                                                                                                           |

## Tests

| Test                                                      | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/unit/email/auth-templates.test.ts`                 | All supported types branded. Committed files up to date. Config subjects and paths match. Only allowed variables. No external resources or comments. Safe hrefs. Button and text link. "Didn't make this change?" box. Expiry and email-change wording match config. Code kept out of subjects.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `tests/unit/email/templates.test.ts`                      | Application emails: escaping, one-line subjects, self-contained responsive and dark-aware layout, button and fallback link, exact expiry, text part.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `tests/unit/email/transport.test.ts`                      | Mailpit transport payload; errors never echo the response; non-local URLs refused; sender parsing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `tests/integration/email-matrix-r6.test.ts`               | R6, real delivery to Mailpit with the raw MIME read back: one `From`, one `Subject`, no injected `Cc`/`Bcc`/`Reply-To` header, HTML only for Auth emails and HTML plus text for app emails. Sign-in code: accepted once, replay refused, refused after expiry. Password reset with a foreign `redirect_to` never lands on it. Operator invite link works once. Invitation and notification emails with hostile names, titles and CR/LF. The worker's notification delivery into Mailpit, delivered once. With a local mock OpenID Connect provider (`tests/support/mock-oidc.ts`, `MOCK_OIDC_PORT`, disposable stacks only, not CI), automatic linking keeps the user and memberships, appears in Security activity, and sends no email. |
| `tests/e2e/invitation-email-r6.spec.ts`                   | R6: the real invitation route delivers through the app transport to Mailpit; the organization name is escaped; one-line headers; text part; the emailed accept link opens. CI runs the app with `EMAIL_TRANSPORT=mailpit`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `tests/integration/auth-emails.test.ts`                   | Real delivery to Mailpit. Sign-up link (escaping, expiry, redirect, confirms once). Recovery link. Reauthentication code accepted for a password change, then the password notification. Email change to both addresses, then the previous-address notification. Authenticator added and removed. Invitation through the Mailpit transport.                                                                                                                                                                                                                                                                                                                                                                                              |
| `tests/unit/contact.test.ts`, `tests/e2e/landing.spec.ts` | Contact form: rules, limits, configuration, Turnstile answers, Resend and Mailpit requests (mocked), every refusal of the route; in the browser the form's states and one real delivery to Mailpit with `Reply-To`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
