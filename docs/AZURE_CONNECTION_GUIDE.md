# Azure connection guide

CloudLedger connects to a client's Azure tenant with **read-only** access. Two methods are
supported:

| Method                         | Who creates the identity                        | When to use                                         |
| ------------------------------ | ----------------------------------------------- | --------------------------------------------------- |
| **Service principal**          | You, in the client's tenant (app registration)  | Works everywhere; no CloudLedger-side configuration |
| **Multi-tenant admin consent** | The CloudLedger operator (one multi-tenant app) | Several tenants; the client's admin consents once   |

> **Status:** both flows are implemented and covered by automated tests with Azure fixtures
> and by browser checks of the wizard's error paths. They have **not yet been validated
> against a live Azure tenant** — see the [live test plan](#live-azure-integration-test-plan).

## Permissions CloudLedger needs

| Role (Azure RBAC)          | Scope             | Required?   | Unlocks                                                                                         |
| -------------------------- | ----------------- | ----------- | ----------------------------------------------------------------------------------------------- |
| **Reader**                 | each subscription | Required    | Inventory, relationships, resource health, metrics, Advisor, activity log, Defender assessments |
| **Cost Management Reader** | each subscription | Recommended | Daily costs, budgets, anomalies, cost-based recommendations                                     |

Never assign Contributor, Owner or any role with write actions. CloudLedger refuses write
operations in code (see [SECURITY.md](./SECURITY.md#1-read-only-cloud-access)), and
least-privilege roles keep that guarantee even if CloudLedger were compromised.

Without Cost Management Reader the connection is **degraded**, not broken: cost pages show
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
   Reader →** select the app. Repeat with **Cost Management Reader**.
   Role assignments can take a few minutes to propagate.

### In CloudLedger

1. **Connections → Connect Azure** (requires the `connections.manage` permission).
2. **Client:** choose the client this tenant belongs to; give the connection a name.
3. **Prepare Azure:** the wizard repeats the steps above and the role table.
4. **Enter credentials:** tenant ID, application ID, secret value, optionally the secret's
   expiry date (the Action Center lists it 30 days before expiry, as high priority in the
   last 7 days).
5. **Verify and connect.** CloudLedger signs in once and lists the subscriptions the app can
   read. On success the secret is encrypted (AES-256-GCM) and stored; it is never shown again.
   An initial full synchronization is queued — run `pnpm worker` locally to process it.

If verification fails nothing is stored: the pending connection is removed and the secret is
discarded.

### Choosing monitored subscriptions

Every subscription the application can read is monitored by default. To exclude one, open
**Connections → (connection) → Details** and clear it under **Subscriptions** (requires the
`connections.manage` permission). Excluded subscriptions are skipped by the next sync; data
already collected from them is kept but no longer updated. Each change is recorded in the
audit log. A subscription that appears later is monitored once discovered.

| Message                                                                               | Likely cause                                                                     |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| The directory (tenant) ID was not found.                                              | Typo in the tenant ID, or a domain name instead of the GUID                      |
| Microsoft Entra ID rejected the application ID or client secret …                     | Secret ID pasted instead of the value; expired secret; app in a different tenant |
| Signed in, but the application may not list subscriptions. Assign it the Reader role. | No role assignment yet, or it has not propagated                                 |
| Too many connection attempts. Try again in an hour.                                   | 15 verification attempts per user per hour                                       |

### Rotating a secret

**Connections → (connection) → Replace secret.** Create a new secret in Entra ID first,
paste its value; CloudLedger verifies it before replacing the stored one. Then delete the old
secret in Entra ID. **Revoke credential** deletes the stored secret immediately and disables
the connection.

## Method 2 — Multi-tenant admin consent

### One-time operator setup

1. In the operator's own tenant: **App registrations → New registration**, _Accounts in any
   organizational directory (multitenant)_, redirect URI (Web):
   `<NEXT_PUBLIC_APP_URL>/api/azure/consent/callback`
   (locally `http://localhost:3000/api/azure/consent/callback`).
2. Create a client secret.
3. Set the server-only environment variables (never commit them):

   ```dotenv
   AZURE_MULTITENANT_CLIENT_ID=<application id>
   AZURE_MULTITENANT_CLIENT_SECRET=<secret value>
   ```

   Without them the wizard shows the consent option as unavailable.

### Connecting a client tenant

1. **Connect Azure → Multi-tenant consent → Continue to Microsoft.** CloudLedger creates a
   pending connection and redirects to Microsoft's admin-consent page.
2. A **Global Administrator** or **Privileged Role Administrator** of the client tenant signs
   in and accepts. This creates the CloudLedger enterprise application (service principal) in
   their tenant; it does **not** grant any Azure resource access by itself.
3. Back in CloudLedger, the callback verifies the `state` value, the signed-in user and
   their permission, records the tenant ID and checks access.
4. In the client's Azure portal, assign the **CloudLedger** enterprise application **Reader**
   (and **Cost Management Reader**) on the subscriptions to monitor, then choose **Sync now**.

If the admin declines, the pending connection is removed.

## Live Azure integration test plan

To be executed in the next phase, against a dedicated test tenant with no production
workloads, after explicit approval. No real credentials are needed before then.

1. **Preparation:** a test subscription with a small, known set of resources (VNet + subnet,
   storage account, App Service, SQL database, Key Vault, a stopped VM) and tags for
   classification. Record the expected inventory.
2. **Service principal, happy path:** connect with Reader + Cost Management Reader; run
   `pnpm worker --once`; compare inventory, relationships, map, health, Defender findings,
   costs (against Cost analysis for the same days), metrics and activity log with the portal.
3. **Least privilege:** remove Cost Management Reader → next sync is `partial`, costs show
   "missing permission", inventory still updates.
4. **Change detection:** change a tag and a SKU, delete a resource → changes with diffs; the
   deleted resource is marked deleted.
5. **Credential lifecycle:** replace the secret; revoke it → connection disabled, worker job
   fails permanently without retries; expired secret → actionable error.
6. **Wrong inputs:** wrong tenant, Secret ID instead of value, app without role assignment.
7. **Multi-tenant consent:** operator app in tenant A, client tenant B; consent, deny, and
   consent without role assignment.
8. **Read-only proof:** export the Azure activity log for the test subscription during the
   test window and confirm there are no write operations by the CloudLedger application.
9. **Throttling:** sync a subscription with several hundred resources; confirm 429 handling
   and that resource limits (metrics for at most 200 resources) are reported.

Record the results in [MANUAL_TESTING.md](./MANUAL_TESTING.md) and update the status in
[REQUIREMENTS_TRACEABILITY.md](./REQUIREMENTS_TRACEABILITY.md) from "fixture-tested" to
"live-validated" only for what passed.

## Optional: "Continue with Microsoft" sign-in

User sign-in with Microsoft accounts is separate from cloud connections. Configure the Supabase
Auth `azure` provider (client ID, secret, tenant URL) in `supabase/config.toml` or the hosted
project, then set `NEXT_PUBLIC_MICROSOFT_LOGIN_ENABLED=true`.
