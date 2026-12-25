# Microsoft Entra ID connection guide (Microsoft Graph)

An optional, separate connection that lets CloudLedger read the directory of a Microsoft Entra
tenant: users, groups, app registrations and enterprise applications, including the dates of their
credentials. Azure works without it.

> **Status:** implemented on 2026-12-25 for the customer's own application (phase 1) and tested with
> synthetic data only. **No request has been sent to the real Microsoft Graph yet.** The live test is
> described in the [plan](./progress/MICROSOFT_GRAPH_CORE_PLAN.md#74-live-test-plan-later-separate-approval).

## Before you connect

- **The access covers the whole tenant.** Microsoft does not divide the directory by subscription or
  by CloudLedger client. If the tenant belongs to several clients, everyone who may see one of them
  in CloudLedger sees the people, groups and applications of all of them.
- **Who approves it in Microsoft Entra:** a Privileged Role Administrator or Global Administrator. An
  Application Administrator cannot approve these permissions.
- **Who connects it in CloudLedger:** an Owner or Administrator with a recent authenticator code.
- **Who sees the data:** Owner, Administrator, Cloud Engineer and Security Analyst, each only for the
  clients they may see. Finance and Viewer see that a connection exists, but no name and no count.
- What is stored and for how long: [PRIVACY.md](./PRIVACY.md#microsoft-graph).

## Permissions

| Application permission | What it opens                                                              | Status                                                                      |
| ---------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `User.ReadBasic.All`   | Basic profile of every user                                                | Microsoft's pages disagree about it; the live test decides (GR-02)          |
| `Group.ReadBasic.All`  | Name, description and type of every group, without members                 | Documented                                                                  |
| `Application.Read.All` | App registrations, enterprise applications and their credentials' metadata | Documented; also needed to read the connected application's own permissions |

They must be **application** permissions, not delegated ones. Do not add others: CloudLedger refuses
an application that can change something, and it never asks for more by itself. If Microsoft refuses
`User.ReadBasic.All`, the other lists still work and Users shows "No permission". Do not add
`User.Read.All`; that is an open owner decision.

## In Microsoft Entra

1. **App registrations → New registration.** Name it, for example, `CloudLedger-Graph-Reader`;
   _Accounts in this organizational directory only_; no redirect URI. Use a **new** application, never
   the one of the Azure connection.
2. From **Overview**, copy the **Directory (tenant) ID** and the **Application (client) ID**.
3. **API permissions → Add a permission → Microsoft Graph → Application permissions.** Add the three
   permissions above. The delegated `User.Read` that Entra adds by default is not used and can be
   removed.
4. **Grant admin consent** for the tenant. Each of the three rows must then say "Granted".
5. **Certificates & secrets → New client secret.** Choose an expiry and copy the secret **Value**
   (not the Secret ID). It is shown only once.

Do not assign an Azure role or an Entra directory role to this application.

## In CloudLedger

1. **Connections → Add connection → Microsoft Graph.**
2. Read what will be read, and prepare the application as above.
3. Choose the client and enter the tenant ID, application ID, secret value and, if you like, the date
   on which the secret expires.
4. Confirm the warnings, if there are any: the tenant is already used by another client you can see,
   or this client's Azure connection belongs to another tenant. If you have access to some clients
   only, a note appears for **every** tenant: CloudLedger does not tell you whether a client you cannot
   see uses it. If the tenant may belong to more than one client, ask an owner or administrator who
   sees every client first.
5. **Check and connect.** Before anything is stored, CloudLedger requests a token from exactly that tenant,
   checks the application's own permissions and reads one entry of each list. At least one list must
   be readable. Then the secret is encrypted and stored, and the first synchronization is queued.

If a check fails, nothing is stored.

## What CloudLedger can and cannot check about the application (GR-10)

Microsoft returns the application permissions that were granted to the application as ids. CloudLedger
translates them with Microsoft's published permission reference.

| Result         | When                                                                                                                                                                     | What happens                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| Read only      | Every permission is a known read permission of Microsoft Graph                                                                                                           | Connected; further ones are listed |
| Allows changes | At least one permission can change something or act in the tenant, for example `User.ReadWrite.All` or `Mail.Send`                                                       | Refused; the permission is named   |
| Could not tell | An id that is not in the stored reference, a permission of another API (even if its id equals one of Microsoft Graph), or one whose name does not say (`Sites.Selected`) | Connected; the permission is named |
| Not checked    | `Application.Read.All` is missing, or the check failed                                                                                                                   | Connected; shown as not checked    |

The check is repeated in every synchronization. If a write permission appears later, the
synchronization stops, reads nothing and says so, until a later check shows that it is gone. If the
check itself is no longer possible because `Application.Read.All` was removed, grant it again and
select **Sync now**. Replacing the secret repeats the check too, but it does not clear an earlier
finding when the check is not possible: the replacement is then refused.

**Not visible in this check:** Entra directory roles, Azure roles, ownership of objects and delegated
permissions. "Read only" therefore speaks about application permissions only, never about everything
the application can do.

## Messages

| Message                                                        | Likely cause                                                                            |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| The Microsoft Entra tenant was not found.                      | Typo in the tenant ID                                                                   |
| The application does not exist in this tenant                  | Wrong application ID, or the application is in another tenant                           |
| Microsoft Entra ID rejected the client secret.                 | The Secret ID was entered instead of the value                                          |
| The client secret has expired                                  | Create a new secret and replace it in CloudLedger                                       |
| Signed in, but Microsoft refused all four lists.               | Permissions missing, delegated instead of application, or no admin consent yet          |
| The connected application has permissions that allow changes … | A permission that can change something; remove it in Entra and try again                |
| This application is already used for the other connection      | Azure and Microsoft Graph need two applications                                         |
| Too many connection attempts. Try again in an hour.            | 15 checks per user and hour, shared with Azure; the confirmation step uses a second one |

A new consent can take a few minutes to take effect.

## Replacing the secret, disconnecting, deleting

- **Replace secret:** the new one is checked against the same tenant and application first. Until it
  is accepted, the stored one stays.
- **Disconnect:** deletes the stored secret and stops reading. The data stays visible with its date
  and is deleted after 30 days. Replacing the secret connects it again.
- **Delete:** deletes the connection and all its directory data at once.
- The consent and the application stay in the customer's tenant until the customer removes them there.

None of these touches the Azure connection, and nothing done to the Azure connection touches this one.
