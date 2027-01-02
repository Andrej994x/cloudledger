# Azure connection guide

CloudLedger connects to a client's Azure tenant with **read-only** access. Two methods are
supported:

| Method                         | Who creates the identity                        | When to use                                         |
| ------------------------------ | ----------------------------------------------- | --------------------------------------------------- |
| **Service principal**          | You, in the client's tenant (app registration)  | Works everywhere; no CloudLedger-side configuration |
| **Multi-tenant admin consent** | The CloudLedger operator (one multi-tenant app) | Several tenants; the client's admin consents once   |

> **Status:** both flows are implemented and covered by automated tests with Azure fixtures
> and by browser checks of the wizard's error paths. The service principal flow has been used
> against a real tenant ([results](./progress/C1_C6_CLOSURE.md)); multi-tenant admin consent has
> **not yet been validated live** — see the [live test plan](#live-azure-integration-test-plan).

## Permissions CloudLedger needs

| Role (Azure RBAC)          | Scope             | Required? | Unlocks                                                                                                                                                |
| -------------------------- | ----------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Reader**                 | each subscription | Required  | Inventory, relationships, Resource Health, Service Health events, metrics, Advisor, activity log, Defender assessments, configuration evidence, backup |
| **Cost Management Reader** | each subscription | Optional  | Daily costs, budgets — only if cost reads fail with Reader alone (see below)                                                                           |

Never assign Contributor, Owner or any role with write actions. CloudLedger refuses write
operations in code (see [SECURITY.md](./SECURITY.md#1-read-only-cloud-access)), and
least-privilege roles keep that guarantee even if CloudLedger were compromised.

### What each built-in role actually grants (F-25)

Verified on 2026-12-07 against the Microsoft Learn built-in role definitions (pages updated
2026-11-26). Several roles whose names end in "Reader" include actions that are not reads:

| Role                                                                                                                                                        | Non-read actions                                                                                                                                                                                                                                                              | CloudLedger needs it?                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Reader](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/general#reader)                                                   | None (`*/read`)                                                                                                                                                                                                                                                               | Yes. `*/read` includes `Microsoft.Insights/metrics/read`, diagnostic settings, Advisor and Defender reads.                                                                                                                                                      |
| [Cost Management Reader](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/management-and-governance#cost-management-reader) | `Microsoft.Support/*` (create and update support tickets)                                                                                                                                                                                                                     | Optional. Microsoft's [Cost Management scopes](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/understand-work-scopes) table lists Reader with read-only access to cost analysis and query at subscription scope; not yet validated live. |
| [Monitoring Reader](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/monitor#monitoring-reader)                             | `Microsoft.OperationalInsights/workspaces/search/action`, `Microsoft.Support/*`                                                                                                                                                                                               | No. Metrics are covered by Reader.                                                                                                                                                                                                                              |
| [Security Reader](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/security#security-reader)                                | Five Defender for IoT actions: `iotDefenderSettings/packageDownloads/action`, `iotDefenderSettings/downloadManagerActivation/action`, `iotSensors/downloadResetPassword/action` (`Microsoft.Security`), and two `Microsoft.IoTSecurity/defenderSettings/*/action` equivalents | No. [Defender for Cloud permissions](https://learn.microsoft.com/en-us/azure/defender-for-cloud/permissions) lists Reader as able to view recommendations.                                                                                                      |

If cost data stays unavailable with Reader alone and you do not want `Microsoft.Support/*`,
create a **custom role** at the subscription scope with only the reads CloudLedger uses:

```json
{
  "Name": "CloudLedger Reader",
  "IsCustom": true,
  "Description": "Read-only access for CloudLedger.",
  "Actions": ["*/read", "Microsoft.Consumption/*/read", "Microsoft.CostManagement/*/read"],
  "NotActions": [],
  "AssignableScopes": ["/subscriptions/<subscription-id>"]
}
```

`*/read` already contains the two cost wildcards; they are listed so the intent is explicit.
The custom role must be verified against a live tenant before it is offered in the wizard
(see the [live test plan](#live-azure-integration-test-plan)).

Without cost access the connection is **degraded**, not broken: cost pages show
"data unavailable — missing permission" for that client, never zero.

## Method 1 — Service principal

### In the client's Azure tenant

1. **Microsoft Entra ID → App registrations → New registration.** Name it e.g.
   `CloudLedger-Reader`; _Accounts in this organizational directory only_; no redirect URI.
2. From the app's **Overview**, copy the **Directory (tenant) ID** and the **Application
   (client) ID**.
3. **Certificates & secrets → New client secret.** Choose an expiry, then copy the secret
   **Value** (not the Secret ID). It is shown only once.
4. For **each subscription** to monitor: **Access control (IAM) → Add role assignment →
   Reader →** select the app. Add **Cost Management Reader** only if cost data stays
   unavailable after the first sync (it also grants `Microsoft.Support/*`; see above).
   Role assignments can take a few minutes to propagate.

### In CloudLedger

**Connections → Add connection** (requires the `connections.manage` permission), or **Add connection** on the page of a
client. The client is the one in the header; without one you choose it, or create the first one, and go on. Changing the client
in the header starts over: nothing typed, found or chosen for one client reaches another.

1. **Setup:** choose **Azure resources**, or **Azure + Entra ID**. A link that names the service ("Connect Azure")
   skips this step.
2. **Authentication:** tenant ID, client ID, secret value, optionally the secret's expiry date (the Action Center lists
   it 30 days before expiry, as high priority in the last 7 days). The required role is next to the form; **View setup
   guide** has the steps above. **Verify & connect** signs in once, lists the subscriptions the
   application can read and checks what is allowed: one small read request per source to at most three of them.
   On success the secret is encrypted (AES-256-GCM) and stored; it is never shown again.
3. **Review & Sync:** what was confirmed, and the subscriptions to monitor. None is selected in advance. **Save & Sync**
   saves the choice and starts the first synchronization; **Save without sync** only saves it. No data of a subscription
   is collected before this. Run `pnpm worker` locally to process the queued job.

If verification fails nothing is stored: the pending connection is removed and the secret is
discarded. You can leave after step 2 and choose later: the connection waits as **Awaiting selection**.

### Choosing monitored subscriptions

- **No data is collected before the first choice.** Until then a synchronization, also a scheduled one, reads
  only the list of subscriptions (name, ID, state and tenant).
- **The permission check comes before the choice.** Without it step 3 could not say which sources are allowed.
  It looks at up to three subscriptions of the list: one row of each Resource Graph list (resources, resource and service
  health, Defender for Cloud, Advisor, Secure Score), today's cost, the last hour of activity and the metric names of one
  resource. Those answers are not stored, only whether each source is allowed. To keep a subscription out of the
  check too, do not assign the role on it.
- **Subscriptions found later** follow the rule of the connection. **Require approval** (the default): the
  subscription is listed as new and is not read; those who manage the connection get a notification.
  **Monitor automatically**: it is read from the next synchronization on, and they are told that too.
- **To change the choice** open **Connections → (connection) → Details**. An excluded subscription is skipped by the
  next synchronization; data already collected from it is kept but no longer updated. **Look for subscriptions**
  reads the list again without reading any data. Every choice is in the audit log.
- **The choice cannot be changed while data is being read.** Wait until the synchronization has finished.
- **Two people at the same time:** the second one is told that the choice was changed, and nothing of theirs is
  saved. They see the new choice and decide again.
- **One subscription, one connection per client.** A subscription that another connection of the same client
  monitors, or whose data is still stored there, cannot be selected a second time, because its resources and costs would be
  counted twice. To move it, delete the earlier connection with its data first.
- **Connections made before this** keep exactly what they monitored. Subscriptions found later now need approval
  there too, until somebody chooses otherwise.

### Where a subscription is shown

Connections are grouped as client → tenant → Azure and Microsoft Graph. A connection is placed under a tenant
only after Microsoft accepted its sign-in there, and a subscription counts as part of the tenant only when Azure named
that tenant for it. Otherwise it is shown as **Tenant not confirmed**. Names, domains and billing links are never used
for this.

| Message                                                                               | Likely cause                                                                     |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| The directory (tenant) ID was not found.                                              | Typo in the tenant ID, or a domain name instead of the GUID                      |
| Microsoft Entra ID rejected the application ID or client secret …                     | Secret ID pasted instead of the value; expired secret; app in a different tenant |
| Signed in, but the application may not list subscriptions. Assign it the Reader role. | No role assignment yet, or it has not propagated                                 |
| Too many connection attempts. Try again in an hour.                                   | 15 verification attempts per user per hour                                       |

### Rotating a secret

If the application also serves Microsoft Graph (one App Registration), the new secret is stored for both
connections or for neither ([guide](./ENTRA_CONNECTION_GUIDE.md#replacing-the-secret-disconnecting-deleting)).

**Connections → (connection) → Replace secret.** Create a new secret in Entra ID first,
paste its value; CloudLedger verifies it before replacing the stored one. Then delete the old
secret in Entra ID. **Revoke credential** deletes the stored secret immediately and disables
the connection.

## Method 2 — Multi-tenant admin consent

### One-time operator setup

1. In the operator's own tenant: **App registrations → New registration**, _Accounts in any
   organizational directory (multitenant)_, with **two** Web redirect URIs:
   - `<NEXT_PUBLIC_APP_URL>/api/azure/consent/signin` (verified Microsoft sign-in);
   - `<NEXT_PUBLIC_APP_URL>/api/azure/consent/callback` (admin consent).

   Locally: `http://localhost:3000/api/azure/consent/signin` and `.../callback`.

2. **API permissions → Add a permission → Azure Service Management → Delegated →
   `user_impersonation`.** CloudLedger uses it once, during connection, to read the
   subscriptions the approving person can see (`GET /subscriptions`); the token is never
   stored. The `openid` sign-in permission is requested automatically.
3. Create a client secret.
4. Set the server-only environment variables (never commit them):

   ```dotenv
   AZURE_MULTITENANT_CLIENT_ID=<application id>
   AZURE_MULTITENANT_CLIENT_SECRET=<secret value>
   ```

   Without them the wizard shows the consent option as unavailable.

### Connecting a client tenant

1. **Connect Azure → Multi-tenant consent → Continue to Microsoft.** CloudLedger creates a
   pending connection and a one-time consent request (valid for 15 minutes, for the same
   CloudLedger user and browser).
2. **Verified sign-in.** A work account of the client's tenant signs in to Microsoft
   (authorization code flow with PKCE). CloudLedger redeems the code on the server, validates
   the ID token (Microsoft signature, issuer, audience, nonce, lifetime) and takes the tenant
   **from the token** (`tid`). With that person's own delegated token it reads which
   subscriptions they can see in that tenant; if none, nothing is connected. Personal
   Microsoft accounts are refused.
3. **Admin consent in that tenant.** CloudLedger then opens Microsoft's admin-consent page for
   the verified tenant only. A **Global Administrator** or **Privileged Role Administrator**
   accepts. This creates the CloudLedger enterprise application (service principal) in their
   tenant; it does **not** grant any Azure resource access by itself. The `tenant` and
   `admin_consent` values Microsoft sends back are **not trusted** (Microsoft documents that
   the tenant value can be altered); a different tenant value is rejected.
4. CloudLedger checks the application's access and binds the **verified** tenant. Binding is
   refused if the application can already read a subscription that the person who signed in
   in step 2 cannot read; sign in with an administrator who can see all of them.
5. In the client's Azure portal, assign the **CloudLedger** enterprise application **Reader**
   on the subscriptions to monitor (Cost Management Reader only if cost data stays unavailable).
   Then open the connection, select **Look for subscriptions** and choose which to monitor.

If the sign-in or the consent is declined or cannot be verified, the pending connection is
removed.

**Known limitation (F-155):** the approving person's subscription access is checked once, when
the tenant is connected. Reader access that the tenant's administrators grant to CloudLedger's
application **later** (on further subscriptions) is not checked against that person again. With
**Require approval** (the default) such a subscription waits for a member who manages the connection. Grant the application access only to subscriptions that this client should see.

Consent connections created before this verification existed are marked with an error and are
never synchronized; remove them and connect the tenant again.

## Live Azure integration test plan

To be executed in the next phase, against a dedicated test tenant with no production
workloads, after explicit approval. No real credentials are needed before then.

1. **Preparation:** a test subscription with a small, known set of resources (VNet + subnet,
   storage account, App Service, SQL database, Key Vault, a stopped VM) and tags for
   classification. Record the expected inventory.
2. **Reader only (F-25):** connect with Reader alone; run `pnpm worker --once`; record whether
   costs, budgets, metrics, Advisor and Defender data load. This decides whether Cost
   Management Reader (which adds `Microsoft.Support/*`) or the custom role is ever needed.
   Then: **Service principal, happy path:** add Cost Management Reader if step 2 showed it is
   needed; run
   `pnpm worker --once`; compare inventory, relationships, map, health, Defender findings,
   costs (against Cost analysis for the same days), metrics and activity log with the portal.
3. **Least privilege:** remove whichever role granted cost access → next sync is `partial`,
   costs show "missing permission", inventory still updates.
4. **Service Health (F-14):** with Reader only, confirm `service_health` is available and
   that events listed under Service Health → Service issues / Planned maintenance / Health
   advisories for the subscriptions appear on the Monitoring page with matching titles, regions
   and start times (`Microsoft.ResourceHealth/events/read` is expected to be covered by
   `*/read`; not yet validated live).
5. **Change detection:** change a tag and a SKU, delete a resource → changes with diffs; the
   deleted resource is marked deleted.
6. **Credential lifecycle:** replace the secret; revoke it → connection disabled, worker job
   fails permanently without retries; expired secret → actionable error.
7. **Wrong inputs:** wrong tenant, Secret ID instead of value, app without role assignment.
8. **Multi-tenant consent:** operator app in tenant A, client tenant B; consent, deny, and
   consent without role assignment.
9. **Read-only proof:** export the Azure activity log for the test subscription during the
   test window and confirm there are no write operations by the CloudLedger application.
10. **Throttling:** sync a subscription with several hundred resources; confirm 429 handling
    and that resource limits (metrics for at most 200 resources) are reported.

Record the results in [MANUAL_TESTING.md](./MANUAL_TESTING.md) and update the status in
[REQUIREMENTS_TRACEABILITY.md](./REQUIREMENTS_TRACEABILITY.md) from "fixture-tested" to
"live-validated" only for what passed.

## Optional: "Continue with Microsoft" sign-in

User sign-in with Microsoft accounts is separate from cloud connections. Configure the Supabase
Auth `azure` provider (client ID, secret, tenant URL) in `supabase/config.toml` or the hosted
project, then set `NEXT_PUBLIC_MICROSOFT_LOGIN_ENABLED=true`.
