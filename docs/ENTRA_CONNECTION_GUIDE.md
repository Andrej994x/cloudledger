# Microsoft Entra ID connection guide (Azure and Microsoft Graph)

How to prepare one or two App Registrations for CloudLedger. The Azure part in detail:
[AZURE_CONNECTION_GUIDE.md](./AZURE_CONNECTION_GUIDE.md). Microsoft Graph is optional: it lets CloudLedger
read the directory of a Microsoft Entra tenant (users, groups, app registrations and enterprise
applications, including the dates of their credentials). Azure works without it.

> **Status:** implemented on 2026-12-25 for the customer's own application (phase 1), with one or two App
> Registrations (GR-11), and tested with synthetic data. **Two real directories were read**, a workforce
> one and a customer one (2026-12-25 to 2026-12-30), before the lists of 2026-12-31 existed; the comparison with the Microsoft Entra admin center is still open. The live test is described in the
> [plan](./progress/MICROSOFT_GRAPH_CORE_PLAN.md#74-live-test-plan-later-separate-approval).

The same steps are in the application: **Connections → Add connection → Authentication → View setup guide**. They follow the
number of App Registrations you chose.

## One or two App Registrations

|                                            | Two applications                       | One application                                                                |
| ------------------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------ |
| In Microsoft Entra                         | One for Azure, one for Microsoft Graph | One for both                                                                   |
| Tenant ID, client ID, secret               | Two client IDs and two secrets         | One client ID and one secret                                                   |
| If the secret is exposed                   | It opens only its own service          | **It opens both:** everything approved for Azure and for Microsoft Graph       |
| Approval in Microsoft                      | Separate                               | Separate too: an Azure role gives no Graph permission, and the other way round |
| Status, data, synchronizations             | Separate                               | Separate                                                                       |
| Replacing the secret                       | For each on its own                    | Always for both, or for neither                                                |
| Disconnecting one                          | The other continues                    | The other continues; its copy of the secret stays                              |
| Deleting the application or its old secret | Stops one service                      | Stops both                                                                     |

**One application is not an isolated setup.** The two services share one identity in Microsoft Entra.
Choose two applications if an exposed secret must not open both.

One application can serve both only for **one client**, and only when that was chosen in CloudLedger. If
the same application is entered elsewhere in the organization, it is refused.

## Azure roles and Microsoft Graph permissions are different

|                 | Azure                                                        | Microsoft Graph                                                                                                        |
| --------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| What it is      | An Azure RBAC role: `Reader`                                 | Application permissions with admin consent                                                                             |
| Reach           | Only the subscriptions on which it is assigned               | The whole tenant                                                                                                       |
| Who approves it | Someone who may assign roles on the subscription             | A Privileged Role Administrator or Global Administrator. An Application Administrator cannot approve these permissions |
| Without it      | Azure shows what is missing; Microsoft Graph is not affected | The list stays unavailable; Azure is not affected                                                                      |

**Why Application and not Delegated permissions:** a Delegated permission works on behalf of a person who
is signed in. CloudLedger synchronizes in the background, when nobody is signed in to Microsoft, so the
permission must belong to the application itself. That is also why it is not limited to what one person
may see ([Microsoft: permission types](https://learn.microsoft.com/en-us/entra/identity-platform/permissions-consent-overview)).

## Before you connect Microsoft Graph

- **The access covers the whole tenant.** Microsoft does not divide the directory by subscription or
  by CloudLedger client. If the tenant belongs to several clients, everyone who may see one of them
  in CloudLedger sees the people, groups and applications of all of them.
- **Who connects it in CloudLedger:** an Owner or Administrator with a recent authenticator code.
- **Who sees the data:** Owner, Administrator, Cloud Engineer and Security Analyst, each only for the
  clients they may see. Finance and Viewer see that a connection exists, but no name and no count.
- What is stored and for how long: [PRIVACY.md](./PRIVACY.md#microsoft-graph).

### Permissions

| Application permission | What it opens                                                              | Status                                                                      |
| ---------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `User.ReadBasic.All`   | Basic profile of every user                                                | Microsoft's pages disagree about it; the live test decides (GR-02)          |
| `Group.ReadBasic.All`  | Name, description, type and direct members of every group                  | Documented                                                                  |
| `Application.Read.All` | App registrations, enterprise applications and their credentials' metadata | Documented; also needed to read the connected application's own permissions |

Do not add others: CloudLedger refuses to read the directory with an application that can change
something, and it never asks for more by itself. If Microsoft refuses `User.ReadBasic.All`, the other
lists still work and Users shows "No permission". Do not add `User.Read.All`; that is an open owner
decision.

## In Microsoft Entra and Azure

Compared with Microsoft's pages on 2026-12-25. If a page has changed, the page is right.

1. **Register the application**
   ([Microsoft](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app)). Entra ID →
   App registrations → New registration. Single tenant only, no redirect URI. For two applications do this
   twice, for example `CloudLedger-Reader` and `CloudLedger-Graph-Reader`. Copy the **Directory (tenant) ID**
   and the **Application (client) ID** from the Overview page.
2. **Create a client secret**
   ([Microsoft](https://learn.microsoft.com/en-us/entra/identity-platform/how-to-add-credentials)). Certificates &
   secrets → Client secrets → New client secret. Copy the secret **Value**, not the Secret ID; it is shown
   only once. Microsoft recommends an expiry of less than 12 months.
3. **Azure: assign the role**
   ([Microsoft](https://learn.microsoft.com/en-us/azure/role-based-access-control/role-assignments-portal)). In the
   Azure portal: the subscription → Access control (IAM) → Add → Add role assignment → `Reader` → Members →
   User, group, or service principal → the application. For every subscription to monitor.
4. **Microsoft Graph: add the permissions**
   ([Microsoft](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-configure-app-access-web-apis)).
   API permissions → Add a permission → Microsoft Graph → **Application permissions** → the three permissions
   above. The delegated `User.Read` that Entra adds by default is not used and can be removed.
5. **Microsoft Graph: grant admin consent**
   ([Microsoft](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/grant-admin-consent)). On the same
   page: Grant admin consent for the tenant. Each permission must then have the type **Application** and show
   that consent was granted. A permission added later needs consent again.

With two applications, step 3 is for the Azure application only and steps 4 and 5 for the Graph
application only. Do not assign an Entra directory role to either.

## In CloudLedger

**Connections → Add connection** has three steps and asks only what the client still needs. The client is the one in the
header; what is read is shown only to members with access to it.

1. **Setup.** Services: Azure resources, Microsoft Entra ID, or both. If the client already has one of them, only the other is
   added; existing connections, data and secrets stay as they are. If Azure names directories of this client, you choose
   one or **Another directory**. For both, or when an existing application can be used: one App Registration or two. The stored
   secret of an existing one is used again, not shown and not entered. "Connect" at a tenant and "Add another
   directory" skip whatever is decided already.
2. **Authentication.** Tenant ID, client ID, secret value and, if you like, its expiry date, with the required permissions next
   to the form. Agree that CloudLedger may read the directory and, for one application, that Azure and Microsoft
   Entra ID share one secret. The form says what is read and who can see it. **Verify & connect** first shows facts that need a decision, before anything is sent:
   the tenant is already used by another client you can see, or this client's Azure connection belongs to another tenant. If
   you have access to some clients only, a note appears for **every** tenant: CloudLedger does not tell you
   whether a client you cannot see uses it. If the tenant may belong to more than one client, ask an owner
   or administrator who sees every client first. Then CloudLedger requests a token from exactly that tenant and
   checks each service on its own. For Microsoft Graph it checks the application's own permissions and reads
   one entry of each list. A service that passes is connected; nothing is synchronized yet.
3. **Review & Sync.** What was confirmed, what will be read, and for Azure the choice of subscriptions
   ([how](./AZURE_CONNECTION_GUIDE.md#choosing-monitored-subscriptions)). The first synchronization starts only with **Save &
   Sync** or **Start sync**. If you leave before, the connection stays **Connected**, not synchronized, until somebody uses
   **Sync now**.

With one application, a service that does not pass is not connected and its reason is shown; the other one is connected
anyway. If neither passes, nothing is stored.

**Exception:** if the application of a shared setup is found to hold a permission that allows changes, nothing
is stored for either service, because the same secret would be stored for Azure too.

## Client, tenant, services

The Connections page shows each client with its tenants (Microsoft Entra directories), and in each tenant **Azure
Infrastructure** and **Microsoft Graph** in a line each.

- **The tenant ID is the only key.** Two connections are in one tenant when both signed in to the same tenant ID. A
  common name, domain or billing link does not put them together.
- **Tenant not confirmed:** the connection holds a tenant ID that somebody entered, and no accepted sign-in is recorded.
- **Not connected, "Found in Azure":** the Azure inventory names this directory, and nothing was read from it. It is
  not connected by itself. It needs its own App Registration and admin consent **in that directory**. The Azure
  subscription that pays for it stays in its own tenant and gives no access to it.
- **Not connected** (nobody connected the service), **Unknown** (CloudLedger could not load the answer), **No
  access** (Microsoft refused) and **Failed** are different states. A number is shown only for a list that was read completely.
- The list of detected directories can be incomplete. Any tenant ID can be entered by hand.

Each service answers **three questions, each in its own place**: is the connection accepted, how did the last
synchronization end, and how old is the data. One of them never stands for another. A connection with old data is
"Connected", and a synchronization that read only a part is "Partial", never "successful".

**1. Connection.** A problem of one service does not change the other one.

| State              | Meaning                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Access not checked | No accepted sign-in is recorded                                                                                    |
| Checking access    | The list of subscriptions is being read; no data                                                                   |
| Connected          | The sign-in was accepted. When Microsoft last answered, a check or a synchronization that read data, is next to it |
| No access          | The sign-in was accepted, but no permission allows reading anything                                                |
| Awaiting selection | Azure only: subscriptions wait for a choice and nothing is read before it                                          |
| Failed             | Microsoft did not accept the sign-in. Earlier data stays and says from when it is                                  |
| Disconnected       | CloudLedger holds no secret                                                                                        |

While a synchronization waits or runs, **Queued** or **Syncing** stands beside the state.

**2. Last sync.** The result of the last finished synchronization: Succeeded, Partial, Failed or Cancelled, and when.
"Only the …" names a synchronization of one part.

**3. Data.** How many sources, or lists, are in each state. Their names and reasons are one click away, and **Details**
lists every source with its last complete read.

| State            | Meaning                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Up to date       | Read completely, within the organization's threshold                                                                                 |
| Stale            | Read completely, longer ago than the threshold. The stored data stays visible                                                        |
| Not refreshed    | The latest attempt did not complete. The data of the last complete read stays visible                                                |
| Read with limits | Microsoft answered for everything, and its documented limits mean entries can be missing. Another synchronization does not change it |
| Partly read      | Only a part was read, and there is no complete read                                                                                  |
| Unavailable      | The latest attempt returned no data                                                                                                  |
| Not read yet     | No synchronization has read it                                                                                                       |

The counts come from synchronizations only, never from the access check, and are the same on the page and in Details. When
**Sync now** cannot be used, the reason is next to it.

A subscription, project or environment chosen at the top of the page narrows Azure data only. A directory belongs to a
whole tenant, so its users, groups, applications and notices stay as they are.

## What the states mean

The result of a check, in the last step and in Details, says more about the reason. A state says what Microsoft answered. Where Microsoft does not name the reason, CloudLedger says
**"Possible causes"** and what to look at; it does not choose one.

| State                          | Meaning                                                                       | What to do                                                                    |
| ------------------------------ | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Read completely                | Every source answered in the last synchronization                             | Nothing                                                                       |
| Access confirmed, not read yet | Small test requests worked; the first synchronization has not finished        | Wait for it                                                                   |
| Missing permission or consent  | Microsoft refused at least one source. The needed role or permission is named | Check the role assignment (Azure), or the permission type and consent (Graph) |
| Sign-in failed                 | Microsoft Entra ID did not accept the application, the secret or the tenant   | Compare the IDs, or replace the secret                                        |
| Temporary problem              | Limits, a timeout or a service problem. Nothing was refused                   | Wait for the next synchronization                                             |
| Partly read                    | Some sources were read completely, others not, and nothing was refused        | The details name the answer for each source                                   |
| Not checked yet                | No check and no synchronization has finished                                  | Wait, or select **Sync now**                                                  |
| Could not be read              | Nothing was read, and the answers do not name one reason                      | Look at the details and try again                                             |
| Refused: allows changes        | Microsoft Graph only: the application holds, or may hold, a write permission  | Remove the permission in Microsoft Entra                                      |
| Disconnected                   | CloudLedger holds no secret for this connection                               | Connect it again                                                              |

**Details** shows the stored answer for each source. It never contains a token or a secret.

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

| Message                                                        | Likely cause                                                                                                                    |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| The Microsoft Entra tenant was not found.                      | Typo in the tenant ID                                                                                                           |
| The application does not exist in this tenant                  | Wrong application ID, or the application is in another tenant                                                                   |
| Microsoft Entra ID rejected the client secret.                 | Possibly the Secret ID was entered instead of the value                                                                         |
| The client secret has expired                                  | Create a new secret and replace it in CloudLedger                                                                               |
| Signed in, but Microsoft refused all four lists.               | Possibly permissions missing, delegated instead of application, or no admin consent yet                                         |
| The connected application has permissions that allow changes … | A permission that can change something; remove it in Entra and try again                                                        |
| This application cannot be connected here.                     | One application serves Azure and Graph for one client only, by choosing One App Registration; otherwise use another application |
| Too many connection attempts. Try again in an hour.            | 15 checks per user and hour, for Azure and Microsoft Graph together; the confirmation step uses a second one                    |

A new role assignment or consent can take a few minutes to take effect.

## Replacing the secret, disconnecting, deleting

**Replacing the secret.** Create the new secret in Entra first and keep the old one until CloudLedger has
accepted the new one. It is checked against the same tenant and application. Until it is accepted, the
stored one stays. With one application, both services get the new secret in one step or neither does; then
CloudLedger says for each service whether it answered.

**Disconnecting one service** changes this in CloudLedger: its copy of the secret is deleted, its waiting jobs
are cancelled and it is no longer read. The other service is not touched. Directory data stays visible with its date
and is deleted after 30 days.

**What stays in Microsoft Entra and Azure**, until somebody removes it there:

| Disconnected in CloudLedger         | Still in Microsoft                                                                   | To take the access back                                                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Azure                               | The application, its secret and the role assignments                                 | [Remove the role assignment](https://learn.microsoft.com/en-us/azure/role-based-access-control/role-assignments-remove)      |
| Microsoft Graph                     | The application, its secret, its permissions and the consent                         | [Revoke the consent](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/manage-application-permissions)        |
| One service of a shared application | The same, and **the application and its secret are still used** by the other service | Remove only the role, or only the consent. **Do not delete the application or its secret:** that stops the other service too |

**Connecting it again.** With one application, the disconnected service is connected again with the secret the
other one still has, and continues with its earlier data. If both are disconnected, enter a secret for one of
them first, then connect the other again. With its own application, replacing the secret connects it again.

**Deleting** a connection deletes it and all its data at once. The other one is not touched.
