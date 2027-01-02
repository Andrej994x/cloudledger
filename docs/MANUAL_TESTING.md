# Manual testing checklist

Complements the automated suites ([TESTING.md](./TESTING.md)). Run against a local production
build (`pnpm build && pnpm start`) with the local Supabase stack. Use test accounts on
`@cloudledger.test`; never use real customer data. Record date, commit and result per section.

Legend: ☐ to do · ✅ passed · ❌ failed (link an issue)

## 1. Public site

- ☐ `/` and `/security` render in light and dark at 1440, 1280, 768 and 390 px; no horizontal
  scrolling.
- ☐ Header links scroll to Platform, How it works, Integrations, Security, FAQ and Contact;
  the current
  section is marked and no title hides behind the header.
- ☐ Mobile menu (≤ 1023 px) slides in, links work, it closes after navigation and with Escape.
- ☐ Illustrations move; Tab after _Get Started_ shows _Pause animations_, which stops all of them; with
  "reduce motion" they stand still.
- ☐ Integrations: Azure "Available now"; Amazon Web Services and Google Cloud "Planned"; three logos.
- ☐ Contact form (local): empty and wrong input are explained; a valid message arrives in Mailpit with
  your address as `Reply-To`; "Write another message" shows an empty form.
- ☐ Footer links resolve; no link leaves the site and none points to the source code.
- ☐ View source: canonical URL, Open Graph and Twitter tags; `/robots.txt`, `/sitemap.xml`,
  `/opengraph-image` load.

## 2. Public demo

- ☐ _Explore Live Demo_ opens `/demo` without an account; the tour opens once.
- ☐ Banner shows "Demo Mode — Synthetic Data" on every page.
- ☐ Each of the 19 pages loads with data; switching clients rescopes every page.
- ☐ Change a finding status, a recommendation status, create a budget → reload → still there.
- ☐ _Reset Demo_ → confirmation → changes gone.
- ☐ Creating a client, inviting a member, connecting Azure → "Not available in the public demo".
- ☐ DevTools → Network while browsing: no requests to Supabase, `/api` or `/app`.
- ☐ Map: zoom, pan, minimap, highlight search, select a node → side panel; Relationships table.
- ☐ Inventory: search, every filter, sort, CSV export opens in a spreadsheet without formulas
  being executed.
- ☐ Reports: generate each report type; print preview fits A4/Letter.

## 3. Authentication

- ☐ Sign up → confirmation email in the mail catcher (`http://127.0.0.1:54324`) → link signs in
  → "Email verified" → onboarding. Registration, verification, recovery and invitation details:
  [AUTH_FLOWS.md](./AUTH_FLOWS.md).
- ☐ Sign-up shows live password requirements, strength and confirmation matching; the Terms
  checkbox is required; resend counts down from 60 s.
- ☐ Sign in with a wrong password → generic error; repeated attempts → rate-limit message.
- ☐ Forgot password → email → reset → sign in with the new password.
- ☐ `/app/...` while signed out → `/login?next=...` → after sign-in, back to the requested page.
- ☐ `?next=https://evil.example` is ignored (stays on the app).
- ☐ Sign out from the account menu; back button does not show protected data.

### Account settings (`/app/settings?tab=profile`)

- ☐ Upload a PNG/JPEG/WebP picture → shown in the card and the account menu; replace it; remove
  it (confirmation) → initials. A renamed non-image file and a file over 5 MB are refused.
- ☐ Change the name → toast; the account menu shows the new name.
- ☐ Change email → "Confirmation emails sent" and a pending notice; Mailpit has a message for
  both addresses. First link → "Open the link sent to your other email address…"; second link
  → "Your email address was changed"; sign in with the new address.
- ☐ Change password with a wrong current password → "Your current password is incorrect";
  with the right one → success; sign in with the new password. Requirements, strength meter
  and match status update live.
- ☐ Forgot-password reset still works (recovery is exempt from the current-password check).
- ☐ Google-only account (Google enabled): **Set a password** → **Email me a code** → enter the
  code from Mailpit → set a password → sign in with email and password. A wrong or expired code
  is explained; no "Confirm with Google" button exists (OD-09).
- ☐ **Sign-in methods** is read-only: no Connect or Disconnect buttons (OD-06).
- ☐ Delete account as the only owner of an organization with other members → the dialog lists
  it and links to Members & access; no delete button.
- ☐ Delete account as a sole member: wrong password → error; right password + typed email →
  `/login` "Your account was deleted"; signing in again fails; the organization is gone.
- ☐ Google-only deletion: **Email me a code** → code → "Confirmed with the emailed code" →
  typed email → deleted. A Google sign-in a minute earlier does not enable the delete button.
- ☐ Security notifications in Mailpit: "Your CloudLedger password was changed" after a password
  change or a first password; "…email address was changed" at the old address; "A sign-in
  method was added…" after Google is linked automatically by a same-email Google sign-in.
- ☐ Ended session: sign in in two browsers, delete the account (or **Sign out** with global
  scope) in one; in the other, reload or navigate → `/login` "Your session has ended".
- ☐ Keyboard only and 390 px width, light and dark: every control reachable, dialogs trap
  focus, no horizontal scrolling.

Google flows that need a real Google account (not automated):

- ☐ Sign in with Google using the verified email of an existing email/password account: Google
  appears under Sign-in methods (automatic linking), and the authenticator is still required
  for MFA accounts.
- ☐ Google-only account: set a first password after the emailed code; sign in with it.
- ☐ Google-only account deletion with the emailed code.

## 4. Organizations, clients and members

- ☐ Onboarding: create an organization → lands on Connections.
- ☐ Onboarding: create the demo workspace; only one per user.
- ☐ Create, edit, archive a client; validation messages are specific.
- ☐ Invite a member per role (email arrives in `.email-outbox/` with `EMAIL_TRANSPORT=file`).
- ☐ Accept the invitation with the invited account; another account → "sent to a different
  email address"; reuse → "invalid or has expired".
- ☐ Organization switcher switches data completely.

## Roles and client access

For each role sign in as a member and check what is visible and editable (matrix in
[ROLE_PERMISSIONS.md](./ROLE_PERMISSIONS.md)):

- ☐ **Owner:** everything, including members and credentials.
- ☐ **Administrator:** everything except member management.
- ☐ **Cloud Engineer:** sync now, findings, recommendations, classification; no budgets
  management, no connection management.
- ☐ **Finance:** costs, budgets, reports; Security and Monitoring hidden; direct URL shows "no
  permission", not data.
- ☐ **Security Analyst:** security, monitoring, changes; Costs hidden.
- ☐ **Viewer:** read-only; no edit buttons; direct API writes fail (try from DevTools).
- ☐ **Restricted client access:** member sees only assigned clients everywhere (dashboard
  totals, inventory, costs, search, notifications).
- ☐ The last owner cannot be removed or demoted; nobody can change their own role.

## 5. Azure connection (fixture-free part)

- ☐ Wizard as Viewer/Finance → not allowed. In a demo workspace → explains demo limitation.
- ☐ Invalid GUIDs, empty secret, past expiry date → field errors that clear when corrected.
- ☐ Fake tenant ID → "The directory (tenant) ID was not found."; no connection left behind;
  audit log shows created → deleted; no credential stored.
- ☐ Server logs during submission contain no secret.
- ☐ Consent option disabled when `AZURE_MULTITENANT_*` is not set.
- ☐ Connection details on a real connection: clearing a subscription shows "Excluded", survives
  a reload and adds `connection.subscriptions_selected` to the audit log. Viewers and demo
  connections show the list read-only.

Live Azure steps: [AZURE_CONNECTION_GUIDE.md](./AZURE_CONNECTION_GUIDE.md#live-azure-integration-test-plan).

## 5a. Microsoft Graph connection and Identity (fixture-free part)

- ☐ **Add connection** offers Azure resources, Microsoft Entra ID, or both; next to the form are the three Graph
  permissions, that they are tenant-wide and need admin consent, and **View setup guide**.
- ☐ From a client page, **Add connection** and **Connect Azure** keep that client. Changing the client in the header
  during the steps starts over with empty fields.
- ☐ Leaving after **Verify & connect** starts nothing: the connection says "Connected" or "Awaiting selection". Only **Save & Sync**,
  **Start sync** or **Sync now** queue a job.
- ☐ Invalid ids, empty secret, past expiry date → field errors. No console or network entry contains
  the secret.
- ☐ Without a Graph connection: Identity and the client page say "not connected", and Azure pages look
  as before.
- ☐ Public demo → Identity: one list without permission shows the reason and no number; Horizon Digital
  is not connected; a stale list keeps its date.
- ☐ Finance and Viewer: no Identity in the menu; `/app/identity` says that the role does not include it.

The test with a real application is a separate, approved step:
[plan 7.4](./progress/MICROSOFT_GRAPH_CORE_PLAN.md#74-live-test-plan-later-separate-approval).

## 6. Intelligence pages (demo workspace)

- ☐ Dashboard KPIs match the Costs and Security pages for the same scope.
- ☐ Costs: currency toggle shows one currency at a time; multi-currency totals never summed;
  no forecast shown; "billing data through" date shown.
- ☐ Budgets: create per scope; thresholds; status colours plus text labels.
- ☐ Security: filter by severity/status/client; acknowledge, accept risk with a note, false
  positive; history recorded.
- ☐ Monitoring: health states with icon + label; metric charts have tooltips; the resource
  table lists the latest values.
- ☐ Changes: diff view; deleted resources marked.
- ☐ Recommendations: savings show currency; status changes recorded.
- ☐ Governance: policy results, client override.
- ☐ Action Center: items link to the right page and scope.
- ☐ Notifications: bell count, mark read, preferences.
- ☐ Audit log: entries for the actions above with actor and time; no secrets in metadata.

### Clear data states (C7.3)

In the demo, and in the real workspace where a source could not be read:

- ☐ An unavailable or stale source has one short sentence, no HTTP code. "View details" shows the last attempt, the
  last complete read and Microsoft's own message.
- ☐ No unread source is shown as 0, healthy, protected or successful.
- ☐ Action Center and Monitoring, Alerts: "Resolved in Azure" and "Open for team review" can stand together; closing
  the item changes nothing in Azure.
- ☐ Changes: the row is short; "View details" shows the full values before and after.
- ☐ Governance and Azure RBAC: an id without a known name stays an id, with the reason.
- ☐ Reports: a Microsoft section that could not be loaded is named on the page and on the printed copy.
- ☐ Resource, Configuration: secrets are `[redacted]` or left out.

## 7. Synchronization (with the local worker)

- ☐ `pnpm worker --once` with no jobs exits cleanly.
- ☐ _Sync now_ on a demo connection is refused; on a real connection queues one job even when
  clicked repeatedly.
- ☐ Stop the worker mid-job → after 10 minutes the job is re-queued.

## 7a. Two-step verification and sessions (Phase 4)

Use a phone with **Microsoft Authenticator** and one with **Google Authenticator** (or both
apps on one phone). First run `pnpm check:clock`: both clocks must be within 10 s of internet
time, otherwise every authenticator code is refused (see
[LOCAL_DEVELOPMENT.md](./LOCAL_DEVELOPMENT.md#troubleshooting)). Run it again whenever the time
was changed. Before starting, delete old "CloudLedger" entries in the authenticator apps that
belong to setups you did not finish. Note which account each entry belongs to (the entry shows
the email): the Google account and the email/password owner are separate accounts with
separate authenticators. Design and limits: [MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md).
Outgoing emails appear in the mail catcher (`http://127.0.0.1:54324`).

Setup and sign-in

- ☐ Existing owner without an authenticator signs in → "Set up two-step verification". The
  sidebar and organization pages are not reachable (typing `/app/costs` returns to `/mfa`).
- ☐ Scan the QR code with Microsoft Authenticator → the entry is named "CloudLedger" with the
  account email; enter its code → "Two-step verification is on." → Continue → the app.
- ☐ Mail catcher: "authenticator added" email for that address.
- ☐ Sign out, sign in again → "Two-step verification" asks for a code; a wrong code shows an
  error; the correct one returns to the page originally requested (`?next=`).
- ☐ Google sign-in (account with an authenticator) → after Google, the same code step.
- ☐ Google-only account with an authenticator: Settings → Account → set a first password →
  the Google confirmation returns through the code step, then the password can be set
  (Supabase Auth refuses it from an `aal1` session).
- ☐ Add a second authenticator by typing the **setup key** into Google Authenticator (no QR) in
  Settings → Security → Add authenticator app; both apps' codes work at sign-in (choose the
  authenticator when asked).
- ☐ Copy button copies the setup key; the key and QR disappear after verification.

Roles and access

- ☐ Invite a **Viewer**; they accept, then cannot see any organization data until they have set
  up an authenticator. Repeat for Finance or Engineer.
- ☐ With the publishable key and an `aal1` access token (sign in with the password only, copy
  the token from DevTools before entering the code), query `clients` or `cost_records` → no
  rows; `rpc/current_permissions` → empty.
- ☐ Public demo (`/demo`), registration, email confirmation, password reset and onboarding
  (create an organization) work without an authenticator.
- ☐ A new user creates an organization → is asked to set up an authenticator before the
  connections page appears.

Step-up (sensitive changes)

- ☐ Wait more than 10 minutes after the last code (or sign in and wait), then change a member's
  role → "Confirm it's you" → enter a code → the role changes. Cancel instead → "Not changed".
- ☐ Same for: invite a member, remove a member, make someone an owner, start the Azure wizard's
  service-principal connection (stops before Microsoft with local validation errors if the
  values are fake), replace or revoke a credential, delete a connection.
- ☐ Delete account (as a user with an authenticator): the dialog asks for no password, says the
  deletion is confirmed with the authenticator, and asks for a code when the last one is older
  than 10 minutes.

Sessions and authenticators

- ☐ Sign in from two browsers. Settings → Security lists two sessions, one marked "This
  session", with device and IP.
- ☐ "Sign out other sessions" → the other browser is sent to sign-in on its next navigation;
  its data requests fail immediately.
- ☐ "Sign out everywhere" → this browser goes to `/login` with a notice.
- ☐ Remove the second authenticator → a code from the remaining one may be asked; mail
  catcher shows "authenticator removed". Remove the last authenticator → you are asked to set
  up a new one before organization data is shown again.
- ☐ Security activity shows sign-ins, the authenticator changes and verification attempts, only
  for your own account.

Recovery (no bypass)

- ☐ Forgot password → reset → sign in with the new password → the authenticator is still
  asked for.
- ☐ Lost all authenticators: follow the operator runbook in
  [MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md#account-recovery-no-bypass) on the **local**
  stack (Studio → Authentication → Users → the user → remove factors) → the user is asked to set
  up a new authenticator at the next sign-in and receives the "authenticator removed" email.

## 7b. Branded emails (Phase 5)

Design, inventory and production requirements: [EMAIL.md](./EMAIL.md). All emails arrive in
Mailpit at http://127.0.0.1:54324: Supabase Auth emails always, and the app's own emails when
`.env.local` has `EMAIL_TRANSPORT=mailpit` (restart `pnpm dev` and `pnpm worker` after
changing it). Use a new test address such as `you+p5@example.test`; never a real inbox.

Result (owner, 2026-12-09, local stack, PR #43 at `dd5fe9c`): email verification, password
reset with an authenticator, the password-changed notification, the authenticator-added
notification and the organization invitation passed. The remaining items are open for the
final Claude and Codex audits ([AUTH_SECURITY_AUDIT_SCOPE.md](./AUTH_SECURITY_AUDIT_SCOPE.md)).

For every email below, check:

- The sender is **CloudLedger**, the subject matches the inventory in EMAIL.md, and the logo,
  heading, card and footer are present.
- The rendering in Mailpit's HTML tab looks right at desktop width and at a phone width
  (resize the window, or use Mailpit's device preview), with no images requested (Mailpit's
  HTML Check shows no remote content).
- The plain-text tab is readable, and the link it shows is the same as the button's.
- In dark mode (OS dark theme, Mailpit HTML view) the text stays readable and the card
  turns dark.

Steps:

- ✅ **Email verification.** `/signup` with a new address → "Confirm your email address for
  CloudLedger". The text says "expires in 1 hour". Open the button → `/auth/verified`. Open the
  same link again → "That link is invalid, has expired or was already used".
- ☐ **Resend.** On `/verify-email` choose Resend after 60 s → a second email arrives; only the
  newest link works.
- ☐ **Password reset (account without an authenticator).** `/forgot-password` → "Reset your
  CloudLedger password". The link opens `/reset-password` in the same browser. Opening it in
  another browser explains that the reset must be finished in the browser that asked for it.
  After the reset → "Your CloudLedger password was changed" (✅ this notification, via the
  authenticator reset below).
- ✅ **Password reset with an authenticator (Phase 5 regression).** Register a new address,
  verify it, create a workspace, set up the authenticator, sign out. `/forgot-password` → open
  the newest reset email in the same browser → **Two-step verification** "Enter the code from
  your authenticator app, then choose a new password" (not the reset form, not "expired").
  Before entering the code, open `/reset-password`, `/app` and `/app/settings` in the address
  bar → each returns to the code step. Enter a wrong code → refused. Enter the right code →
  **Choose a new password** → set it → **Password updated** → Continue to CloudLedger opens the
  dashboard. "Your CloudLedger password was changed" arrives. Sign out, sign in with the new
  password → the code is asked for again; the old password is refused.
- ☐ **Expired reset session.** Open a reset link (code verified if asked), then in a second
  browser sign in to the same account and use Settings → Security → **Sign out everywhere**.
  Back in the first browser submit a new password → "Your reset session has expired." →
  **Request a new link** → the reset request form (`/forgot-password`, with the expired message),
  not the dashboard or the code step.
- ☐ **Reauthentication code.** Supabase Auth asks for the code only when the session is older
  than 24 hours, so keep a signed-in browser from the previous day (on a fresh session no code
  is sent; the automated test covers the code path). Settings → Account → change password →
  "Your CloudLedger verification code". The subject has no code, the code is six digits, and
  entering it completes the change → password-changed notification.
- ☐ **Email change.** Settings → Account → change email → the current and the new address both
  receive "Confirm your new CloudLedger email address", each listing both addresses. Open
  both links → the previous address receives "Your CloudLedger email address was changed",
  listing previous and new.
- ✅ **Authenticator added.** Settings → Security → add a backup authenticator → "An
  authenticator was added…" with type "Authenticator app" and no secret, setup key or name.
- ☐ **Authenticator removed.** Remove the backup → "An authenticator was removed…".
- ☐ **Sign-in method linked and removed (needs a real Google account).** Settings → Account →
  Sign-in methods → connect Google → "A sign-in method was added…" naming Google. Disconnect →
  "A sign-in method was removed…".
- ✅ **Organization invitation.** Members → invite a new address → "Join {organization} on
  CloudLedger" in Mailpit, with organization, role and the exact expiry in UTC. Accept from the
  email link.
- ☐ **"Didn't make this change?"** In each security notification, the reset link opens
  `/forgot-password` and the Settings link opens Settings → Security (after sign-in and
  two-step verification).
- ☐ **Escaping.** Create an organization named `<b>Acme</b> & "Co"` and invite someone → the
  email shows the name as literal text, not bold.
- ☐ **Real clients (before production, with the production SMTP provider):** send each email
  to Gmail (web, Android or iOS), Outlook (Windows desktop, web) and Apple Mail (macOS, iOS),
  in light and dark mode → layout, button, code and links work; the received headers show SPF,
  DKIM and DMARC `pass`.

## 7c. Authentication hardening (Phase 6)

Design and limits: [AUTH_HARDENING.md](./AUTH_HARDENING.md). Local stack at
http://localhost:3000 with Cloudflare's test keys: `.env.local` has
`NEXT_PUBLIC_TURNSTILE_SITE_KEY=1x00000000000000000000AA` and the gitignored `supabase/.env` has
`SUPABASE_AUTH_CAPTCHA_SECRET=1x0000000000000000000000000000000AA`. Restart `pnpm dev` after
changing `.env.local`; restart Supabase (`supabase stop` then `supabase start`, data is kept)
after changing `supabase/.env`. Use fresh `@cloudledger.test` accounts for the throttling
checks. Mailpit: http://127.0.0.1:54324.

Result (owner, 2026-12-09, local development stack, PR #44 at `088b720`, Chrome on Windows;
confirmed from the Supabase Auth audit log and `private.security_events`): two sign-ins with
password and authenticator code through the Turnstile check passed (Supabase Auth enforcing
CAPTCHA), and signing out one other session from Settings → Security passed (`session_revoked`
recorded; the signed-out browser's next request was refused with `session_not_found`). Every
other item below is **deferred to Phase 7** and stays open for the final Claude and Codex
audits ([AUTH_SECURITY_AUDIT_SCOPE.md](./AUTH_SECURITY_AUDIT_SCOPE.md)); all of them are
covered by the automated suites (pgTAP `024`, `auth-hardening` integration and E2E specs).

**CAPTCHA**

- ✅ **Sign-in through the invisible check** (owner, 2026-12-09): password and authenticator code
  accepted by Supabase Auth with CAPTCHA enforced.

- ☐ **Invisible check on the other forms** (Phase 7). Open `/signup` and `/forgot-password` →
  the button shows "Running a quick security check…" for a moment, then becomes active; sign-up
  and the reset request work as before. DevTools → Network shows `challenges.cloudflare.com`.
- ☐ **Interactive challenge (Phase 7).** Set the site key to Cloudflare's `3x00000000000000000000FF`
  (forces a visible checkbox), restart `pnpm dev` → a Turnstile checkbox appears; the button
  stays disabled until it is ticked; then sign-in works. Restore `1x…AA`.
- ☐ **Blocked browser (Phase 7).** Site key `2x00000000000000000000AB` (always fails) → "The security check
  could not load…" or "did not pass…" appears and no request is sent. Restore `1x…AA`.
- ☐ **Server enforcement (Phase 7).** Remove `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (the browser then skips the
  widget), restart `pnpm dev`, sign in → refused with "The security check did not pass…".
  Restore it. Also, in a terminal:
  `curl -s -X POST "http://127.0.0.1:54321/auth/v1/token?grant_type=password" -H "apikey: <publishable key>" -H "content-type: application/json" -d '{"email":"a@b.test","password":"x"}'`
  → `"error_code":"captcha_failed"`.
- ☐ **Other forms (Phase 7).** Resend on the "Check your email" screen, "Resend verification email" on
  the sign-in form, and Settings → Profile → Delete account with a password all still work.
- ☐ **Content blocker (Phase 7).** Block `challenges.cloudflare.com` (uBlock or DevTools → Network
  request blocking) → the unavailable message appears; nothing is submitted.

**Brute force and enumeration**

- ☐ **Password pause (Phase 7).** Enter a wrong password 10 times for a test account → each time
  "Email or password is incorrect…". The 11th attempt with the **correct** password shows the
  same message. Compare with an address that has no account → identical message.
- ☐ **Pause ends (Phase 7).** Wait 15 minutes (or, local stack only, in Studio → SQL:
  `update private.security_events set cleared = true where user_id = '<id>'`) → the correct
  password works. "Forgot password" and Google sign-in work during the pause.
- ☐ **Code pause (Phase 7).** Sign in to an account with an authenticator and enter a wrong 6-digit code
  5 times → "That code did not work…". The next code (even correct) → "Too many incorrect codes.
  Code entry is paused for up to 15 minutes…". Reload → still on the code step (not signed
  out). After the pause the newest code works.
- ☐ **Security activity (Phase 7).** Settings → Security → Security activity lists "Failed sign-in
  attempt (wrong password)", "Password sign-in paused…", "Incorrect authenticator code" and
  "Authenticator code entry paused…" for the account; no passwords or codes appear.
- ☐ **Resend/reset answers (Phase 7).** `/forgot-password` for an unknown address and a known one → the
  same confirmation. (Known residual: a second request for a known address within 60 s shows the
  wait time; for an unknown address it does not.)
- ☐ **Invitation limit.** Not practical by hand (30 per hour); covered by pgTAP 024 and the
  integration suite.

**Sessions**

- ✅ **Sign out one session** (owner, 2026-12-09, two browsers): the other session was signed out
  from Settings → Security and its browser was refused at its next request (`session_not_found`).
  Still open (Phase 7): the three-browser variant below, where the third browser must keep
  working.
- ☐ **Sign out one of three sessions (Phase 7).** Sign in as the same user in three browsers (for example Edge,
  Chrome and a private window). Settings → Security → Sessions shows three rows; "This session"
  has no button. Click **Sign out** on one other row → "Session signed out", two rows remain;
  that browser is sent to the sign-in page ("session ended") at its next navigation; the third
  browser keeps working. Security activity shows "A session was signed out".
- ☐ **Lifetime (Phase 7).** Inactivity (12 h) and time-box (7 days) are not practical by hand; they are
  Supabase Auth settings (`[auth.sessions]` in `supabase/config.toml`).

**Headers**

- ☐ (Phase 7) DevTools → Network → the document request for `/login`: `Content-Security-Policy` with
  `'nonce-…' 'strict-dynamic'`, a different nonce on every reload; `Cache-Control: private,
no-store`; `Strict-Transport-Security`. `/auth/callback` and `/invite/…`:
  `Referrer-Policy: no-referrer`. `/api/health`: `Content-Security-Policy: default-src 'none'…`.
- ☐ (Phase 7) DevTools → Console on `/`, `/login`, `/app`, `/app/settings`, `/demo` and the onboarding
  page: no "Content Security Policy" or "Permissions-Policy" errors; theme switching and toasts
  work.
- ☐ (Phase 7) Paste `<img src=x onerror=alert(1)>` into an organization or client name → shown as text
  (React escaping); CSP would block it in any case.

## 8. Accessibility

- ☐ Keyboard only: skip link, sidebar, dialogs (focus trapped and restored), menus, tables,
  map nodes reachable with Tab.
- ☐ Visible focus ring everywhere, in both themes.
- ☐ Screen reader (NVDA or VoiceOver): page titles, landmarks, form labels and errors,
  status/health conveyed by text not colour only.
- ☐ 200 % zoom: no content lost.
- ☐ `prefers-reduced-motion`: no animated transitions.

## 8a. Phones and tablets (C7.1)

The automated responsive suite only emulates devices. On at least one iPhone, one Android phone and one tablet:

- ☐ Upright and sideways: dashboard, inventory, map, costs, a report preview, settings. Nothing is cut, the page
  does not move sideways.
- ☐ Open the menu, choose every group of modules, turn the device while the menu is open.
- ☐ Tap into a field: the page does not zoom in. With the keyboard open, "New budget" can be completed and saved.
- ☐ Scroll a table sideways with a finger; the page behind it stays still.
- ☐ Map: move with one finger, zoom with two, tap a resource and read its details, open and leave full screen.
- ☐ A larger text size set in the system: headings and buttons stay readable.
- ☐ Print a report from the phone: every column is on the paper.

## 9. Security spot checks

- ☐ Response headers on `/` and `/app`: `Content-Security-Policy` (nonce),
  `Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options`,
  `Referrer-Policy`, `Permissions-Policy`; no `X-Powered-By` (details in §7c).
- ☐ Using the publishable key from DevTools, query another organization's tables → no rows.
- ☐ `private.cloud_credentials` not reachable through the API.
- ☐ No TOTP secret, code or token in the browser console, server logs (`next start` output) or
  worker logs after enrolling and verifying.
- ☐ `git log -p | gitleaks` locally (or CI) → no findings.
