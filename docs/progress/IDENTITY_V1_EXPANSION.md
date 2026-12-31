# Identity expansion of V1 (2026-12-31)

The last planned functional expansion of CloudLedger V1. It follows the read-only audit of Microsoft Graph usage of
2026-12-30 (findings C-, L-, F-, H- and U-) and the owner's approval of 2026-12-31. Implemented and tested with synthetic
data only: no request was sent to Microsoft, no real tenant was synchronized, and the development database was not changed.

**Permissions did not change.** Everything below uses the three application permissions a Microsoft Graph connection already
has: `User.ReadBasic.All`, `Group.ReadBasic.All` and `Application.Read.All`. A connected directory is not connected again;
its next synchronization fills the new lists.

## 1. Requests to Microsoft Graph

All of them are `GET` on v1.0. The transport allows only these paths, `$select`, `$expand` and `$top` as written in
[`requests.ts`](../../src/lib/cloud/providers/graph/requests.ts), and Microsoft's own paging link for the same path.

| Data                                                           | Request                                                                                                                                                                   | Permission             | Since    |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | -------- |
| Users                                                          | `/users?$select=id,displayName,givenName,surname,userPrincipalName,mail&$top=999`                                                                                         | `User.ReadBasic.All`   | Phase 1  |
| Groups                                                         | `/groups?$select=id,displayName,description,mail,groupTypes,securityEnabled,mailEnabled&$top=999`                                                                         | `Group.ReadBasic.All`  | Phase 1  |
| App registrations, their credentials, permissions they ask for | `/applications?$select=id,appId,displayName,createdDateTime,signInAudience,keyCredentials,passwordCredentials,requiredResourceAccess&$top=999`                            | `Application.Read.All` | Extended |
| Enterprise applications, managed identities                    | `/servicePrincipals?$select=id,appId,displayName,servicePrincipalType,accountEnabled,appOwnerOrganizationId,alternativeNames,keyCredentials,passwordCredentials&$top=100` | `Application.Read.All` | Extended |
| Owners of app registrations                                    | `/applications?$select=id&$expand=owners($select=id)&$top=100`, then `/applications/{id}/owners` where the answer can be cut                                              | `Application.Read.All` | New      |
| Owners of enterprise applications                              | `/servicePrincipals?$select=id&$expand=owners($select=id)&$top=100`, then `/servicePrincipals/{id}/owners`                                                                | `Application.Read.All` | New      |
| Permissions granted to applications                            | `/servicePrincipals?$select=id&$expand=appRoleAssignments&$top=100`, then `/servicePrincipals/{id}/appRoleAssignments`                                                    | `Application.Read.All` | New      |
| Federated credentials                                          | `/applications?$select=id&$expand=federatedIdentityCredentials&$top=100`, then `/applications/{id}/federatedIdentityCredentials`                                          | `Application.Read.All` | New      |
| Direct members of groups                                       | `/groups?$select=id,visibility&$expand=members($select=id)&$top=100`, then `/groups/{id}/members`                                                                         | `Group.ReadBasic.All`  | New      |
| Names of the permissions that occur                            | `/servicePrincipals/{id}` or `/servicePrincipals(appId='…')` with `$select=id,appId,appRoles,oauth2PermissionScopes`                                                      | `Application.Read.All` | New      |
| The connection's own permissions (GR-10)                       | `/servicePrincipals(appId='…')/appRoleAssignments`                                                                                                                        | `Application.Read.All` | Phase 1  |

An owner or a member comes with its id and type only. Its name is shown when the directory's own list holds that object,
otherwise the id stays. No further property of a person is asked for.

**Not collected, because it needs a further permission:** delegated permission grants (`oauth2PermissionGrants`:
`Directory.Read.All`), owners of groups (`GroupMember.Read.All`), hidden members (`Member.Read.Hidden`), sign-in activity,
authentication methods, directory roles, account state of users.

### Microsoft Entra External ID (customer directories)

The same requests are documented for both kinds of tenants. CloudLedger does not assume that a customer tenant answers all of
them: each list and each relation has its own state, and a refused one says so without stopping the others. Which answers a real
customer tenant gives is part of the [acceptance](#12-acceptance-with-the-real-tenants).

## 2. How a relation is read

1. The four lists are read and stored first. A relation can only add to them: if it is refused, throttled or fails, users,
   groups, applications and credentials are current all the same.
2. A relation is read for 100 objects in one request (`$expand`). Microsoft returns about 20 related items this way and does
   not say that there are more, so an answer of 20 or more is read again for that object alone, to its last page.
3. Per run at most 5,000 objects are read alone, those that waited longest first; at most 50,000 entries for one object and
   500,000 for one relation. What was left out is marked with its reason and is never shown as "none".
   The same holds for an object whose own list Microsoft answers with "not found": the earlier answer is kept as an earlier
   one, and is no longer called complete.
4. Every object has its own state: complete, partly complete with a reason, or not read. Only a complete answer without an
   entry is "no owner" or "no member".

## 3. Members of groups: what can be said

Direct members are collected with the existing permission. CloudLedger does not claim the effective membership:

- members of nested groups are not resolved;
- Microsoft's v1.0 answer leaves out service principals, so a group never proves that an application is not a member;
- a group with hidden membership is marked "hidden", never "no members";
- a list that came on several pages can have changed in between; a missing member counts as gone only after two reads;
- a group with more than 50,000 members is not collected. It says so itself, and the report counts it as not read. The other
  groups stay complete, as with hidden membership: another synchronization would not change it.

A change of members is one entry per group and read with numbers, and up to 50 ids.

## 4. History (F-01)

- **Starting point.** Every list and every relation has its own. The first complete read creates no change. So does the
  first read after CloudLedger starts to ask for other properties.
- **Two complete reads.** An object, or an entry of a list with several pages, is "no longer returned" only after two
  complete reads without it (L-02). Reading to the last page does not prove one moment in time, and CloudLedger never says
  "deleted".
- **Partial, failed and refused reads create nothing.** An answer also states what it could not show. An entry is compared
  with the last answer that was able to show it, which can be older than the last one. A list of members that leaves out
  service principals therefore still says which people and groups came and went, and nothing about service principals; an
  answer about a group with hidden or unclear membership removes nobody and records nothing. What such an answer shows for
  the first time is recorded by the next one that can be compared.
- **Between which reads.** Every change names the last read before it that still had the earlier state. An absence is confirmed
  by the second read, so its period starts with the read before the first absence. An object that was already missing when
  the history began is marked, and is no change. Secrets, certificates and requested permissions come with their
  application; when Microsoft leaves one of these lists out, the next answer is compared with the last one that held it.
- **One attempt of a synchronization stores each list once.** A repeated commit is refused by the database, so it can never
  count as the second read without an entry.
- **No name of a person is stored in the history.** It is read from the directory while it is stored there, and is gone with
  it. The name of a group or an application is kept, because it is not personal data.
- **Retention.** 90 days unless the organization chooses 30 to 365 days in Settings. The restricted worker of one
  organization (`pnpm worker:dev`) still deletes nothing: on a computer that runs only that worker, the history stays until a
  general worker runs its maintenance. In a hosted environment the general worker does it; see
  [Deployment readiness](../DEPLOYMENT_READINESS.md).
- **A disconnected directory** loses its history with its other data, 30 days after it was disconnected (GR-05), also when the
  organization keeps the history longer.
- More than 1,000 changes of one kind in one read are one entry with their number.

## 5. Permissions with a high impact (F-12)

Requested permissions (`requiredResourceAccess`) and granted ones (`appRoleAssignments`) are kept apart everywhere. A
requested permission is never called granted.

"High impact" is a list of 32 application permissions of Microsoft Graph, chosen by Microsoft's published description of each,
in [`high-impact-permissions.ts`](../../src/lib/domain/high-impact-permissions.ts) and in the database; a test compares both.
Four reasons exist:

| Reason    | What the permission allows, in Microsoft's words                               |
| --------- | ------------------------------------------------------------------------------ |
| Access    | grant itself or others access: roles, permissions, credentials of applications |
| Directory | change users, groups or domains of the whole tenant                            |
| Content   | read or change mail, files, sites or messages of everybody                     |
| Devices   | change devices or read their recovery keys                                     |

It is a fact about the permission. It is not a finding of Microsoft, not a severity and not a verdict about the application.
Permissions of other APIs are listed with their published names and are never part of this list.

## 6. What each module shows

| Module                     | Addition                                                                                                                                                                                                                                                                                                                           |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity                   | Panel of every user, group and application: owners, credentials, federated credentials, permissions, members, Azure roles, history; checks per directory; filters for credentials, owners, origin, members and permissions; origin "this tenant", "Microsoft", "another tenant" or unknown                                         |
| Security                   | Tab "Identity checks" with facts from complete reads: expired and expiring credentials, no owner, high-impact permissions, with the date when a read is not current. No incident, severity or score. Access: Azure roles of principals that the directory does not return (F-04), and whose managed identity a principal is (F-08) |
| Recommendations            | Tab "Identity": for each check with a result, what can be done, Microsoft's own guidance and the directories it applies to, with a link to the applications. Named as steps CloudLedger suggests, apart from Azure Advisor; the applications are listed once, in Security                                                          |
| Governance                 | Tab "Applications": owners, credentials, permissions and federated credentials in numbers per directory, said to be CloudLedger's own and not Azure Policy compliance                                                                                                                                                              |
| Changes                    | Tab "Microsoft Entra ID" with the history and its filters. No file: it would hold names of people                                                                                                                                                                                                                                  |
| Action Center              | Credentials, one item for one secret of two services (L-08), CloudLedger's own application (F-03), app registrations without an owner, newly granted permissions with a high impact                                                                                                                                                |
| Notifications              | An app registration lost its last owner; a permission with a high impact was granted; a notice opens the application it names                                                                                                                                                                                                      |
| Connections                | One simple row per service, everything else under Details                                                                                                                                                                                                                                                                          |
| Clients                    | Numbers, state and checks of each directory                                                                                                                                                                                                                                                                                        |
| Search                     | Applications by name or application id over all directories the person may see (F-09)                                                                                                                                                                                                                                              |
| Reports                    | The identity report for one directory (H-09), with owners, permissions and coverage                                                                                                                                                                                                                                                |
| Dashboard                  | The identity items of the Action Center count in the existing list of open items; no card was added                                                                                                                                                                                                                                |
| Inventory                  | The managed identity of a resource, with a link to it in Identity (F-08)                                                                                                                                                                                                                                                           |
| Costs, Budgets, Monitoring | Nothing                                                                                                                                                                                                                                                                                                                            |

## 7. Who may see it (C-16, L-07)

`identity.view` is needed for every number and every fact of a directory, on every path. The database decides:

- all new tables and functions are limited by row-level security to clients in which the person has `identity.view`;
- numbers of rows, requests and time per list moved from `sync_jobs`, which is readable with `connections.view`, to
  `directory_read_results`; a trigger keeps it so, whichever worker writes a job;
- events of a directory job need `identity.view`; the job, its state and the reason of a failure stay visible to everybody who
  may see the connection, because it can only be managed with them;
- a notification is readable only while its reader still has the permission and the client it was sent for.

## 8. CloudLedger's own application (F-03, L-03, L-08)

An application is recognized by client, tenant and application id. Which of its secrets CloudLedger stores is not known:
Microsoft lists names, ids and dates, CloudLedger stores the value. So:

- Connections and Identity say "CloudLedger signs in with this application" and list all its secrets with their dates;
- only when **every** secret of the application ends within the alert period does CloudLedger say that the connection needs a
  new one;
- Azure and Microsoft Graph with the same application **and** the same entered end date are treated as one secret: one item, one
  notice. Two different dates stay two. The status of the two connections is always independent.

## 9. "Sync all" was considered and not built

One button for every connection of a client would start one job per connection. What speaks against it in V1:

- the result is not one: some jobs succeed, some fail, some are refused because one is already active, and the person needs all
  of them;
- Cost Management limits requests per tenant and Resource Graph per principal. Connections of one tenant started together make
  each other wait;
- each connection keeps its own permission check, lock and history, so the button saves clicks and no work.

The schedule already synchronizes every connection. If it is wanted later, it should queue the jobs one after the other and
show one line per connection.

## 10. Migrations

| Migration                                        | What it does                                                                                                                                                    | Existing rows                                                                                                                            |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `20261231000100_identity_information_access.sql` | Numbers of a directory job in their own table, events and notifications by the reader's permission                                                              | Numbers of earlier directory jobs are **moved**; the name of an API in a permission check is removed; notifications get their permission |
| `20261231000200_directory_relations_history.sql` | Relations, reads per object, names of permissions, history, starting points, two reads before "no longer returned", retention of the history, worker contract 6 | Unchanged                                                                                                                                |
| `20261231000300_directory_queries_notices.sql`   | Reading functions, filters, checks, notices, report of one directory                                                                                            | Unchanged                                                                                                                                |

Each is one transaction and refuses to run while a synchronization is running. The upgraded database serves the earlier worker
(contract 5) and the new one (6). The new worker refuses a database without the migrations. Order: stop the worker, back up, migrate,
start the new application and worker.

### Upgrading the local development environment

Only after the owner's explicit approval, in this order, in PowerShell. Dependencies, environment variables and the Supabase
configuration do not change.

1. Wait until no synchronization runs. Stop the worker and then the application with Ctrl+C in their terminals.
2. Back up the database to a new folder outside the repository and check that the file is not empty:

   ```powershell
   $folder = "C:\dev\cloudledger-backups\devdb-$(Get-Date -Format yyyyMMdd-HHmm)"
   New-Item -ItemType Directory $folder
   docker exec supabase_db_cloudledger pg_dump -U supabase_admin -d postgres -Fc -f /tmp/before-identity.dump
   docker cp supabase_db_cloudledger:/tmp/before-identity.dump "$folder\postgres.dump"
   Get-Item "$folder\postgres.dump" | Select-Object Length
   ```

   Before the earlier upgrades this file was also restored into a copy without network and compared table by table. Do the same.

3. Take the new version. `--ff-only` refuses if the checkout has commits of its own:

   ```powershell
   git -C C:\dev\CloudLedger pull --ff-only origin feature/microsoft-graph-core
   ```

4. In `C:\dev\CloudLedger`: list the migrations, check that exactly the three of 2026-12-31 are missing, and apply them. Never use
   `db reset` here: it deletes all data.

   ```powershell
   npx supabase migration list --local
   npx supabase migration up --local
   ```

5. Start the application and the worker of the one organization as before (`pnpm worker:dev start --organization <id>`). Never start the
   general worker.
6. Sign in. Every Microsoft Graph connection says "Data incomplete.", all earlier data is there, and Changes has no entry of a
   directory. Nothing was read from Microsoft yet. Section 12 is next, with its own approval.

If step 4 fails, nothing of that migration was applied: each is one transaction. Going back to the earlier code should need no
restore: the earlier worker was tested on the upgraded database, and every function the earlier application calls kept its form (compared, not
run). To undo the migrations themselves, restore the backup.

## 11. Measured

On one development computer (12 logical processors), with a disposable database beside other programs and a synthetic Microsoft
Graph that answers at once. The times therefore show CloudLedger and its database, not Microsoft. Repeat with
`GRAPH_SCALE=1` ([Testing](../TESTING.md#what-is-not-automated)).

| Directory                                                                                                  | Read         | Requests to Graph | Calls to the database | Time    | Added memory |
| ---------------------------------------------------------------------------------------------------------- | ------------ | ----------------- | --------------------- | ------- | ------------ |
| 17,000 objects: 10,000 users, 1,000 groups, 1,000 app registrations, 5,000 enterprise applications         | first        | 557               | 125                   | 12–15 s | 26–39 MB     |
|                                                                                                            | unchanged    | 557               | 125                   | 7–11 s  | 7 MB         |
|                                                                                                            | with changes | 597               | 125                   | 7 s     | 10–21 MB     |
| 100,000 objects: 90,000 users, 5,000 groups, 1,000 app registrations, 4,000 enterprise applications (U-02) | first        | 721               | 301                   | 23–28 s | 133–148 MB   |
|                                                                                                            | unchanged    | 721               | 301                   | 25–27 s | 47–64 MB     |
| 100 directories of one organization with about 80 objects each, one after the other (U-07)                 | first        | –                 | –                     | 38–49 s | –            |

- **Pages.** At 100,000 objects every list, filter, check and search answers in under 0.5 s; the list of all expired credentials
  of any age takes about 1 s, and about 2 s in four questions for 100 directories. With 100 directories the Connections page asks three questions, checks, changes, search and
  the Action Center one each. Names for 5,000 role assignments take 0.2–0.3 s (U-05).
- **Right after a first large read** the database does not know the size of the new tables yet and can choose a slow plan. The
  same questions were measured with deliberately empty statistics: the slowest takes 2.3 s. Before the correction three of them ran into the
  limit of 8 s.
- **What a real directory costs.** Requests depend on the number of objects, not on their properties: 1 per 999 users or
  groups, 1 per 100 enterprise applications for the list and for each of two relations, 1 per 100 app registrations for each of two
  relations, 1 per 100 groups, and one or more for every application or group with 20 or more owners, permissions or members. About 50
  users, 12 groups, 7 app registrations and 640 enterprise applications make about 30 requests; about 3,500 users and 50
  applications about 15. Both are calculated, not observed.
- **Microsoft's limits.** Microsoft counts resource units, 3,500 to 8,000 per 10 seconds for one application in one tenant,
  by the size of the tenant. CloudLedger sends the requests of one directory one after another, or a few at a time, and waits as long as `Retry-After` asks.
- **Largest risk.** A tenant with thousands of groups of 20 or more members needs one request for each of them; at most 5,000 objects are read alone
  in one run, the rest at the next ones, and until then those groups say that they were not read.

## 12. Acceptance with the real tenants

Not done. It needs the owner's approval for the upgrade of the development database and, separately, for the first
synchronization of each directory (U-01). Nothing in this document proves the behaviour of the real service.

Before: the worker is stopped, a new backup exists, the three migrations are applied, the new application and the restricted worker
run. Every Microsoft Graph connection says "Data incomplete." because the new lists were not read yet. That is expected.

**Both directories**

1. Start "Sync now" once. No reconnecting, no consent and no new permission is asked for.
2. Users, groups, app registrations and enterprise applications have the numbers Microsoft Entra shows at that moment.
3. Details → each list and relation has a state. A refused relation names the permission and leaves the four lists current.
4. Changes → Identity shows no change of the new lists after this first read.
5. Compare in the Entra admin center, for three app registrations: owners, requested API permissions, federated credentials, the
   dates of all secrets and certificates.
6. For three enterprise applications: owners, granted application permissions, publisher (own, Microsoft, another tenant).
7. An app registration listed as "no owner" has no owner in Entra.
8. The application CloudLedger signs in with is marked, and its secrets are listed without a claim about which one is used.
9. A Viewer sees no number or name of a directory: Dashboard, Clients, Connections, Reports, search, notifications, direct
   address.

**Workforce directory (Azure and Microsoft Graph for one client)**

1. Three groups: the direct members are the same as in Entra, without service principals. A group with hidden membership says so.
2. Security → Azure roles: every principal has a name or the reason why not.
3. A resource with a managed identity links to that identity.
4. When Azure and Microsoft Graph use the same application and the same end date, one item stands in the Action Center.

**Customer directory (External ID)**

1. The type is "Customer", and the user list repeats no address.
2. Each relation is either read or says what Microsoft answered. Write the answers down here: they are not documented per type of
   tenant.
3. With no groups the page says that there are none, not that they were not read.

**A second synchronization** (a separate approval), after one harmless change made by an administrator, for example a second owner on
a test application: exactly this change is in Changes → Identity, and nothing else.

## 13. What became of each finding of the audit

C-01 to C-14 were corrected on 2026-12-30
([traceability, section 20](./MICROSOFT_GRAPH_CORE_TRACEABILITY.md#20-corrections-after-the-audit-of-microsoft-graph-usage-2026-12-30)); C-05 and C-16 were decided by the owner on 2026-12-31.

| Finding                   | State                                       | What was done                                                                                                                                                                                                                                       |
| ------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C-15                      | Implemented                                 | Every directory says "Workforce", "Customer" or "Type not known" with the reason, also for a role without access. Nothing is guessed from names                                                                                                     |
| C-16                      | Implemented                                 | Section 7                                                                                                                                                                                                                                           |
| C-17                      | Implemented                                 | A notice opens the application it names; the selection stays while a page is used; one order everywhere; role names follow a directory that was connected again, within its tenant only; a filter that the other directory does not have is cleared |
| C-18                      | Implemented                                 | A restricted member's report names all their clients, also above 1,000                                                                                                                                                                              |
| Interrupted Azure answers | Implemented                                 | An answer cut off after its status is asked for again within the same limits; only reads are repeated                                                                                                                                               |
| L-01                      | Implemented                                 | F-01                                                                                                                                                                                                                                                |
| L-02                      | Implemented, limit documented               | Two complete reads before "no longer returned". One read is still not proven to be one moment                                                                                                                                                       |
| L-03                      | Unsupported by Microsoft                    | Said openly; the warning exists only when every secret ends                                                                                                                                                                                         |
| L-04                      | Implemented                                 | All paths found are read to the end, see [Known limitations](../KNOWN_LIMITATIONS.md)                                                                                                                                                               |
| L-05                      | Implemented as far as the permissions allow | Owners, direct members and granted permissions. Guests, account state, roles and sign-ins need further permissions                                                                                                                                  |
| L-06                      | Kept                                        | No CSV of users                                                                                                                                                                                                                                     |
| L-07                      | Implemented                                 | A notice is readable only with the present permission and client                                                                                                                                                                                    |
| L-08                      | Implemented                                 | One item and one notice for one secret of two services; independent states                                                                                                                                                                          |
| F-01                      | Implemented                                 | Section 4                                                                                                                                                                                                                                           |
| F-02                      | Implemented                                 | "Another credential is valid until …", "no valid credential was returned", with federated credentials taken into account                                                                                                                            |
| F-03                      | Implemented                                 | Section 8                                                                                                                                                                                                                                           |
| F-04                      | Implemented                                 | Security: assignments whose principal a complete, later read does not return                                                                                                                                                                        |
| F-05                      | Implemented                                 | Origin: this directory, Microsoft, another organization, not known                                                                                                                                                                                  |
| F-06                      | Implemented                                 | Filters for disabled sign-in, accounts of other organizations, credentials not valid yet, origin, owners, members, permissions                                                                                                                      |
| F-07                      | Deferred to V2                              | The customer's own limit for the lifetime of a secret                                                                                                                                                                                               |
| F-08                      | Implemented                                 | Resource ↔ managed identity, user-assigned and system-assigned                                                                                                                                                                                      |
| F-09                      | Implemented                                 | Applications in the search; never people                                                                                                                                                                                                            |
| F-10                      | Implemented                                 | Owners of app registrations and enterprise applications. "No owner" only after a complete read                                                                                                                                                      |
| F-11                      | Implemented                                 | Federated credentials with issuer and subject                                                                                                                                                                                                       |
| F-12                      | Implemented                                 | Requested and granted application permissions, apart. Delegated grants are unsupported by the permissions                                                                                                                                           |
| Group members             | Implemented with limits                     | Section 3                                                                                                                                                                                                                                           |
| H-01                      | Implemented                                 | The domain Azure names is suggested as connection name; existing names stay                                                                                                                                                                         |
| H-02                      | Implemented                                 | An address equal to the name is shown once, decided per row; the complete values are in the details and in the search                                                                                                                               |
| H-03                      | Kept                                        | Corrected with C-01                                                                                                                                                                                                                                 |
| H-04, H-05                | Implemented                                 | A field for the page; 100 rows                                                                                                                                                                                                                      |
| H-06                      | Implemented                                 | Column names stay visible on long lists, without a second scroll area                                                                                                                                                                               |
| H-07, H-12                | Implemented                                 | Equal states and dates once; each explanation once. The notice about the whole tenant before connecting stays (PC-15)                                                                                                                               |
| H-08                      | Implemented                                 | "—", read as "Empty" by a screen reader. Unknown, unavailable, not collected and denied stay in words                                                                                                                                               |
| H-09                      | Implemented                                 | One directory in the identity report, checked by the database and kept in the report's record                                                                                                                                                       |
| H-10                      | Implemented                                 | Connection name first; domain or short tenant id where two could be confused                                                                                                                                                                        |
| H-11                      | Implemented                                 | The compact type of C-15                                                                                                                                                                                                                            |
| U-01                      | Open                                        | Needs a separate approval; repeated reads were tested with synthetic data                                                                                                                                                                           |
| U-02, U-04, U-05, U-07    | Measured                                    | Section 11. The report asks one question for the expired credentials of all directories                                                                                                                                                             |
| U-03                      | Measured                                    | One small directory beside all the others: its warnings, checks and changes answer in 7 to 59 ms, because the reading functions read its own rows only                                                                                              |
| U-06                      | Hosting                                     | [Deployment readiness](../DEPLOYMENT_READINESS.md)                                                                                                                                                                                                  |
| U-08                      | Implemented                                 | This document and the ones it links to                                                                                                                                                                                                              |

## 14. Independent reviews

Codex CLI, another AI agent, read an export of the code in four rounds and eleven parts. It ran nothing, and it reported itself that it did
not read everything in full. Each finding was checked in the code before anything was changed, and the confirmed ones were corrected with a
test. The one correction after the fourth round was not reviewed again.

| Round | Parts                                           | Corrected | Rejected or decided |
| ----- | ----------------------------------------------- | --------- | ------------------- |
| 1     | Database, collectors, interface, complete lists | 12        | 2                   |
| 2     | Database, history, interface                    | 8         | 3                   |
| 3     | Corrections of round 2: history, interface      | 7         | 0                   |
| 4     | Corrections of round 3: history, interface      | 1         | 1                   |

**Corrected, the ones that mattered most:** an incomplete list of members removed members and wrote a change; "no owner" stayed
after Microsoft no longer found the application; numbers of unread objects stood in a message that is readable without
`identity.view`; a repeated commit counted as a second read; an old or failed read was shown as a current "none"; data read
with one role stayed on the page after a change of the role; a change of members was lost when an answer that proves nothing lay
between two complete ones; saving a report told an existing directory the person may not see from one that does not exist;
an unavailable directory in the address was replaced by all the others.

**Rejected with evidence**

- `visibility: null` of a group is not "hidden": Microsoft's own example of the list returns it, and hidden membership can only be set
  when a group is created.
- A row that moves from an unread page to one already read, while a long list is loaded, can be missed. The result equals the list at the
  moment the earlier page was read. It is recorded under [Known limitations](../KNOWN_LIMITATIONS.md).

**Decided, not changed**

- A group above 50,000 members says so itself and does not make the relation of the whole directory incomplete (section 3).
- The history of a disconnected directory goes after 30 days with its other data (section 4, GR-05).
- An open page counts new permissions again once a minute. In the first minute of a day (UTC) the Action Center can therefore still count one that
  Changes no longer shows in its period.
- A notice about a credential is sent although the latest read failed. It says that the date comes from the last answer, because the owner
  decided that unresolved credentials stay visible (C-05).

The reviewers did not finish a complete list of who may read and run what. It was made from the database itself: nobody without a session
has a right to any table or function, every table has row-level security, every table with data of a directory asks for
`identity.view`, every function with the rights of its owner has a fixed search path, and every function a member can run works with
that member's rights or checks the scope itself.

## 15. Checks

On 2026-12-31, on disposable databases with synthetic data. CI repeats all but the scale test, the upgrades, the complete responsive
matrix and the isolated acceptance.

| Suite                                                                      | Tests             | Result                                                                                                                                                             |
| -------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Format, lint, types                                                        |                   | clean                                                                                                                                                              |
| Unit and component                                                         | 2,177             | passed                                                                                                                                                             |
| Database (pgTAP)                                                           | 1,071 in 39 files | passed                                                                                                                                                             |
| Schema lint                                                                |                   | passed, after the correction below                                                                                                                                 |
| Integration                                                                | 802               | 760 passed; 42 need a run of their own, and those of the upgrade and the scale are below                                                                           |
| Scale, with 17,000 and 100,000 objects and 100 directories                 | 5                 | passed ([section 11](#11-measured))                                                                                                                                |
| Upgrade from four earlier versions, with data, credentials and queued jobs | 23                | passed                                                                                                                                                             |
| Production build                                                           |                   | passed                                                                                                                                                             |
| Browser (Chromium), complete suite                                         | 582               | passed                                                                                                                                                             |
| Responsive matrix in Chromium, Firefox and WebKit                          | 1,749             | 1,723 passed, 26 skipped by design: touch and phone profiles, which Firefox does not emulate, and keyboard tests in WebKit, where Safari reaches links differently |
| Isolated acceptance without a route to the internet                        | 33                | passed                                                                                                                                                             |
| The same in the browser                                                    | 33                | passed: 29 in the complete run, and the part for connecting clients again after its tests were corrected                                                           |

**Found by these runs and corrected**

- The schema lint of CI refused two functions that make temporary tables for themselves. It is not part of `pnpm check` and had not been
  run before the push. The tables are now described to it, so it checks the queries on them ([TESTING.md](../TESTING.md)).
- Six tests of the isolated acceptance expected earlier names, places and numbers: the field with the name of a member, a change of members as
  one entry with numbers, the reason of a refused list, which now stands below the numbers, a badge counted as a directory, and the relations
  that are read again together with their list. The application was right in all of them.
- The width of the dashboard at 568×320, which failed now and then in WebKit: the drawing area of a chart was wider than its box for a
  moment. The test for it fails on the earlier build and passes in all three browsers.

The correction after the fourth review round, in one database function, came after the complete runs. After it the schema lint, all pgTAP files, the
Microsoft Graph integration tests and the four upgrades were repeated. CI runs the rest on every push.

**Not checked:** a physical phone or tablet, a screen reader, any answer of the real Microsoft service to the new requests.
