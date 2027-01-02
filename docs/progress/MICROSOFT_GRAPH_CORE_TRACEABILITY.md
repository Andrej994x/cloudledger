# Microsoft Graph Core, phase 1: requirements and evidence

For the independent review. Every requirement of phase 1 from the [plan](./MICROSOFT_GRAPH_CORE_PLAN.md), where it is
implemented, how it was checked, and what was **not** checked.

**Plan used:** commit `fb5e996ec94955e72cffbc639289c12992ac8957` (2026-12-24), file blob
`64695dce854940dddb32b68711f491c563e076f6`, SHA-256
`56f433fdf484fc504a1bf677359a3adc84d8334015405237b1d1fb56bcaf1ab3`, 765 lines, parts 1 to 10. Later edits of the plan only
record its status and the owner's decisions.

**Owner decisions applied:** GR-01, GR-03, GR-04, GR-05, GR-06, GR-07, GR-10 (approved 2026-12-24) and GR-11 (2026-12-25,
one or two App Registrations; [section 14](#14-one-or-two-app-registrations-gr-11-2026-12-25)). GR-02 is open.

## How to read the status

| Status        | Meaning                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **Synthetic** | Implemented. The named tests pass against synthetic data. They show how CloudLedger behaves, **not** what Microsoft sends    |
| **Local**     | Implemented and complete without Microsoft: database rules, permissions, texts, printing. The named tests or checks prove it |
| **Live open** | Implemented, but its purpose depends on an answer of the real service that nobody has seen yet                               |
| **Partial**   | Something of the requirement is missing or was checked only in part; the row says what                                       |
| **Open**      | Not done in this phase                                                                                                       |

No row is "verified with Microsoft". One real directory was read once on 2026-12-25, with the owner's approval: one controlled job, all four
lists complete, the Azure connection and all other jobs unchanged. The result was not yet compared with the Microsoft Entra admin center,
so the statuses below stay as they are. The same directory was read once more on 2026-12-26 through another connection, and a customer directory
on 2026-12-30, all lists complete; neither was compared either.

**G6 is not closed.** Its code, tests and documents are done; the legal review, the public website texts, the review by a person and
the owner's review are open (rows O-06, O-08).

**Test names.** pgTAP `035` = `supabase/tests/database/035_microsoft_graph_core.test.sql`; INT =
`tests/integration/graph-identity.test.ts`; UPG = `tests/integration/upgrade-graph-core.test.ts`; MATRIX =
`tests/integration/authorization-matrix-r3.test.ts`; ISO = `tests/isolated/graph.acceptance.test.ts`; ISO-UI =
`tests/isolated/e2e/graph.spec.ts`; `graph-tenant-notice` =
`tests/integration/graph-tenant-notice.test.ts`; unit tests are in `tests/unit/graph`, `tests/unit/domain`, `tests/unit/components` and
`tests/unit/reports`. "Migration" = `supabase/migrations/20261225000100_microsoft_graph_core.sql`.

## 1. Connection and architecture (plan 3)

| No.  | Requirement                                                                                                                 | Implemented in                                                                                        | Checked by                                                                                                                                          | Status                        |
| ---- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| C-01 | Graph is its own row in `cloud_connections`, provider `microsoft_graph`, customer managed only                              | Migration (`enforce_connection_mode`, `create_graph_connection`)                                      | pgTAP `035` ("only the customer-managed model exists in phase 1")                                                                                   | Local                         |
| C-02 | Azure works without Graph and Graph without Azure                                                                           | `worker.ts` chooses the engine by provider; `listConnections` stays Azure only                        | INT "each provider's failure leaves the other's jobs, waits and state alone"; ISO GR-A (one client has Graph only)                                  | Synthetic                     |
| C-03 | A job of one provider cannot write the other's data                                                                         | Migration (`enforce_sync_lease`, `sync_stage_rows`, `enforce_directory_row`)                          | pgTAP `035` (stage and direct writes in both directions, another connection's rows)                                                                 | Local                         |
| C-04 | One queue and one worker; worker contract 4 refuses an older worker                                                         | Migration; `WORKER_CONTRACT` in `worker.ts`                                                           | pgTAP `035`; UPG "refuses the earlier worker"                                                                                                       | Local                         |
| C-05 | The same application for Azure and Graph in one tenant only inside one client and only by choice (GR-11); otherwise refused | Migrations, error `CLG01`; `connection-guards.ts`                                                     | pgTAP `035` (both directions, other client, letter case), `036` sections 1 and 5                                                                    | Local, see G-1 and section 14 |
| C-06 | At most one active Graph connection per client and tenant                                                                   | Migration (`cloud_connections_one_graph_uidx`)                                                        | pgTAP `035`                                                                                                                                         | Local                         |
| C-07 | Tenant and application of a connection never change                                                                         | Migration (trigger)                                                                                   | pgTAP `035`                                                                                                                                         | Local                         |
| C-08 | Same tenant in several clients: own connection each, clear warning (GR-04)                                                  | `warningsFor` in `graph-connection-actions.ts`; wizard step "Confirm"                                 | `connection-actions`, `connect-graph-wizard`, `graph-tenant-notice`; pgTAP `035`; ISO GR-A                                                          | Synthetic, see G-2            |
| C-09 | Another tenant than the client's Azure tenant: confirmation, no refusal                                                     | As C-08                                                                                               | `connection-actions`, `connect-graph-wizard`                                                                                                        | Local                         |
| C-10 | Before storing: token from exactly that tenant, one row per list, at least one readable                                     | `checkGraphAccess` in `graph-access.ts`; `graphTokenProvider`                                         | `access`, `connection-actions`                                                                                                                      | Live open                     |
| C-11 | A missing permission is named; the other lists still work                                                                   | As C-10; `identity-engine.ts`                                                                         | `access`; INT "a refused list keeps its data and date"                                                                                              | Live open                     |
| C-12 | Credential and connection stored in one transaction, encrypted, never returned                                              | `create_graph_connection`; `sealCredential`                                                           | pgTAP `035`; `connection-actions` "checks, stores the sealed secret in one call"                                                                    | Local                         |
| C-13 | MFA step-up, live session and rate limit as for Azure                                                                       | `graph-connection-actions.ts`, `connection-guards.ts`; the database asks again (`require_recent_mfa`) | `connection-actions`; pgTAP `035` ("connecting Microsoft Graph needs a recent verification", replacing and disconnecting too)                       | Local                         |
| C-14 | Replace secret: tested against the same tenant and application first; a write permission found earlier stays found          | `replaceGraphSecret`; `record_permission_check`                                                       | `connection-actions` "replacing the secret"; pgTAP `035` section 9b                                                                                 | Synthetic                     |
| C-15 | Secret expired or wrong, application removed or disabled: a specific reason; Azure not affected                             | `classifyGraphAuthError`; `identity-engine.ts`                                                        | `access`, `reader`; INT; ISO GR-C                                                                                                                   | Live open                     |
| C-16 | Disconnect deletes the credential and stops reading; the dialog says what stays in Entra                                    | `revoke_connection_access`; `connection-management.tsx`                                               | pgTAP `035` "the stored credential is deleted", "its waiting job is cancelled"; INT "a connection disconnected during the read stores nothing more" | Local                         |
| C-17 | Key rotation covers Graph credentials                                                                                       | Unchanged: same vault table                                                                           | pgTAP `035` "the rotation of the encryption key finds its credential"                                                                               | Local                         |
| C-18 | Phase 2 can be added in one place; nothing of it exists today                                                               | `graphToken` in `graph-reader.ts`; the database refuses other models                                  | pgTAP `035`; review: no route, variable, table or disabled button                                                                                   | Local                         |

## 2. Reading Microsoft Graph (plan 4 and 5.5)

| No.  | Requirement                                                                                                                                                              | Implemented in                                                                  | Checked by                                                                                                                                                                                                                           | Status                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| R-01 | Only `GET`, one host, five paths, own `$select`; checked before sending, paging links included                                                                           | `graph/transport.ts` (`assertGraphRead`), `graph/requests.ts`                   | `transport` "only five fixed reads leave CloudLedger". A paging link that names another selection is refused; one without a selection is followed, because Microsoft documents that the link carries it. To be seen in the live test | Local, link: live open |
| R-02 | Three permissions only; never `User.Read.All` (GR-02)                                                                                                                    | `REQUIRED_PERMISSIONS`                                                          | `transport` "asks for three read permissions"                                                                                                                                                                                        | Local                  |
| R-03 | `User.ReadBasic.All` returns the user list to an application                                                                                                             | `SOURCE_REQUESTS.user`                                                          | It did in the one tenant read on 2026-12-25; the comparison with Entra and other tenants are open                                                                                                                                    | **Live open (GR-02)**  |
| R-04 | Pages followed to the end; repeated link, page limit or broken page makes the list incomplete                                                                            | `GraphTransport.readAll`                                                        | `transport` "reading a list to its end"                                                                                                                                                                                              | Synthetic              |
| R-05 | Throttling: `Retry-After` honoured; back-off without it; long wait postponed per tenant and application                                                                  | `GraphTransport.send`; `identity-engine.ts`; Migration (`provider_quota_waits`) | `transport`; INT "a long wait applies to the tenant and application", "short throttling"                                                                                                                                             | Synthetic              |
| R-06 | A list is stored only after a complete read, in one transaction; otherwise the old data and date stay                                                                    | `identity-engine.ts`; `sync_commit_directory`                                   | INT "a failure on a later page stores nothing", "a job another worker took over"; pgTAP `035` "a read with a lost batch is not stored", "the date of the complete read is stored together with its rows"                             | Synthetic              |
| R-07 | One refused or failed list does not stop the others; the job is partial and retries only what failed. If all four fail for a while, the connection stays on the schedule | `identity-engine.ts`; `directorySummary`                                        | INT, also "all four lists failing for a while" and "Microsoft Entra unreachable"; `directory-read`; ISO GR-C                                                                                                                         | Synthetic              |
| R-08 | An empty user list is a failed read; other lists may be empty                                                                                                            | `graph/reader.ts`; `sync_commit_directory`                                      | `reader`; pgTAP `035`; INT                                                                                                                                                                                                           | Synthetic              |
| R-09 | Missing objects are marked "no longer returned" and unmarked when they return                                                                                            | `sync_commit_directory`                                                         | INT; pgTAP `035`                                                                                                                                                                                                                     | Synthetic              |
| R-10 | `hint`, `secretText`, `key` and thumbprints dropped before storage and logging                                                                                           | `graph/parse.ts`; allowlist in the database                                     | `reader`, also "unreadable credential"; INT "stores only announced properties"; pgTAP `035`. An entry that is not readable makes the whole list incomplete                                                                           | Synthetic              |
| R-11 | One single sign-on certificate is one entry                                                                                                                              | `graph/parse.ts`                                                                | `reader` "a SAML signing certificate is one certificate"                                                                                                                                                                             | Live open              |
| R-12 | Managed identities listed, never reported as expiring                                                                                                                    | Migration (`directory_search`, `directory_credential_alerts`)                   | pgTAP `035`; INT                                                                                                                                                                                                                     | Synthetic              |
| R-13 | "No credentials" only when Microsoft returned both lists empty; otherwise "Not returned"                                                                                 | `graph/parse.ts`; `directory-view.tsx`                                          | `reader`; pgTAP `035`; `identity-page`                                                                                                                                                                                               | Synthetic              |
| R-14 | Unknown object types stored and shown as Microsoft names them                                                                                                            | `graph/parse.ts`                                                                | `reader`; INT                                                                                                                                                                                                                        | Synthetic              |
| R-15 | Logs hold status, allowlisted codes and counts; no name, address, token or body                                                                                          | `safeGraphCode`; `identity-engine.ts` (`log`)                                   | `transport` (F-240); `access`; INT searches every job event and the audit log, also for the name of another API                                                                                                                      | Synthetic              |
| R-16 | Lost lease stops writing                                                                                                                                                 | Lease checks in every write function                                            | INT "a job another worker took over stores nothing more" and "disconnected during the read"; pgTAP `002`                                                                                                                             | Synthetic              |
| R-17 | Schedule and "Sync now" as for Azure                                                                                                                                     | `request_sync`, `enqueue_scheduled_syncs`                                       | pgTAP `035` (sections 7 and 12); INT                                                                                                                                                                                                 | Local                  |

## 3. The application's own permissions (GR-10)

| No.  | Requirement                                                                                                                     | Implemented in                            | Checked by                                                                                                                                                  | Status    |
| ---- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| P-01 | A known write permission of Microsoft Graph refuses the connection, before anything is stored                                   | `graph/permissions.ts`; `graph-access.ts` | `permissions`, `access`, `connection-actions`                                                                                                               | Live open |
| P-02 | The check repeats in every job; a write permission stops it before any list is read, also when a later check cannot be repeated | `identity-engine.ts` (`checkPermissions`) | INT "a write permission stops the job before any list", "a write permission found earlier still refuses"; pgTAP `035` section 9b (kept in the database too) | Synthetic |
| P-03 | Further read permissions are only named                                                                                         | `graph-status.tsx`; wizard result         | `access`; `permissions`; demo page viewed                                                                                                                   | Synthetic |
| P-04 | What cannot be decided is called "could not tell" or "not checked", never "read only"                                           | `checkAssignments`, `notChecked`          | `permissions`; `access`; INT "without Application.Read.All"                                                                                                 | Synthetic |
| P-05 | The limits of the check are stated beside every result                                                                          | `PERMISSION_CHECK_LIMIT`                  | `identity-page` "details say what the permission check established"; demo page viewed                                                                       | Local     |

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
3. **Unknown ids, other APIs and names such as `Sites.Selected`** are "could not tell": connected and named, not refused. Role
   ids are chosen per API. If another API has a role with the id of a Graph write permission, the id is named, but it does not
   prove a write permission. If two APIs are named "Microsoft Graph", their reads are "could not tell" as well. A write
   permission of either is refused, because it can belong to the real one, and the message says that this is not certain.
4. **Permissions that act without changing directory data**, such as `Mail.Send`, are treated as write and refused.
5. **Time:** a permission granted a moment ago may not appear yet. The next synchronization checks again.

## 4. Data states (plan 6.2)

Each state in Identity, Clients, Connections and the report comes from one function, `directoryRead` in
`src/lib/domain/directory-read.ts`. "Read completely" is said only when the **latest** attempt read the list. If a job ends
before the lists, its worker stops for good, or Microsoft asks to wait, each list keeps its data and date and says why it was not read again.

| No.  | State                                    | Shown                                                                                                                                 | Checked by                                                                                                         | Status    |
| ---- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------- |
| S-01 | Not connected                            | "Microsoft Graph is not connected"; Azure pages unchanged                                                                             | `identity-page`, `rbac-names`; `auth.spec.ts`; demo viewed                                                         | Local     |
| S-02 | Connected, not read yet                  | "The first read has not finished"; no number                                                                                          | `directory-read`, `identity-page`, `report-sections`                                                               | Synthetic |
| S-03 | No permission                            | Names the list, the permission and who can approve it; no number                                                                      | `directory-read`, `identity-page`; ISO-UI; demo viewed at 375 and 1280 px                                          | Synthetic |
| S-04 | Empty                                    | "Microsoft returned no groups on …"                                                                                                   | `directory-read`, `identity-page`; INT                                                                             | Synthetic |
| S-05 | Failed, stopped or postponed, older data | "The last read failed. Showing data of …", "Synchronization is stopped for this connection.", "Microsoft Graph limited the requests." | `directory-read`, `identity-page`, `report-sections`; INT; ISO-UI                                                  | Synthetic |
| S-06 | Stale                                    | Date of the last complete read and the mark "Stale"                                                                                   | `directory-read`, `identity-page`, `report-sections`                                                               | Synthetic |
| S-07 | Disconnected, data kept                  | "Disconnected … kept until …"                                                                                                         | `directory-read`, `identity-page`, `action-center-graph`                                                           | Synthetic |
| S-08 | Request to CloudLedger failed            | An error with a retry, never "not connected"                                                                                          | `identity-page`, `rbac-names`                                                                                      | Synthetic |
| S-09 | An unread value is never 0               | "Unavailable", "Not read yet" or "Not returned"                                                                                       | `identity-page`, `report-sections`. pgTAP `035` checks only that the read dates are cleared together with the data | Synthetic |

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

| No.  | Requirement                                                                                                                                                       | Implemented in                                                                 | Checked by                                                                                                                                                                      | Status    |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| N-01 | One entry per application, Microsoft's date, no severity                                                                                                          | `action-center.ts`; `directory_credential_alerts`                              | `action-center-graph`; pgTAP `035`; demo viewed                                                                                                                                 | Synthetic |
| N-02 | Stays and says so when the data is old, refused, disconnected or left out by the latest answer; each credential is judged by its own list; never closed as solved | `action-center.ts`; `directory_credential_alerts` (`confirmed`)                | `action-center-graph`; pgTAP `035` section 9                                                                                                                                    | Synthetic |
| N-03 | Notices at 30 days, 7 days and expiry, once each; first threshold per organization                                                                                | Migration (`sync_notify_credentials`, `notify_expiring_credentials`); Settings | pgTAP `035` section 8b (one credential through every stage; the stored dates are moved, because time does not pass inside a test); `validation.test.ts` (limits of the setting) | Synthetic |
| N-04 | The first read sends one summary                                                                                                                                  | `credential_notice_baselines`                                                  | pgTAP `035`; INT "announces the first read once per connection"                                                                                                                 | Synthetic |
| N-05 | Only members with Identity and access to the client, also for notices received before the role or the client was taken away                                       | Notification category permission; policy `notifications_select`                | pgTAP `035` section 9c; INT                                                                                                                                                     | Local     |
| N-06 | CloudLedger's own expiring connection secrets are announced too (Azure and Graph)                                                                                 | `notify_expiring_credentials`                                                  | pgTAP `035` "CloudLedger's own credential is announced too"                                                                                                                     | Local     |
| N-07 | Email for the new category                                                                                                                                        | Existing email outbox                                                          | Not sent or viewed for this category                                                                                                                                            | Partial   |

## 8. Reports, print and PDF (plan 6.4)

| No.  | Requirement                                                                                                                      | Implemented in                         | Checked by                                                                                                                                                                                                                                                              | Status    |
| ---- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| D-01 | "Microsoft identity": counts, credentials, coverage and dates; no list of people                                                 | `report-identity.tsx`                  | `report-sections` "Microsoft identity report"; demo viewed at 375 and 1280 px                                                                                                                                                                                           | Synthetic |
| D-02 | Requires `identity.view`, also when requested directly                                                                           | Migration (insert policy of `reports`) | pgTAP `035` "finance cannot request the identity report"                                                                                                                                                                                                                | Local     |
| D-03 | Executive summary: one line, only with a Graph connection and `identity.view`                                                    | `useIdentityLine`                      | `report-sections`                                                                                                                                                                                                                                                       | Synthetic |
| D-04 | Loading, refused, unread and old sections are named, never 0                                                                     | `report-identity.tsx`                  | `report-sections`                                                                                                                                                                                                                                                       | Synthetic |
| D-05 | Print and PDF complete                                                                                                           | Shared print view                      | `responsive/print.spec.ts` (A4 and Letter, upright and sideways: a layout check in the browser and one PDF generated per format, not a reading of the pages); one A4 PDF of the demo report was read page by page. Not printed on paper, not checked with a long report | Synthetic |
| D-06 | CSV for groups and applications with the state and date of the list; no export of people; an interrupted export is named partial | `directory-list.tsx`                   | `identity-page` "Users: names without a file to download", "the file" (groups, both application lists, failed, disconnected, partial)                                                                                                                                   | Synthetic |

## 9. Operation and release (plan 5.6, 7, 9)

| No.  | Requirement                                                                 | Implemented in                                                | Checked by                                                                                                                                                          | Status    |
| ---- | --------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| O-01 | Controlled run: one connection per provider; one authorized identity job    | Migration (`scoped_worker_connection`); `controlled-sync.ts`  | `c1-scoped-worker.test.ts` "accepts one Azure and one Microsoft Graph connection side by side"; pgTAP `032`; `controlled-sync-args`. Not yet reviewed independently | Partial   |
| O-02 | Upgrade changes no existing row and no queued job; refuses while a job runs | Migration                                                     | UPG on a disposable database: rows, queued jobs, and the refusal while a job runs. **Not applied to the development database**                                      | Local     |
| O-03 | Isolated run without internet: several organizations, clients, tenants      | `tests/isolated`                                              | ISO, ISO-UI                                                                                                                                                         | Synthetic |
| O-04 | Existing Azure behaviour unchanged                                          | Azure engine untouched                                        | Complete existing suites. Tests that had to change are listed in section 10                                                                                         | Synthetic |
| O-05 | Documents, register, guide                                                  | `docs/`                                                       | `docs-claims.test.ts` (links); read                                                                                                                                 | Local     |
| O-06 | Privacy Policy, legal review, public website texts                          | Conditions in `DEPLOYMENT_READINESS.md` and `LEGAL_REVIEW.md` | —                                                                                                                                                                   | **Open**  |
| O-07 | Live test (G7)                                                              | —                                                             | —                                                                                                                                                                   | **Open**  |
| O-08 | Independent security review (G6)                                            | —                                                             | Independent review by another AI agent (Codex) on 2026-12-25, section 13: code only, nothing executed. A review by a person is open                                 | Partial   |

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

On disposable databases with synthetic data. The numbers are those after the independent review (section 13). CI runs unit,
component, pgTAP, integration and browser tests; the isolated acceptance is not part of CI.

| Suite                                       | Tests                      | Result and when                                                                                                                      |
| ------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Unit                                        | 1,217                      | passed, after the change for the shared tenant                                                                                       |
| Component                                   | 259                        | passed, after the change for the shared tenant                                                                                       |
| pgTAP                                       | 739 assertions, 35 files   | passed on the final migration                                                                                                        |
| Schema lint, generated types                | -                          | clean, identical, on the final migration                                                                                             |
| Integration, complete                       | 581 (10 skipped by design) | passed after the second round of corrections, before the last changes of the migration                                               |
| Integration, Graph, worker, queue and roles | 108 (4 skipped by design)  | passed on the final migration                                                                                                        |
| Integration, shared tenant and isolation    | 58                         | passed, with the change for the shared tenant (`graph-tenant-notice`, `rls`)                                                         |
| Upgrade with waiting jobs                   | 2 scenarios                | passed on the final migration                                                                                                        |
| Isolated acceptance, no route to a network  | 27                         | 1 failed first: the test did not know that a postponed list keeps its own wait (CX-R-01). Test corrected, all 27 repeated and passed |
| Isolated browser acceptance                 | 23                         | passed; the Graph part was repeated after the corrected test and passed                                                              |
| Browser (Chromium), complete                | 540                        | before the review: 6 failed, corrected, the affected files repeated and passed. Not repeated locally after the review; CI repeats it |

Defects of this phase that the checks and the review found, all corrected:

- **Permission check:** after a write permission had been found, a job whose check could not be repeated went on reading.
  It now reads nothing until a check shows that the permission is gone (P-02).
- **Report on paper:** "Microsoft identity" was 48 px wider than an A4 page (D-05).
- **Connection form:** the first click on "Check and connect" could be lost after an invalid field (U-06).

One browser failure (`sparse-dashboard`) and one in the repetition (`wrong credentials`) came from a slow answer of the local
sign-in service, which asks Cloudflare's public test service for the CAPTCHA. Both passed when repeated.

## 12. Not implemented, partly implemented or not verified

**Not verified, because it needs Microsoft (live test, G7)**

- Whether `User.ReadBasic.All` returns the complete user list in every tenant (GR-02). In the two tenants read so far it returned a
  list; the numbers were not yet compared with the Entra admin center.
- Whether the three permissions behave the same in every tenant. One workforce and one customer directory returned all four lists.
- The exact answers for missing consent, a removed permission, an expired secret and a disabled application.
- How single sign-on certificates and managed identities look in a real tenant.
- Real page sizes, throttling and duration; large directories.
- That Microsoft's paging link needs no property selection of its own, and that the API is named exactly "Microsoft Graph" in
  the application's assignments.
- How long consent, or its removal, takes to have an effect.
- Outgoing access to `graph.microsoft.com` from a hosted environment.

**Partly done**

- **G-1, same application (C-05):** refused within one organization of CloudLedger, unless it was chosen for one client
  (GR-11, section 14). If another organization uses the application, CloudLedger does not say so, because that would disclose
  the other organization's connection. Inside the organization the refusal tells an administrator limited to some clients that
  this exact pair of tenant and application is in use, without naming a client. Accepted: the alternative is an application
  that opens the directory for a second client without a choice.
- **G-2, warning about a shared tenant (C-08):** names only clients the member can see. An administrator limited to some
  clients gets a neutral note for every tenant, with the same words whether or not a hidden client uses it (CX-B-01, section
  13). So nobody is told that a hidden client, or another organization, uses the tenant.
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

## 13. Independent review (Codex CLI, 2026-12-25)

An AI agent other than the author read the code, the migration, the tests, the plan and this matrix in a separate read-only
copy of the branch. It ran nothing: no test, database or network call. The author checked every finding in the code before
changing anything. After the corrections the agent read them again, in six short rounds; the last one found nothing new.

**Result:** 41 findings. 26 were confirmed defects (7 high, 18 medium, 1 low), nine of them in the corrections of this review or
left open by them. 10 were missing tests or claims stronger than their tests. 5 were not defects, deliberate choices or risks;
the owner decided two of those afterwards (CX-B-01 and CX-J-01, below).

**How it was divided:** connection and secrets; reading and data states; isolation in the database and in the application; names in
Azure RBAC; migration, worker and queue, with all 21 replaced database functions compared one by one; Identity, notices and
reports; tests and this matrix.

**What it did not cover:** it could not compare anything with Microsoft's service, it did not measure the cost of the row
level security, and it did not follow every caller of the shared modules (all reports, all notification paths). The first runs
stopped before the end of their files; the areas were repeated with the complete code in the request.

### Confirmed and corrected

| Id                        | Severity | Finding                                                                                                                                                                                                                             | Correction and evidence                                                                                                                                                                                                                                |
| ------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CX-A-01                   | High     | Replacing a secret erased a known write permission when the new check was not possible                                                                                                                                              | Refused in the action and kept in the database. `connection-actions`; pgTAP `035` 9b                                                                                                                                                                   |
| CX-C-01                   | High     | Credentials that Microsoft's latest answer left out were shown and announced as current                                                                                                                                             | `confirmed` per credential; said in the alert, notice, Action Center, report and CSV. pgTAP `035` 9; `action-center-graph`                                                                                                                             |
| CX-D-01                   | High     | A temporary failure of all four lists put the connection out of the schedule for good                                                                                                                                               | It stays `degraded` and is read again. INT "all four lists failing", "Microsoft Entra unreachable"                                                                                                                                                     |
| CX-D-02                   | High     | Rows were stored per list, but the date of the read only at the end of the job                                                                                                                                                      | Both in one transaction. pgTAP `035` 3; INT "a job another worker took over"                                                                                                                                                                           |
| CX-F-01                   | High     | A notice that names an application stayed readable after the role or the client was taken away                                                                                                                                      | Policy `notifications_select` for this category. pgTAP `035` 9c                                                                                                                                                                                        |
| CX-F-02                   | High     | A job could delete directory rows of another connection. No code did this; the database did not refuse it                                                                                                                           | Trigger before `delete`. pgTAP `035` 3                                                                                                                                                                                                                 |
| CX-H-01                   | High     | A role of another API with the id of a Graph write permission was called a write permission                                                                                                                                         | "Could not tell", with the id's name (section 3, case 3). `permissions`                                                                                                                                                                                |
| CX-A-02                   | Medium   | An unreadable credential entry was skipped, so stored credentials were marked as no longer returned                                                                                                                                 | The list is incomplete and nothing is stored. `reader`                                                                                                                                                                                                 |
| CX-B-02                   | Medium   | The name of a managed identity from the inventory ignored client, tenant and type (older than this phase)                                                                                                                           | All three must match. `rbac-scopes`                                                                                                                                                                                                                    |
| CX-E-01, CX-R-01          | Medium   | A job that stopped before the lists, or postponed them, left them as "complete"                                                                                                                                                     | Each list says why it was not read again. `directory-read`; INT                                                                                                                                                                                        |
| CX-S-01, CX-T-01, CX-T-02 | Medium   | A worker that stopped for good, or failed outside the engine, left the lists it had not reached as "complete". The first correction compared the clocks of worker and database and did not tell the attempts of one job apart       | The database records which attempt stored each list and, when the job fails, marks the others. INT "a worker that stopped for good", "a worker error outside the engine", "a list read only by an earlier attempt"; pgTAP `035` 11b                    |
| CX-S-02, CX-T-03          | Medium   | With two APIs named "Microsoft Graph", a write permission was attributed to the real one                                                                                                                                            | Still refused, because it cannot be ruled out. Message and heading now say "may have" and "possibly". `permissions`; `identity-page`                                                                                                                   |
| CX-T-04, CX-U-01, CX-V-01 | Medium   | The first correction of CX-S-01 could block a member who disconnects the connection at the same moment. Reproduced ("deadlock detected"). The next two either never repeated a skipped marking, or forgot it after a narrower retry | It gives up after half a second and records the lists that are still to be marked. Only a complete read of the list, or the maintenance run every five minutes, removes that record. INT "recovering a job while its connection is being disconnected" |
| CX-G-01                   | Medium   | One entry with credentials of two lists was judged by one of them                                                                                                                                                                   | Each credential by its own list. `action-center-graph`                                                                                                                                                                                                 |
| CX-G-02                   | Medium   | The CSV did not say that the list was old or disconnected; an interrupted export looked complete                                                                                                                                    | Two more columns; "partial" in the file name. `identity-page`                                                                                                                                                                                          |
| CX-G-03                   | Medium   | Group properties Microsoft left out were read as "no", which gave a wrong type                                                                                                                                                      | "Not returned", or the known part. `directory-read`                                                                                                                                                                                                    |
| CX-G-04                   | Medium   | The report said "None" although no list with credentials had been read                                                                                                                                                              | "Unknown". `report-sections`                                                                                                                                                                                                                           |
| CX-H-02                   | Medium   | The name of another API reached the job events. The second half of the finding is not correct: changes of a connection are not copied into the audit log                                                                            | Only a number is written. INT "the name of another API"                                                                                                                                                                                                |
| CX-L-01                   | Medium   | The wizard promised a refusal that is not possible when the permissions cannot be checked                                                                                                                                           | The text says both cases. `connect-graph-wizard`                                                                                                                                                                                                       |
| CX-F-03                   | Low      | The first threshold of any organization could be asked for with its id                                                                                                                                                              | Members only. pgTAP `035` 8                                                                                                                                                                                                                            |

Missing tests or claims stronger than their tests, all added or reworded: CX-C-02 (all stages of one credential), CX-C-04 (Letter
sideways; wording of D-05), CX-F-04 (access after a change of role, client or membership), CX-H-04 (disconnecting, schedule),
CX-J-02 (errors that counted as "sees nothing"), CX-K-01 (refusal while a job runs), CX-K-02 (application exports), CX-K-03 (wording
of S-09), CX-C-03 (G6 is not closed).

Two problems were found by the author while correcting: the warning about a shared tenant was left out silently when its query
failed (connecting is now refused with the reason), and the schema lint of CI had not been run locally before the first push,
where it failed.

CX-F-01 is corrected for the credential notices of this phase. The older notice categories still follow only the membership in
the organization, as before this phase ([limitation](../KNOWN_LIMITATIONS.md#microsoft-graph-identity)).

CX-T-05 (Low) asked to correct the description of CX-S-01 and CX-S-02 above, which is done. It also named CX-C-02 and CX-C-04 as open;
their tests exist (pgTAP `035` 8b; `print.spec.ts`, Letter sideways).

### Not a defect, or a risk

| Id      | Codex  | Assessment                                                                                                                                                                                                                                                          |
| ------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CX-B-01 | High   | **Decided by the owner and done after the review.** There was no warning when a client the member cannot see uses the same tenant. See "The shared tenant" below                                                                                                    |
| CX-J-01 | High   | **Decided by the owner: a separate task for the whole application.** New requests were refused, but names already loaded could stay on an open page. Done 2027-01-02. [How it works](./UI_UX_BACKLOG.md#application-wide-task-data-already-on-an-open-page-cx-j-01) |
| CX-L-02 | Medium | Risk, not observed: a second API named "Microsoft Graph". Its reads are now "could not tell"                                                                                                                                                                        |
| CX-H-03 | Medium | A paging link without a selection is followed. Microsoft documents that the link carries the original parameters and must be used unchanged. Part of the live test                                                                                                  |
| CX-B-03 | Low    | The CSV of role assignments has ids without a reason. Deliberate: [PRIVACY.md](../PRIVACY.md) says that it contains ids, not names                                                                                                                                  |

### The shared tenant (CX-B-01, decided 2026-12-25)

**Question:** may CloudLedger warn only when a client the member cannot see already uses the tenant? **No.** An administrator
can be limited to some clients. The warning comes before Microsoft is contacted, so no application or secret is needed to
get there: they could enter any tenant id and read from the answer whether a hidden client uses it. The missing name does not
help; the answer itself is the information.

**Chosen:** the note depends only on the member's own access, never on the tenant.

| Who                                     | Tenant used by a client they can see | Used by a hidden client    | Used by nobody, or only by another organization |
| --------------------------------------- | ------------------------------------ | -------------------------- | ----------------------------------------------- |
| Owner or administrator with all clients | Warning with the name                | Does not occur             | No question                                     |
| Administrator limited to some clients   | Warning with the name, and the note  | The note, and nothing else | The same note, word for word                    |

The note says that it appears for every tenant, that CloudLedger does not tell whether a hidden client uses this one, that the
copy holds the whole tenant, and whom to ask. It has to be confirmed. No query looks for hidden clients. If the member's own
access cannot be read, nothing is sent or stored.

**Checked** in `graph-tenant-notice` with the real Server Function, the member's own session and row level security; only the
authenticator step, the session check and Microsoft are replaced. The complete answers for the hidden and the unused tenant
are equal, before and after confirming. As a counter-check the note was made conditional for one run: the test failed.

**What stays:** the note cannot say that there is a problem, only that there may be one. Whoever sees every client
gets the name instead.

## 14. One or two App Registrations (GR-11, 2026-12-25)

Two requests of the owner of 2026-12-25: the two connection models, and clear guidance and states in the interface. Design:
[plan 3.9](./MICROSOFT_GRAPH_CORE_PLAN.md#39-one-or-two-app-registrations-gr-11). Migration: `20261225000200_shared_application.sql`.

Short names: ACT = `tests/unit/graph/shared-application.test.ts`; UI = `tests/unit/components/shared-connection.test.tsx`;
STATE = `tests/unit/domain/access-health.test.ts`; INT-S = `tests/integration/shared-application.test.ts`;
UPG-S = `tests/integration/upgrade-shared-application.test.ts`; ISO-S = GR-D in `tests/isolated/graph.acceptance.test.ts`;
WEB = `tests/isolated/e2e/graph.spec.ts`.

### The two models

| No.  | Requirement                                                                                                         | Implemented in                                                                               | Checked by                                                                                                                                        | Status    |
| ---- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A-01 | The customer chooses one or two App Registrations, with a short explanation of the difference                       | `choose-connection.tsx`                                                                      | UI "offers one or two applications"; WEB                                                                                                          | Local     |
| A-02 | One application can be the one of an existing Azure connection; nothing of Azure is lost                            | `connectWithStoredApplication`; `connect_shared_application`                                 | INT-S "is added with the stored secret; the Azure connection keeps everything"; UPG-S "adds Graph to the earlier Azure connection"; pgTAP `036` 4 | Synthetic |
| A-03 | The other direction: Azure is added to a Graph connection                                                           | As A-02                                                                                      | ACT "Azure is added to Graph"; pgTAP `036` 9                                                                                                      | Synthetic |
| A-04 | A new application for both; a service that is not approved yet does not stop the other                              | `connectSharedApplication`                                                                   | ACT "one new application for both"; UI "missing consent: Azure is connected"                                                                      | Live open |
| A-05 | Own status, results and jobs; a failure of one leaves the other alone                                               | Two rows in `cloud_connections`; engines unchanged                                           | INT-S "a problem of one service"; ISO-S (separate Worker processes)                                                                               | Synthetic |
| A-06 | Two App Registrations, Azure only and Graph only stay possible                                                      | `connect-azure-wizard.tsx`, `connect-graph-wizard.tsx`                                       | INT-S "an application each share nothing"; the earlier tests of both forms                                                                        | Synthetic |
| A-07 | Replacing the secret: both copies or neither, never one                                                             | `replace_shared_credential`; `CLG02`                                                         | INT-S "changes both copies or neither"; ACT "replacing the shared secret"; pgTAP `036` 6                                                          | Synthetic |
| A-08 | Replacing and disconnecting, or two replacements, at the same moment leave no half state and no older secret        | `private.lock_application`; the times of the replaced secrets in `replace_shared_credential` | INT-S "a replacement and a disconnect at the same moment", "of two replacements at the same moment the older check never wins"; pgTAP `036` 6     | Synthetic |
| A-09 | Disconnecting one keeps the other, in both directions; connecting again continues with its data                     | `revoke_connection_access`; `connect_shared_application`                                     | INT-S "disconnecting either one"; ISO-S; pgTAP `036` 7 to 9                                                                                       | Synthetic |
| A-10 | The dialog says what changes in CloudLedger and what stays in Entra                                                 | `connection-management.tsx`                                                                  | UI "managing a connection"; WEB                                                                                                                   | Local     |
| A-11 | Tenant, organization, client and right to manage are checked in the database; ids come from the existing connection | `get_shareable_credential`, `connect_shared_application`                                     | INT-S "isolation"; pgTAP `036` 2, 3 and 5                                                                                                         | Local     |
| A-12 | One application is never shared between clients or organizations                                                    | Trigger `enforce_connection_identity`                                                        | INT-S "inside one client only"; pgTAP `036` 5                                                                                                     | Local     |
| A-13 | The stored secret is never returned, shown or logged                                                                | `loadShareableCredential`; sealed for each connection id                                     | ACT (answers and calls contain no secret); pgTAP `036` 2                                                                                          | Local     |
| A-14 | One application is not shown as isolated; the shared risk is confirmed before connecting                            | `connect-shared-wizard.tsx`, `application-section.tsx`                                       | UI "says that the identity is shared", "not described as isolated", "not sent without both confirmations"                                         | Local     |
| A-15 | A write permission (GR-10): Graph refused; a new application stored for neither                                     | `connectSharedApplication`; `record_permission_check`                                        | ACT "connects neither (GR-10)", "Azure is not added", "remembered on Graph"                                                                       | Synthetic |
| A-16 | Existing connections, credentials and jobs survive the migration unchanged                                          | Migration `20261225000200`                                                                   | UPG-S, from the schema before Graph Core and from the first Graph schema                                                                          | Local     |
| A-17 | No broader Microsoft permission                                                                                     | `REQUIRED_PERMISSIONS` unchanged                                                             | `transport` "asks for three read permissions"                                                                                                     | Local     |

### Guidance and states

| No.  | Requirement                                                                                                | Implemented in                                         | Checked by                                                                                               | Status                                    |
| ---- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| B-01 | What is needed: tenant ID, client ID, secret; short text for the chosen model                              | `ConnectionBasics` in `setup-guide.tsx`                | UI "the short facts fit the choice"                                                                      | Local                                     |
| B-02 | Azure RBAC role for the chosen scope against Graph Application permissions with admin consent              | As B-01; `choose-connection.tsx`                       | As B-01                                                                                                  | Local                                     |
| B-03 | Why Application and not Delegated permissions                                                              | As B-01; guide                                         | UI "the short facts", "the guide has only its own steps"                                                 | Local                                     |
| B-04 | What each permission opens, and that it covers the whole tenant                                            | `PermissionTable`                                      | UI; `connect-graph-wizard`                                                                               | Local, `User.ReadBasic.All` live open     |
| B-05 | What one application shares and what stays separate                                                        | `setup-guide.tsx`, "One or two App Registrations"      | UI                                                                                                       | Local                                     |
| B-06 | Graph is optional; Azure works without it                                                                  | Chooser, short facts                                   | UI                                                                                                       | Local                                     |
| B-07 | Steps in Entra and for admin consent, compared with Microsoft's pages and linked                           | `setup-guide.tsx`, `microsoft-docs.ts`                 | Read on 2026-12-25; UI "links to Microsoft's own pages"                                                  | Local; not followed in a real tenant      |
| B-08 | A separate state for Azure and Graph after a check and after a synchronization                             | `access-health.ts`, `access-health.tsx`                | STATE; UI "one result per service"; WEB                                                                  | Live open                                 |
| B-09 | The states: successful, missing permission or consent, sign-in failed, temporary, partly read, not checked | `AccessState`                                          | STATE, one case for each                                                                                 | Live open                                 |
| B-10 | No guessed reason: "Possible causes" and what to check, unless Microsoft named it                          | `access-health.ts`, `sign-in.ts`                       | STATE "only possible causes", "is not explained away"; `azure-auth`                                      | Live open                                 |
| B-11 | Details without tokens or secrets                                                                          | `AccessHealthView`; stored texts are CloudLedger's own | UI "technical details on request"; WEB (the secret is not in the page)                                   | Local                                     |
| B-12 | Short texts in the form, details behind "View guide"                                                       | `SetupGuide` in a side sheet                           | UI; WEB at 1280 and 375 px                                                                               | Local                                     |
| B-13 | Mobile view and accessibility                                                                              | Forms and guide                                        | `accessibility.spec` (approvals and open guide), `responsive*` (five steps), WEB (375 px, focus returns) | Local; no physical phone or screen reader |

Rows marked **Live open** show how CloudLedger treats an answer that nobody has seen from the real service yet.

### What stays limited

- **One identity.** An exposed secret, a deleted application or a tenant policy against it affects both services. CloudLedger
  says so; it cannot prevent it.
- **An existing Azure connection is not stopped** when a write permission is found in the shared application. Reading Azure is
  limited by the Azure role. The Azure-only form does not look at Graph permissions at all.
- **Sharing works inside one client.** A tenant used by several clients needs applications for each.
- **The expiry of a shared secret** is listed for both connections, because each has its own row.
- **Consent, roles and the application stay in Microsoft** after disconnecting or deleting.
- **The database does not decrypt.** That the two copies hold the same secret is ensured by the server that seals them and by
  writing them together, not by a comparison in the database.
- **Client secrets only**, as before. Microsoft recommends certificates for production.
- **No request was sent to Microsoft.** How long a new role or consent takes, and the exact answers without consent, are open.

### Results of the checks

On disposable databases with synthetic data, after the corrections of section 15. These numbers replace those of section 11.

| Suite                                                           | Tests                      | Result and when                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit / component                                                | 1,302 / 293                | component passed. Unit, after the third round: two complete runs on a computer with almost no free memory had 3 and 2 failures, different tests each time, four of the five from the limit of five seconds. All of them passed when repeated. CI repeats the complete run |
| pgTAP                                                           | 833 assertions, 36 files   | passed on the final migration, after the third round                                                                                                                                                                                                                      |
| Schema lint, generated types                                    | -                          | clean, identical, on the final migration                                                                                                                                                                                                                                  |
| Integration, complete                                           | 602 (13 skipped by design) | passed on the final migration, after the third round                                                                                                                                                                                                                      |
| Upgrade from the schema before Graph and from Graph Core        | 2 starting points          | passed on the final migration, after the third round                                                                                                                                                                                                                      |
| Isolated acceptance, no route to a network                      | 30                         | passed before the third round, not repeated after it                                                                                                                                                                                                                      |
| Isolated browser acceptance                                     | 26                         | passed before the third round, not repeated after it                                                                                                                                                                                                                      |
| Accessibility and overflow (Chromium)                           | 55                         | 1 failed first (below), corrected and repeated                                                                                                                                                                                                                            |
| Connection screens, all viewports, Chromium, Firefox and WebKit | 108                        | the 30 runs of the new screens failed first (below), corrected and repeated                                                                                                                                                                                               |
| Browser (Chromium), complete                                    | -                          | not repeated locally; CI runs it. On `878101f` one test failed there (section 15, third round)                                                                                                                                                                            |

**Found by the browser:** the ways to choose an application had an invisible radio button. The card could be used, but it did not
look like a choice, and which one was chosen was shown only by color. The radio button is visible now. On a phone the table of
permissions scrolls sideways, with a shadow at its edge; this was not judged on a physical device.

## 15. Independent review of the two models (Codex CLI, 2026-12-25)

An AI agent other than the author read this change only (`30cae28..4866fd2`) in a separate read-only copy, in three parts: database
and stored secrets; server functions and the classification of Microsoft's answers; interface, states and documents. It ran
nothing. The author checked each finding in the code before changing anything.

**Result:** 14 findings. 10 were confirmed and corrected, 1 was not a defect, 1 cannot be reached, and 2 describe the same
limitation, G-1, which was known before. One more defect was found by the author while correcting CX-Y-03.

| Id                     | Severity     | Finding                                                                                                                                     | Assessment and evidence                                                                                                                                                                           |
| ---------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CX-Z-01                | High         | Before the first synchronization a new Azure connection said that Azure returned no subscription, whatever the check had found              | **Corrected.** The stored list counts only after a synchronization. STATE "a fact only after a synchronization or from the check"                                                                 |
| CX-Y-02                | High         | If the secret was replaced while a new application was being connected, Graph was stored with the other secret and shown as checked         | **Corrected.** The secret read back must be the one that was checked. ACT "a secret replaced since the check"                                                                                     |
| CX-Z-02                | High (risk)  | One synchronized source beside sources that were only checked could be called "Read completely"                                             | **Corrected.** Sources without a read are named and the state is "Partly read". STATE "never part of a complete read"                                                                             |
| CX-X-03                | Medium       | Of two administrators replacing the secret at once, the one whose check began first could overwrite the newer secret                        | **Corrected.** The replacement names the secrets it replaces; the later one is refused. INT-S "the older check never wins", which fails without the comparison; pgTAP `036` 6                     |
| CX-Y-03                | Medium       | A rejected replacement showed one text at the secret field, without saying which service rejected it                                        | **Corrected.** Both answers are named and each service shows its state; no field is blamed. ACT; UI                                                                                               |
| CX-Y-04                | Medium       | A synchronization that could not be queued after a replacement was not mentioned                                                            | **Corrected.** The message names the service. UI "for which service no synchronization was queued"                                                                                                |
| CX-Y-05                | Medium       | A rejection without Microsoft's code was described as a wrong secret                                                                        | **Corrected.** "Client ID or client secret, not saying which". `reader` "does not blame the secret"                                                                                               |
| CX-Z-03                | Medium       | For an application that is already connected the guide began with registering another one and creating a secret                             | **Corrected.** The guide starts with finding the connected application. UI "no new application or secret"                                                                                         |
| CX-Z-04                | Medium       | The guide said that a refused list stays empty, although earlier data is kept                                                               | **Corrected.** Text                                                                                                                                                                               |
| CX-Z-05                | Medium       | When the list of clients could not be loaded, the form said "Create a client first" (older than this change)                                | **Corrected.** Error with "Try again". UI "a failed list of clients"                                                                                                                              |
| Found while correcting | -            | The dialog for replacing the secret of a separate application did not show the state of its service                                         | **Corrected.** UI "shows the state of its own service"                                                                                                                                            |
| CX-X-01                | High         | A member could insert connections directly and set the choice without the form                                                              | **Not a defect.** Direct inserts were withdrawn from members in `20261207000300`. Now also asserted in pgTAP `036` 2                                                                              |
| CX-X-02                | High         | Two Azure connections that differ in letter case could both match one Graph connection                                                      | **Not reachable** through the application: connections are created only by functions that store the ids in lower case. Rows from before that rule are covered by CX-Q-03                          |
| CX-X-04, CX-Y-01       | Medium, High | The refusal of an application that is in use elsewhere in the organization tells an administrator limited to some clients that it is in use | **Known limitation, unchanged** (G-1). It needs the exact tenant and application ids and names no client. Every way to hide it would either allow the use without a choice or give a wrong reason |

### Second round, of the corrections only (`4866fd2..f6213d2`)

The same kind of reader found that the corrections of CX-Y-02 to CX-Y-05 and CX-Z-02 to CX-Z-05 hold, and reported four points.

| Id      | Severity      | Finding                                                                                                                          | Assessment and evidence                                                                                                                                                                               |
| ------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CX-Q-01 | High          | After a first synchronization that stopped before the list of subscriptions, "Azure returned no subscription" could still appear | **Corrected.** An empty list counts only after a synchronization that read it (`last_successful_sync_at`) and while the connection is neither stopped nor changed. STATE "proves no absence"          |
| CX-Q-02 | High          | CX-X-04 and CX-Y-01 are still observable                                                                                         | **Known limitation, unchanged** (G-1), as above                                                                                                                                                       |
| CX-Q-03 | Medium (risk) | Rows from before direct inserts were withdrawn could differ only in letter case, and only one of them would be found             | **Corrected as a precaution.** Such rows were not seen. A unique index without letter case; if such rows exist, the migration stops and applies nothing. pgTAP `036` 2, which fails without the index |
| CX-Q-04 | Medium (risk) | The time of a secret was the time of the transaction, so two writes in one transaction could look the same                       | **Corrected as a precaution.** The application makes one write per transaction. The time of the write is stored now. pgTAP `036` 6, which fails without it                                            |

### Third round: the last corrections, and the path of the first live test (`f6213d2..878101f`)

Two readers: one for the corrections of the second round and both migrations, one for the way from an existing Azure connection to
Microsoft Graph. Five points.

| Id      | Severity      | Finding                                                                                                                                                           | Assessment and evidence                                                                                                                                                                                                      |
| ------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CX-L-01 | High          | The refusal of an application that is in use elsewhere in the organization is still observable, and its text said that another connection exists                  | **Text corrected, limitation unchanged** (G-1). The text now states the rule and names whom to ask, for every caller alike. Whoever tries the exact pair of tenant and application can still conclude that it is in use. ACT |
| CX-L-02 | Medium        | Whenever Microsoft refused the sign-in with the stored secret, CloudLedger advised to replace the secret, also for a disabled application or an unknown tenant    | **Corrected.** A new secret is advised only when Microsoft named the secret as the reason; an unclear refusal gives it as a possible cause. ACT "a new secret is advised only when it is the reason"                         |
| CX-S-01 | Medium        | Azure's empty list of subscriptions can stay unmentioned after a run that read nothing else; earlier subscriptions stay counted when Azure no longer returns them | **Not a defect.** In the first case a true statement is missing, no false one is made. In the second every source is marked incomplete and the reason names the subscription (C1-14)                                         |
| CX-S-02 | Medium (risk) | If the clock of the server is set back, two secrets could carry the same time, and an older check could replace the newer secret                                  | **Corrected as a precaution.** The time of a secret is always later than the one before it. pgTAP `036` 6 "only moves forward"                                                                                               |
| CX-S-03 | Low           | The test of CX-Q-01 did not contain the value that the first, incomplete correction used, so it did not prove that the defect would be found                      | **Corrected.** With the first correction put back, three tests fail. STATE "proves no absence"                                                                                                                               |

**Found by CI on `878101f`:** one browser test (`auth.spec`) looked for the links of the connection page by their old texts, which this
change had renamed. The product was correct, the test was outdated. The complete browser suite had not been repeated locally, as
stated above. The test now looks for the new links by their exact names.

**Added:** INT-S "the order of the live test" follows plan 7.4 with synthetic answers: an Azure connection that was read and has a
waiting cost retry; Graph refused without consent, with nothing stored; Graph added without a secret; exactly one controlled job.
The Azure connection, its stored secret, jobs, subscriptions and resources are compared before and after, every column except the
mark of the shared application and the time of that change. Other Azure tables are not compared there.

### Fourth round: the corrections of the third (`878101f..093ca71`)

The corrections hold. Two points, both corrected: with an expired or rejected stored secret the text gave two places for the new
secret ("here" and the Azure connection; low; ACT "a new secret is advised only when it is the reason" now covers it), and plan 7.4
and this section claimed a little more than the check and the tests show. The wording is narrower now.

## 16. Several directories of one client (2026-12-25)

Request of the owner of 2026-12-25: several Microsoft Entra directories for one client, for example the organization's own and a separate
one for customers, and directories that Azure names but nobody connected. Design: [plan 3.10](./MICROSOFT_GRAPH_CORE_PLAN.md#310-several-directories-of-one-client).
Migration: `20261225000300_several_directories.sql`, applied to the development database on 2026-12-25 after a backup, a test restore and a
rehearsal on the restored copy. All rows, connections and waiting jobs are unchanged; only its two function bodies differ.

Short names: DIR = `tests/unit/domain/customer-directories.test.ts`; PAGE = `tests/unit/components/identity-page.test.tsx`; FORM =
`tests/unit/components/connect-graph-wizard.test.tsx`; REPORT = `tests/unit/reports/report-sections.test.tsx`; INT-D = "two directories of
one client" in `tests/integration/graph-identity.test.ts`; UPG-D = `tests/integration/upgrade-several-directories.test.ts`; WEB-D =
`tests/e2e/identity-directories.spec.ts`.

| No.  | Requirement                                                                                             | Implemented in                                                    | Checked by                                                                                          | Status        |
| ---- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------- |
| M-01 | Connected directories of a client in one place, with status and last complete read                      | `client-identity-card.tsx`, `identity-page.tsx`                   | PAGE "both directories in one place"                                                                | Synthetic     |
| M-02 | "Add another directory" with its own tenant ID, application and secret; also by typing any tenant ID    | `connect-graph-wizard.tsx`, `directories.tsx`                     | FORM "one more directory of the same client"                                                        | Synthetic     |
| M-03 | The same directory twice for one client is refused before Microsoft is asked                            | `graph-warnings.ts`, both connect actions; unique index           | `connection-actions`, `shared-application` (unit)                                                   | Local         |
| M-04 | Identity asks which directory; the choice is in the address; no list opens by itself                    | `identity-page.tsx`                                               | PAGE "Several directories"; WEB-D at 1280 and 375 px                                                | Synthetic     |
| M-05 | People of two directories are never merged, also not with the same address                              | Rows per connection and tenant                                    | INT-D "the same person in both stays two accounts"                                                  | Synthetic     |
| M-06 | Independent status and synchronization; one failing directory stops no other                            | One connection and one job per directory, as before               | INT-D "one with a wrong secret fails alone", "each with its own job"                                | Synthetic     |
| M-07 | A controlled synchronization of one of several directories; for Azure the strict rule stays             | `private.scoped_worker_connection`                                | pgTAP `032`; `c1-scoped-worker` "accepts each directory"                                            | Local         |
| M-08 | Directories Azure names are listed as not connected, with source, status and the limit of the list      | `customer-directories.ts`, `linked-directories.ts`                | DIR; PAGE; WEB-D                                                                                    | Synthetic     |
| M-09 | Nobody sees such a directory, or its link to a client, without access to that client and to Identity    | RLS on `resources` and `cloud_connections`; `useAzureDirectories` | INT-D "found only by those who may see that client"; PAGE "finance", "viewer"; `permissions` (unit) | Local         |
| M-10 | Nothing is read from a directory before it is connected; no new permission or request                   | No request exists                                                 | `transport` (unit): the allowed requests are unchanged                                              | Local         |
| M-11 | Notices, Action Center and report name the directory; its numbers are never added to another's          | `private.notify_directory_credentials`; `report-identity.tsx`     | pgTAP `035` 8; `action-center-graph`; REPORT                                                        | Synthetic     |
| M-12 | Existing connections, secrets, jobs and rows stay as they are                                           | The migration replaces two function bodies                        | UPG-D                                                                                               | Local         |
| M-13 | Customer directories: the missing sign-in address is explained, without a broader permission            | `CUSTOMER_EMAIL_NOTE`                                             | PAGE; WEB-D                                                                                         | **Live open** |
| M-14 | Older expired credentials are counted in the report; a number that cannot be read is said, not left out | `report-identity.tsx`                                             | REPORT                                                                                              | Synthetic     |
| M-15 | Enterprise applications registered in the directory can be filtered                                     | `LiveRepository.registeredHere`                                   | INT-D "the filter for applications registered in the directory"                                     | Synthetic     |

**Limits**

- The list of directories that are not connected can be incomplete ([sources](../AZURE_PROVIDER_CONTRACTS.md#finding-further-directories)).
- Two requests at the same moment for the same tenant can both ask Microsoft before the database stores one of them.
- Not tried with a real customer directory: whether the three permissions return the four lists there, which addresses customers have, and
  how long a very large directory takes.

### Independent review (Codex CLI, 2026-12-25)

Two parts (database and server; screens, report and documents), then a second round of the corrections only.

**Confirmed and corrected**

| Finding                                                                                                                 | Severity | Correction                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------- |
| Found directories loaded before a role change could stay on an open page                                                | high     | Nothing is shown without the permission, also when it is still in the browser's memory              |
| A link Azure no longer returns could win over a current one for the same tenant                                         | medium   | A current link comes first (DIR)                                                                    |
| Only the first 500 linking resources were read, without saying so                                                       | medium   | All pages are read (DIR)                                                                            |
| The link of a notice about credentials in both application lists opened only one of them                                | medium   | It opens the overview of the directory, which shows both (pgTAP `035`)                              |
| In the form, a tenant ID suggested for one client stayed when another client was chosen                                 | medium   | It is cleared; a typed one stays (FORM)                                                             |
| When the number of older expired credentials could not be read, the executive summary could say "No expired credential" | medium   | The report, the summary and the file name the list whose number is not known (REPORT, second round) |
| "\_" in the search of the new filter matched any character                                                              | low      | It is taken as written (INT-D)                                                                      |
| After choosing a directory with the keyboard, the focus was lost                                                        | low      | It moves to the directory selector                                                                  |
| The plan said more about listed Azure tenants than the code does                                                        | low      | Plan 3.10 states the condition                                                                      |

**Not a defect:** two requests at the same moment (see Limits); "Not connected" for a member who may not see connections, because no role has
Identity without connections and inventory (now fixed by a test); guest user billing links, whose label names exactly that and claims no
ownership; synthetic connections, which exist in demo workspaces only.

### Results of the checks (section 16)

On disposable databases with synthetic data, 2026-12-25.

| Suite                                                                    | Tests                      | Result                                                                                                                                                                            |
| ------------------------------------------------------------------------ | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit / component                                                         | 1,322 / 320                | passed on the final code. One earlier unit run had one test over the limit of five seconds while the isolated stack was running; it passed alone and in the repeated complete run |
| pgTAP, schema lint                                                       | 842 assertions, 36 files   | passed, clean                                                                                                                                                                     |
| Integration, complete                                                    | 608 (16 skipped by design) | passed, before the two corrected link names below, which change no data access                                                                                                    |
| Upgrade from `20261225000200` with existing connections and queued jobs  | 1 starting point           | passed; connections, credentials and jobs unchanged                                                                                                                               |
| Isolated acceptance, no route to the internet                            | 30                         | passed                                                                                                                                                                            |
| Isolated browser acceptance                                              | 26                         | passed; every user opens each directory they may see and finds only its people                                                                                                    |
| Browser (Chromium), complete, with accessibility and the responsive part | 555                        | 552 passed, 3 failed (below); corrected, and the 89 tests of the affected files passed on a new build                                                                             |

**Found by the browser:** a link and a button of the new parts had a name for screen readers that did not contain their visible text (two
failures, light and dark theme). Both names are corrected. The third failure was a fixed number in a test: the demo workspace has two more
resources, which are the examples of a found directory. One test was an expected failure since C7.1 (C71-B6; see section 18).

**Not run:** Firefox and WebKit, a physical phone, a screen reader, and anything with the real Microsoft Graph.

## 17. Client, tenant, services and monitoring scope (2026-12-26)

Requests of the owner of 2026-12-26: a clearer way to connect Azure and Microsoft Entra, the choice of subscriptions before the first
synchronization, and Connections as client → tenant → services. Design: [plan 3.11](./MICROSOFT_GRAPH_CORE_PLAN.md#311-client-tenant-services-and-monitoring-scope).
Migration: `20261226000100_subscription_choice.sql`, applied to the development database on 2026-12-26 with its own approval, after a backup, a
test restore and a rehearsal. Every earlier row, selection, stored credential and waiting job is unchanged. No synchronization ran since.

Short names: START = `tests/unit/components/connect-start.test.tsx`; CHOICE = `tests/unit/components/subscription-choice.test.tsx`; AZ =
`tests/unit/components/connect-azure-wizard.test.tsx`; FORM = `tests/unit/components/connect-graph-wizard.test.tsx`; CONN =
`tests/unit/components/connections-page.test.tsx`; GROUP = `tests/unit/domain/tenant-groups.test.ts`; STATE =
`tests/unit/domain/service-state.test.ts`; PG = pgTAP `037_subscription_choice`; INT-S = `tests/integration/subscription-choice.test.ts`; UPG-S =
`tests/integration/upgrade-subscription-choice.test.ts`; WEB-S = `tests/e2e/connect-flow.spec.ts` (1280, 768 and 375 px).

| No.  | Requirement                                                                                                                                               | Implemented in                                                 | Checked by                                                                                                               | Status        |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------- |
| T-01 | Client first, then Azure, a directory or both, then one or two App Registrations; only steps that apply                                                   | `connect-start.tsx`                                            | START; WEB-S                                                                                                             | Synthetic     |
| T-02 | Azure roles and Microsoft Graph permissions: what, how far, who approves                                                                                  | `connect-start.tsx`, `wizard-parts.tsx`                        | START; FORM                                                                                                              | Synthetic     |
| T-03 | No data of a subscription is collected before the choice, also not by a scheduled run; the permission check is said before the secret is sent             | `request_sync`; `engine.ts`                                    | PG; INT-S "before the first choice"; AZ; WEB-S                                                                           | Synthetic     |
| T-04 | Later subscriptions need approval by default; including them is a visible choice, and both are announced                                                  | `private.subscription_choice`; `engine.ts`                     | PG; INT-S "found later"; CHOICE                                                                                          | Synthetic     |
| T-05 | Existing connections, selections, credentials and jobs stay as they are                                                                                   | The migration changes no row                                   | UPG-S                                                                                                                    | Local         |
| T-06 | A review before the first synchronization, and before anything is sent for a directory                                                                    | `subscription-choice.tsx`, `connect-graph-wizard.tsx`          | AZ; FORM; WEB-S                                                                                                          | Synthetic     |
| T-07 | Connections as client → tenant → Azure and Microsoft Graph, by the confirmed tenant ID only                                                               | `tenant-groups.ts`, `tenant-sections.tsx`                      | GROUP; CONN; WEB-S                                                                                                       | Synthetic     |
| T-08 | A subscription belongs to a tenant only when Azure said so; otherwise not confirmed                                                                       | `cloud_subscriptions.tenant_id`                                | PG; INT-S "the tenant of a subscription"; CONN                                                                           | **Live open** |
| T-09 | A detected directory is a tenant of its own, not connected; the paying subscription is not its own                                                        | `tenant-sections.tsx`                                          | CONN "one client, two directories"; WEB-S                                                                                | **Live open** |
| T-10 | Sign-in, permissions, synchronization and unknown are different states; one service does not affect another                                               | `service-state.ts`, `service-facts.tsx`                        | STATE; CONN "one service does not speak for the other"                                                                   | Synthetic     |
| T-11 | One subscription is not counted twice for a client, also after it was excluded                                                                            | `private.read_elsewhere`                                       | PG; INT-S "two connections of one client"                                                                                | Local         |
| T-12 | A subscription scope never narrows Microsoft Graph data; subscriptions are listed by tenant                                                               | `insights.ts`, `scope-refiner.tsx`                             | GROUP; `demo.spec` "never narrows the data of a directory"; WEB-S                                                        | Synthetic     |
| T-13 | Nobody sees or chooses for a client they may not see or manage                                                                                            | RLS; `choose_subscriptions`                                    | PG; INT-S "who may see and choose"; `authorization-matrix-r3`; WEB-S                                                     | Local         |
| T-14 | A choice of another member, or a run that is reading, is not overwritten                                                                                  | `choose_subscriptions` (`CL003`)                               | PG; INT-S "two members, and a run"; CHOICE                                                                               | Local         |
| T-15 | "Both" with administrator consent for Azure continues with the directory                                                                                  | `azure-consent.ts`, `connections-page.tsx`                     | `consent-routes`; CONN "part 2"                                                                                          | Synthetic     |
| T-16 | One approved read of the subscription list alone: exact organization, client, connection and job; one GET; never a Full Sync; the choice stays            | `controlled-sync.ts`, `worker.ts`, `SubscriptionListTransport` | `subscription-list-transport`; `controlled-sync-args`; `c1-scoped-worker` "the controlled read of the subscription list" |
| T-17 | A development worker for one organization: every client and connection of it, no other organization, no synthetic connection, no periodic synchronization | `organization-worker.ts`, `dev-worker.ts`                      | `organization-worker-args`; `organization-worker`                                                                        |

**Limits**

- Subscriptions stored before the migration are "Tenant not confirmed" until the list is read again.
- The same subscription can be monitored for two **clients**: the clients are separate on purpose. Totals of all clients then count it for each.
- A tenant has the name Microsoft gave it only if a connection stored it; otherwise its ID is shown. CloudLedger does not request the name:
  Microsoft Graph would need `Organization.Read.All`, and `GET /tenants` of Azure would be a new, unverified request.
- A tenant cannot be chosen as a filter of every module ([why](./MICROSOFT_GRAPH_CORE_PLAN.md#311-client-tenant-services-and-monitoring-scope)).

### Independent review (Codex CLI, 2026-12-26)

Two parts (database, server and worker; screens and wizards), then two rounds of the corrections only. The two corrections after the third round, both in the form, have component tests and were not reviewed again.

**Confirmed and corrected**

| Finding                                                                                                                                                               | Severity | Correction                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Texts said that nothing is read before the choice, but the permission check already sends small requests to at most three subscriptions                               | high     | The check stays: the product specification asks for it before the scope. Every text is corrected and the form says it before the secret is sent |
| The choice could change while a synchronization was reading                                                                                                           | high     | Refused until it has finished (PG; INT-S)                                                                                                       |
| A subscription excluded on one connection could be selected on another one, and its stored data was counted twice                                                     | high     | Refused while the first connection still holds its data (PG; INT-S)                                                                             |
| Of two members, the second silently overwrote the first                                                                                                               | high     | What each of them saw is compared; an older one is refused as a whole (PG; INT-S; CHOICE)                                                       |
| Members could change a selection around the checked function                                                                                                          | medium   | The direct right is removed (pgTAP `028`, PG)                                                                                                   |
| "Both" with administrator consent for Azure forgot the directory                                                                                                      | medium   | It is kept through both steps and offered on Connections (`consent-routes`; CONN)                                                               |
| A permission confirmed for a part of the subscriptions was shown as confirmed                                                                                         | medium   | "Only in part", as a warning (STATE)                                                                                                            |
| The dashboard did not say that items of a whole tenant stay under a subscription scope                                                                                | medium   | It says so                                                                                                                                      |
| An empty list was explained by one reason only                                                                                                                        | low      | Both reasons are named                                                                                                                          |
| Second round: a worker could take a queued job between the check for a running one and the stored choice                                                              | high     | The queued jobs are locked until the choice is stored; tried in both directions with two sessions (INT-S)                                       |
| Second round: a subscription that appeared while somebody was choosing was saved as excluded                                                                          | medium   | It is announced, and decided only when it is selected (CHOICE)                                                                                  |
| Third round: one that appeared and was selected could overwrite a later decision of somebody else, and one that was included automatically was missing from the count | medium   | It is sent as it was when it was selected; the count holds everything that will be monitored (CHOICE)                                           |
| Second round: texts named less than what is stored of the list                                                                                                        | medium   | Name, ID, state and tenant are named, and what the check keeps                                                                                  |
| Second round: looking for stored data had no matching index in five tables                                                                                            | medium   | The client is part of every condition, for which each table has an index                                                                        |

**Decided, not changed:** connections made before the migration follow "Require approval" for subscriptions found later, and a first
synchronization that was queued before any subscription was stored reads only the list (UPG-S); a disconnected connection that still holds the data
blocks a move and is named in the message; the same subscription under two clients counts for each; a tenant as a filter of every module is
a phase of its own.

### Results of the checks (section 17)

On disposable databases with synthetic data, 2026-12-26.

| Suite                                                                            | Tests                      | Result                                                                                                                                                                         |
| -------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Format, lint, types, unit and component                                          | 1,733                      | passed on the final code                                                                                                                                                       |
| pgTAP, schema lint                                                               | 915 assertions, 37 files   | passed, clean                                                                                                                                                                  |
| Integration, complete                                                            | 654 (23 skipped by design) | 631 passed                                                                                                                                                                     |
| Upgrade tests with existing connections, selections, credentials and queued jobs | 6 starting points          | passed; the one for this migration also after its last change                                                                                                                  |
| Browser (Chromium), complete, with accessibility and the responsive part         | 575                        | 575 passed; then one change in the form, a new build and the affected files again: 152 of 152                                                                                  |
| Isolated acceptance, no route to the internet                                    | 30                         | passed. The first run failed three load tests: their data said "not selected" without saying that somebody had decided it, and the new rule included it. The data is corrected |
| Isolated browser acceptance                                                      | 26                         | 25 passed; one still expected the form without its new review step, was corrected and passed on its own. Every user sees only their own organizations and clients              |

CI runs on Linux, whose letters are slightly wider: on a 320 px screen the kind of a customer directory left the Connections page by 7 px, which
seven browser tests reported. It wraps now, as the other long labels do; measured before and after with wider letters.

One earlier test (`error-redaction`) read less than before without failing on it: its connections shared one subscription under one client, which
is now read only once. It has a client for each case again, and checks that the later source was really read.

**Not run:** Firefox and WebKit, a physical phone, a screen reader, and anything with the real Azure or Microsoft Graph.

## 18. Redesign of connecting, Connections and Clients (2026-12-27)

Request of the owner of 2026-12-26: a simpler and denser interface, without a change of what CloudLedger may read or does. Design:
[plan 3.12](./MICROSOFT_GRAPH_CORE_PLAN.md#312-redesign-of-connecting-and-connections). No migration, no new permission, no new request to
Microsoft, no change of the worker. Everything here was checked with synthetic data.

**Files named in sections 1 to 17 that no longer exist:** `connect-start.tsx` is `connect-flow.tsx` and `connect-setup.tsx`;
`connect-azure-wizard.tsx`, `connect-graph-wizard.tsx` and `connect-shared-wizard.tsx` are `connect-auth.tsx` and `review-sync.tsx`;
`azure-connection-card.tsx` is `azure-row.tsx`, `graph-row.tsx` and `connection-detail.tsx`. Their tests (START, AZ, FORM) are in FLOW.

Short names: FLOW = `tests/unit/components/connect-flow.test.tsx`; FIRST = `tests/unit/components/client-start.test.tsx`; STATUS =
`tests/unit/domain/service-status.test.ts`; CONN, CHOICE and WEB-S as in section 17.

| No.  | Requirement                                                                                                     | Implemented in                                       | Checked by                                                         | Status    |
| ---- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------ | --------- |
| R-01 | Three steps for every service, with the confirmations, the tenant checks and the access check of before         | `connect-flow.tsx`, `connect-auth.tsx`               | FLOW; WEB-S                                                        | Synthetic |
| R-02 | The client of the header is used; without one it is chosen or created, never picked                             | `connect-flow.tsx`                                   | FLOW; FIRST; WEB-S                                                 | Synthetic |
| R-03 | A change of the client drops the secret, the answers and the selection                                          | `connect-flow.tsx` (one flow per client)             | FLOW; WEB-S "direct link and change of client"                     | Synthetic |
| R-04 | "Add another directory" and "Connect" of a client open the form at once                                         | `connect-path.ts`                                    | FLOW; CONN; FIRST                                                  | Synthetic |
| R-05 | No synchronization is queued before the last action; "Save without sync" queues none                            | `startSync` of the server actions; `review-sync.tsx` | FLOW; WEB-S reads the jobs from the database; `tests/unit/graph/*` | Synthetic |
| R-06 | One main state per service; a confirmed access is not synchronized data; the row and the details count the same | `service-status.ts`                                  | STATUS; CONN                                                       | Synthetic |
| R-07 | A disabled "Sync now" says why                                                                                  | `syncBlockedReason`                                  | STATUS; CONN                                                       | Synthetic |
| R-08 | A client or workspace without a connection: one action, no empty numbers, charts or tables                      | `connect-first.tsx`                                  | FIRST; WEB-S                                                       | Synthetic |
| R-09 | A list that could not be loaded is not "nothing connected", and is not asked for without end                    | `useNothingConnected`                                | FIRST                                                              | Synthetic |
| R-10 | No horizontal scrolling and no cut field at 1920, 1440, 1366, 1280, 1024, 768, 390 and 320 px, in both themes   | The layout follows the room of a card                | Measured on 20 screens; `tests/e2e/responsive`                     | Emulated  |

**Measured** at 1920 px, visible words of all screens on the way: one application for both 1,010 → 234; Azure alone 499 → 94; a directory
alone 746 → 111; Connections 367 → 147; a client without a connection 172 → 47. A client page with data has 371 → 284 words: its numbers
and their reasons are kept. Before, one card of 724 px was used of 1,400 px.

**Independent review** (Codex, read-only, on a separate checkout; two parts in the first round, the corrections alone in the second).

| No.  | Finding                                                                                                    | Severity | Result                                                                                                                                           |
| ---- | ---------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| UX-1 | Two access checks at once (two applications): the later answer replaced the earlier one                    | High     | Corrected: answers are added to each other; no way on while one is open (FLOW)                                                                   |
| UX-2 | After an administrator consent for Azure the person returns to Connections, not to Review & Sync           | High     | Not changed: the same before the redesign. Both connections are stored and listed, and the choice waits there. The step says it before it leaves |
| UX-3 | The job that reads the list of subscriptions ignored "do not start yet"                                    | Medium   | Corrected (`tests/unit/credential-actions.test.ts`)                                                                                              |
| UX-4 | The review named one confirmed tenant although two applications can stand in two                           | Medium   | Corrected: one line per service when they differ                                                                                                 |
| UX-5 | An answer that arrived after a change of the client did not say for which client                           | Medium   | Corrected: the notice names the client                                                                                                           |
| UX-6 | A refused access was called "Connected"                                                                    | High     | Corrected: "No access" when nothing is allowed, "Connected" with the problem when a part is (STATUS)                                             |
| UX-7 | A reconnected connection with older data was called "Synced"                                               | High     | Corrected: "Connected", with the age of the data (STATUS)                                                                                        |
| UX-8 | A waiting job hid how the last one ended; jobs that could not be loaded looked like no job                 | Medium   | Corrected (STATUS)                                                                                                                               |
| UX-9 | The stored message, the history and the subscriptions of a client were not reachable or wrong on a failure | Medium   | Corrected (CONN)                                                                                                                                 |

The second round looked at the corrections alone and named the cases they had left open. Corrected with a test each: consent preparation
counts as an open request (UX-1); while one of the two tenants is not known yet, the other one keeps the name of its service (UX-4); a
synchronization that was refused everything is "No access", not "Partial, 0 of 21" (UX-6); a waiting job also names a last
synchronization that did not finish, and "Look for subscriptions" is not offered while the jobs are unknown (UX-8). It called UX-2 a gap
as well: going on in the wizard after the consent needs its progress to be kept across the visit to Microsoft. That is a proposal of its
own. If Azure's list cannot be stored at that moment, a job that reads only the list is queued there, as before; no data is read.

Looking at the pictures found one more: at 390 px the name of a subscription in Review & Sync stood in a column of single letters, which no
check had measured. It is corrected, and `tests/e2e/responsive/probe.ts` now reports such a column on every screen it opens ("squeezed");
the rule failed on the earlier state.

**C71-B6** (a name that loads after its table) no longer happens in the sync history, which waits for the connections. Its expected failure
is a normal test now; the other tables stay open.

**Limits.** The wizard was run against synthetic answers of the server, never against Microsoft. The widths are emulated; no real phone,
tablet or Safari was used. The administrator consent was not run to its end.

## 19. Rotation of the encryption key, and the rehearsal before real tenants (2026-12-30)

Requested by the owner before a second directory and a client with an independent tenant are connected. Synthetic data
only: no Microsoft request, no real credential or key, no migration, no new permission.

**Rotation of CloudLedger's encryption key.** `pnpm credentials:rotate` read one answer of the Data API, so it handled
1,000 credentials and did not say that more remained. It is rewritten (`src/lib/encryption/rotation.ts`), with a
[procedure](../CREDENTIAL_KEY_ROTATION.md).

| Requirement                                            | How                                                                                                                                                                                                      | Evidence (`tests/integration/credential-rotation.test.ts`)                                                                                 |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Every credential, whatever the number                  | Pages by connection id until one is empty; compared with the count of the database                                                                                                                       | 0, 1, 999, 1,000, 1,001, 1,172, 5,000 and 10,000; shorter pages; an answer that ends early or repeats                                      |
| Safe to stop and to repeat                             | One compare-and-swap per credential                                                                                                                                                                      | Stopped on request, a killed process, a database that stops answering, lost answers, a second run                                          |
| Concurrent changes and two rotations                   | What someone else stored stays; versions only go up                                                                                                                                                      | Replaced, revoked, deleted and added during a run; two runs at once; a newer configuration                                                 |
| Everything stays readable                              | A new envelope is opened before it is stored; at the end all are read, opened and read again                                                                                                             | Every row opened with the cipher alone; a worker that reads all the time; a change during the final check                                  |
| Exact report, no false success                         | Processed, rotated, skipped, failed, not confirmed, remaining; "complete" is read from the database                                                                                                      | Damaged records, wrong and missing keys, the exit code                                                                                     |
| No key or secret in any output                         | Counts, connection ids, key versions, a one-way check value                                                                                                                                              | All output of the procedure searched for keys, secrets and envelopes                                                                       |
| A key other than the one of the application is noticed | `--to` with the check value printed with the settings of the application. The hosts have to be compared by a person (step 2 of the procedure); the database does not know which key belongs to a version | A rotation with another key than the named one is refused; two keys under one number end as "not complete" and a third key takes over both |

**Rehearsal** (`tests/isolated/e2e/onboarding.spec.ts`, [how it works](../ISOLATED_TESTING.md)). The real forms, server
actions, `@azure/identity`, credential storage and the restricted worker, against a local stand-in of Microsoft, without a
route to the internet. All directories hold objects with the same ids, so a mix of two tenants would be seen.

| Scenario                                   | Result                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One client with Azure and Microsoft Graph  | One App Registration for both; two credentials, two synchronizations                                                                                                                                                                                                                                                              |
| Second directory, its own App Registration | An application of another tenant is refused and nothing is stored; the other credentials stay byte for byte                                                                                                                                                                                                                       |
| Second client, independent tenant          | Two App Registrations; one permission missing first: "No access" for that list, "3 of 4 up to date"; complete after it was granted                                                                                                                                                                                                |
| Numbers                                    | Users, groups, app registrations and enterprise applications in the place of their own directory on Identity, Connections, the client page and in the report, for all clients and for each. The dashboard shows resources, costs and the state of every connection, no directory numbers; amounts in two currencies are not added |
| More than 1,000 objects                    | Up to 2,310 users, 1,350 enterprise applications, 1,005 groups and 1,003 app registrations in one directory, counted in the database and the page                                                                                                                                                                                 |
| Members                                    | A member of one client, a member without the right to directories and another organization see nothing that is not theirs on 13 pages                                                                                                                                                                                             |
| A detected directory                       | Named, never signed in to                                                                                                                                                                                                                                                                                                         |
| A directory that fails                     | The other four connections and all credentials are unchanged; its earlier data stays, with its age; a new secret starts one synchronization                                                                                                                                                                                       |
| A list with a missing page                 | The earlier complete list stays; only that list is tried again by itself                                                                                                                                                                                                                                                          |

**Corrected**

| No.   | What was wrong                                                                                                                                                  | Now                                                          |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| BS-01 | Key rotation stopped at 1,000 credentials without a word                                                                                                        | See above                                                    |
| BS-02 | The dashboard card "Connections" listed only Azure: a client with only Microsoft Graph had "No cloud connections", and a failed directory was not visible there | Both services, each named (`tests/e2e/connect-flow.spec.ts`) |
| BS-03 | An error while opening a stored credential could quote a part of what it held                                                                                   | One fixed message (`tests/unit/encryption.test.ts`)          |
| BS-04 | Of two encryption keys with the same version the last one was used silently                                                                                     | The configuration is refused                                 |
| BS-05 | Names of principals ended at 1,000 rows when one id stands in several directories of a client                                                                   | Read completely (`tests/integration/complete-reads.test.ts`) |

**Independent review** (Codex, read-only, on a separate copy; two parts, then the corrections alone).

| Finding                                                                                            | Severity | Result                                                                                                                                            |
| -------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hosts or two runs with different keys under one version                                            | High     | The command asks for the check value of the application's key; the rest is a step of the procedure, with a tested way out; see the proposal below |
| The final check compared only the number of credentials, so one replaced meanwhile could be missed | High     | Corrected: everything is read a second time and must be the same; a last check after the old key is gone                                          |
| The procedure showed the new key on the screen                                                     | High     | Corrected                                                                                                                                         |
| A single damaged record under the new key stopped the rotation without a way on                    | Medium   | The refusal names the records and what to do                                                                                                      |
| The check value had 32 bits; mixed backups, a restore and one setting were not described           | Medium   | 64 bits; described                                                                                                                                |
| A server that repeats a page would be read for ever                                                | Low      | An error now                                                                                                                                      |
| "The test does not shorten the page"                                                               | Low      | Not so; the test now shows the sizes it received                                                                                                  |
| Names of principals can end at 1,000 rows                                                          | Medium   | Corrected (BS-05)                                                                                                                                 |
| The dashboard did not say that a refresh of the Microsoft Graph connections failed                 | Medium   | Corrected                                                                                                                                         |
| Numbers were searched in the whole page, and the synthetic directories had different object ids    | Medium   | Corrected: the place of each directory, and the same ids everywhere                                                                               |
| A list of Microsoft Graph that changes between two pages, or a page that repeats under a new link  | High     | Not changed: part of the separate task about lists that change while they are read; a limitation                                                  |

**Found and not changed:** reads that end at 1,000 rows, connections with more than about 200 subscriptions, and lists of
Microsoft Graph that change while they are read ([known limitations](../KNOWN_LIMITATIONS.md)).

**Results of the checks** (2026-12-30, new databases, synthetic data): unit and component 1,940; integration 696, with
23 skipped by design; isolated acceptance 24 and 33 in the browser; 103 in the browser on the normal build, of the files
this change can touch. One isolated browser test failed first: it expected two texts that the review of all modules had
changed on 2026-12-29. It was adapted and passed. CI runs the complete browser suite, pgTAP and the schema lint.

**Proposed, not built.** The database could keep the check value of every key version, so that a host with another key
under the same number is refused when it stores its first credential. It needs a migration. Today the comparison is a
step of the procedure.

**Not proven by this.** How Microsoft words an error or orders its pages, an administrator's consent, and a real sign-in to
the second directory or the independent tenant.

## 20. Corrections after the audit of Microsoft Graph usage (2026-12-30)

A read-only audit on 2026-12-30 looked at everything CloudLedger does with Microsoft Graph data and found 18 confirmed
defects (C-01 to C-18). The owner approved the correction of 14 of them, C-01 to C-14. Synthetic data only: no Microsoft
request, no real synchronization, no change of the development database or its worker.

| No.  | What was wrong                                                                                                                             | Now                                                                                                                                                                                                                                                          | Evidence                                                                                                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C-01 | Search removed signs such as `#`, `(` and `,`, so a full user principal name with `#EXT#` found nobody                                     | The text is searched as it is written, also with the filter "Registered in this directory"                                                                                                                                                                   | INT (guest names, special signs, text that looks like a filter); unit `data/live-helpers`                                                                  |
| C-02 | 196 or more affected resources made the address of one request too long; the dashboard and the Action Center failed                        | Lookups are split by length and number                                                                                                                                                                                                                       | `large-lookups` through the real API (195, 196, 500 and 1,200; long Azure ids); unit `data/complete-lists`                                                 |
| C-03 | A member limited to some clients read the whole audit log through the Data API, the page and its file                                      | The row policy checks the client, also for entries about the client's own record. Entries without a client and of deleted clients need access to all clients                                                                                                 | `audit-access`; pgTAP `038`; `upgrade-graph-audit`; component `audit-page`; browser `audit-access`                                                         |
| C-04 | "No open items" although a source was never read                                                                                           | Said only after complete, current reads of everything the role includes; otherwise the page says what was not read, is old or is outside the role                                                                                                            | Unit `domain/action-coverage`; component `action-center-page`                                                                                              |
| C-05 | A credential disappeared 30 days after it expired, although nobody had replaced it                                                         | It stays until Microsoft no longer returns it or a complete read shows another date: one entry per directory and list in the Action Center, counts on Identity, and the filter "Expired". The text says that an expired credential is not a confirmed outage | Unit `domain/action-center-graph`; component `action-center-page`, `identity-page`                                                                         |
| C-06 | Retention of all organizations was one transaction, as were all credential notices: one slow or failing part stopped the rest on every run | A queue of small turns, one kind of data of one organization or one connection, whose order is stored before the work ([how](../DATABASE.md#retention))                                                                                                      | `retention` (failing, slow and locked data, 12,000 rows, several workers, a worker that dies, reconnecting in between); pgTAP `038`; `upgrade-graph-audit` |
| C-07 | A tenant that was connected again with another application was counted twice                                                               | The replaced connection is named as such and its lists are not repeated in the Action Center and the report                                                                                                                                                  | Unit `domain/action-center-graph`; component `report-sections`                                                                                             |
| C-08 | The CSV of the report did not say that a directory is disconnected                                                                         | Every row says it                                                                                                                                                                                                                                            | Component `report-sections`                                                                                                                                |
| C-09 | A CSV of a list could mix two reads and still count as complete                                                                            | The date of the complete read is compared before and after; a difference is said in the file                                                                                                                                                                 | Component `identity-page`                                                                                                                                  |
| C-10 | A connection that broke inside an answer of Microsoft Graph was not repeated                                                               | The answer is read inside the retry loop                                                                                                                                                                                                                     | Unit `graph/transport`                                                                                                                                     |
| C-11 | When the answer to storing a list was lost, the new rows kept the earlier date                                                             | The stored date decides, and a newer stored date is never overwritten                                                                                                                                                                                        | INT, "the answer to storing a list gets lost"                                                                                                              |
| C-12 | "N more in Applications" opened a list without the filter                                                                                  | The rest is shown in place                                                                                                                                                                                                                                   | Component `identity-page`                                                                                                                                  |
| C-13 | The report did not say which directory was not read                                                                                        | One note per directory                                                                                                                                                                                                                                       | Component `report-sections`                                                                                                                                |
| C-14 | The data notice of the dashboard ignored directories                                                                                       | Both services                                                                                                                                                                                                                                                | Component `freshness`                                                                                                                                      |

The new integration tests for C-01, C-02 and C-11 were also run against the earlier code and failed there; the upgrade test reads
the audit log as the limited member before the migration and sees all entries (C-03).

**Migrations.** `20261230000100_audit_log_client_access.sql` and `20261230000200_maintenance_turns.sql`. Tested on new
databases, on every earlier migration in order, and as an upgrade of a database with data, credentials and queued jobs: no row
changed. **Applied to the development database on 2026-12-31** with the owner's approval, after a backup and a test restore.
The worker contract stays 5.

**Independent review** (Codex, read-only). First round, four findings of medium severity, all confirmed and corrected: a kind of
data that always runs into its limit could keep later kinds waiting when the worker is started for each run; one slow connection
could undo the notices of all; an unreadable state after a lost answer could still lead to an older date; an empty Action
Center did not say that its data is old. Second round, on the corrections alone, two of medium severity: one passing error
while the state is read could fail a finished synchronization (corrected), and the time limit of the maintenance functions was
said not to work; it does through the Data API, which the test of a slow deletion shows, and the worker now also gives up
a call without any answer. Third round, on these corrections: one, the same limit for the earlier functions (corrected with
a test, not reviewed again); no way was found for a limited member to read another client's entries.

The browser test of the audit log found one more point: entries about a client's own record (created, renamed) name it only
as their target, so the member limited to that client did not see them, and the page called them "Organization". Corrected.

**Results of the checks** (2026-12-30 and 31, new databases, synthetic data): unit and component 2,032;
integration 737, with 29 skipped by design, on the version before the last corrections, and the files these touch again
afterwards; pgTAP 940; upgrade from `20261226000100` 6; isolated acceptance 30 and 33 in the browser. Browser, complete suite: 577
passed and one failed while preparing its data, because writing a large synthetic estate passed the limit of 8 seconds on a
busy computer. It passed when repeated. Repeated alone, the limit was passed in one of four runs without the new indexes and in
none of eight with them, so they are not the cause. Responsive matrix in Chromium, Firefox and WebKit: 1,712 passed, 26 skipped,
8 failed. Six of these were one screen of the test, not of the product: it opened a demo directory that has no permission for
groups and waited for a list of groups. One scrolled before the list was there. Both tests were corrected and passed when
repeated. One, the dashboard in WebKit at 568 × 320, was 329 pixels too wide once and correct in 14 repetitions. The cause was found
in the next phase: after the window becomes narrower a chart keeps its earlier width until it is drawn again, up to 266 ms
later, and widened the page for that moment. The box of a chart no longer lets it; a test holds a chart in that state in all three browsers. The first CI run failed on one browser test, the value of a chart after a tap. Chromium on Linux sends its
mouse back to 0,0 after a tap, which hides the value after some 15 ms; the earlier version does the same (4 of 6 each). The
test now rests that mouse on the chart and expects every tap to change the value: 24 of 24 on Linux, before 6 of 12.

**Decided by the owner on 2026-12-31.** A limited administrator does not see entries without a client, and expired credentials
stay in the Action Center until a reliable read resolves them. Both are as built.

**Later batches.** C-15 to C-18, the same retry for an interrupted answer of Azure, and the rest of the audit are in
[Identity expansion of V1](./IDENTITY_V1_EXPANSION.md).
