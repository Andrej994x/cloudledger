# Microsoft Graph Core, phase 1: requirements and evidence

For the independent review. Every requirement of phase 1 from the [plan](./MICROSOFT_GRAPH_CORE_PLAN.md), where it is
implemented, how it was checked, and what was **not** checked.

**Plan used:** commit `fb5e996ec94955e72cffbc639289c12992ac8957` (2026-12-24), file blob
`64695dce854940dddb32b68711f491c563e076f6`, SHA-256
`56f433fdf484fc504a1bf677359a3adc84d8334015405237b1d1fb56bcaf1ab3`, 765 lines, parts 1 to 10. Later edits of the plan only
record its status and the owner's decisions.

**Owner decisions applied:** GR-01, GR-03, GR-04, GR-05, GR-06, GR-07, GR-10 (approved 2026-12-24). GR-02 is open.

## How to read the status

| Status        | Meaning                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **Synthetic** | Implemented. The named tests pass against synthetic data. They show how CloudLedger behaves, **not** what Microsoft sends    |
| **Local**     | Implemented and complete without Microsoft: database rules, permissions, texts, printing. The named tests or checks prove it |
| **Live open** | Implemented, but its purpose depends on an answer of the real service that nobody has seen yet                               |
| **Partial**   | Something of the requirement is missing or was checked only in part; the row says what                                       |
| **Open**      | Not done in this phase                                                                                                       |

No row is "verified with Microsoft". Nothing in this phase contacted Microsoft Graph, Microsoft Entra ID or Azure.

**Test names.** pgTAP `035` = `supabase/tests/database/035_microsoft_graph_core.test.sql`; INT =
`tests/integration/graph-identity.test.ts`; UPG = `tests/integration/upgrade-graph-core.test.ts`; MATRIX =
`tests/integration/authorization-matrix-r3.test.ts`; ISO = `tests/isolated/graph.acceptance.test.ts`; ISO-UI =
`tests/isolated/e2e/graph.spec.ts`; unit tests are in `tests/unit/graph`, `tests/unit/domain`, `tests/unit/components` and
`tests/unit/reports`. "Migration" = `supabase/migrations/20261225000100_microsoft_graph_core.sql`.

## 1. Connection and architecture (plan 3)

| No.  | Requirement                                                                                     | Implemented in                                                                                        | Checked by                                                                                                                    | Status             |
| ---- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| C-01 | Graph is its own row in `cloud_connections`, provider `microsoft_graph`, customer managed only  | Migration (`enforce_connection_mode`, `create_graph_connection`)                                      | pgTAP `035` ("only the customer-managed model exists in phase 1")                                                             | Local              |
| C-02 | Azure works without Graph and Graph without Azure                                               | `worker.ts` chooses the engine by provider; `listConnections` stays Azure only                        | INT "each provider's failure leaves the other's jobs, waits and state alone"; ISO GR-A (one client has Graph only)            | Synthetic          |
| C-03 | A job of one provider cannot write the other's data                                             | Migration (`enforce_sync_lease`, `sync_stage_rows`, `enforce_directory_row`)                          | pgTAP `035` (stage and direct writes in both directions, another connection's rows)                                           | Local              |
| C-04 | One queue and one worker; worker contract 4 refuses an older worker                             | Migration; `WORKER_CONTRACT` in `worker.ts`                                                           | pgTAP `035`; UPG "refuses the earlier worker"                                                                                 | Local              |
| C-05 | Never the same application for Azure and Graph in one tenant                                    | Migration, error `CLG01`; `connection-guards.ts`                                                      | pgTAP `035` (both directions, other client, letter case)                                                                      | Local, see G-1     |
| C-06 | At most one active Graph connection per client and tenant                                       | Migration (`cloud_connections_one_graph_uidx`)                                                        | pgTAP `035`                                                                                                                   | Local              |
| C-07 | Tenant and application of a connection never change                                             | Migration (trigger)                                                                                   | pgTAP `035`                                                                                                                   | Local              |
| C-08 | Same tenant in several clients: own connection each, clear warning (GR-04)                      | `warningsFor` in `graph-connection-actions.ts`; wizard step "Confirm"                                 | `connection-actions`, `connect-graph-wizard`; pgTAP `035`; ISO GR-A                                                           | Synthetic, see G-2 |
| C-09 | Another tenant than the client's Azure tenant: confirmation, no refusal                         | As C-08                                                                                               | `connection-actions`, `connect-graph-wizard`                                                                                  | Local              |
| C-10 | Before storing: token from exactly that tenant, one row per list, at least one readable         | `checkGraphAccess` in `graph-access.ts`; `graphTokenProvider`                                         | `access`, `connection-actions`                                                                                                | Live open          |
| C-11 | A missing permission is named; the other lists still work                                       | As C-10; `identity-engine.ts`                                                                         | `access`; INT "a refused list keeps its data and date"                                                                        | Live open          |
| C-12 | Credential and connection stored in one transaction, encrypted, never returned                  | `create_graph_connection`; `sealCredential`                                                           | pgTAP `035`; `connection-actions` "checks, stores the sealed secret in one call"                                              | Local              |
| C-13 | MFA step-up, live session and rate limit as for Azure                                           | `graph-connection-actions.ts`, `connection-guards.ts`; the database asks again (`require_recent_mfa`) | `connection-actions`; pgTAP `035` ("connecting Microsoft Graph needs a recent verification", replacing and disconnecting too) | Local              |
| C-14 | Replace secret: tested against the same tenant and application first                            | `replaceGraphSecret`                                                                                  | `connection-actions` "replacing the secret"                                                                                   | Synthetic          |
| C-15 | Secret expired or wrong, application removed or disabled: a specific reason; Azure not affected | `classifyGraphAuthError`; `identity-engine.ts`                                                        | `access`, `reader`; INT; ISO GR-C                                                                                             | Live open          |
| C-16 | Disconnect deletes the credential and stops reading; the dialog says what stays in Entra        | `revoke_connection_access`; `connection-management.tsx`                                               | pgTAP `035`; INT "a connection disconnected during the read stores nothing more"                                              | Local              |
| C-17 | Key rotation covers Graph credentials                                                           | Unchanged: same vault table                                                                           | pgTAP `035` "the rotation of the encryption key finds its credential"                                                         | Local              |
| C-18 | Phase 2 can be added in one place; nothing of it exists today                                   | `graphToken` in `graph-reader.ts`; the database refuses other models                                  | pgTAP `035`; review: no route, variable, table or disabled button                                                             | Local              |

## 2. Reading Microsoft Graph (plan 4 and 5.5)

| No.  | Requirement                                                                                             | Implemented in                                                                  | Checked by                                                                                               | Status                |
| ---- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------- |
| R-01 | Only `GET`, one host, five paths, own `$select`; checked before sending, paging links included          | `graph/transport.ts` (`assertGraphRead`), `graph/requests.ts`                   | `transport` "only five fixed reads leave CloudLedger"                                                    | Local                 |
| R-02 | Three permissions only; never `User.Read.All` (GR-02)                                                   | `REQUIRED_PERMISSIONS`                                                          | `transport` "asks for three read permissions"                                                            | Local                 |
| R-03 | `User.ReadBasic.All` returns the user list to an application                                            | `SOURCE_REQUESTS.user`                                                          | Cannot be checked without Microsoft                                                                      | **Live open (GR-02)** |
| R-04 | Pages followed to the end; repeated link, page limit or broken page makes the list incomplete           | `GraphTransport.readAll`                                                        | `transport` "reading a list to its end"                                                                  | Synthetic             |
| R-05 | Throttling: `Retry-After` honoured; back-off without it; long wait postponed per tenant and application | `GraphTransport.send`; `identity-engine.ts`; Migration (`provider_quota_waits`) | `transport`; INT "a long wait applies to the tenant and application", "short throttling"                 | Synthetic             |
| R-06 | A list is stored only after a complete read, in one transaction; otherwise the old data and date stay   | `identity-engine.ts`; `sync_commit_directory`                                   | INT "a failure on a later page stores nothing"; pgTAP `035` "a read with a lost batch is not stored"     | Synthetic             |
| R-07 | One refused or failed list does not stop the others; the job is partial and retries only what failed    | `identity-engine.ts`                                                            | INT; ISO GR-C                                                                                            | Synthetic             |
| R-08 | An empty user list is a failed read; other lists may be empty                                           | `graph/reader.ts`; `sync_commit_directory`                                      | `reader`; pgTAP `035`; INT                                                                               | Synthetic             |
| R-09 | Missing objects are marked "no longer returned" and unmarked when they return                           | `sync_commit_directory`                                                         | INT; pgTAP `035`                                                                                         | Synthetic             |
| R-10 | `hint`, `secretText`, `key` and thumbprints dropped before storage and logging                          | `graph/parse.ts`; allowlist in the database                                     | `reader`; INT "stores only announced properties"; pgTAP `035`                                            | Synthetic             |
| R-11 | One single sign-on certificate is one entry                                                             | `graph/parse.ts`                                                                | `reader` "a SAML signing certificate is one certificate"                                                 | Live open             |
| R-12 | Managed identities listed, never reported as expiring                                                   | Migration (`directory_search`, `directory_credential_alerts`)                   | pgTAP `035`; INT                                                                                         | Synthetic             |
| R-13 | "No credentials" only when Microsoft returned both lists empty; otherwise "Not returned"                | `graph/parse.ts`; `directory-view.tsx`                                          | `reader`; pgTAP `035`; `identity-page`                                                                   | Synthetic             |
| R-14 | Unknown object types stored and shown as Microsoft names them                                           | `graph/parse.ts`                                                                | `reader`; INT                                                                                            | Synthetic             |
| R-15 | Logs hold status, allowlisted codes and counts; no name, address, token or body                         | `safeGraphCode`; `identity-engine.ts` (`log`)                                   | `transport` (F-240); `access`; INT searches every job event and the audit log                            | Synthetic             |
| R-16 | Lost lease stops writing                                                                                | Lease checks in every write function                                            | INT "a job another worker took over stores nothing more" and "disconnected during the read"; pgTAP `002` | Synthetic             |
| R-17 | Schedule and "Sync now" as for Azure                                                                    | `request_sync`, `enqueue_scheduled_syncs`                                       | pgTAP `035`; INT                                                                                         | Local                 |

## 3. The application's own permissions (GR-10)

| No.  | Requirement                                                                                                                     | Implemented in                            | Checked by                                                                                               | Status    |
| ---- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------- |
| P-01 | A known write permission refuses the connection, before anything is stored                                                      | `graph/permissions.ts`; `graph-access.ts` | `permissions`, `access`, `connection-actions`                                                            | Live open |
| P-02 | The check repeats in every job; a write permission stops it before any list is read, also when a later check cannot be repeated | `identity-engine.ts` (`checkPermissions`) | INT "a write permission stops the job before any list", "a write permission found earlier still refuses" | Synthetic |
| P-03 | Further read permissions are only named                                                                                         | `graph-status.tsx`; wizard result         | `access`; `permissions`; demo page viewed                                                                | Synthetic |
| P-04 | What cannot be decided is called "could not tell" or "not checked", never "read only"                                           | `checkAssignments`, `notChecked`          | `permissions`; `access`; INT "without Application.Read.All"                                              | Synthetic |
| P-05 | The limits of the check are stated beside every result                                                                          | `PERMISSION_CHECK_LIMIT`                  | `identity-page` "details say what the permission check established"; demo page viewed                    | Local     |

**What the check can establish.** Microsoft documents that `appRoleAssignments` of a service principal returns the granted
application permissions as `appRoleId`, `resourceId` and `resourceDisplayName`. It does not return their names and publishes no
"read-only" mark. CloudLedger translates the ids with Microsoft's published reference (810 permissions, read on 2026-12-24) and
decides from the operation in the name.

**Unclear cases, for the reviewer and the owner:**

1. **Entra directory roles, Azure roles, ownership and delegated permissions are not visible.** An application with only read
   permissions can still have, for example, an administrator role. CloudLedger cannot see it with the approved permissions and
   says so.
2. **Without `Application.Read.All`** nothing can be checked. The connection is accepted with "Not checked". Refusing it would make
   a users-only connection impossible; this is an owner decision if a stricter rule is wanted.
3. **Unknown ids, other Microsoft APIs and names such as `Sites.Selected`** are "could not tell": connected and named, not refused.
4. **Permissions that act without changing directory data**, such as `Mail.Send`, are treated as write and refused.
5. **Time:** a permission granted a moment ago may not appear yet. The next synchronization checks again.

## 4. Data states (plan 6.2)

Each state in Identity, Clients, Connections and the report comes from one function, `directoryRead` in
`src/lib/domain/directory-read.ts`.

| No.  | State                         | Shown                                                            | Checked by                                                                | Status    |
| ---- | ----------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------- | --------- |
| S-01 | Not connected                 | "Microsoft Graph is not connected"; Azure pages unchanged        | `identity-page`, `rbac-names`; `auth.spec.ts`; demo viewed                | Local     |
| S-02 | Connected, not read yet       | "The first read has not finished"; no number                     | `directory-read`, `identity-page`, `report-sections`                      | Synthetic |
| S-03 | No permission                 | Names the list, the permission and who can approve it; no number | `directory-read`, `identity-page`; ISO-UI; demo viewed at 375 and 1280 px | Synthetic |
| S-04 | Empty                         | "Microsoft returned no groups on …"                              | `directory-read`, `identity-page`; INT                                    | Synthetic |
| S-05 | Failed, older data            | "The last read failed. Showing data of …"                        | `directory-read`, `identity-page`, `report-sections`; ISO-UI              | Synthetic |
| S-06 | Stale                         | Date of the last complete read and the mark "Stale"              | `directory-read`, `identity-page`, `report-sections`                      | Synthetic |
| S-07 | Disconnected, data kept       | "Disconnected … kept until …"                                    | `directory-read`, `identity-page`, `action-center-graph`                  | Synthetic |
| S-08 | Request to CloudLedger failed | An error with a retry, never "not connected"                     | `identity-page`, `rbac-names`                                             | Synthetic |
| S-09 | An unread value is never 0    | "Unavailable", "Not read yet" or "Not returned"                  | `identity-page`, `report-sections`; pgTAP `035` "nothing can show 0"      | Synthetic |

## 5. Identity, Clients and Azure RBAC (plan 5.4 and 6.2)

| No.  | Requirement                                                                               | Implemented in                                                          | Checked by                                                                                              | Status    |
| ---- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------- |
| U-01 | Identity with Overview, Users, Groups, Applications (two views), search, filters, details | `src/features/identity`; `directory_search`                             | `identity-page`; pgTAP `035`; demo viewed; responsive and accessibility suites                          | Synthetic |
| U-02 | Counts per tenant, with date, never added up                                              | `directory_summary`; `identity-page.tsx`                                | `identity-page`; pgTAP `035`                                                                            | Synthetic |
| U-03 | Lists are paged in the database                                                           | `directory_search`                                                      | pgTAP `035` ("the total is of the whole list"). Not measured with a large directory                     | Partial   |
| U-04 | Clients: state, short summary, link to Identity                                           | `client-identity-card.tsx`, `clients-page.tsx`                          | `identity-page` "Clients and connections"; demo viewed                                                  | Synthetic |
| U-05 | Connections: Azure and Graph apart, state per list, permissions, expiry, actions          | `connections-page.tsx`, `graph-status.tsx`                              | `identity-page`; demo viewed                                                                            | Synthetic |
| U-06 | Choice of Azure or Graph; guided wizard                                                   | `choose-connection.tsx`, `connect-graph-wizard.tsx`                     | `connect-graph-wizard`; `auth.spec.ts` (local validation); ISO-UI (no way to Microsoft: nothing stored) | Synthetic |
| U-07 | Name of an Azure principal only on organization, client, tenant, type and object id       | `directory_names`; `principal-names.ts`; `access-rbac.tsx`              | `directory-read`, `rbac-names`; pgTAP `035`; INT; ISO GR-B; ISO-UI (same id in two tenants)             | Synthetic |
| U-08 | App registration id is not accepted for a service principal                               | `directory_names` answers for users, groups and service principals only | `directory-read`; MATRIX (the function's classification)                                                | Synthetic |
| U-09 | Otherwise the id with the reason (not connected, no permission, not found, not read)      | `principalName` in `directory-read.ts`                                  | `rbac-names`, `directory-read`                                                                          | Synthetic |
| U-10 | Demo directory without any call                                                           | `src/lib/demo/directory.ts`                                             | `demo.spec.ts` (no request to Supabase, `/api` or `/app`)                                               | Local     |

## 6. Roles and isolation (plan 5.3)

| No.  | Requirement                                                                          | Implemented in                                        | Checked by                                                                                            | Status    |
| ---- | ------------------------------------------------------------------------------------ | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------- |
| I-01 | `identity.view` for Owner, Administrator, Cloud Engineer, Security Analyst (GR-03)   | Migration (`role_permissions`); `src/lib/permissions` | pgTAP `035`; `permissions.test.ts` (SQL and TypeScript equal)                                         | Local     |
| I-02 | Finance and Viewer: no name, no count, no request, no notice                         | RLS; Identity page; notifications                     | INT "counts, lists and credentials follow role and client"; `identity-page`; MATRIX; ISO GR-B; ISO-UI | Local     |
| I-03 | Restricted member: only their clients                                                | RLS                                                   | pgTAP `035`; INT; ISO GR-B; ISO-UI                                                                    | Local     |
| I-04 | Other organizations: nothing, also with the same tenant                              | RLS; composite foreign keys                           | pgTAP `035`; MATRIX (every table and function, six roles); ISO                                        | Local     |
| I-05 | Manipulated ids of organization, client, connection or object                        | RLS decides, not the interface                        | MATRIX; ISO GR-B; ISO-UI                                                                              | Local     |
| I-06 | Several tenants per client, several subscriptions per tenant: no duplicates          | Rows per connection; no subscription in the directory | INT "complete reads of several tenants"; ISO GR-A                                                     | Synthetic |
| I-07 | Audit: connected, secret replaced, disconnected, deleted, manual sync, with provider | Migration (`write_audit` calls)                       | pgTAP `035`; `credential-lifecycle.test.ts`                                                           | Local     |
| I-08 | Retention: 30 days for not returned and disconnected; deleting removes all (GR-05)   | Migration (`apply_directory_retention`)               | pgTAP `035`                                                                                           | Local     |

## 7. Action Center and notifications (plan 6.3, GR-06)

| No.  | Requirement                                                                             | Implemented in                                                                 | Checked by                                                      | Status    |
| ---- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------- | --------- |
| N-01 | One entry per application, Microsoft's date, no severity                                | `action-center.ts`; `directory_credential_alerts`                              | `action-center-graph`; pgTAP `035`; demo viewed                 | Synthetic |
| N-02 | Stays and says so when the data is old, refused or disconnected; never closed as solved | `action-center.ts`                                                             | `action-center-graph`                                           | Synthetic |
| N-03 | Notices at 30 days, 7 days and expiry, once each; first threshold per organization      | Migration (`sync_notify_credentials`, `notify_expiring_credentials`); Settings | pgTAP `035`; `validation.test.ts` (limits of the setting)       | Synthetic |
| N-04 | The first read sends one summary                                                        | `credential_notice_baselines`                                                  | pgTAP `035`; INT "announces the first read once per connection" | Synthetic |
| N-05 | Only members with Identity and access to the client                                     | Notification category permission                                               | pgTAP `035`; INT                                                | Local     |
| N-06 | CloudLedger's own expiring connection secrets are announced too (Azure and Graph)       | `notify_expiring_credentials`                                                  | pgTAP `035` "CloudLedger's own credential is announced too"     | Local     |
| N-07 | Email for the new category                                                              | Existing email outbox                                                          | Not sent or viewed for this category                            | Partial   |

## 8. Reports, print and PDF (plan 6.4)

| No.  | Requirement                                                                      | Implemented in                         | Checked by                                                                                                                                                                                                   | Status    |
| ---- | -------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| D-01 | "Microsoft identity": counts, credentials, coverage and dates; no list of people | `report-identity.tsx`                  | `report-sections` "Microsoft identity report"; demo viewed at 375 and 1280 px                                                                                                                                | Synthetic |
| D-02 | Requires `identity.view`, also when requested directly                           | Migration (insert policy of `reports`) | pgTAP `035` "finance cannot request the identity report"                                                                                                                                                     | Local     |
| D-03 | Executive summary: one line, only with a Graph connection and `identity.view`    | `useIdentityLine`                      | `report-sections`                                                                                                                                                                                            | Synthetic |
| D-04 | Loading, refused, unread and old sections are named, never 0                     | `report-identity.tsx`                  | `report-sections`                                                                                                                                                                                            | Synthetic |
| D-05 | Print and PDF complete                                                           | Shared print view                      | `responsive/print.spec.ts` (A4 and Letter, upright and sideways: nothing cut, same rows as on screen); the A4 PDF of the demo report read page by page. Not printed on paper, not checked with a long report | Synthetic |
| D-06 | CSV for groups and applications; no export of people                             | `directory-list.tsx`                   | `identity-page` "Users: names without a file to download"                                                                                                                                                    | Synthetic |

## 9. Operation and release (plan 5.6, 7, 9)

| No.  | Requirement                                                                 | Implemented in                                                | Checked by                                                                                                                                                          | Status    |
| ---- | --------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| O-01 | Controlled run: one connection per provider; one authorized identity job    | Migration (`scoped_worker_connection`); `controlled-sync.ts`  | `c1-scoped-worker.test.ts` "accepts one Azure and one Microsoft Graph connection side by side"; pgTAP `032`; `controlled-sync-args`. Not yet reviewed independently | Partial   |
| O-02 | Upgrade changes no existing row and no queued job; refuses while a job runs | Migration                                                     | UPG on a disposable database. **Not applied to the development database**                                                                                           | Local     |
| O-03 | Isolated run without internet: several organizations, clients, tenants      | `tests/isolated`                                              | ISO, ISO-UI                                                                                                                                                         | Synthetic |
| O-04 | Existing Azure behaviour unchanged                                          | Azure engine untouched                                        | Complete existing suites. Tests that had to change are listed in section 10                                                                                         | Synthetic |
| O-05 | Documents, register, guide                                                  | `docs/`                                                       | `docs-claims.test.ts` (links); read                                                                                                                                 | Local     |
| O-06 | Privacy Policy, legal review, public website texts                          | Conditions in `DEPLOYMENT_READINESS.md` and `LEGAL_REVIEW.md` | —                                                                                                                                                                   | **Open**  |
| O-07 | Live test (G7)                                                              | —                                                             | —                                                                                                                                                                   | **Open**  |
| O-08 | Independent security review (G6)                                            | —                                                             | Only a review by the author of the code                                                                                                                             | **Open**  |

## 10. Existing tests that were changed

None was removed or weakened. These changed because the rule they describe changed:

| Test                                                                                            | Change                                                                                                                                          |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| pgTAP `002`, `032`; `c1-sync-reliability`, `c1-scoped-worker`                                   | Worker contract 4 instead of 3                                                                                                                  |
| pgTAP `032`; `c1-scoped-worker`, `worker-script-output`, `scoped-worker`, `worker-script-scope` | "The only connection **of its provider**" instead of "the only connection"                                                                      |
| `credential-lifecycle`                                                                          | The audit entry of a revoked credential also names the provider                                                                                 |
| `authorization-matrix-r3`                                                                       | New tables and functions added                                                                                                                  |
| `auth.spec`, `accessibility.spec`, `responsive*`                                                | "Connect" first asks what to connect; new pages added                                                                                           |
| `credential-actions`, `notification-categories`, `upgrade-c1-c2c6`                              | Fixture names the provider; two new categories; shared helper file                                                                              |
| `validation`                                                                                    | The new setting for the first warning of an expiring credential, with its limits                                                                |
| `interactions.spec`                                                                             | 19 modules in the navigation instead of 18                                                                                                      |
| `multi-tenant.spec` (isolated)                                                                  | The audit filter shows readable names since C7.3; this test still looked for the stored name                                                    |
| `rbac-scopes`                                                                                   | The access page names the optional Graph connection as the source of names, instead of saying CloudLedger has no permission; ids stay as before |

## 11. Results of the checks (2026-12-25)

On disposable databases with synthetic data. Each full suite ran once. What failed was corrected and only the affected
tests were repeated, so no single run shows everything green. CI runs unit, component, pgTAP, integration and browser tests
again; the isolated acceptance is not part of CI.

| Suite                                      | Tests                      | First full run           | After corrections                   |
| ------------------------------------------ | -------------------------- | ------------------------ | ----------------------------------- |
| Unit                                       | 1,193                      | all passed               | -                                   |
| Component                                  | 253                        | 9 failed, all in tests   | the failed files repeated, passed   |
| pgTAP                                      | 699 assertions, 35 files   | all passed               | -                                   |
| Integration                                | 587 (10 skipped by design) | 4 failed, all in tests   | the affected files repeated, passed |
| Browser (Chromium)                         | 540                        | 6 failed                 | the affected files repeated, passed |
| Isolated acceptance, no route to a network | 27                         | 1 failed, in the test    | `graph.acceptance` repeated, passed |
| Isolated browser acceptance                | 23                         | 1 failed, in an old test | that test repeated, passed          |

Defects of this phase that the checks and the review found, all corrected:

- **Permission check:** after a write permission had been found, a job whose check could not be repeated went on reading.
  It now reads nothing until a check shows that the permission is gone (P-02).
- **Report on paper:** "Microsoft identity" was 48 px wider than an A4 page (D-05).
- **Connection form:** the first click on "Check and connect" could be lost after an invalid field (U-06).

One browser failure (`sparse-dashboard`) and one in the repetition (`wrong credentials`) came from a slow answer of the local
sign-in service, which asks Cloudflare's public test service for the CAPTCHA. Both passed when repeated.

The upgrade tests (UPG and the earlier C2 to C6 upgrade) ran before the last corrections; the migration has not changed since.

## 12. Not implemented, partly implemented or not verified

**Not verified, because it needs Microsoft (live test, G7)**

- Whether `User.ReadBasic.All` returns the user list to an application (GR-02).
- Whether all three permissions together work as documented, and which group properties are returned.
- The exact answers for missing consent, a removed permission, an expired secret and a disabled application.
- How single sign-on certificates and managed identities look in a real tenant.
- Real page sizes, throttling and duration; large directories.
- How long consent, or its removal, takes to have an effect.
- Outgoing access to `graph.microsoft.com` from a hosted environment.

**Partly done**

- **G-1, same application (C-05):** refused within one organization of CloudLedger. If another organization uses the
  application, CloudLedger does not say so, because that would disclose the other organization's connection.
- **G-2, warning about a shared tenant (C-08):** names only clients the member can see. If the tenant is used by a client
  they cannot see, or by another organization, there is no warning, for the same reason.
- **U-03** large directory, **N-07** email: see the rows.
- **Failing connection:** data of an active connection that keeps failing stays, with its date, until it is disconnected or
  deleted. GR-05 covers data no longer returned and disconnected connections only.

**Not implemented, by decision**

- CloudLedger-managed application (phase 2), certificates and federation.
- Memberships, owners, sign-ins, Entra roles, licences, multifactor state, guest or disabled marks of users.
- The tenant's name (needs a further permission).

**Open before a release**

- Legal review, public Privacy Policy, website texts ([conditions](../DEPLOYMENT_READINESS.md#microsoft-graph)).
- Check with a screen reader and on physical phones. Phone widths were checked by browser emulation only.
