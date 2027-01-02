# Microsoft Graph Core: technical and implementation plan

> **Status: the code of phase 1 (G0 to G6) was implemented on 2026-12-25 from the plan at commit `fb5e996` and reviewed by an
> independent AI agent. G6 stays open until the legal review, the public texts and the owner's review are done.**
> Two real directories were read, a workforce one on 2026-12-25 (7.4) and 2026-12-26 and a customer one on 2026-12-30. The rest of the live test (G7), GR-02 and phase 2 are open. What was built, how it
> was checked and what is missing: [traceability](./MICROSOFT_GRAPH_CORE_TRACEABILITY.md).
>
> **Owner decisions, 2026-12-24:** GR-01, GR-03 to GR-07 and GR-10 are decided ([8.3](#83-owner-decisions)). The rest of this
> document is the plan as it was approved; statements about "today" describe the state before the implementation.
>
> **Extended on 2026-12-25 (GR-11):** the customer chooses between **one** App Registration for Azure and Graph and **two**
> separate ones. The model, its limits and the reasons are in [3.9](#39-one-or-two-app-registrations-gr-11). Where an
> earlier part said that the applications are always different, it now points there.

Microsoft Graph is not Azure Resource Graph. Resource Graph is an Azure Resource Manager query service that CloudLedger
already reads with the Reader role. Microsoft Graph is a different API with its own permissions, and it holds the
directory of a Microsoft Entra tenant: users, groups and applications.

**How to read the evidence labels**

| Label   | Meaning                                                                       |
| ------- | ----------------------------------------------------------------------------- |
| **[C]** | Confirmed in the existing code of this repository                             |
| **[M]** | Confirmed in official Microsoft documentation ([sources](#microsoft-sources)) |
| **[P]** | Proposal or assumption of this plan                                           |
| **[L]** | Not certain from code or documentation: needs a live test                     |

**The plan in short**

1. Graph becomes a **second, optional connection** beside Azure, with its own permissions, status, stored credential and
   synchronization, and with its own application unless the customer chooses one for both ([3.9](#39-one-or-two-app-registrations-gr-11)). The existing worker and queue are reused.
2. **The first implementation is customer managed only:** the customer registers the application for Graph and enters
   its data in CloudLedger. The **CloudLedger-managed** model is a second phase, designed here and added later without
   changing the first ([3.2](#32-two-phases-for-graph-onboarding), [3.6](#36-how-phase-2-is-added-without-tying-phase-1-to-it-or-the-reverse-p)).
3. Three read permissions are enough for Core: `User.ReadBasic.All`, `Group.ReadBasic.All`, `Application.Read.All`. The
   first needs a live test, because Microsoft's own pages disagree about it.
4. CloudLedger sends only `GET` requests to Graph. Names in Azure RBAC are resolved from data already stored, so the
   `POST` lookup of Microsoft Graph and its broad `Directory.Read.All` permission are not needed.
5. One obstacle must be solved in the first implementation: the controlled synchronization would refuse both connections
   ([5.6](#56-controlled-synchronization)). Another belongs to the second phase: the consent proof used for Azure does not
   work for Graph ([3.5](#35-phase-2-cloudledger-managed-connection-design-only)).
6. Several organizations, clients, tenants and subscriptions with complete isolation are part of the **first**
   implementation, although the first live test uses one tenant.

---

## 1. Merged UI/UX work and starting point

| Item                   | Result                                                                                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| C7.2 public website    | [PR #57](https://github.com/Andrej994x/cloudledger/pull/57), merge commit `195b836caf5e9aa8687f403b5950953763c145e5`                                                                                         |
| C7.3 clear data states | [PR #58](https://github.com/Andrej994x/cloudledger/pull/58), head `caec6c8`, merge commit `640e0e44dc2f151c71d2aaf7d6fc1a225b307acc`                                                                         |
| Order                  | C7.3 is built on C7.2, so #57 was merged first                                                                                                                                                               |
| CI                     | All three checks passed on the exact final commit of each pull request. The first C7.3 commit (`62d4c1e`) failed the browser suite with four layout defects; `caec6c8` corrects them without changing a test |
| `main`                 | `640e0e44dc2f151c71d2aaf7d6fc1a225b307acc`, identical to `origin/main`                                                                                                                                       |
| Branch of this plan    | `feature/microsoft-graph-core`, created from that commit                                                                                                                                                     |

---

## 2. What the project already has

### 2.1 Reusable as it is [C]

| Building block                                                                 | Where                                                                                                                                      |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Encrypted credential per connection (AES-256-GCM, bound to the connection id)  | [vault.ts](../../src/lib/encryption/vault.ts), `private.cloud_credentials`                                                                 |
| Connect, replace secret, revoke, delete; step-up MFA, live session, rate limit | [connection-actions.ts](../../src/server/connection-actions.ts)                                                                            |
| Classification of Entra sign-in errors (rejected credential, unknown tenant)   | [auth.ts](../../src/lib/cloud/providers/azure/auth.ts) `classifyAuthError`                                                                 |
| ID token validation with `jose`, PKCE, one-time consent request                | [azure-identity.ts](../../src/server/azure-identity.ts), [azure-consent.ts](../../src/server/azure-consent.ts)                             |
| Queue, one running job per connection, lease fencing, retries, scheduling      | `public.sync_jobs`, `private.enforce_sync_lease` (`20261207000100`), [worker.ts](../../src/lib/sync/worker.ts)                             |
| Status per source, last attempt, last complete read, stale threshold           | `cloud_connections.capabilities`, [read-status.ts](../../src/lib/domain/read-status.ts), [freshness.ts](../../src/lib/domain/freshness.ts) |
| "Not returned" instead of "deleted"                                            | `provider_records.not_returned_since` (`20261224000100`)                                                                                   |
| Isolation by organization and client in the database                           | `private.accessible_client_ids(permission)`, composite foreign keys                                                                        |

### 2.2 Azure-specific today, must change [C]

| Finding                                                                                                                                      | Consequence                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [transport.ts](../../src/lib/cloud/providers/azure/transport.ts) allows only the origin `management.azure.com`                               | Keep it unchanged. Graph gets its own transport                                                              |
| [auth.ts](../../src/lib/cloud/providers/azure/auth.ts) has one fixed ARM scope                                                               | Graph gets its own token provider                                                                            |
| [worker.ts:76](../../src/lib/sync/worker.ts) throws for any provider other than `azure`                                                      | Dispatch by provider                                                                                         |
| `enforce_connection_mode` (`20261204000200`) refuses every real provider other than `azure`                                                  | Allow the new value                                                                                          |
| `enqueue_scheduled_syncs` (`20261209000100`) queues the kind `full` for **every** active connection                                          | Choose the kind by provider, or Graph connections would receive Azure jobs                                   |
| `private.provider_quota_waits` knows only `resource_graph` and `cost_management`                                                             | Add a Graph scope                                                                                            |
| `provider_records` requires a `subscription_id`                                                                                              | Directory data belongs to a tenant, not to a subscription. It needs its own tables                           |
| `listConnections` and `useConnections` have 27 call sites; most assume that every connection is Azure                                        | It keeps returning Azure only. A separate method returns the Graph connections ([5.7](#57-application-code)) |
| [access-rbac.tsx:210](../../src/features/security/access-rbac.tsx) shows principals by id and says that CloudLedger may not read Entra names | Add names on a sure match                                                                                    |
| `private.scoped_worker_connection` (`20261222000800`) requires the only connection of its organization, now and in the past                  | Blocks the live test; see [5.6](#56-controlled-synchronization)                                              |
| The notification category `credential_expiring` exists, but only the demo creates such notifications                                         | A real gap for Azure too: an expiring CloudLedger credential appears only in the Action Center               |

### 2.3 Onboarding models today [C]

| Model               | Azure                                                                                                                     | Graph       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Customer managed    | Implemented (`service_principal`) and used in the controlled live runs                                                    | Not present |
| CloudLedger managed | Implemented (`multi_tenant_consent`, F-155), tested only with mocks; **never run against a real second tenant** (V-EXT-2) | Not present |

There is no Graph code and no `/app/identity` route.

---

## 3. Architecture

### 3.1 Two connections, one worker [P]

```mermaid
flowchart LR
  subgraph Client["One CloudLedger client"]
    A["Azure connection<br/>own application<br/>Azure RBAC: Reader"]
    G["Microsoft Graph connection (optional)<br/>own application<br/>Graph permissions + admin consent"]
  end
  A -- "Azure jobs" --> Q[("One queue")]
  G -- "identity jobs" --> Q
  Q --> W["One worker"]
  W -- "Azure transport<br/>management.azure.com" --> AD[("Azure data")]
  W -- "Graph transport<br/>graph.microsoft.com, GET only" --> ID[("Directory data")]
  AD --> UI["CloudLedger modules"]
  ID --> UI
```

- **A Graph connection is a row in `cloud_connections` with the new provider value `microsoft_graph`.** The credential
  store, jobs, leases, audit, revocation and row-level security then work without a second copy.
- **Independence.** Jobs belong to one connection. A failed, refused or removed Graph connection must not be able to
  change the Azure connection's status, jobs or data, and the other way round; the database enforces it (5.2). A client may have only Azure, only Graph, or both.
- **A second worker is not needed.** The worker picks the reader and the sync engine by provider. Directory reads are
  small: 100,000 users are about 101 requests.

| Alternative considered                                    | Why not                                                                                                                                                                                                             |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Separate table for Graph connections                      | Copies the vault, jobs, fencing, audit and revocation, all of which were reviewed and tested for `cloud_connections`                                                                                                |
| `provider = 'azure'` plus a service column                | Any query that forgets the new column would treat Graph as Azure. A new provider value fails safely                                                                                                                 |
| One application for Azure and Graph as the **only** model | One leaked credential would open both. Since GR-11 the customer may choose it for one client; two applications stay possible and are named as the better separation ([3.9](#39-one-or-two-app-registrations-gr-11)) |

### 3.2 Two phases for Graph onboarding

Owner direction, 2026-12-24: the first implementation contains **only the customer-managed model**. The CloudLedger-managed
model is a second phase. It is researched and described here, but it is not built, prepared in the interface or required for
the first live test.

|                               | Phase 1: customer managed                                               | Phase 2: CloudLedger managed                                   |
| ----------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------- |
| Whose application             | The customer's own, separate Graph app registration                     | CloudLedger's own multitenant Graph application                |
| Customer's work               | Register, add three permissions, consent, enter the data in CloudLedger | Sign in as administrator and consent                           |
| Proof of access to the tenant | The secret of an application in that tenant                             | A sign-in signed by Microsoft that shows an administrator role |
| Credential                    | One per connection, in the existing vault                               | One for all customers, held by CloudLedger                     |
| Start                         | With the next owner prompt                                              | Separate approval, after the live test of phase 1              |

**Combinations with Azure.** The model belongs to one connection (`auth_method`), not to the client, so they do not depend
on each other.

| Azure connection                                             | Graph connection    | Registrations the customer creates | When                                                |
| ------------------------------------------------------------ | ------------------- | ---------------------------------- | --------------------------------------------------- |
| Customer managed                                             | None                | 1                                  | Works today [C]                                     |
| Customer managed                                             | Customer managed    | 2, or 1 for both (GR-11)           | **Phase 1**                                         |
| None                                                         | Customer managed    | 1                                  | **Phase 1**                                         |
| CloudLedger managed (code exists [C], never tested live [L]) | Customer managed    | 1                                  | Phase 1 allows it; Azure's own live test stays open |
| Any or none                                                  | CloudLedger managed | 0 or 1                             | Phase 2                                             |

Two registrations keep the two services apart. Since 2026-12-25 a customer who accepts one shared identity can use one
([3.9](#39-one-or-two-app-registrations-gr-11)).

### 3.3 Separate grants

| Step                        | Azure                                                  | Microsoft Graph                                                                                                                                                                    |
| --------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What gives access           | Azure RBAC role `Reader` on each approved subscription | Graph application permissions with tenant-wide admin consent [M]                                                                                                                   |
| Who can give it             | Someone who may assign roles on the subscription       | **Privileged Role Administrator** or Global Administrator. An Application Administrator or Cloud Application Administrator **cannot** consent to Graph application permissions [M] |
| Reach                       | The chosen subscriptions                               | The whole tenant                                                                                                                                                                   |
| Does one include the other? | No. Reader gives nothing in Graph                      | No. Graph consent gives no Azure role                                                                                                                                              |

### 3.4 Phase 1: customer-managed connection [P]

**In Microsoft Entra, by the customer**

1. Register a new application, single tenant, without a redirect address. With two App Registrations it is **not** the
   application used for Azure; with one, the existing Azure application can be used ([3.9](#39-one-or-two-app-registrations-gr-11)).
2. Add the three Microsoft Graph permissions of [4.1](#41-endpoints) as **application** permissions, not delegated ones.
3. An administrator from 3.3 grants admin consent.
4. Create a client secret and note its expiry date.

**In CloudLedger**

5. Choose the client, enter a name, tenant id, application (client) id, secret value and expiry date. The existing form,
   MFA step-up, live session check and rate limit are used [C].
6. Before anything is stored, CloudLedger requests a token for exactly that tenant. A wrong tenant, application or secret
   gives a specific message.
7. One small `GET` per source shows which permissions work. At least one source must be readable. A missing permission is
   named, and the others work without it.
8. CloudLedger reads which application permissions the connected application holds
   (`GET /servicePrincipals(appId='…')/appRoleAssignments`, allowed with `Application.Read.All` [M]). If there are more than
   the three needed, the page names that as a fact. Whether a **write** permission must refuse the connection is open
   (GR-10).
9. The connection, its encrypted credential and the audit entry are stored in one transaction, as for Azure [C].

**Life cycle**

| Event                                | How CloudLedger notices                | What happens                                                                                                                                               |
| ------------------------------------ | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Permission added but consent missing | `403` for that source                  | "No permission", with the name of the permission and who can consent                                                                                       |
| One permission removed later         | `403` for that source                  | Only that source shows "No permission". Its stored data stays, marked with its date                                                                        |
| Secret expired or wrong              | Entra error `7000222` or `7000215` [C] | Synchronization stops with the reason. Azure is not affected                                                                                               |
| Application removed or disabled      | Entra error `700016` or `7000112` [M]  | "Access removed in Microsoft Entra"; synchronization stops                                                                                                 |
| New secret                           | "Replace secret" [C]                   | The new one is tested against the same tenant before it replaces the old one. Stored data continues                                                        |
| Disconnected                         | User action                            | The credential is deleted and reading stops at once. The application and its consent stay in the customer's tenant; the page says how to remove them there |

The rotation of CloudLedger's own encryption key (`pnpm credentials:rotate`) covers Graph credentials without a change,
because they are in the same store [C].

### 3.5 Phase 2: CloudLedger-managed connection (design only)

**The problem to solve first.** For Azure, CloudLedger proves that the user belongs to the tenant by comparing the
subscriptions the user can read with those the application can read [C]. Graph has no equivalent. After tenant X has
consented once, CloudLedger's shared application can read X. The parameters `tenant` and `admin_consent` in Microsoft's
response can be forged; Microsoft warns about this itself [M]. Without another proof, any employee of X could bind the
directory of X to their own CloudLedger organization.

**The solution [P].** The person who connects must prove, with a token signed by Microsoft, that they administer that
tenant.

```mermaid
sequenceDiagram
  participant U as Administrator
  participant CL as CloudLedger
  participant MS as Microsoft Entra
  participant G as Microsoft Graph
  U->>CL: Connect Graph, CloudLedger managed
  CL->>CL: MFA step-up, live session, permission, rate limit, one-time request (15 min)
  CL->>MS: 1. Sign-in with the Graph application (code + PKCE + nonce)
  MS-->>CL: ID token
  CL->>CL: Validate signature, issuer, audience, nonce, tenant and administrator role
  CL-->>U: 2. Shows tenant id, account and the permissions; asks to confirm
  U->>MS: 3. Admin consent in the verified tenant only
  MS-->>CL: Return (its parameters are treated as untrusted)
  CL->>G: 4. Application token for the verified tenant, one small read per source
  CL->>CL: 5. Bind in one transaction, consume the request, write the audit entry
```

- **Administrator proof.** The ID token must contain, in the `wids` claim, Global Administrator or Privileged Role
  Administrator. Microsoft documents that `groupMembershipClaims = DirectoryRole` in the application manifest emits the
  roles as `wids` [M]. That it appears in the **ID token** of a multitenant application, and how it behaves with roles
  activated through Privileged Identity Management, must be tested [L].
- **Fallback** if `wids` is not reliable: read `/me/memberOf/microsoft.graph.directoryRole` once with the delegated
  `User.Read` permission. The endpoint accepts it [M]; whether the role's template id is returned with it is [L].
- **If neither proof works, phase 2 is not released.** The check is never weakened, and phase 1 stays available.
- Custom roles that may grant consent are not recognized. Those customers use the customer-managed model.
- **Own routes, cookies, request table and database functions**, separate from the Azure flow, which is not modified.
- **Consent and Azure stay separate.** A Graph consent never marks Azure as ready, and Azure still needs the role
  assignment. Granting tenant-wide consent again can revoke permissions granted earlier to the same application [M], which
  is one more reason for two applications.
- **After disconnecting,** the consent stays in the customer's tenant. If the same tenant is connected in several clients,
  removing the consent there ends the access of all of them, and the page says so.

### 3.6 How phase 2 is added without tying phase 1 to it, or the reverse [P]

| Rule in phase 1                                                                                                                                            | What it prevents                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Only one function turns a connection into a token, chosen by `auth_method`. Transport, reader, sync engine, tables, lookup and screens never see the model | Phase 2 adds one branch there and its own consent flow. Nothing else is rewritten |
| The database accepts a Graph connection **only** as `service_principal`. Phase 2 must lift that with its own migration                                     | A half-built managed connection cannot be created by accident                     |
| Directory rows belong to a connection and a tenant. The application id is not part of their key                                                            | Data does not depend on whose application read it                                 |
| "One active Graph connection per client and tenant" applies to **both** models                                                                             | The same tenant is never read twice for one client after phase 2                  |
| Texts speak of "the connected application" where the model does not matter                                                                                 | No misleading instructions later                                                  |
| No environment variables, routes, tables or disabled buttons for phase 2                                                                                   | No unused code to secure and no promise in the interface                          |

**Existing connections are never converted automatically.** A customer who wants to change the model in phase 2 deletes the
Graph connection and connects again with the proof of the new model. That is acceptable, because directory data has no
customer workflow attached and is read again completely.

### 3.7 Tenant rules for both phases [P]

- The tenant id is confirmed by Microsoft's token response before the connection is stored, and never changes afterwards. A
  different tenant is a different connection.
- If the client has Azure connections in a **different** tenant, the form says so and asks for confirmation. It does not
  refuse, because a client may have more tenants. Names in Azure RBAC then resolve only for subscriptions of the same
  tenant.
- At most one active Graph connection per client and tenant.
- The same application id is used for Azure and for Graph only within one client and only by explicit choice (GR-11,
  [3.9](#39-one-or-two-app-registrations-gr-11)). Every other combination inside the organization is refused.

### 3.8 Credentials in production

| Option                                   | Phase 1: the customer's application                                                                                                                          | Phase 2: CloudLedger's application                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client secret                            | **Used.** Works with today's vault [C]; one leaked secret opens one tenant. Microsoft advises against secrets [M], so the expiry date is shown and announced | Not recommended: one secret would open the directory of **every** customer that consented                                                                             |
| Certificate                              | Possible later. `ClientCertificateCredential` is in the installed `@azure/identity` 4.14.1 [C]                                                               | Works on every host; Microsoft recommends a key vault for it [M]                                                                                                      |
| Managed identity as federated credential | Not applicable: the managed identity and the application must be in the same tenant [M]                                                                      | Only if CloudLedger is hosted in Azure. No stored secret; other tenants are reached because the multitenant application is present there after consent [M]            |
| Federation from another host's identity  | Possible in principle, but every customer would have to configure it                                                                                         | Microsoft supports external identity providers [M]. Whether the chosen host offers a suitable token for web server **and** worker depends on the hosting decision [L] |
| Managed identity alone                   | Not usable: no cross-tenant access [M]                                                                                                                       | Not usable: no cross-tenant access [M], and no Graph permissions until they are granted                                                                               |

**Recommendation [P].** Phase 1 uses the client secret and the existing vault, without a new credential type. The choice for
CloudLedger's own application belongs to phase 2 and follows the hosting decision of phase C10.

### 3.9 One or two App Registrations (GR-11)

Owner decision, 2026-12-25. A client can use two applications, as planned at first, or one for both services. Azure only and
Graph only stay possible.

**The model: one identity, two connections.** Nothing is merged. With one application, Azure and Graph are still two rows in
`cloud_connections`, each with its own status, sources, jobs, data, retention and **its own sealed copy of the same secret**.
What they share is the identity in Microsoft Entra. The worker, the queue and the lease rules do not change.

| Alternative                                                | Why not                                                                                                                                      |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| One connection with two services                           | Every rule that keeps a Graph failure away from Azure (status, jobs, retention, disconnecting) would have to be written again inside one row |
| One stored credential that both connections point to       | Disconnecting one service would either stop the other or need a counter of users of the secret; the encryption is bound to one connection id |
| Two copies without a link                                  | Replacing one leaves the other with the old secret. It works until the old one is deleted in Entra and then stops, long after the cause      |
| Recognizing a shared application automatically, everywhere | The same application in two clients would open the directory of the whole tenant for both without anybody having chosen it                   |

**Rules and where they are enforced**

| Question                             | Answer                                                                                                                                                                                                                                                                                                   | Enforced by                                                                                                              |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| When may one application serve both? | Same organization, same client, same tenant, both connections customer managed, and both marked `shared_application` by an explicit choice. Otherwise refused (`CLG01`)                                                                                                                                  | Trigger `enforce_connection_identity`                                                                                    |
| Adding Graph to an existing Azure    | The stored secret is opened in memory, checked against Graph and stored again, sealed for the new connection. It is not shown and not entered. Tenant, application, client and organization come from the existing connection, not from the request. Nothing of the existing one changes except the mark | `get_shareable_credential` (server only, live session with second factor, right to manage), `connect_shared_application` |
| The secret changes during the check  | The write names the revision that was checked. Another revision: nothing is stored (`CLG02`)                                                                                                                                                                                                             | `connect_shared_application`                                                                                             |
| Replacing the secret                 | Both copies in one transaction, or neither. Replacing only one is refused. The secret belongs to the application, so one accepted sign-in proves it for both. If either service rejects it, or neither can confirm it, nothing changes. A missing role or consent does not block                         | `replace_shared_credential`, `replace_connection_credential`, `replaceSharedSecret`                                      |
| Disconnecting one                    | Deletes its own copy and cancels its own jobs. The other keeps its copy, status and jobs                                                                                                                                                                                                                 | `revoke_connection_access`                                                                                               |
| Connecting it again                  | With the secret the other one still holds; the same row and its data continue. If both are disconnected, one gets a new secret first                                                                                                                                                                     | `connect_shared_application`                                                                                             |
| Two changes at once                  | They run one after the other. A disconnected service is never switched on by a replacement of the other. Of two replacements the one that was checked against an older state is refused (`CLG02`)                                                                                                        | Lock per client, tenant and application, taken before any row; the times of the replaced secrets                         |
| A write permission (GR-10)           | Graph is refused as before. A new application found to have one is stored for neither service. An existing Azure connection goes on: its reading is limited by the Azure role, and CloudLedger cannot take the permission away                                                                           | `connectSharedApplication`, `connectWithStoredApplication`                                                               |
| Existing customers                   | No row, credential or job is changed by the migration. Existing connections count as not shared                                                                                                                                                                                                          | Migration `20261225000200`, upgrade test                                                                                 |

**What one application means for security.** Whoever gets the secret can use everything approved for the application: the Azure
role on its subscriptions and the directory of the whole tenant. Two sealed copies do not change that; they only keep the two
connections independent inside CloudLedger. The form says it before the choice, asks for a confirmation, and the connection
shows it afterwards. Two applications are named as the better separation.

**What disconnecting changes.** In CloudLedger: the copy of the secret, the jobs and the reading of one service. In Microsoft:
nothing. The application, the secret, the role assignments and the consent stay until somebody removes them there. With a shared
application the dialog also says not to delete the application or its secret while the other service uses it.

**What the user sees** (second request of the owner, 2026-12-25)

- **Short facts in each step** (what is needed, Azure role, Graph permissions with admin consent, why not Delegated, optional) and
  the detailed steps behind **View guide**, for the chosen model only. The steps were compared with Microsoft's pages on
  2026-12-25 and link to them.
- **One state for each service**, in the check, on the card and in the details: read completely; access confirmed, not read yet;
  missing permission or consent; sign-in failed; temporary problem; partly read; not checked yet; could not be read; refused;
  disconnected.
- **No guessed reasons.** A reason is stated only when Microsoft named it. Otherwise the text says "Possible causes" and what to
  look at. The stored answer is under "Details", without tokens or secrets.

**Not changed:** the three permissions, `GET` only, the retention, who sees Identity. No broader Microsoft permission was added.

### 3.10 Several directories of one client

Owner request, 2026-12-25. A client can have an organizational directory and, for example, a separate Azure AD B2C or
External ID directory for its customers.

**Nothing new is stored.** A Microsoft Graph connection has always been one directory. Each further directory is one more
connection with its own tenant ID, App Registration, sealed secret, status, jobs, dates, retention and notices. What was
missing was the way to add, tell apart and choose them.

| Requirement                              | Where                                                                                                                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connected directories, status, last read | Client page, Identity overview and Connections: one entry per directory                                                                                                               |
| "Add another directory"                  | The Graph form with the client chosen. It lists the directories already connected and refuses the same tenant twice before any request to Microsoft                                   |
| Choosing a directory                     | With more than one, Identity asks. It never opens a list by itself, and the choice is in the address. Users of two directories are never merged, also not with the same email address |
| Independent status and synchronization   | Per connection, as before. A failure, wait or expired secret of one does not stop the others                                                                                          |
| Notices, Action Center, report           | Name the directory. The report has one line per directory and never adds their counts                                                                                                 |
| Controlled synchronization               | A Graph connection may be one of several (5.6)                                                                                                                                        |
| Database                                 | Migration `20261225000300_several_directories.sql`: two function bodies. No table, row, job, policy or permission changes                                                             |

**Directories that are not connected.** CloudLedger names a directory only if Azure or a connection does: a resource of the types
`ciamDirectories`, `b2cDirectories` or `guestUsages` in the inventory, or, for a client whose Microsoft Graph connections, active or disconnected, are all for other directories, the tenant of its Azure
connection unless that one is disconnected. Each entry shows its
source and "Not connected". Nothing of it is read before somebody adds a connection for it. Every member sees only what the
resources and connections they may already see contain. The list can be incomplete and says so; any tenant ID can be entered by
hand. What else Microsoft offers, and why it is not used: [Finding further directories](../AZURE_PROVIDER_CONTRACTS.md#finding-further-directories).

**Customer directories (Azure AD B2C, External ID).** The application is registered **in that directory**, with the same three
application permissions and admin consent. The basic profile of `User.ReadBasic.All` holds names, user principal name and `mail`.
The address a customer signs in with is in `identities`, which that permission does not return, so the page says that an empty
email does not mean that the person has none. Reading `identities` would need `User.Read.All`, which is an owner decision and is
not requested. None of this was tried against a real customer directory.

### 3.11 Client, tenant, services and monitoring scope

Owner request, 2026-12-26. The hierarchy of CloudLedger V1:

```text
Workspace → Client → Tenant (Microsoft Entra directory)
                       ├─ Azure infrastructure → Subscriptions → Resource groups → Resources
                       └─ Microsoft Graph → Users, groups, app registrations, enterprise applications
```

**No new entity.** A tenant is not a row of its own. It is the tenant ID that the connections of a client signed in to
(`src/lib/domain/tenant-groups.ts`). A table would need its own rules for names, owners and merges, and nothing here needs one.

| Topic                   | Decision                                                                                                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Grouping                | By client and tenant ID, only after an accepted sign-in or verified consent. Never by name, domain or billing link. Everything else is "Tenant not confirmed"                 |
| Subscription and tenant | Azure's own `tenantId`, stored with each subscription. Rows stored before are not confirmed until the list is read again                                                      |
| Detected directory      | A tenant section of its own with one state, "Detected, not connected", and Connect. Never connected by itself                                                                 |
| Independent states      | One main state per service ([3.12](#312-redesign-of-connecting-and-connections)); sign-in, permissions and the health of the access in its details                            |
| Monitoring scope        | Chosen before the first synchronization. Later subscriptions: "Require approval" (default) or "Monitor automatically". Existing selections are not changed                    |
| No double counting      | One subscription is read through one connection of a client. The database refuses a second one while the first monitors it or holds its data                                  |
| Permission check        | Before the choice, as before (G-02): at most three subscriptions, one small request per source, only allowed or refused is stored. The form says so before the secret is sent |
| Two people, a run       | A choice made on an older list, or while data is read, is refused as a whole                                                                                                  |
| Scope of pages          | Client → subscription, with subscriptions listed by tenant. A subscription, project or environment never narrows Microsoft Graph data                                         |
| Wizard                  | Three steps: Setup, Authentication, Review & Sync ([3.12](#312-redesign-of-connecting-and-connections)). Parts that do not apply are not shown                                |
| Database                | Migration `20261226000100_subscription_choice.sql`: three columns, two functions, one trigger, one more refusal in `request_sync`, worker contract 5                          |
| Microsoft               | No new permission and no new request                                                                                                                                          |

**Not included: a tenant as a filter of every module.** Costs, budgets, reports, inventory facets, changes, the map and the provider records
take one client and at most one subscription, in the database functions and in the saved links and reports. A tenant as a third level would
change those functions, about twelve pages, the budget scopes and the report parameters. With one Azure tenant per client, client and
subscription already give the same result. It is worth its own phase when a client has Azure subscriptions in several tenants.

### 3.12 Redesign of connecting and Connections

Owner request, 2026-12-26: less text, fewer steps, the width of the screen in use. No permission, migration, worker rule or
stored value changed.

**One flow, `/app/connections/new`, in three steps.** The client is the one of the header; a link from a client carries it
(`client`), a link to one service also `see`, and "Add another directory" opens the form at once (`direct`). A change of the
client starts the flow again, so that no secret, answer or choice reaches another client.

| Step           | Asks                                                                             | What happens at Microsoft and in CloudLedger                                                 |
| -------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Setup          | Services, directory, one or two App Registrations; only what the client can need | Nothing                                                                                      |
| Authentication | Name, tenant, application, secret, confirmations                                 | "Verify & connect": sign-in and access check, then the connection is stored. Nothing is read |
| Review & Sync  | Subscriptions and what happens with later ones                                   | "Save & Sync" queues the synchronization. "Save without sync" does not                       |

Before, a Microsoft Graph job was queued by the credentials step, before the review. The flow now sends `startSync: false`, and
only the last action asks for the synchronization (`request_sync`). A new connection stays `pending`, and the scheduler takes only
`active` and `degraded` ones, so a flow that is left early is never read by itself: it shows "Connected. Not synced yet."

**One main state per service** (`src/lib/domain/service-status.ts`): Connected, No access, Awaiting selection, Queued, Syncing,
Synced, Partial, Failed, Stale, Disconnected. A confirmed access is never called synchronized data, and a source that was not read is counted as
such in the row and in the details alike. A disabled "Sync now" says why.

---

## 4. Graph API, data, permission, screen

### 4.1 Endpoints

All requests go to `https://graph.microsoft.com/v1.0`, method `GET`, application permissions, admin consent required [M].

| Source                      | Request                                                                                                                                                                                                                    | Least practical permission | What the permission opens in the whole tenant                                                                              | Screen                                              |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| **Users**                   | [`/users`](https://learn.microsoft.com/graph/api/user-list) `?$select=id,displayName,givenName,surname,userPrincipalName,mail&$top=999`                                                                                    | `User.ReadBasic.All` [L]   | Basic profile of every user, including email address, open extensions and photo. CloudLedger does not request the last two | Identity > Users; names in Security > Access        |
| **Groups**                  | [`/groups`](https://learn.microsoft.com/graph/api/group-list) `?$select=id,displayName,description,mail,groupTypes,securityEnabled,mailEnabled&$top=999`                                                                   | `Group.ReadBasic.All`      | Basic properties of every group. No memberships or conversations                                                           | Identity > Groups; names in Security > Access       |
| **App registrations**       | [`/applications`](https://learn.microsoft.com/graph/api/application-list) `?$select=id,appId,displayName,createdDateTime,signInAudience,keyCredentials,passwordCredentials&$top=999`                                       | `Application.Read.All`     | Every application and service principal, with all their properties. No secret values                                       | Identity > Applications                             |
| **Enterprise applications** | [`/servicePrincipals`](https://learn.microsoft.com/graph/api/serviceprincipal-list) `?$select=id,appId,displayName,servicePrincipalType,accountEnabled,appOwnerOrganizationId,keyCredentials,passwordCredentials&$top=100` | `Application.Read.All`     | As above                                                                                                                   | Identity > Applications; names in Security > Access |
| **Own permissions** (check) | [`/servicePrincipals(appId='…')/appRoleAssignments`](https://learn.microsoft.com/graph/api/serviceprincipal-list-approleassignments)                                                                                       | `Application.Read.All`     | As above                                                                                                                   | Connections > details                               |

Source for the permissions: [permissions reference](https://learn.microsoft.com/graph/permissions-reference).

### 4.2 Details per source

| Question          | Users                                                                                                             | Groups                                                                                                              | Applications and service principals                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Page size [M]     | 100, maximum 999                                                                                                  | 100, maximum 999                                                                                                    | Applications 999; service principals 100                                                |
| Special limit [M] | None for basic properties                                                                                         | None                                                                                                                | Selecting `keyCredentials`: 150 requests per minute and tenant                          |
| Licence [M]       | None stated for these properties. Sign-in activity would need Entra ID P1 or P2 and is not used                   | None stated for these properties                                                                                    | None stated                                                                             |
| Not available     | Account type (guest), enabled state, job title, created date: outside the basic profile, need `User.Read.All` [M] | Memberships and owners                                                                                              | Secret values: Microsoft returns them only at creation [M]                              |
| Open question [L] | Whether the permission works without a signed-in user (see 4.3)                                                   | Which of the selected properties are "basic"; Microsoft publishes no list. A missing one is shown as "Not returned" | Response size with `keyCredentials`, because Microsoft then also returns the public key |

**Common behaviour**

- **Paging [M]:** follow `@odata.nextLink` as returned. The transport accepts it only on the same origin and path, and stops
  on a repeated link or a page limit, as the Azure transport does [C].
- **Throttling [M]:** 3,500 to 8,000 resource units per 10 seconds for one application in one tenant, 150,000 per 20 seconds
  for one application over all tenants. A user page costs 1 to 2 units. On `429`, wait `Retry-After`; without it, back off
  exponentially. The total limit matters only in phase 2, where all customers share one application.
- **Consistency [M]:** new and changed objects can appear with delay. Records are therefore matched by object id and are
  never declared deleted.
- **Missing permission:** `403` marks only that source "No permission". Nothing stored is changed.
- **Successful empty result:** "No groups in this tenant" with the date of the read. An empty result for **users**, while
  the token comes from that tenant, is implausible: it is recorded as an incomplete read and the stored data stays [P].
- **Unknown object types:** `/applications` and `/servicePrincipals` can also return agent identity objects [M]. They are
  stored with Microsoft's type and shown as such.
- Only the global Microsoft cloud is supported, as for Azure today.

### 4.3 The conflict about `User.ReadBasic.All`

- The [permissions reference](https://learn.microsoft.com/graph/permissions-reference) lists `User.ReadBasic.All` as an
  **application** permission that reads basic profiles without a signed-in user [M].
- The page [List users](https://learn.microsoft.com/graph/api/user-list) does **not** list it for applications; there the
  least one is `User.Read.All` [M].

**Recommendation [P]:** ask for `User.ReadBasic.All` and test it live first ([7.4](#74-live-test-plan-later-separate-approval)).
If Microsoft refuses it, the owner decides between `User.Read.All` (full profile of every user) and Graph Core without a
user list. The application never asks for more on its own.

### 4.4 Rejected requests and permissions

| Rejected                                         | Reason                                                                                                                                                                                                                                              |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /directoryObjects/getByIds`                | Convenient for RBAC names (1,000 ids per call), but its least permission is `Directory.Read.All` [M], and it would be the first `POST` to Graph. Core already reads users, groups and service principals, so the names can be found in the database |
| `Directory.Read.All`                             | Opens far more than Core shows                                                                                                                                                                                                                      |
| `Group.Read.All`                                 | Also opens memberships and group content                                                                                                                                                                                                            |
| `Group-NestingSupport.ReadWrite.All`             | Microsoft's table names it "least privileged" for listing groups [M], but it is a **write** permission                                                                                                                                              |
| `Organization.Read.All` for the tenant's name    | An extra permission for one label. The tenant is identified by its id                                                                                                                                                                               |
| `beta` endpoints, delta queries, webhooks, batch | Not needed for Core. Complete reads are simpler to verify                                                                                                                                                                                           |

### 4.5 Read-only guard [P]

`GraphTransport` refuses a request **before it is sent** unless all of these hold: method `GET`; origin
`https://graph.microsoft.com`; path exactly one of the five in 4.1; only `$select`, `$top` and Microsoft's own paging token
as parameters; no redirects. There is no general request function and no `POST`. Unit tests cover every write method and
near-miss paths. `AGENTS.md` rule 1 now says this for Graph and stays as strict for Azure.

---

## 5. Database, access, credentials, worker and synchronization

Everything in this section is a proposal [P] unless marked otherwise.

### 5.1 New tables

**`public.directory_objects`**: one row per user, group, app registration or service principal.

| Column                                                  | Note                                                                                     |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `organization_id`, `client_id`, `connection_id`         | Composite foreign key to `cloud_connections`, so a row can never point to another client |
| `tenant_id`                                             | Must equal the connection's tenant (checked by trigger)                                  |
| `object_type`                                           | `user`, `group`, `application`, `service_principal`                                      |
| `object_id`                                             | Microsoft's object id. Unique with `connection_id` and `object_type`                     |
| `display_name`, `user_principal_name`, `mail`, `app_id` | Typed for search                                                                         |
| `sub_type`, `properties`                                | Microsoft's type and an allowlisted set of further properties                            |
| `first_seen_at`, `last_seen_at`, `not_returned_since`   | Same meaning as in `provider_records` [C]                                                |

**`public.directory_credentials`**: one row per secret or certificate of an application or service principal: `key_id`,
`kind`, `display_name`, `start_at`, `end_at` (may be empty), `not_returned_since`.

Phase 2 adds `private.graph_consent_requests` for its one-time requests. Phase 1 does not create it.

One table for the four object types keeps the RBAC lookup and the search to one query and one policy.

### 5.2 Changes to existing objects

| Object                                    | Change                                                                                                                                                                                                                                                    |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cloud_connections.provider`              | Add `microsoft_graph`; adjust `enforce_connection_mode`, which accepts Graph only with `auth_method = 'service_principal'` in phase 1                                                                                                                     |
| New trigger on `cloud_connections`        | Refuses the same application id for an Azure and a Graph connection in one tenant, unless both are of one client and marked `shared_application` (GR-11, migration `20261225000200`), and a second active Graph connection for the same client and tenant |
| `sync_jobs.kind`                          | Add `identity`; a trigger allows it only for Graph connections, and Azure kinds only for Azure                                                                                                                                                            |
| `request_sync`, `enqueue_scheduled_syncs` | Choose the kind by provider                                                                                                                                                                                                                               |
| Capability functions                      | A list per provider: `directory_users`, `directory_groups`, `directory_applications`, `directory_service_principals`                                                                                                                                      |
| `provider_quota_waits`                    | Scope `microsoft_graph`, keyed by tenant and application                                                                                                                                                                                                  |
| `enforce_sync_lease`                      | An identity job may write only directory tables; an Azure job may not write them. This is what makes 5.6 safe                                                                                                                                             |
| Worker contract 3 → 4                     | An old worker can no longer claim jobs. Migration and worker are released together, as `DEPLOYMENT_READINESS.md` already requires [C]                                                                                                                     |
| Notification category, report type        | Add `app_credential_expiry` and `identity`                                                                                                                                                                                                                |
| Audit                                     | Record the provider when a connection is created or deleted. Today it is missing [C]                                                                                                                                                                      |

**Migrations are new files.** The frozen C2–C6 migration is not edited [C]. The migration refuses to run while a job is
running and **does not change any queued job**. A test compares all queued jobs before and after.

### 5.3 Who sees what

- New permission **`identity.view`**, because names and email addresses are personal data and the existing permissions were
  granted for other data. Proposed roles: Owner, Administrator, Cloud Engineer, Security Analyst. Not Finance or Viewer.
- `identity.view` is checked in row-level security together with client access. Tables are readable for signed-in members
  only through that policy, and writable only by the worker.
- A member with `security.view` but without `identity.view` keeps seeing ids in Azure RBAC.
- **Restricted members** see the directory of a client only if they have access to that client. Within the client they see
  the **whole tenant**, because Microsoft does not divide the directory by subscription. If one tenant contains several
  CloudLedger clients, connecting Graph to client A shows members of A also the people of the others. The wizard says this
  before consent and asks for confirmation.

- **Audit log:** connecting, secret replaced, disconnected, deleted and manual
  synchronization, each with provider, client and member. Never names from the directory, tokens or secrets.

### 5.4 No wrong linking and no duplicates

| Situation                                   | Rule                                                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Several subscriptions in one tenant         | One Graph connection for the tenant. Directory rows have no subscription, so they cannot be multiplied by it  |
| Several tenants of one client               | One Graph connection each. Rows are unique per connection, and every screen shows the tenant                  |
| Same tenant in two clients or organizations | Two independent connections with their own credential and rows. **Nothing is shared or copied automatically** |
| Counts                                      | Per connection. If a client view contains two connections, they are listed separately and not added up        |
| Manipulated ids in a URL or request         | Row-level security and composite foreign keys decide, not the interface. A foreign id gives "not found"       |

**Names in Azure RBAC.** A name is shown only if **all** of these match: organization, client, tenant of the Azure
connection and tenant of the Graph connection, principal type, and object id. The subscriptions of an Azure connection are
already limited to that connection's tenant [C]. For service principals the match uses the object id of the **service
principal**, not of the app registration. Otherwise the id stays, with the reason:

| Shown                                  | When                                                                    |
| -------------------------------------- | ----------------------------------------------------------------------- |
| Name, id in the details                | Sure match                                                              |
| Name with "last seen on …"             | Match, but Microsoft no longer returns the object, or the data is stale |
| Id, "Microsoft Graph is not connected" | No Graph connection for this tenant                                     |
| Id, "No permission to read users"      | The source is refused                                                   |
| Id, "Not found in the last read"       | Complete read without this object                                       |
| Id, "Name not available: …"            | A type that Core does not read, named as Microsoft lists it, or no type |

The page keeps its statement that this is not effective access.

### 5.5 Synchronization

- **One job per Graph connection reads four sources**, each with its own status. One refused source does not stop the
  others; the job is then "partial".
- **A source is stored only after a complete read**, in one transaction. A failed or interrupted read changes nothing: the
  old data stays, with its date and a stale mark.
- **Missing objects** get `not_returned_since`. They are removed by retention, not by the synchronization.
- **Schedule:** the organization's existing interval (24 hours by default). A manual "Sync now" as for Azure.
- **Dropped in memory, before storage or logging:** `hint` (the first three characters of a secret [M]), `secretText`, `key`
  and the certificate thumbprint.
- **Certificates for single sign-on** appear in Graph as two key entries and one password entry [M]. The parser joins them
  into one certificate, so that one certificate is not reported three times.
- **Managed identities:** Microsoft renews their certificates itself [M]. They are listed, but never reported as expiring.
- **"No credentials"** is shown only if the property was present and empty in a complete read. Otherwise: "Not returned".
- **Logs** contain status, allowlisted error codes and counts. No names, addresses, tokens or response bodies.

**Retention.** Objects that Microsoft no longer returns are removed after 30 days, and data of a disconnected Graph
connection after 30 days. Deleting the connection removes everything at once.

### 5.6 Controlled synchronization

The normal worker cannot be used on the development database, because it would also take the protected queued jobs. The
controlled synchronization exists for that purpose, but it requires that its connection is the only one the organization
has ever had [C]. **Adding a Graph connection beside the existing Azure connection would block controlled runs of both.**

Proposal: count only connections of the **same provider**. This is safe only because 5.2 makes it impossible in the
database for an identity job to write Azure data and the reverse. All existing connections are Azure, because every other
provider was refused until now [C], so the audit history stays conclusive. The script also
accepts only a manual Full Sync today [C] and must accept the one authorized identity job. Both changes need their own tests
and an independent review **before** the live test.

**Several directories (2026-12-25, migration `20261225000300`).** For Microsoft Graph the rule "only connection of its provider" is
gone: a Graph job writes only rows of its own connection and tenant, so another directory is no risk. The connection's own
creation must still be in the audit trail, and nothing can join the organization while a controlled job runs. For Azure the rule
stays, because an Azure job also writes records of the whole client.

### 5.7 Application code

| Area                             | Change                                                                                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/lib/cloud/providers/graph/` | Transport, token provider, reader, parsers                                                                                                                   |
| `src/lib/sync/`                  | Separate identity engine; `worker.ts` selects by provider. The Azure engine is not changed                                                                   |
| `src/lib/data/`                  | `listConnections` returns Azure only, so the existing modules behave as before. New `listGraphConnections` and directory queries with paging in the database |
| Demo                             | Synthetic directory in `src/lib/demo`; `/demo/identity` without any call                                                                                     |
| Hosting                          | Worker and web server need outgoing access to `graph.microsoft.com`                                                                                          |

---

## 6. User flow

### 6.1 Connect

**Connections > Add connection** first asks for **one or two App Registrations** (GR-11). Two: "Connect Azure" and "Connect
Microsoft Graph" lead to the separate forms, also for a client that needs only one of them. One: the form of 3.9. The Azure
form keeps its steps. The Graph form:

| Step | What the user sees                                                                                                                                                                                                           |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | What will be read, the three permissions in plain words, "This covers the whole tenant", and who may consent                                                                                                                 |
| 2    | Guide for Microsoft Entra: application permissions, admin consent, secret; short facts in the step, the detailed steps behind "View guide"                                                                                   |
| 3    | Client, name, tenant id, application (client) id, secret value, expiry date                                                                                                                                                  |
| 4    | Confirmation if the tenant differs from the client's Azure tenant, or is already used by another client the user can see. A user with access to some clients only gets a neutral note for every tenant (CX-B-01, 2026-12-25) |
| 5    | Result per source, with each missing permission by name; the first read is queued                                                                                                                                            |

There is no choice between "your application" and "CloudLedger's application" in phase 1, and no "coming soon" option. In phase 2 a step "CloudLedger's application or
your own" is added before step 2, and the first choice leads to the flow of 3.5.

### 6.2 After connecting

- **Connections:** Azure and Microsoft Graph as separate cards with status, last attempt, last complete read, credential
  expiry, history and actions. **Disconnecting Graph does not touch Azure**, and the dialog says what remains in the
  customer's tenant.
- **Identity** (new, after Security): _Overview, Users, Groups, Applications_. Applications has two views, "App registrations"
  and "Enterprise applications", with the labels "Application (client) ID" and "Object ID". Search, filters and details in
  each list. Credential filters: expired, expiring, no expiry date returned.
- **Overview** shows, for each tenant, the connection status and for each source the last attempt, the last complete read
  and the state. Below are the counts and the applications with expired or expiring credentials.
- **Counts** appear only for a source with a complete read, always with its date.
- **Clients:** Graph status, a short summary if available, link to Identity for that client.

| State            | Text (example)                                                                        |
| ---------------- | ------------------------------------------------------------------------------------- |
| Not connected    | "Microsoft Graph is not connected for this client. Azure works without it."           |
| Not yet read     | "Connected. The first read has not finished."                                         |
| No permission    | "Microsoft refused access to groups. Needed: Group.ReadBasic.All with admin consent." |
| Empty            | "Microsoft returned no groups on 24 Dec 2026, 10:00."                                 |
| Failed, old data | "The last read failed. Showing data of 22 Dec 2026."                                  |
| Stale            | "Last complete read 3 days ago."                                                      |

### 6.3 Action Center and notifications

- **Source:** only Microsoft's `endDateTime`, only from a complete read. No severity, because the date is a fact and
  CloudLedger makes no risk judgment (PC-1, PC-11).
- **Threshold:** set by the customer, 30 days by default, as the existing rule for CloudLedger's own credential [C].
- **Action Center:** one entry **per application**, for credentials that expire within the threshold or expired within the
  same period. Older ones stay visible in Identity only, so that the list is not filled with history.
- **Notifications:** on reaching 30 days, 7 days and expiry, once each. The first read after connecting creates **one
  summary**, not one message per credential.
- **Ends** when Microsoft no longer returns the credential in a complete read. If the source is stale or refused, the entry
  stays and says so; it is never closed as solved.
- CloudLedger never changes a credential.
- The missing notification for CloudLedger's own expiring credentials ([2.2](#22-azure-specific-today-must-change-c)) can be
  closed with the same mechanism.

### 6.4 Reports

| Report                      | Proposal                                                                                                                                                                      |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **New: Microsoft identity** | Counts per source, applications with expired or expiring credentials, coverage and dates. Requires `identity.view`. **No list of people**, to keep personal data out of files |
| Executive summary           | One line on expiring credentials, only with a Graph connection and `identity.view`                                                                                            |
| Other reports               | No change                                                                                                                                                                     |

CSV export is offered for groups and applications. **The user list has no export in Core**, for the same reason.

The section rules of C7.3 apply: a section that is loading, refused or not read is named on screen, in print and in PDF, and
is never shown as zero [C].

---

## 7. Test plan

### 7.1 Automated tests with synthetic data

| Area            | What is proven                                                                                                                                                                                                                                                                      | Level                |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Read-only guard | Every method except `GET`, other hosts, other paths, `beta`, manipulated paging links are refused before sending                                                                                                                                                                    | Unit                 |
| Reading         | Several pages, repeated link, `401`, `403`, `404`, `429` with and without `Retry-After`, `5xx`, broken JSON, unknown types                                                                                                                                                          | Unit                 |
| Secrets         | `hint`, `secretText`, `key` and tokens are never stored; neither they nor names from the directory reach logs or errors                                                                                                                                                             | Unit, integration    |
| Credentials     | Expiry in UTC, no end date, several credentials, single sign-on certificate joined, managed identity excluded                                                                                                                                                                       | Unit                 |
| Connecting      | Right data; wrong tenant, application or secret; expired secret; missing, partly missing and removed consent; more permissions than needed; the application already used for Azure; second connection for the same tenant; `multi_tenant_consent` for Graph refused by the database | Unit, integration    |
| Isolation       | One synthetic estate: two organizations, several clients, three tenants, several subscriptions per tenant, one tenant in two clients and in two organizations. Each role, a restricted member and manipulated ids for every new table, function and page                            | pgTAP, integration   |
| RBAC names      | Each condition of 5.4 missing on its own leads to the id. App registration id is not accepted as service principal id                                                                                                                                                               | Unit, integration    |
| Synchronization | Interrupted read keeps old data; one refused source; empty result; removed and returned object; lost lease; Azure and Graph jobs at the same time, one failing                                                                                                                      | Integration          |
| Combinations    | Azure only, Graph only, both; customer-managed Graph beside both existing Azure models; Graph removed while Azure continues, and the reverse; **one and two App Registrations** ([3.9](#39-one-or-two-app-registrations-gr-11))                                                     | Integration, browser |
| Migration       | Upgrade from the current schema with queued jobs: every job unchanged; old worker refused                                                                                                                                                                                           | Integration          |
| Interface       | Every state of 6.2 in Identity, Security, Clients, Connections, Action Center; keyboard, axe, phone widths                                                                                                                                                                          | Browser              |
| Reports         | Screen, print, PDF and CSV with connected, refused, stale and missing Graph                                                                                                                                                                                                         | Browser              |
| Regression      | All existing Azure tests unchanged and green                                                                                                                                                                                                                                        | All                  |

Synthetic tenants use invented ids and `example.com` addresses.

**Phase 2 adds** the consent tests: accepted, declined, expired and reused request, other user, forged `tenant`, tenant without
consent, member **without** an administrator role in a tenant that has already consented, guest and personal account.

### 7.2 Where the tests run

| When                          | What                                                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| While developing              | Only the tests of the changed files, plus types and lint                                                                        |
| Every push (existing CI)      | Format, types, unit, build, migrations from zero, pgTAP, integration, browser, secret scan. No CI change is needed              |
| Once, at the end of the phase | Isolated multi-tenant run without internet access: the existing harness with a mock Graph and mock Entra (`tests/isolated`) [C] |

The long tests were not run for this plan.

### 7.3 What mocks cannot prove

Phase 1: that Microsoft accepts the three permissions, which group properties are returned, and the time until consent or its
removal takes effect. Phase 2: also that `wids` reaches the ID token, and the real consent screen.

### 7.4 Live test plan (later, separate approval)

**Owner's decision (2026-12-25):** the first test uses **one App Registration**: the application of the existing Azure
connection also reads Microsoft Graph (GR-11), in tenant A. Tenant B is tested separately, including isolation. This replaces
the earlier recommendation to begin with two applications.

**Each of these needs its own approval:** backup, test restore and migrations; the check of Microsoft Graph (step 4); **one**
controlled job (step 5); every later job, removal of consent or replacement of the secret.

**Status (2026-12-25):** backup, test restore, rehearsal and both migrations are done on the development database; all existing data
and the waiting jobs are unchanged. Steps 1 to 5 were approved and done for tenant A: one controlled job read all four lists
completely with the three permissions, and the Azure connection and all other jobs stayed the same. Open: the comparison with the
Entra admin center (step 6), every further job, tenant B and a customer directory.

**Before:** CI green on the exact commit; backup of the development database, restored into a copy without network and compared
table by table; both migrations rehearsed on that copy; then applied, with existing data and waiting jobs compared before and
after. No worker runs. Any difference stops the procedure.

**Tenant A, one App Registration**

1. In Entra the owner checks that the secret of the application is valid; if CloudLedger holds no expiry date, it cannot warn.
2. The owner adds the **application** permissions `User.ReadBasic.All`, `Group.ReadBasic.All` and `Application.Read.All` to the
   same App Registration and grants admin consent. The Azure role stays as it is. A permission that allows changes makes
   CloudLedger refuse the connection (GR-10).
3. Fingerprint of the Azure connection (status, dates, stored secret, subscriptions, data, jobs) and of every other job.
4. In CloudLedger: the Azure connection → "Add Microsoft Graph with this application". Two-step verification, a name and the
   confirmation that the whole tenant is read; **no secret is entered**. **This check already sends requests to Microsoft**: one
   sign-in, the application's own permissions (all of them) and one row of each of the four lists, which is discarded; a temporary
   problem can cause repeated requests. If Microsoft refuses all four lists, or the application may change something, nothing is
   stored. If it refuses only some, the connection is stored and the answer names them.
5. The Azure connection and all other jobs must be unchanged. Preflight, then one controlled identity job.
6. Comparison with the Entra admin center: number of users, groups, app registrations and enterprise applications; five samples
   of each; every credential date; names in Azure RBAC against the Azure portal.
7. Check: other jobs and Azure data unchanged, no secret or name in logs.
8. Later, each approved separately: consent removed (Graph shows "Missing permission or consent", earlier data stays, Azure
   works); Graph disconnected and connected again without a secret; the secret replaced for both, last.

`User.ReadBasic.All` (4.3, GR-02) and the group properties are decided in this test. The order of steps 4 and 5 is rehearsed
with synthetic answers in `shared-application.test.ts` ("the order of the live test"). The logs of step 7 are checked in the live
test itself. The rehearsal does not replace the live test.

**Tenant B, separately: isolation with real data, in two parts (owner, 2026-12-25)**

Both parts compare real users, groups and applications of two tenants, with real sessions of members. The owner creates the
members and signs in; CloudLedger's developers and agents enter no password. Each connection and each job has its own approval.

_Part 1: between two organizations._ Tenant B is connected in **another organization of CloudLedger**, with its own App
Registration, permissions and consent. Steps 1 to 7 as above. The controlled command can already do this.

_Part 2: between two clients of one organization._ The organization of tenant A gets a second client, and that client gets a
Microsoft Graph connection to tenant B. The application of part 1 can be used again. Three members are needed: one who sees only
the first client, one who sees only the second (both with a role that opens Identity, for example Security Analyst), and the owner.

**Condition for part 2:** the controlled command refused an organization with a second Microsoft Graph connection. Migration
`20261225000300` changes that for Microsoft Graph and keeps the rule for Azure ([5.6](#56-controlled-synchronization)). It is tested on a
disposable database (pgTAP `032`, `c1-scoped-worker`) and was applied to the development
database on 2026-12-25 with its own approval. No job was started; every further job needs its own approval.

Checked in both parts and in both directions:

| Check                                                                                                       | Expected                                                                             |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Identity: overview, users, groups, applications                                                             | Only the own tenant; the numbers equal those of that tenant in Entra                 |
| Search, filters, reports and exports                                                                        | No name, address or ID of the other tenant                                           |
| Address of an object, connection or report of the other side, opened directly                               | Not found, as for something that does not exist                                      |
| Data interface with the member's own session (people, groups, applications, credentials, connections, jobs) | No row of the other side                                                             |
| Names in Azure RBAC                                                                                         | An ID of the other tenant stays an ID, with the reason                               |
| Notices of expiring credentials, Action Center                                                              | Only for members who can see that client                                             |
| Synchronization, then disconnecting, of one side                                                            | The other side's rows, stored secret, status and jobs are identical before and after |
| Part 2 only: the owner                                                                                      | Sees both clients, each with its own tenant, never mixed                             |
| Part 2 only: access to a client taken away                                                                  | Nothing of it, also on a page that was already open (CX-J-01, within 30 seconds)     |

**One row of the other side that is visible anywhere is a security defect: the test stops and no further tenant is connected.**
Known and expected in part 2: an administrator limited to some clients can conclude from a refusal that an application is in use
(G-1).

**A customer directory (Azure AD B2C or External ID) of the same client,** agreed separately. Needed first: the migration above and
an application registered in that directory, with the three application permissions and admin consent. Open until then: whether the
three permissions return the four lists there, what `mail` and the user principal name hold for customers, and how long a large
directory takes.

**Two App Registrations** stay supported and are tested live afterwards, if the owner wants it: the same steps with a separate
application, whose secret is entered in the form of CloudLedger, never in chat, terminal or Git.

**What one tenant does not prove:** large directories and throttling, other tenants' policies (Conditional Access, consent
restrictions), several tenants of one client, isolation between real customers, licence differences. Isolation between
organizations, clients and tenants is therefore proven with the synthetic estate of 7.1 before the live test.

**Phase 2: CloudLedger managed (its own approval, later)**

It needs CloudLedger's own multitenant Graph application and **a second tenant**, because consent in the home tenant does not
prove access to another one. Test: administrator accepts; administrator declines; member without an administrator role is
refused, **also after the tenant has consented**; consent removed in Entra; connected again.

---

## 8. Risks, limitations and owner decisions

### 8.1 Risks

| Risk                                                                                                      | Answer                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phase 2: someone binds a foreign tenant through the shared application                                    | Administrator proof (3.5). Without it phase 2 is not released. Phase 1 has no application that is shared between customers                                                              |
| Phase 2: one CloudLedger credential opens the directories of all consenting customers                     | Not present in phase 1. In phase 2: certificate or federation, separate from the Azure application                                                                                      |
| One App Registration: an exposed secret opens Azure and the directory                                     | Cannot be removed, only chosen. Said before the choice, confirmed by the user, shown on the connection; two applications stay available ([3.9](#39-one-or-two-app-registrations-gr-11)) |
| Personal data of the customer's employees                                                                 | Own permission, few properties, short retention, no people in reports, Privacy Policy before release                                                                                    |
| The customer configures the application wrongly (delegated permissions, no consent, too many permissions) | Guide in the form, check per source before storing, missing and extra permissions named                                                                                                 |
| `User.ReadBasic.All` does not work for applications                                                       | First live check; owner decides about the alternative                                                                                                                                   |
| Changes to the queue touch protected jobs                                                                 | The migration changes no job; proven by a before and after comparison                                                                                                                   |
| An existing Azure screen treats Graph as Azure                                                            | `listConnections` stays Azure only; full Azure regression                                                                                                                               |
| Phase 2: administrators distrust an unverified application                                                | Publisher verification; needs a verified Microsoft partner account [M]                                                                                                                  |

### 8.2 Limitations of Core

- With one App Registration, Azure and Graph share one identity: an exposed secret, a deleted application or a policy that
  blocks it affects both. It is not an isolated setup.
- One application is shared within one client only. For a tenant used by several clients, each has its own applications.
- The Azure-only form does not check Graph permissions. A write permission of a shared application is seen once Graph is
  checked, not before.
- A shared secret that expires is listed for both connections.
- No guest or disabled marking for users, no memberships, no owners.
- Dates are as fresh as the last complete read, not live.
- Disconnecting in CloudLedger does not remove the consent in the customer's tenant.
- A name in Azure RBAC does not say who has effective access.
- The list of directories that are not connected can be incomplete, and customers' sign-in addresses are not read (3.10).

**Outside Graph Core, not requested and not implemented:** Microsoft 365 licences and Service Health, Intune, Entra role
assignments, Conditional Access, sign-in logs, MFA reports, mail, Teams, OneDrive and SharePoint content, any write
operation, AWS and Google Cloud. Group memberships are a possible later addition and would need `GroupMember.Read.All`.

### 8.3 Owner decisions

| No.       | Decision                                                                                                                                                                    | Recommendation                                                                                                                                                                                                                                                                                                                      |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **GR-01** | **Change the binding documents.** Until 2026-12-24 they excluded Graph                                                                                                      | **Approved by the owner, 2026-12-24:** separate, optional, read-only. Changed: `PRODUCT_CONTRACT.md` (PC-12, new PC-15, §5), `PRIVACY.md`, `LEGAL_REVIEW.md`, `DATA_INTEGRITY_CONTRACT.md` I-12, `SECURITY.md`, `AGENTS.md` rule 1, `KNOWN_LIMITATIONS.md`, OD-AZ-05, backlog. P-24 stays true: the Azure connection reads ids only |
| **GR-02** | If `User.ReadBasic.All` is refused: `User.Read.All` or no user list                                                                                                         | **Open.** Test `User.ReadBasic.All` live first. No broader permission without the owner's approval                                                                                                                                                                                                                                  |
| **GR-03** | Who sees Identity                                                                                                                                                           | **Approved by the owner, 2026-12-24:** Owner, Administrator, Cloud Engineer, Security Analyst, with isolation by organization and client                                                                                                                                                                                            |
| **GR-04** | The same tenant in several clients                                                                                                                                          | **Approved by the owner, 2026-12-24:** allowed, with a separate connection and an explicit warning for each                                                                                                                                                                                                                         |
| **GR-05** | Retention of directory data no longer returned or disconnected                                                                                                              | **Approved by the owner, 2026-12-24:** 30 days                                                                                                                                                                                                                                                                                      |
| **GR-06** | Thresholds for credentials                                                                                                                                                  | **Approved by the owner, 2026-12-24:** 30 days, 7 days, expired; the first value adjustable per organization                                                                                                                                                                                                                        |
| **GR-07** | Onboarding in the first implementation                                                                                                                                      | **Decided by the owner, 2026-12-24:** customer managed only. CloudLedger managed is a second phase, after the live test                                                                                                                                                                                                             |
| **GR-08** | Phase 2: credential of CloudLedger's own applications                                                                                                                       | Later: certificate or federation, together with hosting                                                                                                                                                                                                                                                                             |
| **GR-09** | Phase 2: tenant that owns CloudLedger's applications, and publisher verification                                                                                            | Later: one company tenant, separate from test tenants                                                                                                                                                                                                                                                                               |
| **GR-10** | The connected application also holds a **write** permission. The integrity contract (I-12) says that roles with write actions are refused; 3.4 only names extra permissions | **Approved by the owner, 2026-12-24:** refuse the connection for a write permission; name extra read permissions without refusing. What cannot be checked is stated, not assumed ([guide](../ENTRA_CONNECTION_GUIDE.md#what-cloudledger-can-and-cannot-check-about-the-application-gr-10))                                          |
| **GR-11** | One App Registration for Azure and Graph, or two                                                                                                                            | **Decided by the owner, 2026-12-25:** both, chosen by the customer. One application may be one that is already connected for Azure. Sharing an identity is said openly and never shown as isolation ([3.9](#39-one-or-two-app-registrations-gr-11))                                                                                 |

Open: GR-02 (`User.ReadBasic.All` returned a list in the two tenants read so far; the owner decides after the comparison), and GR-08 and GR-09, which phase 1 does not need.

---

## 9. Implementation phases

**Phase 1: first implementation**

| Step   | Content                                                                                                                                 | Done when                                                                |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **G0** | Record the remaining owner decisions; add the Graph sources to the provider register. The binding documents are already amended (GR-01) | Documents agree with each other                                          |
| **G1** | Database: provider value, tables, `identity.view`, policies, provider-aware jobs, worker contract 4, controlled run by provider         | pgTAP, isolation and upgrade tests green; queued jobs unchanged          |
| **G2** | Graph transport, token function, reader, parsers, identity engine, worker dispatch, mock Graph                                          | Guard, paging, error and preservation tests green; Azure tests unchanged |
| **G3** | Connections: customer-managed form and guide, status, replace secret, disconnect, delete                                                | Azure only, Graph only and both work in the browser                      |
| **G4** | Identity module, demo data, names in Security > Access, Clients                                                                         | Every state of 6.2 tested; axe and phone widths clean                    |
| **G5** | Action Center, notifications, reports, print and PDF                                                                                    | No unread value shown as zero                                            |
| **G6** | Full CI, isolated multi-tenant run, independent security review, documentation, public website texts                                    | Findings closed; owner review                                            |
| **G7** | Live test with the owner's Graph application                                                                                            | Separate approval; results recorded                                      |

G1 and G2 come first because everything else depends on them. G4 and G5 need stored data and therefore follow G3. One branch
with one commit series per step and one draft pull request is recommended.

**Phase 2: CloudLedger-managed onboarding** (not part of the next prompt)

| Step   | Content                                                                                                 | Done when                                                |
| ------ | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| **M0** | GR-08 and GR-09; CloudLedger's Graph application; short live check of the administrator proof (`wids`)  | The proof works, or phase 2 stops here                   |
| **M1** | Request table, own routes, administrator proof, consent, binding; the database accepts the second model | All attack cases of 7.1 refused; phase 1 tests unchanged |
| **M2** | Model choice in the form, texts, certificate or federation                                              | Browser tests green for both models                      |
| **M3** | Live test with a second tenant                                                                          | Separate approval; only then is it offered               |

**Public website.** The FAQ and the Security & Trust page say that CloudLedger asks for the Reader role only
([faq.tsx](../../src/features/landing/faq.tsx), [security-page.tsx](../../src/features/landing/security-page.tsx)). This is
true today and must be changed together with the release of Graph, not earlier.

---

## 10. Open obligations after the merge

These existed before Graph Core and are not part of it.

**UI/UX** ([backlog](./UI_UX_BACKLOG.md))

- **C71-B7, high priority:** small real costs can be displayed as "€0". Needs separate approval.
- O-1, CX-C2C6-R-01, C71-B2, C71-B3, C71-B5, C71-B6.
- Names of policy definitions (a new Resource Graph read).
- Check on physical devices and with a screen reader.

**Live verification** ([closure](./C1_C6_CLOSURE.md))

- Comparison with the Azure portal and the remaining live limitations of C1 to C6.
- The CloudLedger-managed Azure consent flow (F-155, V-EXT-2). The live test of Graph phase 2 can cover both flows in one
  session.

**Hosting and release** ([readiness](../DEPLOYMENT_READINESS.md))

- Hosting for web server and worker, hosted Supabase project, production email, domain.
- Contact form: Resend domain and key, real Turnstile keys, Privacy Policy text.
- Permission for the provider logos.
- Migration and worker released together; Graph raises the contract to 4.
- For Graph phase 1: outgoing access to `graph.microsoft.com`. For phase 2: two redirect addresses and the credential choice
  (GR-08).

---

## Microsoft sources

Read on 2026-12-24.

- Graph: [permissions reference](https://learn.microsoft.com/graph/permissions-reference),
  [list users](https://learn.microsoft.com/graph/api/user-list),
  [list groups](https://learn.microsoft.com/graph/api/group-list),
  [list applications](https://learn.microsoft.com/graph/api/application-list),
  [list service principals](https://learn.microsoft.com/graph/api/serviceprincipal-list),
  [getByIds](https://learn.microsoft.com/graph/api/directoryobject-getbyids),
  [passwordCredential](https://learn.microsoft.com/graph/api/resources/passwordcredential),
  [keyCredential](https://learn.microsoft.com/graph/api/resources/keycredential),
  [paging](https://learn.microsoft.com/graph/paging),
  [throttling](https://learn.microsoft.com/graph/throttling),
  [service limits](https://learn.microsoft.com/graph/throttling-limits),
  [single sign-on certificates](https://learn.microsoft.com/graph/application-saml-sso-configure-api),
  [memberOf](https://learn.microsoft.com/graph/api/user-list-memberof)
- Consent: [admin consent endpoint](https://learn.microsoft.com/entra/identity-platform/v2-admin-consent),
  [grant tenant-wide consent](https://learn.microsoft.com/entra/identity/enterprise-apps/grant-admin-consent),
  [review and revoke permissions](https://learn.microsoft.com/entra/identity/enterprise-apps/manage-application-permissions),
  [group and role claims](https://learn.microsoft.com/entra/identity/hybrid/connect/how-to-connect-fed-group-claims),
  [access token claims](https://learn.microsoft.com/entra/identity-platform/access-token-claims-reference),
  [error codes](https://learn.microsoft.com/entra/identity-platform/reference-error-codes),
  [publisher verification](https://learn.microsoft.com/entra/identity-platform/publisher-verification-overview)
- Credentials: [application best practices](https://learn.microsoft.com/entra/identity-platform/security-best-practices-for-app-registration),
  [managed identity as federated credential](https://learn.microsoft.com/entra/workload-id/workload-identity-federation-config-app-trust-managed-identity),
  [managed identity FAQ](https://learn.microsoft.com/entra/identity/managed-identities-azure-resources/managed-identities-faq)
