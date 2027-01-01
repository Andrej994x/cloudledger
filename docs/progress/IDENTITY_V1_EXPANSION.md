# Identity expansion of V1 (2026-12-31)

The last planned functional expansion of CloudLedger V1. It follows the read-only audit of Microsoft Graph usage of
2026-12-30 (findings C-, L-, F-, H- and U-) and the owner's approval of 2026-12-31. Implemented and tested with synthetic
data only. On 2027-01-01 two real directories were read once each, with the owner's approval; what that showed is in
[section 16](#16-corrections-after-the-first-real-reads-2027-01-01).

**Permissions did not change.** Everything below uses the three application permissions a Microsoft Graph connection already
has: `User.ReadBasic.All`, `Group.ReadBasic.All` and `Application.Read.All`. A connected directory is not connected again;
its next synchronization fills the new lists.

## 1. Requests to Microsoft Graph

All of them are `GET` on v1.0. The transport allows only these paths, `$select`, `$expand` and `$top` as written in
[`requests.ts`](../../src/lib/cloud/providers/graph/requests.ts), and Microsoft's own paging link for the same path.

| Data                                                           | Request                                                                                                                                                                                                                            | Permission             | Since    |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | -------- |
| Users                                                          | `/users?$select=id,displayName,givenName,surname,userPrincipalName,mail&$top=999`                                                                                                                                                  | `User.ReadBasic.All`   | Phase 1  |
| Groups                                                         | `/groups?$select=id,displayName,description,mail,groupTypes,securityEnabled,mailEnabled&$top=999`                                                                                                                                  | `Group.ReadBasic.All`  | Phase 1  |
| App registrations, their credentials, permissions they ask for | `/applications?$select=id,appId,displayName,createdDateTime,signInAudience,keyCredentials,passwordCredentials,requiredResourceAccess&$top=999`                                                                                     | `Application.Read.All` | Extended |
| Enterprise applications, managed identities                    | `/servicePrincipals?$select=id,appId,displayName,servicePrincipalType,accountEnabled,appOwnerOrganizationId,alternativeNames,keyCredentials,passwordCredentials&$top=100`                                                          | `Application.Read.All` | Extended |
| Owners of app registrations                                    | `/applications?$select=id&$expand=owners($select=id)&$top=100`, then `/applications/{id}/owners` where the answer can be cut                                                                                                       | `Application.Read.All` | New      |
| Owners of enterprise applications                              | `/servicePrincipals?$select=id&$expand=owners($select=id)&$top=100`, then `/servicePrincipals/{id}/owners`                                                                                                                         | `Application.Read.All` | New      |
| Permissions granted to applications                            | `/servicePrincipals?$select=id&$expand=appRoleAssignments&$top=100`, then `/servicePrincipals/{id}/appRoleAssignments`                                                                                                             | `Application.Read.All` | New      |
| Federated credentials                                          | `/applications?$select=id&$expand=federatedIdentityCredentials&$top=100`, then `/applications/{id}/federatedIdentityCredentials`                                                                                                   | `Application.Read.All` | New      |
| Direct members of groups                                       | `/groups/{id}/members`. With a wider read permission the customer granted anyway: `/groups?$select=id,visibility&$expand=members($select=id)&$top=100` first ([section 16](#16-corrections-after-the-first-real-reads-2027-01-01)) | `Group.ReadBasic.All`  | New      |
| Names of the permissions that occur                            | `/servicePrincipals/{id}` or `/servicePrincipals(appId='…')` with `$select=id,appId,appRoles,oauth2PermissionScopes`                                                                                                               | `Application.Read.All` | New      |
| The connection's own permissions (GR-10)                       | `/servicePrincipals(appId='…')/appRoleAssignments`                                                                                                                                                                                 | `Application.Read.All` | Phase 1  |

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
- a group with more than 50,000 members is not collected. It says so itself, and the report counts it as not read;
- group members of a directory are "Read completely" only when every group was read and none of these limits applies to any of them.
  Otherwise the directory says "Read with limits" and what these are. The synchronization itself succeeds, because another one
  would not change it. A group without an answer is no limit: then the read is incomplete.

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
Each permission has a sentence of its own about what it allows, written from Microsoft's published description of exactly that permission
and shown wherever the permission is. Four groups say why a permission is in the list. They are never shown as what one of its
permissions allows, because most permissions of a group allow only a part of it:

| Group     | Why it is in the list                                                       |
| --------- | --------------------------------------------------------------------------- |
| Access    | It concerns who has access: roles, permissions, credentials of applications |
| Directory | It concerns changes of users, groups or domains of the whole tenant         |
| Content   | It concerns mail, files, sites or messages of everybody, some only to read  |
| Devices   | It concerns devices, their configuration or their recovery keys             |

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
  `directory_read_results`; a trigger keeps it so, whichever worker writes a job. The details of a connection read them from there
  ([section 17](#17-numbers-and-completeness-on-the-screens-2027-01-01));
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
6. Sign in. All earlier data is there, Identity says "Not read yet" for owners, permissions, federated credentials and members of every
   directory, and Changes has no entry of a directory. Connections shows only the state of the four lists. Nothing was read from Microsoft yet. Section 12 is next, with its own approval.

If step 4 fails, nothing of that migration was applied: each is one transaction. Going back to the earlier code should need no
restore: the earlier worker was tested on the upgraded database, and every function the earlier application calls kept its form (compared, not
run). To undo the migrations themselves, restore the backup.

## 11. Measured

On one development computer (12 logical processors), with a disposable database beside other programs and a synthetic Microsoft
Graph that answers at once. The times therefore show CloudLedger and its database, not Microsoft. Repeat with
`GRAPH_SCALE=1` ([Testing](../TESTING.md#what-is-not-automated)).

| Directory                                                                                                  | Read         | Requests to Graph | Calls to the database | Time    | Added memory |
| ---------------------------------------------------------------------------------------------------------- | ------------ | ----------------- | --------------------- | ------- | ------------ |
| 17,000 objects: 10,000 users, 1,000 groups, 1,000 app registrations, 5,000 enterprise applications         | first        | 1,437             | 127                   | 17–19 s | 33–38 MB     |
|                                                                                                            | unchanged    | 1,437             | 127                   | 7–18 s  | 4–16 MB      |
|                                                                                                            | with changes | 1,477             | 127                   | 7–22 s  | 11–42 MB     |
| 100,000 objects: 90,000 users, 5,000 groups, 1,000 app registrations, 4,000 enterprise applications (U-02) | first        | 5,466             | 308                   | 29–34 s | 122–133 MB   |
|                                                                                                            | unchanged    | 5,466             | 308                   | 30–32 s | 122–151 MB   |
| 100 directories of one organization with about 80 objects each, one after the other (U-07)                 | first        | –                 | –                     | 36–44 s | –            |

Measured three times on 2027-01-01, after the corrections of section 16. Every group is read alone since then, so there are more requests than on
2026-12-31 (557 and 721), as many as the two real directories had needed after the refusal anyway.

- **Pages.** At 100,000 objects every list, filter, check and search of a directory answers in under 0.5 s; the list of all expired credentials
  of any age takes 0.6 to 0.7 s, and about 2 s in four questions for 100 directories. With 100 directories the Connections page asks three questions, checks, changes, search and
  the Action Center one each. Names for 5,000 role assignments take 0.2–0.3 s (U-05).
- **Right after a first large read** the database does not know the size of the new tables yet and can choose a slow plan. The
  same questions were measured with deliberately empty statistics: the slowest takes 2.3 s. Before the correction three of them ran into the
  limit of 8 s.
- **One very large directory beside many small ones.** The numbers of 100 small directories took 0.1 s or 2.5 to 2.6 s, and a search in the changes of the
  large one 0.4 s or up to 1.7 s. PostgreSQL judges the size of a directory from a random sample and then sometimes reads the whole table. It is below
  the limit of 8 s, was not caused by the corrections, and is left as it is.
- **What a real directory costs.** Requests depend on the number of objects, not on their properties: 1 per 999 users or
  groups, 1 per 100 enterprise applications for the list and for each of two relations, 1 per 100 app registrations for each of two
  relations, one or more for every application with 20 or more owners or permissions, one for every app registration without an owner in
  the joint answer, and one or more for every group. With a wider read permission that the customer granted anyway it is 1 per 100 groups, and
  one or more for every group of 20 or more members. **Observed on 2027-01-01:** about 50 users, 12 groups, 7 app registrations and 640 enterprise
  applications made 49 requests; about 3,500 users, no group and 50 applications made 23. One of each was the
  refused request that is no longer sent.
- **Microsoft's limits.** Microsoft counts resource units, 3,500 to 8,000 per 10 seconds for one application in one tenant,
  by the size of the tenant. CloudLedger sends the requests of one directory one after another, or a few at a time, and waits as long as `Retry-After` asks.
- **Largest risk.** A tenant with thousands of groups needs one request for each of them; at most 5,000 objects are read alone
  in one run, the rest at the next ones, and until then those groups say that they were not read.

## 12. Acceptance with the real tenants

**Partly done.** On 2027-01-01 the development database was upgraded and each of the two directories was read once, each step with the
owner's approval. All four lists and five relations were answered, nothing was written to Microsoft, and the defects found are in section 16.
Still open: the comparison with the Entra admin center (points 2 and 5 to 7 below), a second synchronization (U-01), and a read after the
corrections. Nothing here proves more about the real service than these two reads.

Before: the worker is stopped, a new backup exists, the three migrations are applied, the new application and the restricted worker
run. Identity says "Not read yet" for owners, permissions, federated credentials and members. That is expected.

**Both directories**

1. Start "Sync now" once. No reconnecting, no consent and no new permission is asked for.
2. Users, groups, app registrations and enterprise applications have the numbers Microsoft Entra shows at that moment.
3. Identity → "All reads": each list and relation has a state. A refused relation names the permission and leaves the four lists current.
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

- A group above 50,000 members says so itself and does not make the relation of the whole directory incomplete. **Changed by the owner on
  2027-01-01:** the whole is incomplete then (sections 3 and 16).
- The history of a disconnected directory goes after 30 days with its other data (section 4, GR-05).
- An open page counts new permissions again once a minute. In the first minute of a day (UTC) the Action Center can therefore still count one that
  Changes no longer shows in its period.
- A notice about a credential is sent although the latest read failed. It says that the date comes from the last answer, because the owner
  decided that unresolved credentials stay visible (C-05).

The reviewers did not finish a complete list of who may read and run what. It was made from the database itself: nobody without a session
has a right to any table or function, every table has row-level security, every table with data of a directory asks for
`identity.view`, every function with the rights of its owner has a fixed search path, and every function a member can run works with
that member's rights or checks the scope itself.

The corrections of section 16 were read in two rounds on 2027-01-01. The first had five findings. All are corrected: a newer failure could be
replaced by an older state when a job stored the connection, an object the read did not cover counted as a limit, the kind of limit could
tell someone without `identity.view` that a group hides its members, a limit without a reason could be shown as complete, and the correction
of stored states now leaves out objects that came later. The second round confirmed them and had one new finding, which is decided and not changed: a
group that the latest list did not return once may still be there, so its limit counts until the next read. Calling that read complete would
claim more than is known. A third, small round read the two functions changed last. It had no defect: one remark came from a list that the export had left out, and
two describe cases that cannot occur.

## 15. Checks

On 2026-12-31, on disposable databases with synthetic data. CI repeats all but the scale test, the upgrades, the complete responsive
matrix and the isolated acceptance.

| Suite                                                                    | Tests             | Result                                                                                                                                                             |
| ------------------------------------------------------------------------ | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Format, lint, types                                                      |                   | clean                                                                                                                                                              |
| Unit and component                                                       | 2,177             | passed                                                                                                                                                             |
| Database (pgTAP)                                                         | 1,071 in 39 files | passed                                                                                                                                                             |
| Schema lint                                                              |                   | passed, after the correction below                                                                                                                                 |
| Integration                                                              | 802               | 760 passed; 42 need a run of their own and passed in it: 36 upgrade, 5 scale, 1 mock sign-in                                                                       |
| Scale, with 17,000 and 100,000 objects and 100 directories               | 5                 | passed ([section 11](#11-measured))                                                                                                                                |
| Upgrade from seven earlier versions, with data, credentials, queued jobs | 36                | passed                                                                                                                                                             |
| Production build                                                         |                   | passed                                                                                                                                                             |
| Browser (Chromium), complete suite                                       | 582               | passed                                                                                                                                                             |
| Responsive matrix in Chromium, Firefox and WebKit                        | 1,749             | 1,723 passed, 26 skipped by design: touch and phone profiles, which Firefox does not emulate, and keyboard tests in WebKit, where Safari reaches links differently |
| Isolated acceptance without a route to the internet                      | 33                | passed                                                                                                                                                             |
| The same in the browser                                                  | 33                | passed: 29 in the complete run, and the part for connecting clients again after its tests were corrected                                                           |

**Found by these runs and corrected**

- The schema lint of CI refused two functions that make temporary tables for themselves. It is not part of `pnpm check` and had not been
  run before the push. The tables are now described to it, so it checks the queries on them ([TESTING.md](../TESTING.md)).
- Six tests of the isolated acceptance expected earlier names, places and numbers: the field with the name of a member, a change of members as
  one entry with numbers, the reason of a refused list, which now stands below the numbers, a badge counted as a directory, and the relations
  that are read again together with their list. The application was right in all of them.
- The upgrade test of the subscription choice, first run again after the upgrade of the development database, took 6 for a worker version
  the database does not know. Since the second migration 6 is the current one. The test now asks with 7; the application was right.
- The width of the dashboard at 568×320, which failed now and then in WebKit: the drawing area of a chart was wider than its box for a
  moment. The test for it fails on the earlier build and passes in all three browsers.

The correction after the fourth review round, in one database function, came after the complete runs. After it the schema lint, all pgTAP files, the
Microsoft Graph integration tests and the four upgrades were repeated. CI runs the rest on every push.

**Not checked:** a physical phone or tablet, a screen reader, any answer of the real Microsoft service to the new requests.

## 16. Corrections after the first real reads (2027-01-01)

The owner approved one read of each of two real directories. They showed defects that synthetic data had hidden. All of them are
corrected and tested with synthetic data only; no further request was sent to Microsoft. Nothing below needs another permission.

### What was wrong and what it is now

| Defect                                                                                                                                                                                       | Now                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1** "Read completely" for group members although every group had a limit. The state of the whole directory followed from the answers, not from the limits of the single groups            | The database decides it from the reads of all groups of the current list: a group with a documented limit or above 50,000 members makes the whole "Read with limits", with its own date, and a group the read did not cover makes it incomplete. The connection says which limits exist and not which one applied, because it is also seen without access to identity data; Identity names the reason of each group. "Last complete read" keeps the date of a read without any limit, or stays empty. The same rule holds for owners, permissions and federated credentials. States stored earlier are corrected without a new read |
| **403** The request for all groups together with their members was refused in both directories, also in one without a group. `Group.ReadBasic.All` is enough for each of its two parts alone | It is sent only when the checked permissions of the application contain `GroupMember.Read.All`, `Group.Read.All` or `Directory.Read.All`. CloudLedger does not ask for any of them. Otherwise every group is read alone from the start, and a directory without groups needs no request. The fallback after a refusal stays. Members of a group the latest list did not return are not asked for either                                                                                                                                                                                                                             |
| A consequence of the 403: no group said whether it hides its members, so a change of members would never have been recorded                                                                  | Only a Microsoft 365 group can hide its members, and the list of groups says which ones are of that kind. Every other group can be compared with its next read                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **D2** An Azure and a Microsoft Graph connection with one name could not be told apart                                                                                                       | In the Action Center, on the dashboard, in new notifications, in the sync history and where both stand side by side the service follows the name, once: "Name (Azure)", "Name (Microsoft Graph)". Notifications sent earlier keep their text                                                                                                                                                                                                                                                                                                                                                                                        |
| **D3** Two full stops in Security → Access                                                                                                                                                   | The reason is one sentence without a full stop, and the page adds it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **D4** Microsoft Graph Command Line Tools was shown as an application of another organization                                                                                                | See below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Connections spoke about the four lists only, so a refused or incomplete relation was not visible there                                                                                       | The row counts all nine data sets. Something refused, failed or not read yet: "Data incomplete. See what". Only documented limits: a quiet "group members can be incomplete. See why". No number in the row                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `pnpm dev` opened at `127.0.0.1` refused the page its updates, and the sign-in form did not react                                                                                            | That address is allowed in development. A tab that loaded again and again was seen after the first start of `pnpm dev` with changed code; a second start ended it. That is an observation, not a proven cause, and nothing is claimed to be fixed. A browser test holds that a page of the built application does not load again by itself                                                                                                                                                                                                                                                                                          |

**Found while testing the corrections:** the notice about a credential that an earlier worker asks for still had the bare name of the connection; and the
comparison with the published application IDs took 2.8 s for 19,000 applications, because the list was prepared again for every row. It takes 0.15 s now.

### Where an application comes from

Microsoft returns the tenant an application is registered in. Its documentation names two tenants as its own, and applications it owns
are registered in others too. So an application is "Microsoft" when its tenant is one of the two, or when its **application ID** is one
that Microsoft publishes. [`microsoft-applications.json`](../../src/lib/domain/microsoft-applications.json) holds 283 of them with the
three pages they come from and the day they were read. An application ID belongs to one application in every tenant. A name proves
nothing and is never used. The list does not grow by itself, and an application that is not on it keeps "another tenant" or "unknown".

The checks do not use the list. They leave out only applications registered in Microsoft's two tenants, as before, so that a high-impact
permission of an application such as Microsoft Graph Command Line Tools stays a finding: the customer granted it. The page says this rule.

`b2c-extensions-app` is a registration Azure AD B2C makes in the customer's own directory, with an ID that differs in every directory.
Without an owner it stays a finding, because nothing in Microsoft's answer separates it from another registration with that name. The
text of the check says that Microsoft makes such registrations and that this one must not be deleted
([Microsoft](https://learn.microsoft.com/azure/active-directory-b2c/extensions-app)).

### Migration

`20270101000100_graph_sync_corrections.sql`: functions, and the stored state of reads with limits. No object, link, credential, job or
notification changes, and it refuses to run while a synchronization runs. The worker that called such a read complete (contract 6) gets no job
afterwards; the new one (contract 7) refuses a database without the migration. Order: stop the worker, back up, migrate, start the new
application and worker. It was applied to the development database on 2027-01-01 with its own approval, after a backup and a test restore.

### Checks

On 2027-01-01, on disposable databases with synthetic data.

| Suite                                                                    | Tests             | Result                                                                                                                |
| ------------------------------------------------------------------------ | ----------------- | --------------------------------------------------------------------------------------------------------------------- |
| Format, lint, types                                                      |                   | clean                                                                                                                 |
| Unit and component                                                       | 2,220             | passed                                                                                                                |
| Database (pgTAP)                                                         | 1,138 in 40 files | passed                                                                                                                |
| Schema lint, generated types                                             |                   | clean, current                                                                                                        |
| Integration                                                              | 812               | 764 passed; 48 need a run of their own: 42 upgrade and 5 scale, passed in it, and 1 with a mock sign-in, not repeated |
| Scale, with 17,000 and 100,000 objects and 100 directories               | 5                 | passed, three times ([section 11](#11-measured))                                                                      |
| Upgrade from eight earlier versions, with data, credentials, queued jobs | 42                | passed                                                                                                                |
| Production build                                                         |                   | passed                                                                                                                |
| Browser (Chromium), complete suite                                       | 583               | passed: 581 in the complete run, and two whose tests were wrong after their correction                                |
| Responsive, the pages that changed, in Chromium, Firefox and WebKit      | 729               | 703 passed, 26 skipped by design, as before                                                                           |
| Isolated acceptance without a route to the internet                      | 33                | passed                                                                                                                |
| The same in the browser                                                  | 33                | passed                                                                                                                |

The complete integration run showed one defect, the notice above; its file passes after the correction. The two browser tests that were wrong: one
expected the earlier text of the dashboard, and the new one about repeated loading waited for a silence of the network that the CAPTCHA of the
sign-in page never gives. The last two changes of the migration came after the integration, browser and isolated runs. After them the database tests, the schema lint, the
directory, worker and retention tests, two upgrades and the scale test were repeated; CI runs the complete integration and browser suites.

**Not checked:** a physical phone or tablet, a screen reader, and the answer of the real Microsoft service after the corrections.

## 17. Numbers and completeness on the screens (2027-01-01)

Two display defects, found when the application was checked after the upgrade, and a review of every screen with directory data for
the same kinds of defects. Only how stored data is read and shown has changed: no migration, permission or request to Microsoft.

### The two defects

| Defect                                                                                                                                                                                                       | Now                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Connections → Details → Data sets** showed "—" under Records for all nine data sets. Since C-16 the numbers are in `directory_read_results` and no longer in the job, and the page still looked in the job | The details read them from there, only when they are open and only with `identity.view`; row-level security decides the same. The rows of Connections have no number, as before                                                                                                                         |
| **Identity → Groups** showed "Read completely", which is the state of the list, and nothing about the members                                                                                                | One line for each: "Groups: Read completely" and "Membership: Read with limits. Complete for 4 of 5 groups.", with the reasons under "View details". App registrations and enterprise applications have the same for owners, permissions and federated credentials; what is complete stands in one line |

### What stands under Records

| Shown                     | Means                                                                          |
| ------------------------- | ------------------------------------------------------------------------------ |
| A number, also 0          | The latest read returned exactly that many, and nothing is known to be missing |
| At least 27               | The read has documented limits or gaps, so records can be missing              |
| None so far               | Such a read returned nothing. This is not a zero                               |
| 41, earlier read          | The latest read failed. The number and its date are of the one before          |
| Unknown                   | The data was read, but no number of that read is stored                        |
| Unavailable, Not read yet | There is no data, and why stands beside it                                     |
| No access                 | The role does not include `identity.view`. No request for the number is sent   |
| Not loaded                | The number could not be loaded now                                             |

The number is what one read returned. Identity can show a higher one, because an entry that is missing from one read is counted until a
second complete read leaves it out as well; the details say so.

### Found by the review of the other screens and corrected

| Screen                                                   | Was                                                                                                                | Now                                                                                               |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Data sets, column "Last complete read"                   | The time of a read with limits                                                                                     | The last complete read or "None yet", and below it "Read 2 hours ago, with limits"                |
| Panel of a user, group or application                    | "Member of (3)" and "Owner of (1)" as the whole number, although members or owners of other objects were not known | "Member of (3+)" with the reason, unless the relation was read completely for the whole directory |
| Numbers of owners, members and permissions in the tables | A number kept from an earlier read looked current                                                                  | It has its date                                                                                   |
| CSV of groups and applications                           | The state of the list only                                                                                         | A column with the state of the number beside each number of members, owners and permissions       |
| Connections and dashboard                                | An old read with limits was called "last complete read"                                                            | "last read"                                                                                       |
| Dashboard, state of the data                             | Only the four lists. Owners or permissions that were refused or failed were not named                              | Named. Documented limits are still no warning                                                     |
| Identity → Overview                                      | "Last complete read" meant the four lists only                                                                     | "Last complete read of the lists"                                                                 |
| Identity report                                          | "Groups whose members were read completely: 0" where no group was read                                             | "Not read yet"                                                                                    |

Looked at without a finding: the identity checks in Security, Recommendations and Governance, the cards of clients, the Action Center,
the history of the directory, and the rows of Connections. The decision about a group that the latest list did not return once
([section 16](#16-corrections-after-the-first-real-reads-2027-01-01)) is unchanged.

### Checks of this change

With synthetic data only; the real directories were not read again. The results of each suite stand in the description of the pull request.

- Unit and component: every row of the table above, for the wide table and the narrow panel; that no request for a number is sent without
  `identity.view` or before the details are open, and that a number does not stay after the role was changed; the state of members, owners,
  permissions and federated credentials beside their list; the files; the dashboard and the report.
- Integration: the numbers of two directories through the production worker, database and repository, compared with the stored ones; none
  for a member without `identity.view` or for another organization; the number of an earlier read after a failed one.
- Browser, at 1280 and 375 pixels: the details of a connection with a limited and with a refused data set, and the Groups page. The
  details are also part of the responsive checks at every viewport.

## 18. Last corrections of wording and layout (2027-01-01)

Found in the manual review of the application with real data. Only texts, labels and layout changed, and one wrong number: no migration,
permission, role or request to Microsoft, and no stored value.

| Area                       | Was                                                                                                                                              | Now                                                                                                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Security, permissions      | A permission had the text of its whole group, so one that only reads could be described as "read or change"                                      | Each of the 32 has its own text after Microsoft's permissions reference. Where the methods of Microsoft Graph ask for a permission for more than that text says, the methods count. A test holds that one that only reads is never described with a change                                  |
| Applications               | "Owners", "Credentials" and "API permissions" without saying of which object                                                                     | "of the app registration" or "of the enterprise application", in the panel, the checks, the Action Center, the overview and the report. The panel says that the two are separate entries, each with its own owners and credentials                                                          |
| Permissions of both        | "API permissions: requested" and "granted"                                                                                                       | "Requested API permissions" belong to the registration, "Granted application permissions" to the enterprise application                                                                                                                                                                     |
| Conclusions                | "Nothing stands out", "It can be exactly what the application needs", "None requested"                                                           | What was read: "Microsoft returned no requested permissions", "The identity checks found nothing in the last complete read", "Who granted it is not read"                                                                                                                                   |
| Details → Data sets        | Explanations, dates and retries in every row                                                                                                     | One line: name, one or two words of state, records, last read. The reason, the last complete read, the last attempt and the retry open with the line's details; general explanations under "About this data". Nothing was removed                                                           |
| Consent when connecting    | "The whole tenant may be read, and shown to members who can see this client"                                                                     | "I agree that CloudLedger may read this directory", and below it what is read and which roles see it                                                                                                                                                                                        |
| Name of a new connection   | The client's name, although a connection or Azure already named the directory                                                                    | The name of the directory where one is stored, otherwise the client's name with the hint to use the domain. Nothing is asked from Microsoft for it. The name of a billing link for guests is not suggested any more                                                                         |
| Technical values           | `AzureADMyOrg`, `ManagedIdentity`, `NonCompliant`, `CanNotDelete`, `PlannedMaintenance`, `VirtualMachines`, `savingsAmount` and others in tables | The same value in words. The original stays in the tooltip, the export, and under "Technical details" or "About this data", which also open with a keyboard or a finger. A value that is not known is shown as returned ([`microsoft-values.ts`](../../src/lib/domain/microsoft-values.ts)) |
| Costs, first days of month | "Month to date €0.00" and "Last month €0.00" until Azure returned the first cost of the month                                                    | "Not reported yet" with the last day that is known, and the amount of the month before. With several currencies the one without a known day is named, and unknown days of the last month always stand beside its amount                                                                     |
| Small things               | Empty resource fields as "—"; fields of one row at different heights; an icon above its text on phones                                           | "Not reported"; one height; beside the text                                                                                                                                                                                                                                                 |

**Not changed, and why:** the texts of notices come from the database, so a notice about a credential does not yet say which of the two
objects holds it; the application it opens does. A connection keeps the name it was given, because renaming it would be a new function.
Azure regions and operation names stay as Microsoft writes them.

**Review.** Codex CLI read the change in two rounds. The first had 11 findings: 10 are corrected, and one, a popover wider than a phone,
was not a defect because the shared component limits it. The second read the corrections and had 8: 6 are corrected. Two were rejected:
Microsoft's display name of a high-impact permission is replaced by its description, while the permission itself (`Mail.Read`) stays; and
"Not reported yet" without the names of the currencies appears only where it is true for all of them. The corrections of the second round have
tests and were not reviewed again. Found while correcting: the table of Defender plans would have failed on an extension whose state is a
boolean instead of a text.

**Not checked:** a physical phone or tablet, a screen reader, and the real directories, which were not read again.
