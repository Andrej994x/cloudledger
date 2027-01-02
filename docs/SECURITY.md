# Security

CloudLedger holds read access to other organizations' cloud tenants, so its security model
is built around three guarantees:

1. **Read-only cloud access.** Nothing in CloudLedger can create, change or delete a cloud
   resource.
2. **Tenant isolation in the database.** A user can only ever read or change data of
   organizations and clients they belong to, whatever the client code does.
3. **Credentials never leave the server in plaintext.** Secrets are encrypted at rest, never
   logged, never returned to a browser.

This document describes how each guarantee is implemented and tested. Reporting a
vulnerability: open a GitHub security advisory on the repository (do not file a public
issue).

> CloudLedger has **not** been externally audited or certified. Everything below is a
> design property you can verify in the source and the test suites.
>
> The public summary is the `/security` page; how these controls relate to ISO/IEC 27001, 27017,
> 27018, OWASP ASVS and the GDPR, and what may be claimed, is in
> [SECURITY_STANDARDS_MAPPING.md](./SECURITY_STANDARDS_MAPPING.md).

## 1. Read-only cloud access

- All Azure Resource Manager traffic goes through `ArmTransport`
  (`src/lib/cloud/providers/azure/transport.ts`). `assertReadOnly()` runs **before** every
  request and rejects:
  - any origin other than `https://management.azure.com`;
  - any method other than `GET`, except `POST` to the two documented query endpoints
    (`Microsoft.ResourceGraph/resources` and `Microsoft.CostManagement/query`), which are read
    operations.
- The connection wizard asks only for **Reader** (required) and, if cost data stays unavailable
  with Reader alone, **Cost Management Reader** (optional), disclosing that the latter also
  grants `Microsoft.Support/*` (support tickets). It never suggests Monitoring Reader or
  Security Reader, which include non-read actions Reader does not need (F-25; role facts in
  `src/lib/domain/azure-roles.ts`, sources in
  [AZURE_CONNECTION_GUIDE.md](./AZURE_CONNECTION_GUIDE.md#what-each-built-in-role-actually-grants-f-25)).
  It explicitly tells the user never to grant Contributor or Owner, so the guarantee also
  holds independently of CloudLedger's code.
- **Microsoft Graph** has its own transport, `GraphTransport`
  (`src/lib/cloud/providers/graph/transport.ts`); `ArmTransport` stays limited to Azure Resource
  Manager (PC-15 in [PRODUCT_CONTRACT.md](./PRODUCT_CONTRACT.md)). It has no function that sends an
  arbitrary request. Before every request, Microsoft's paging links included, it refuses:
  - any method other than `GET`, any origin other than `https://graph.microsoft.com`, and redirects;
  - any path other than four v1.0 lists (users, groups, applications, service principals), the owners,
    members, federated credentials and `appRoleAssignments` of one of their objects, and one service
    principal by its id;
  - any `$select` or `$expand` other than CloudLedger's own, and any other query parameter.
- **An application that can change something is refused (GR-10).** The application permissions Microsoft
  returns are compared with its published reference before the connection is stored and in every
  synchronization. Entra directory roles, Azure roles, ownership and delegated permissions are not
  visible to this check, and the interface says so. A finding stays until a later check shows that the
  permission is gone; a check that cannot be made does not clear it
  ([guide](./ENTRA_CONNECTION_GUIDE.md#what-cloudledger-can-and-cannot-check-about-the-application-gr-10)).
- Configuration evidence for the security rules (SQL firewall and auditing, App Service
  configuration, diagnostic settings, backup items) is read with `GET` through the same
  transport (`AzureReader.armGet` / `armList`), plus one Resource Graph query
  (`src/lib/cloud/providers/azure/security-evidence.ts`).
- Tests: `tests/unit/graph/transport.test.ts` and `tests/unit/graph/permissions.test.ts` (Microsoft
  Graph), `tests/unit/azure-transport.test.ts` (blocked methods, blocked origins, allowed query
  POSTs), `tests/unit/azure-evidence-client.test.ts` (evidence reads are GET-only, at the
  documented paths and API versions, with complete paging).

### Microsoft security data

CloudLedger does not evaluate security configuration itself (V1 product contract,
[PRODUCT_CONTRACT.md](./PRODUCT_CONTRACT.md)). It shows Microsoft Defender for Cloud
assessments and Microsoft Secure Score as Microsoft returns them, attributed and unchanged,
with the customer's workflow beside them. The former CloudLedger checks and posture score are
retired; their findings are archived history and are never shown as current or as Microsoft
findings.

## 2. Tenant isolation and authorization

```mermaid
flowchart LR
  U["User JWT"] --> PG["PostgREST"]
  PG --> RLS{"RLS policy"}
  RLS -->|private.has_permission / can_access_client| OK["Rows of permitted<br/>organizations & clients"]
  RLS -->|otherwise| NO["No rows / error"]
```

- **Every** table in `public` has RLS enabled and explicit grants; there are no implicit
  `anon` privileges. `private` is not exposed through the API.
- Policies call `security definer` helpers in the `private` schema (`has_permission`,
  `can_access_client`, `can_view_client`, `accessible_client_ids`) that check
  `organization_members` (role, client access mode) and `client_members`.
- **Two-step verification is part of every permission check.** The helpers also require
  `private.mfa_satisfied(org)`: an `aal2` token for any organization with real cloud data
  (demo organizations excepted). An `aal1` session of any role — Viewer included — reads
  nothing and changes nothing; sensitive changes additionally need a TOTP verification within
  10 minutes. See [MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md).
- **An open page drops what it loaded when access is taken away** (`src/features/live`). It asks for
  the member's own role, clients and membership at least every 30 seconds while visible; then it
  clears the page, its dialogs and the browser's memory, and it hides everything when access could
  not be confirmed for 5 minutes. This limits how long loaded data stays on a screen. It is not
  authorization: that is the row level security above
  ([how it works and its limits](./progress/UI_UX_BACKLOG.md#application-wide-task-data-already-on-an-open-page-cx-j-01)).
- The permission matrix lives in SQL (`private.role_permissions`); the TypeScript copy
  (`src/lib/permissions`) only drives the UI. `tests/integration/permissions.test.ts` proves
  the two are identical. See [ROLE_PERMISSIONS.md](./ROLE_PERMISSIONS.md).
- Triggers protect invariants that policies cannot express: no changing a row's organization
  (`forbid_tenant_change`), no removing or demoting the last owner (`guard_membership_change`, serialized per
  organization with a transaction-scoped advisory lock so concurrent removals cannot both
  pass),
  no credentials for synthetic connections, connection mode consistency.
- The secret-key (admin) client (`src/lib/supabase/admin.ts`) is used only by the sync
  worker, the credential vault, demo-workspace seeding and a few post-authorization updates.
  Each call site first verifies the caller's permission through the database (for example
  `can_manage_connection`) and scopes the admin query by the verified IDs.
- Tests:
  - `tests/integration/rls.test.ts` — cross-tenant reads and writes with real user JWTs for
    every table, restricted client access, role escalation attempts.
  - `supabase/tests/database/001_security_invariants.test.sql` (pgTAP) — RLS enabled
    everywhere, no `anon` table or function privileges, nothing in `private` granted to client
    roles, clients cannot write the audit log, every security-definer function pins its
    `search_path`, worker and credential functions are not executable by client roles.
  - `supabase/tests/database/018_private_function_grants.test.sql` (pgTAP) — no function in
    `private` is executable by PUBLIC or `anon`; every `private` function an RLS policy calls
    stays executable by `authenticated`; the settings CHECK constraint still works for owners.
  - `tests/integration/audit-access.test.ts` — the audit log through the Data API with members limited to
    some clients: by id, filter, count and file; a deleted client, another organization, no second factor;
    and no other table with a client is readable without a check of the client.
  - `tests/integration/connections.test.ts`, `clients.test.ts`, `sync-engine.test.ts`
    (tenant scoping of the worker).
  - `tests/integration/authorization-matrix-r3.test.ts` (R3b) — builds the table list from
    the catalog, so a new table with organization data fails the test until it has a fixture.
    For each table and each of the six roles it checks with real JWTs that another
    organization's rows cannot be read, changed, deleted or inserted. It also checks that a
    row in the caller's own organization cannot reference another organization's rows. The
    refusals must come from RLS (`42501`) or a tenant-scoped foreign key (`23503`), never
    from an unrelated constraint.

### Directory data (Microsoft Graph Core)

`directory_objects` and `directory_credentials` hold personal data of a customer's whole tenant. `directory_links`,
`directory_link_reads`, `directory_api_permissions`, `directory_changes` and `directory_read_results` hold ids, permissions,
dates and numbers, and are protected in the same way.

- **Read:** only with `identity.view` and access to the client, by row-level security. The functions the
  pages use (all `directory_*` functions) run with the caller's rights, so a manipulated id returns nothing.
- **Numbers of a directory are information of the directory (C-16).** A synchronization job is readable with
  `connections.view`, so a trigger moves the numbers per list from the job to `directory_read_results`, and its
  events need `identity.view`. State and reason of a failure stay with the job. The details of a connection ask for
  the numbers only when the reader has `identity.view`; everybody else reads "No access" there.
- **Notifications follow today's access (L-07).** Each carries the permission it was sent under. Whoever loses the
  client or the permission no longer reads its title, text or link, also not through the Data API.
- **History** holds no name, address or profile value of a person; a constraint refuses the name of a user.
- **Write:** only a leased `identity` job, and only rows of its own connection, organization, client and
  tenant (`private.enforce_directory_row`, `private.enforce_sync_lease`). An Azure job cannot write
  them, and an identity job cannot write Azure data. Relations, reads and history are written only by
  `sync_commit_directory` and `sync_commit_directory_links`; not even the server key can write them directly.
- **Names in Azure role assignments** need the same organization, client, tenant, principal type and
  object id. The same object id in another tenant never matches.
- **One application for both services only by choice (GR-11):** within an organization the database refuses
  the same application for the Azure and the Microsoft Graph connection of one tenant (`CLG01`), unless
  both belong to one client and were connected as one App Registration. An administrator limited to some
  clients can learn from this refusal that a tenant and application pair is in use somewhere in the
  organization. It needs both exact ids and names no client.
- **A shared application is one identity.** Whoever obtains its secret can use the Azure role and read the
  directory of the whole tenant. CloudLedger stores two sealed copies, one for each connection, so that the
  two can be disconnected, read and fail separately. **This is independence inside CloudLedger, not
  isolation of the identity**, and the interface says so before the choice. Two applications separate the
  two.
- **The two copies change together** (`replace_shared_credential`), one change at a time for each
  application. Replacing only one is refused (`CLG02`), so no copy keeps an old secret unnoticed,
  and so is a replacement that was checked before another one was stored.
- **Using the stored secret again** is the only case in which a request of a signed-in user opens a stored
  credential. `get_shareable_credential` is callable by the server only, needs a live session with a second
  factor and the right to manage that connection, and locks both. The secret stays in the server's
  memory, is sent only to Microsoft Entra ID and is stored sealed for the other connection. Tenant,
  application, client and organization are taken from the existing connection, never from the request.
- **A shared tenant is never confirmed for a hidden client:** the warning before connecting is built from
  rows the caller can read. An administrator limited to some clients gets the same note for every
  tenant, so tenant ids cannot be tried out to find the tenants of other clients (CX-B-01).
- **Logs, job events and the audit log** contain statuses, allowlisted codes and counts, never a name, an
  address, a token or a secret. Secret hints, keys and thumbprints are dropped while parsing.
- Tests: `supabase/tests/database/035_microsoft_graph_core.test.sql`, `036_shared_application.test.sql`,
  `039_directory_relations_history.test.sql`, `tests/integration/graph-relations.test.ts`,
  `tests/integration/shared-application.test.ts`,
  `tests/integration/graph-identity.test.ts`, `tests/integration/graph-tenant-notice.test.ts`,
  `tests/integration/authorization-matrix-r3.test.ts`, `tests/isolated/graph.acceptance.test.ts`.

### Secret-key call sites and live sessions (R3)

Every server path that uses the secret-key client, or contacts Azure, for a signed-in user
first confirms that the database still considers the session live. A session that ended
(sign-out, deletion, an email change, the maximum age) cannot finish a privileged step it
began earlier. The review covered every `createAdminClient()` call (2026-12-10):

| Call site                                                                                 | Session check                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connectServicePrincipal`, `replaceConnectionSecret`                                      | `getLiveSession` before any Azure contact; the credential is written by the user-scoped transactional RPC                                                                                                                             |
| `connectMicrosoftGraph`, `replaceGraphSecret`                                             | `getLiveSession` before any contact with Microsoft; the credential is written by the user-scoped transactional RPC                                                                                                                    |
| `connectSharedApplication`, `connectWithStoredApplication`, `replaceSharedSecret` (GR-11) | `getLiveSession` before any contact with Microsoft; credentials are written by the user-scoped transactional RPCs, which ask for the recent second factor again                                                                       |
| `loadShareableCredential` (GR-11)                                                         | called only by the first two actions above after `getLiveSession`; `get_shareable_credential` locks the live aal2 session and re-checks that the actor may manage this connection; the opened secret is never returned to the browser |
| `recordGraphCheck`                                                                        | runs only after a user-scoped write succeeded; `record_connection_check` and `record_permission_check` re-check that the actor may manage the connection                                                                              |
| `startAzureConsent`, consent sign-in and callback routes                                  | `getLiveSession` (aal2); every service-role consent step calls `private.lock_live_session` with the session that started the transaction, row locked                                                                                  |
| `recordConnectionCheck`                                                                   | runs only after a user-scoped write succeeded; the database re-checks that the actor may manage the connection                                                                                                                        |
| `provisionDemoWorkspace`                                                                  | `getLiveSession` before seeding; the target is re-validated as a demo organization owned by the caller                                                                                                                                |
| `resetDemoWorkspace`                                                                      | no secret key: `public.reset_demo_workspace` runs as the user and locks the live session                                                                                                                                              |
| `uploadAvatar` (R4)                                                                       | `getLiveSession` first; the object goes only into the verified user's own folder after server-side re-encoding; the profile is then updated with the user's session, and the object is removed again if that fails                    |
| `loadCredential`, `checkCredentials`, `rotateCredentials` (`rotation.ts`)                 | worker and operator only; never reachable from a user request                                                                                                                                                                         |

Tests: `tests/unit/consent-routes.test.ts`, `tests/unit/credential-actions.test.ts`,
`tests/integration/consent-binding.test.ts`, `tests/integration/session-termination-r3.test.ts`,
`supabase/tests/database/027_privileged_sessions.test.sql`.

## 3. Credential handling

```mermaid
sequenceDiagram
  participant B as Browser
  participant SA as Server Action
  participant AZ as Microsoft Entra / ARM
  participant DB as Supabase
  B->>SA: tenant ID, application ID, client secret (HTTPS)
  SA->>DB: check_rate_limit, can_create_connection (user session)
  SA->>AZ: token request + list subscriptions (read-only)
  alt access verified
    SA->>SA: AES-256-GCM encrypt (AAD = new connection id)
    SA->>DB: create_service_principal_connection (user session, one transaction)
    Note over DB: re-checks connections.manage for auth.uid() holding the membership rows,<br/>inserts connection + credential + audit event, or nothing
    SA-->>B: connected (secret is never returned)
  else failed
    SA-->>B: actionable error (no secret echoed); nothing was stored
  end
```

- **Encryption:** AES-256-GCM (`src/lib/encryption/cipher.ts`), a fresh 96-bit IV per
  encryption, 128-bit tag, and additional authenticated data bound to the connection ID — a
  ciphertext copied to another connection fails to decrypt.
- **Key versioning and rotation:** `CREDENTIAL_ENCRYPTION_KEYS="1:<b64>,2:<b64>"` with
  `CREDENTIAL_ENCRYPTION_KEY_VERSION` selecting the key for new ciphertext.
  `pnpm credentials:rotate` (`src/lib/encryption/rotation.ts`) re-encrypts every credential that
  uses an older version, however many there are. Each write is a compare-and-swap on the
  credential's revision (`rotate_connection_credential`): a credential replaced or revoked
  meanwhile is skipped, never overwritten or re-created. A new envelope is opened again before it
  replaces the old one, a credential never goes back to an older key, and the rotation is called
  complete only after every stored credential was read back and opened with the current key, and a
  second reading found the same revisions. It starts only with the check value of the key that the
  application uses, so that a host with another key under the same number cannot rotate.
  Procedure, recovery and removal of the old key:
  [CREDENTIAL_KEY_ROTATION.md](./CREDENTIAL_KEY_ROTATION.md).
- **Storage:** only in `private.cloud_credentials`, which `anon` and `authenticated` cannot
  read. Credential changes (`create_service_principal_connection`,
  `replace_connection_credential`, `revoke_connection_access`) are SECURITY DEFINER functions
  called with the user's own session; each re-checks `connections.manage` for `auth.uid()` in
  the same transaction as the write while holding the caller's membership and client-grant
  rows `FOR SHARE`, so a member removed or downgraded before the write commits cannot complete
  it. Revocation also disables the connection and cancels its queued and running syncs in the
  same transaction. Reading, listing and rotating credentials are `service_role` only.
- **Lifetime of plaintext:** in memory for the duration of one Server Action or one sync job.
- **Connect-time capability check (G-02):** after sign-in succeeds, the same in-memory
  credential makes one read-only request per capability (Resource Graph and Cost Management
  query endpoints, Activity Log and metric definitions `GET`s), through the read-only
  transport. The result is stored by `record_connection_check`, which is `service_role` only
  and re-checks the actor's `connections.manage` with the connection row locked. The recorder
  (`src/server/connection-check.ts`) is `server-only` and deliberately not in a `"use server"`
  file, so it can never be called from the browser; entries must be marked
  `connection_check` and can never replace a synchronization result.
- **The list of subscriptions (2026-12-26):** what Azure returned to the credential that was just checked is stored by
  `record_connection_subscriptions`, under the same rules: `service_role` only, the actor's right checked again with the
  connection locked, every entry validated. It never selects a subscription. Which ones are read is decided by
  `choose_subscriptions` with the member's own session and `can_manage_connection`; the member can decide only about
  subscriptions they were shown, and only while they are as shown: a change by somebody else in between refuses the
  whole choice (`CL003`), and so does a running read. Members have no direct update right on `is_selected`. No writer, the worker included, can select a new one by leaving the decision out: a
  trigger decides.
- **Never logged:** `logging.serverFunctions` is disabled in `next.config.ts` because Next.js
  development logs Server Function arguments by default (which would include the secret).
  Error messages returned to the browser are mapped from Entra error codes and never include
  submitted values.
- **Credential forms (F-401):** sign-in, sign-up, password reset and the client-secret forms
  use `CredentialForm` (`src/components/shared/credential-form.tsx`): `method="post"`, and
  every control stays disabled until the client handler is hydrated, so native, pre-hydration
  or script-less submission can never put a password or secret into a URL. Sign-in and sign-up
  render client-side only and show a no-JavaScript notice instead.
- **Error redaction (F-240):** provider error text, database error text and exception objects
  are never logged, persisted (job events, error summaries, connection status, notifications)
  or returned. `src/lib/errors/safe.ts` reduces them to the HTTP status, an allowlisted Azure
  error code, a SQLSTATE/PostgREST code or an exception class name; jobs and connections are
  correlated by id.
- **Provider configuration (C7.3):** a resource's stored properties and Microsoft's recorded change
  values pass through `src/lib/domain/redact.ts` before they are cut to length and stored, and again
  when they are shown or exported. Properties with a secret-like name are left out. Secrets inside
  other values become `[redacted]`: name/value pairs, objects and arrays, URL parameters (SAS `sig`,
  function `code`) and `user:password@`, connection strings, JSON or XML inside a string, command
  lines, bearer tokens and private keys. The rule works on names and known shapes: a secret under a
  harmless name and without such a shape cannot be recognized. Rows stored earlier are cleaned when
  shown, and get the stronger rule in the database with the next inventory read.
- **Worker console log (C1, CX-C1-R-03):** the sync engine forwards only lines built from fixed
  words, capability names, statuses, error classes and engine-made times; resource,
  subscription and tenant names and all message text stay in the tenant's job events (RLS).
- **CI failure artifact (C1, CX-C1-R-02, CX-C1-R2-02):** `scripts/ci/service-log-digest.mjs`
  copies nothing from the log, neither text nor values that merely have the right format.
  Each error, warning or HTTP 5xx event of the CI stack's Auth, database and REST services is
  rebuilt from values chosen from finite lists approved in the script: level, a standard HTTP
  status, method, a path made of API words and the migrations' table, view and function names
  (other segments become `:uuid`, `:n` or `:x`), a known SQLSTATE (else `other`) and a fixed
  message class (else `other`), plus Docker's own timestamp to the second when it lies within
  an hour of the digest. Request ids and every other identifier are dropped. The residual
  information is which approved values occurred, when, and how many lines were kept and
  dropped. Kept 3 days.
- **Integration-test isolation (C1-17, CX-C1-R2-05, CX-C1-R3-02):** integration tests run
  only against a database labelled disposable with the random token the test run holds
  (`tests/integration/disposable-guard.ts`); the label is written only by
  `scripts/test-stack.mjs` on its own stack and by CI on its ephemeral stack. The REST API the
  tests call must serve that same database: a random value the labelled database holds (one
  row, written through the database connection) must come back through the API
  (`tests/integration/setup.ts`); ports are checked as well but are not the proof.
  `scripts/test-stack.mjs` refuses the repository, any folder containing it or inside it
  (except `.test-stack`), links to them, a non-empty folder it did not create (ownership
  marker), a stack folder that contains any symbolic link or junction, and the developer
  stack's project id. Every path it writes, replaces or removes is checked immediately before
  use (inside the folder, no part of it and nothing below it a link). `run` and `reset`
  identify the running stack (`supabase status` for that folder, on the offset local ports)
  before anything is copied into the folder or the database is reset or labelled; `up` starts
  a stack in a folder it has just checked and identifies it before labelling. These checks
  prevent mistakes and redirection on a developer machine; they are not a defence against a
  hostile local user changing the folder while the script runs.
- **Synchronization state (C1, CX-C1-R2-03):** `connection_sync_states` runs with the caller's
  rights (row-level security) and is not callable anonymously; `sync_retry_superseded` and the
  obligation helpers are for the worker only; `finish_seq` is numbered per organization, so it
  reveals nothing about other tenants' activity.
- **Session refresh (O-02):** the proxy copies rotated session cookies and Supabase's cache
  headers onto every response it builds itself, including redirects.
- **Revocation:** _Revoke credential_ deletes the ciphertext and disables the connection;
  _Replace secret_ verifies the new secret against Azure before storing it.
- **Multi-tenant consent (F-155):** the CloudLedger operator's own application credentials
  (`AZURE_MULTITENANT_*`) are server-only environment variables. The admin-consent response's
  `tenant`/`admin_consent` values are unsigned and are never trusted
  ([Microsoft](https://learn.microsoft.com/en-us/entra/identity-platform/v2-admin-consent)).
  Instead a one-time server-side transaction (`private.azure_consent_transactions`; only
  SHA-256 hashes of the `state` and `nonce` are stored; 15 minutes; bound to the CloudLedger
  user) drives: (1) Microsoft sign-in with the authorization-code flow + PKCE (S256) — the
  server redeems the code and validates the ID token with `jose` (RS256 signature from
  Microsoft's `/discovery/v2.0/keys`, issuer `https://login.microsoftonline.com/{tid}/v2.0`,
  audience, nonce, `exp`/`nbf`), refuses personal accounts, and reads with the user's own
  delegated token the subscriptions they can see in `tid`; (2) admin consent for that tenant
  only; (3) binding in one database transaction that consumes the request, re-checks
  `connections.manage`, takes the tenant from the transaction and requires every subscription
  the shared application can read to be readable by the verifying user. The `state` cookie is
  `HttpOnly`, `SameSite=Lax`, path-scoped and compared in constant time; it also carries the
  PKCE verifier. Unverified consent connections are never synchronized (worker guard on
  `consent_verified_at`). The delegated token and the ID token are used in memory only.
- Tests: `tests/unit/encryption.test.ts` (round trip, tampering, wrong AAD, unknown key
  version, rotation), `tests/integration/connections.test.ts`, pgTAP grant checks.

## 4. Application security controls

| Control               | Implementation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication        | Supabase Auth (email + password with confirmation; optional Google sign-in, see [GOOGLE_SIGN_IN.md](./GOOGLE_SIGN_IN.md); optional Microsoft sign-in). Passwords of 16–72 UTF-8 bytes with upper, lower and digits on every password flow (OD-04), mirrored in the browser and tested for drift; sign-in, sign-up, resend and reset show the same screen whether or not an account exists, but Supabase Auth still exposes residual signals at its API (timing, per-address intervals and, for sign-up, the response body; [AUTH_FLOWS.md](./AUTH_FLOWS.md), [AUTH_HARDENING.md](./AUTH_HARDENING.md#account-enumeration)) |
| Session handling      | `@supabase/ssr` cookies (`SameSite=Lax`, `Secure` on HTTPS), refreshed by `src/proxy.ts` on session routes only. Users list their sessions and sign out one session, other sessions or everywhere (Settings → Security); ended and downgraded sessions are refused by `public.check_request()` and the Storage policies; 7-day maximum session age enforced by the database on every plan (OD-07); Supabase Auth's 7-day time-box and 12-hour inactivity limit (`[auth.sessions]`) where the plan provides them                                                                                                            |
| Two-step verification | TOTP (Supabase Auth MFA) required for real organization data, enforced in RLS, RPCs, triggers and Storage policies; step-up (code within 10 minutes) for connections, credentials, roles, members, invitations, authenticators and account deletion; no bypass, recovery through a second authenticator or an operator runbook ([MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md))                                                                                                                                                                                                                                              |
| Bot protection        | Cloudflare Turnstile on sign-up, sign-in, password reset, verification resend and password re-entry; Supabase Auth verifies every token on the server and refuses requests without one (`captcha_failed`) ([AUTH_HARDENING.md](./AUTH_HARDENING.md#captcha-cloudflare-turnstile)); the public contact form verifies its token itself before sending, limits requests in memory per server process and stores nothing ([EMAIL.md](./EMAIL.md#contact-form))                                                                                                                                                                 |
| Security monitoring   | Wrong passwords and codes, pauses, rate-limit hits and session revocations in `private.security_events` (no secrets, IPs or addresses; 90-day retention), shown to the account holder in Security activity; CAPTCHA and Auth rate-limit refusals in Supabase Auth logs                                                                                                                                                                                                                                                                                                                                                     |
| Emails                | One self-contained layout for Supabase Auth and app emails: no images, scripts, external resources or tracking; Supabase Auth escapes template values (Go `html/template`, verified on the real stack); app emails escape every value and keep subjects on one line; templates use only allow-listed variables, never user metadata; links are Supabase's own `ConfirmationURL` or fixed paths; every security notification says what to do if the change was not the recipient's ([EMAIL.md](./EMAIL.md))                                                                                                                 |
| Open redirects        | `safeNext()` accepts only same-origin relative paths (`tests/unit/safe-next.test.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Rate limiting         | Database-backed, shared by every app instance: credential validation 15/hour, invitations 30 per inviter and 100 per organization per hour (trigger, every insert path), invitation acceptance 20/hour; per-account pause after 10 wrong passwords or 5 wrong authenticator codes in 15 minutes (Auth Hooks); Supabase Auth limits sign-in per IP and email sending (one verification or reset email per address per 60 s). Details: [AUTH_HARDENING.md](./AUTH_HARDENING.md#rate-limiting-and-brute-force-protection)                                                                                                     |
| Invitations           | Random token, only its SHA-256 is stored; the hash column is not selectable by clients; single use; expiry; email must match the signed-in account; outcomes (expired, revoked, used, wrong account) are reported only to a signed-in caller holding the token, and never reveal another account's workspace                                                                                                                                                                                                                                                                                                               |
| Audit log             | Triggers and the operations themselves (credential, consent and report functions) record membership, roles, connections, monitored subscriptions, credentials, settings and exports with actor and time; no caller-chosen events; append-only for clients; a member limited to some clients reads only their entries (row policy, migration `20261230000100`)                                                                                                                                                                                                                                                              |
| Security headers      | Per-request nonce Content-Security-Policy with `strict-dynamic` (`src/proxy.ts`); HSTS; `X-Content-Type-Options`, `X-Frame-Options: DENY` with `frame-ancestors 'none'`, `Referrer-Policy` (`no-referrer` on token-bearing pages), `Permissions-Policy`, `Cross-Origin-Opener-Policy`; `no-store` on session pages and APIs; `X-Powered-By` removed ([AUTH_HARDENING.md](./AUTH_HARDENING.md#security-headers-cookies-and-csrf))                                                                                                                                                                                           |
| Input validation      | Zod schemas on every form and Server Action (`src/lib/validation`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| CSV injection         | Text cells starting with `= + - @`, their full-width/small-form variants, or tab/CR/LF — also after leading whitespace — are prefixed with `'` (`src/lib/domain/csv.ts`, unit-tested, F-241). Intended for Microsoft Excel, LibreOffice Calc and Google Sheets; behaviour in those applications (including save and reopen) is an owner-run check that has not been performed                                                                                                                                                                                                                                              |
| Secret scanning       | Gitleaks in CI on every push and pull request; dependency audit (`pnpm audit`) in CI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Public demo isolation | Browser-only, no Supabase client, verified by E2E (`tests/e2e/demo.spec.ts`) — see [DEMO_MODE.md](./DEMO_MODE.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## 5. Data minimization and retention

- Activity-log events and metrics keep only the fields CloudLedger displays.
- Worker maintenance deletes metrics, changes, sync events and notifications older than the
  organization's configured retention, directory data after 30 days, and provider activity and
  security events after 90 days, in turns that cannot block each other
  ([how](./DATABASE.md#retention)). See [PRIVACY.md](./PRIVACY.md).

## 6. Known gaps

See [KNOWN_LIMITATIONS.md](./KNOWN_LIMITATIONS.md). Security-relevant items:

- **Authentication hardening (Phase 6).** CAPTCHA, per-account throttling, nonce CSP and
  per-session sign-out are in place ([AUTH_HARDENING.md](./AUTH_HARDENING.md)). Leaked-password
  protection, session limits and the throttling hooks depend on paid Supabase plans in
  production; Supabase Auth still reveals existing addresses through its 60-second
  per-address email limit (a second request in that time), mitigated by CAPTCHA.
- **Two-step verification (Phase 4).** TOTP is mandatory for every role with access to real
  cloud data and enforced in the database (`private.mfa_satisfied`, step-up
  `private.require_recent_mfa`). Residual platform limitations — TOTP codes can be replayed
  within their window, removing a factor needs `aal2` but no recent verification, recovery
  codes still experimental — are listed with their mitigations
  in [MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md#platform-limitations-and-residual-risks).
- **Account settings (Phase 3).** Email and password changes and Google linking call Supabase
  Auth directly from the browser with the user's session, so its settings are the
  enforcement point: `require_current_password`, `secure_password_change` (emailed code only
  for sessions older than 24 hours) and `double_confirm_changes`.
  - **Supabase Auth limitation:** a session younger than 24 hours can set a _first_ password
    (no current password exists) or link an identity without any fresh sign-in. The 24-hour
    window is fixed in Supabase Auth and no Auth Hook runs on password updates or linking, so
    this cannot be enforced on the server; Supabase's own docs describe adding a password with
    `updateUser({ password })` alone. The app asks a Google-only user to confirm with Google
    first (a UI step). The server-side safeguard is Supabase Auth's **security notifications**
    (`[auth.email.notification.*]`: password changed, email changed, sign-in method added or
    removed), which email the account holder after each change. Hosted projects must enable
    them too (dashboard, or Management API `mailer_notifications_*_enabled`).
  - Disconnecting Google requires a password and an email identity for the account's own
    address; Supabase Auth refuses to remove the only identity and keeps the account email.
  - Account deletion is enforced in the database (`delete_own_account`: sign-in within 10
    minutes, typed email, last-owner check); sessions and refresh tokens are deleted with the
    user.
  - **Ended sessions.** An access token keeps a valid signature until it expires (1 hour), also
    after its user is deleted or signs out. The database refuses such tokens: the Data API
    pre-request function `public.check_request()` answers `401 session_ended` when the token's
    `session_id` is no longer in `auth.sessions` (Supabase's recommended check), and the avatar
    Storage policies apply the same check (the pre-request function does not run for Storage).
    The app then clears the cookies and asks for a new sign-in (`/auth/session-ended`). The
    Next.js proxy still verifies tokens locally (`getClaims`), so a page shell may render once
    before the redirect; no data is returned.
  - Profile pictures are in a private bucket readable only by their owner.
- The worker uses the Supabase secret key; in production it should run in an isolated
  environment with its own key and network egress restricted to Azure and Supabase.
- **Dependencies bundled inside Next.js (F-263, F-264).** Next.js 16.4.6 compiles in `ws`
  8.2.3 (GHSA-37g9-w4hg-h9qr) and `picomatch` 4.0.1 (GHSA-c2c7-rcm5-vvqj,
  GHSA-3v7f-55p6-f55p); `pnpm audit` cannot see them. As of 2026-12-07 no Next release
  (16.5.0, 16.6.0-canary.6) declares fixed versions, so there is no vendor fix to adopt.
  Boundary: the bundled `ws` is used only by the development server's hot reload and by a
  `WebSocket` polyfill that Next installs only when Node lacks a native one — the supported
  runtime (Node ≥ 22) has one, so production never loads it; the bundled `picomatch` only
  compiles patterns from configuration (no image patterns are configured; proxy matchers are
  static strings without extglob or POSIX classes). `tests/unit/dependency-boundaries.test.ts`
  enforces this boundary and fails on any Next upgrade until the bundled versions are
  re-checked. Do not expose the development server beyond localhost.
- **Consent scope after connection (F-155 residual):** the verifying user's subscription
  access is checked at connection time only. Reader access that the client tenant's
  administrators later grant to the shared multi-tenant application is synchronized for every
  CloudLedger client bound to that tenant without a new approval. The live two-tenant
  validation (V-EXT-2) has not been performed; F-155 is not independently verified.

Open items and limitations for the final authentication and security audit:
[AUTH_SECURITY_AUDIT_SCOPE.md](./AUTH_SECURITY_AUDIT_SCOPE.md).

## 7. Security review log

### 2026-12-09 — Phase 6 authentication hardening review

Scope: automated abuse of every authentication flow, security headers, cookies, CSRF and
monitoring, against Supabase, Cloudflare Turnstile and OWASP guidance
([AUTH_HARDENING.md](./AUTH_HARDENING.md)).

| Area reviewed         | Result                                                                                                                                                          |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bots and scripts      | Added: Turnstile enforced by Supabase Auth on sign-up, sign-in, reset, resend and OTP; direct API calls without a token are refused (integration and E2E tests) |
| Brute force, stuffing | Added: per-account pause for passwords (10/15 min) and codes (5/15 min) via Auth Hooks, exact under concurrency, temporary, enumeration-safe                    |
| Rate limits           | Invitation limit moved from the API route into a trigger (covers direct Data API inserts) with a per-organization cap; rate-limit hits recorded                 |
| Enumeration           | Paused, unknown and wrong-password answers are byte-identical; residual: Supabase Auth's 60 s per-address email limit and sign-in timing (documented)           |
| Passwords             | One server-side policy for all flows (already in place); leaked-password check needs hosted Pro                                                                 |
| Headers               | Added: nonce CSP, HSTS, API CSP, `no-store` on session pages and APIs, `no-referrer` on token pages; removed an unrecognized `Permissions-Policy` feature       |
| Cookies, CSRF         | Cookies now `SameSite=Lax` and `Secure` on HTTPS explicitly; CSRF controls already in place (Server Actions origin check, `rejectCrossSite`, OAuth `state`)     |
| Sessions              | Added: sign out one specific session; time-box 7 days and inactivity 12 h locally                                                                               |
| Monitoring            | Added: `private.security_events` (no secrets, IPs or addresses), shown in Security activity; CAPTCHA failures only in Supabase Auth logs                        |

### 2026-12-04 — V1.0 release candidate review

Scope: every privileged code path and every boundary between users, tenants and Azure.

| Area reviewed                                                                                                | Result                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Admin (secret-key) client call sites (consent callback, connection actions, demo workspace, vault, worker)   | Each runs only after a database authorization check (`can_manage_connection`, RLS-checked insert, demo ownership) and filters by the verified IDs                                                                                                                                                                                                                                                            |
| Server Actions (`src/server/*.ts`)                                                                           | All authenticate (`authed()` / `requireUser()`), validate input with Zod and rely on RLS or explicit permission RPCs                                                                                                                                                                                                                                                                                         |
| Route handlers (`/api/invitations`, `/api/azure/consent/{signin,callback}`, `/api/health`, `/auth/callback`) | Authenticated where needed; rate-limited invitations; constant-time consent state check; `safeNext()` on redirects; health returns no internals                                                                                                                                                                                                                                                              |
| Credential flow                                                                                              | Secret never logged (verified in dev server logs with `logging.serverFunctions: false`), never returned, never echoed in errors (`tests/unit/azure-auth.test.ts`)                                                                                                                                                                                                                                            |
| Email                                                                                                        | Console transport logs only a redacted recipient and subject; invitation tokens appear only in the email body. Notification emails (G-03) are queued in `private.notification_email_outbox`, which application users cannot read; claim and completion are `service_role` only, recipients are re-checked at claim time, errors are stored as short codes only, and all values are HTML-escaped in templates |
| Public demo                                                                                                  | No Supabase client and no authenticated requests (`tests/e2e/demo.spec.ts`)                                                                                                                                                                                                                                                                                                                                  |
| Database                                                                                                     | pgTAP invariants and 36 RLS tests pass; no `anon` privileges; `private` unreachable                                                                                                                                                                                                                                                                                                                          |
| Repository hygiene                                                                                           | Gitleaks over full history clean in CI; `.env*` ignored except `.env.example`                                                                                                                                                                                                                                                                                                                                |

Fixes made during the V1.0 work and covered by regression tests:

- Next.js development logged Server Function arguments, which would have included client
  secrets → `logging.serverFunctions: false`.
- Client creation failed under RLS because `INSERT … RETURNING` applied a SELECT policy that
  could not see the new row → `private.can_view_client()` (`tests/integration/clients.test.ts`).
- Invitation token hashes were selectable by administrators → column-level grants
  (`20261204000500_invitation_token_privacy.sql`).
- Integration tests could, in principle, run against a hosted project → the helpers now refuse
  non-local Supabase URLs. They also ran against the developer database by default (C1-17) →
  they now require a database labelled disposable with the run's token (CX-C1-R2-05).
- Changing monitored subscriptions was not audited → a database trigger records
  `connection.subscriptions_selected` for every member change
  (`20261204000800_subscription_selection_audit.sql`, `tests/integration/connections.test.ts`).

Open items (accepted for a local release candidate, tracked in
[KNOWN_LIMITATIONS.md](./KNOWN_LIMITATIONS.md)): no Content-Security-Policy, no MFA, no
external penetration test, Azure flows not yet exercised against a live tenant.
