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
authentication methods, directory roles, account state of users. F-07 (last sign-in) is deferred to V2.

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
4. Every object has its own state: complete, partly complete with a reason, or not read. Only a complete answer without an
   entry is "no owner" or "no member".

## 3. Members of groups: what can be said

Direct members are collected with the existing permission. CloudLedger does not claim the effective membership:

- members of nested groups are not resolved;
- Microsoft's v1.0 answer leaves out service principals, so a group never proves that an application is not a member;
- a group with hidden membership is marked "hidden", never "no members";
- a list that came on several pages can have changed in between; a missing member counts as gone only after two reads.

A change of members is one entry per group and read with numbers, and up to 50 ids.

## 4. History (F-01)

- **Starting point.** Every list and every relation has its own. The first complete read creates no change. So does the
  first read after CloudLedger starts to ask for other properties.
- **Two complete reads.** An object, or an entry of a list with several pages, is "no longer returned" only after two
  complete reads without it (L-02). Reading to the last page does not prove one moment in time, and CloudLedger never says
  "deleted".
- **Partial, failed and refused reads create nothing.**
- **No name of a person is stored in the history.** It is read from the directory while it is stored there, and is gone with
  it. The name of a group or an application is kept, because it is not personal data.
- **Retention.** 90 days unless the organization chooses 30 to 365 days in Settings. The restricted worker of one
  organization (`pnpm worker:dev`) still deletes nothing: on a computer that runs only that worker, the history stays until a
  general worker runs its maintenance. In a hosted environment the general worker does it; see
  [Deployment readiness](../DEPLOYMENT_READINESS.md).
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

| Module                     | Addition                                                                                                                                                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Identity                   | Panel of every user, group and application: owners, credentials, federated credentials, permissions, members, Azure roles, history; checks per directory; filters for credentials, owners, origin, members and permissions; origin "this tenant", "Microsoft", "another tenant" or unknown |
| Security                   | Tab "Identity" with facts from complete reads: expired and expiring credentials, no owner, high-impact permissions. No incident, severity or score                                                                                                                                         |
| Recommendations            | Tab "Identity": for each check with a result, what can be done, Microsoft's own guidance and the directories it applies to, with a link to the applications. Named as steps CloudLedger suggests, apart from Azure Advisor; the applications are listed once, in Security                  |
| Governance                 | Azure roles of principals that the directory does not return (F-04), and whose managed identity a principal is (F-08)                                                                                                                                                                      |
| Changes                    | Tab "Identity" with the history, filters and a file                                                                                                                                                                                                                                        |
| Action Center              | Credentials, one item for one secret of two services (L-08), CloudLedger's own application (F-03), last owner removed                                                                                                                                                                      |
| Notifications              | An app registration lost its last owner; a permission with a high impact was granted; a notice opens the application it names                                                                                                                                                              |
| Connections                | One simple row per service, everything else under Details                                                                                                                                                                                                                                  |
| Clients                    | Numbers, state and checks of each directory                                                                                                                                                                                                                                                |
| Search                     | Applications by name or application id over all directories the person may see (F-09)                                                                                                                                                                                                      |
| Reports                    | The identity report for one directory (H-09), with owners, permissions and coverage                                                                                                                                                                                                        |
| Dashboard                  | The identity items of the Action Center count in the existing list of open items; no card was added                                                                                                                                                                                        |
| Inventory                  | The managed identity of a resource, with a link to it in Identity (F-08)                                                                                                                                                                                                                   |
| Costs, Budgets, Monitoring | Nothing                                                                                                                                                                                                                                                                                    |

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
