# Google sign-in

CloudLedger offers "Continue with Google" on the sign-in and sign-up pages through Supabase
Auth's Google provider. No Google API is called by CloudLedger itself, and only the default
`openid`, `email` and `profile` scopes are requested. There is no offline access.

## Flow (OAuth 2.0 with PKCE)

1. **Start.** The browser client (`@supabase/ssr`) calls
   `signInWithOAuth({ provider: "google" })`. It stores the PKCE code verifier in a cookie
   and sends the browser to Supabase Auth, which forwards it to Google.
   - `redirectTo` is `/auth/callback?next=…&flow=oauth`.
   - `prompt=select_account` lets people with several Google accounts choose one.
2. **Google consent.** Google redirects back to Supabase Auth at
   `<supabase>/auth/v1/callback`. Supabase Auth then redirects to `redirectTo` with a
   one-time `code`, valid for 5 minutes.
3. **Callback.** `/auth/callback` exchanges the code on the server
   (`exchangeCodeForSession`), which sets the session cookies. It then continues to `next`,
   a same-site path only (see `safeNext`).
   - A new user lands on `/app`, which sends them to onboarding.
   - An invited user comes back to `/invite/<token>` and accepts there.
4. **Errors.** Errors reach the callback as `error`/`error_code`.
   - `access_denied` (consent cancelled) shows "Sign-in was cancelled".
   - Anything else, including an expired or replayed code, shows a generic failure message.
   - Provider text such as `error_description` is never displayed.
   - `flow=oauth` is what distinguishes these errors from expired email links, which use the
     same `access_denied` code.
   - If Supabase reports the error in the URL fragment, the sign-in page reads it and then
     clears it.

## Accounts, identity linking and memberships

- **New Google user.** Supabase Auth creates the user. The `on_auth_user_created` trigger
  creates the profile, taking the name from `full_name` or Google's `name` claim.
- **Existing user with the same email.** Supabase Auth's automatic identity linking adds the
  Google identity to the existing user (an `auth.identities` row). There is no second user,
  so organization memberships, roles, client access and RLS scope are unchanged.
  - To prevent pre-account takeover, Supabase Auth removes the user's other unconfirmed
    identities when it links one (per its identity-linking documentation).
- **Manual linking is off** (`enable_manual_linking = false`, OD-06). Supabase Auth answers
  `linkIdentity` and `unlinkIdentity` with 404 `manual_linking_disabled` for every client,
  because its unlink endpoint has no assurance-level or usable-method check (A02-001).
  **Settings → Account → Sign-in methods** is read-only. Google is connected only by the
  automatic same-email linking above, and a sign-in method cannot be removed (Supabase Auth
  has no server-side unlink). See [AUTH_FLOWS.md](./AUTH_FLOWS.md#account-settings).
- **No "confirm with Google".** Google does not document forcing a fresh credential prompt
  (`prompt=login` or `max_age`), and Supabase Auth does not record Google's `auth_time`, so a
  Google round trip cannot prove a fresh authentication (A02-003). Sensitive account actions
  are confirmed with the password, a code emailed to the account address, or the
  authenticator app instead (OD-09).
- **Invitations.** Invitations are matched to the account's email (lower-cased), so an
  invitation sent to a Google address can be accepted after signing in with Google.

## Verification status

Verified end to end locally with a real Google account (Google Cloud consent screen in
Testing mode, 2026-12-08):

- registration, profile creation (Google name), onboarding, and organization creation with
  the Owner role;
- a returning Google sign-in keeps the same user, profile, organizations and roles;
- accepting an invitation through Google Sign-in: the same user gained the invited Viewer
  role in a second organization, kept Owner in their own, and got no duplicate user,
  profile, identity or membership;
- cancellation returns to the sign-in page with "Sign-in was cancelled";
- an email sign-up with an address already used by a Google account is refused
  (`user_already_exists`), with no second account and no password added;
- the client ID and secret appear in no tracked file, git history, build output, log,
  public endpoint or page.

**Pending manual verification before production:** linking a Google sign-in to an
_existing, confirmed email/password account_ with the same email. It needs a second Google
test user and has not been exercised with a real Google account. It relies on Supabase
Auth's automatic identity linking. Locally (R6) the same linking is exercised end to end with
a mock OpenID Connect provider standing in for Google (`tests/integration/email-matrix-r6.test.ts`,
disposable stack): the same user gains the identity, memberships and roles are unchanged, the
event appears in Security activity, and **no email is sent** (R6-001). Google itself is still
unverified (EXT-A02). To verify:

1. Create and confirm an email/password account.
2. Sign in with Google using the same address.
3. Expect the same user, with a `google` identity added and the same organizations and
   roles.

## Local setup

The committed `supabase/config.toml` has `[auth.external.google]` with `enabled = false`
and `env()` references, so CI and fresh clones start without Google credentials. Locally,
the gitignored `supabase/.env` (loaded by the Supabase CLI) turns it on:

```dotenv
SUPABASE_AUTH_EXTERNAL_GOOGLE_ENABLED=true
SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID=<client ID from Google Cloud>
SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET=<client secret from Google Cloud>
```

Then:

1. Set `NEXT_PUBLIC_GOOGLE_LOGIN_ENABLED=true` in `.env.local`. This is not a secret; it
   only activates the button.
2. Restart Supabase. `supabase stop` keeps the data; never use `--no-backup` or
   `db reset` on the developer database.
3. Restart `pnpm dev`.

Google Cloud OAuth client (Web application):

- Authorized JavaScript origin: `http://localhost:3000`
- Authorized redirect URI: `http://127.0.0.1:54321/auth/v1/callback`
- While the consent screen is in _Testing_ mode, only listed test users can sign in.

## Hosted deployments

Enable the Google provider in the Supabase dashboard (Authentication → Providers). Register
the project's own `https://<project>.supabase.co/auth/v1/callback` with Google, add the
site's `/auth/callback` to the redirect allow list, and set
`NEXT_PUBLIC_GOOGLE_LOGIN_ENABLED=true` for the build. Without the flag the button stays
visible but inactive, marked "Soon".

## Tests

- `tests/unit/auth-callback.test.ts`: code exchange, cancellation, provider errors, failed
  exchange, `next` safety, and email links unchanged.
- `tests/unit/components/google-button.test.tsx`:
  - inactive vs active button;
  - PKCE start with `next`;
  - double-click, error and Back-button recovery;
  - fragment errors;
  - Microsoft stays hidden.
- `tests/unit/oauth-config.test.ts`: no credentials in the committed config, provider off by
  default, redirect allow list, `supabase/.env` gitignored.
- `supabase/tests/database/019_oauth_profile.test.sql`: Google profile names, and linking
  keeping the user, profile and memberships; invitation acceptance by a Google user
  (single use, wrong account refused, no duplicate membership).
