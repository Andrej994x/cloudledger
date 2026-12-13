# CloudLedger security rule catalog

<!-- Generated from src/lib/domain/security-rules.ts by src/lib/domain/security-rule-catalog.ts. Do not edit by hand. -->

20 CloudLedger-defined configuration checks (2 critical, 3 high, 11 medium, 3 low, 1 informational). They are CloudLedger's own
checks, based on Microsoft documentation; they are not Microsoft Defender for Cloud
recommendations and their results are not Microsoft Secure Score. Defender and Advisor
findings are shown separately with their provider as the source.

Every check produces one of four results: **pass**, **fail**, **unknown** or **not
applicable**. Unknown means the evidence was not returned, could not be read, or is a value
the rule does not recognize; it never creates, reopens or resolves a finding, and it is
excluded from the posture score and reported as coverage. A missing value produces a
verdict only where Microsoft documents what absence means and the resource document is
complete. Evidence that Resource Graph does not return is collected with read-only GET
requests before the rules run (see `src/lib/cloud/providers/azure/security-evidence.ts`).

## `acr.admin_user` — Container registry admin user is enabled

- **Severity:** medium. Medium: shared credentials with push rights can poison images, but they still have to leak first.
- **Resource types:** `microsoft.containerregistry/registries`
- **Checks:** The registry's admin account is enabled.
- **Risk:** The admin account has full permissions to the registry through shared credentials and is designed for a single user and testing.
- **Evidence and verdicts:** adminUserEnabled. true fails, false passes; anything else is unknown (F-19).
- **Applicability:** Every container registry. Disabled by default.
- **Exceptions:** Services that can only authenticate with the admin credentials (Microsoft: enable it only when necessary).
- **Remediation:** Disable the admin user in the registry's Access keys settings and use Microsoft Entra identities, service principals or scoped tokens.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Authenticate with an Azure container registry (admin account)](https://learn.microsoft.com/en-us/azure/container-registry/container-registry-authentication)

## `aks.public_api_server` — AKS API server is public without authorized IP ranges

- **Severity:** medium. Medium: the control plane is exposed to the internet, but requests still need valid credentials.
- **Resource types:** `microsoft.containerservice/managedclusters`
- **Checks:** The cluster is explicitly not private and no authorized IP ranges restrict its public API server.
- **Risk:** The Kubernetes API endpoint accepts connections from any address; authentication still applies.
- **Evidence and verdicts:** apiServerAccessProfile.enablePrivateCluster and authorizedIPRanges. A private cluster passes; a non-empty list of valid ranges passes (0.0.0.0/32 means only the load balancer's outbound IP). enablePrivateCluster false with no ranges fails. A missing private flag without ranges, or malformed ranges, is unknown (F-26).
- **Applicability:** Every AKS cluster.
- **Exceptions:** Clusters whose API server must be reachable from changing public addresses.
- **Remediation:** Configure authorized IP ranges for the API server, or use a private cluster (authorized ranges cannot be used with private clusters).
- **Sources (Microsoft, verified 2026-12-07):**
  - [Secure access to the API server using authorized IP address ranges in AKS](https://learn.microsoft.com/en-us/azure/aks/api-server-authorized-ip-ranges)
  - [Create a private Azure Kubernetes Service cluster](https://learn.microsoft.com/en-us/azure/aks/private-clusters)
  - [Managed Clusters – Get (AKS REST)](https://learn.microsoft.com/en-us/rest/api/aks/managed-clusters/get)

## `aks.rbac_disabled` — AKS cluster has Kubernetes RBAC disabled

- **Severity:** high. High: without RBAC every authenticated identity has broad control over workloads and secrets.
- **Resource types:** `microsoft.containerservice/managedclusters`
- **Checks:** Kubernetes role-based access control (enableRBAC) is false.
- **Risk:** Without Kubernetes RBAC, Role, ClusterRole and RoleBinding objects cannot limit what authenticated users can do in the cluster.
- **Evidence and verdicts:** enableRBAC. false fails, true passes; anything else is unknown (F-19).
- **Applicability:** Every AKS cluster.
- **Exceptions:** None documented.
- **Remediation:** Run clusters with Kubernetes RBAC enabled. If the cluster cannot be updated to enable it, deploy a new cluster with RBAC (and Microsoft Entra integration) and migrate the workloads.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Managed Clusters – Get (AKS REST)](https://learn.microsoft.com/en-us/rest/api/aks/managed-clusters/get)
  - [Access and identity options for Azure Kubernetes Service](https://learn.microsoft.com/en-us/azure/aks/concepts-identity)

## `app.ftp_enabled` — App Service allows unencrypted FTP deployments

- **Severity:** medium. Medium: exposure requires a network position during a deployment.
- **Resource types:** `microsoft.web/sites`
- **Checks:** The FTP state is AllAllowed, so plain FTP is accepted in addition to FTPS.
- **Risk:** Deployment credentials and content can be captured in transit.
- **Evidence and verdicts:** ftpsState from the app's configuration (collected per app). AllAllowed fails; FtpsOnly or Disabled passes; uncollected or unrecognized values are unknown.
- **Applicability:** Web apps, API apps and function apps.
- **Exceptions:** None documented.
- **Remediation:** Set FTP state to 'FTPS only' or, if FTP deployment is not used, 'Disabled' in Configuration > General settings.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Deploy your app to Azure App Service using FTP/S](https://learn.microsoft.com/en-us/azure/app-service/deploy-ftp)
  - [Web Apps – Get Configuration (REST)](https://learn.microsoft.com/en-us/rest/api/appservice/web-apps/get-configuration)

## `app.https_only` — App Service accepts plain HTTP

- **Severity:** high. High: user sessions and data cross the internet in clear text by default when HTTP is served.
- **Resource types:** `microsoft.web/sites`
- **Checks:** HTTPS Only is off, so the app answers HTTP requests without redirecting them to HTTPS.
- **Risk:** Session cookies and user data can be intercepted or modified in transit.
- **Evidence and verdicts:** httpsOnly (site property). false fails, true passes; anything else is unknown.
- **Applicability:** Web apps, API apps and function apps.
- **Exceptions:** Apps behind a gateway that terminates TLS and forwards only internal traffic.
- **Remediation:** Turn on 'HTTPS Only' in the app's Configuration > General settings (Microsoft: HTTP requests are then redirected to HTTPS).
- **Sources (Microsoft, verified 2026-12-07):**
  - [Secure a custom DNS name with a TLS/SSL binding in Azure App Service](https://learn.microsoft.com/en-us/azure/app-service/configure-ssl-bindings)
  - [Web Apps – Get Configuration (REST)](https://learn.microsoft.com/en-us/rest/api/appservice/web-apps/get-configuration)

## `app.min_tls` — App Service allows TLS 1.0 or 1.1

- **Severity:** medium. Medium: weaker protocols are negotiated only by clients that request them.
- **Resource types:** `microsoft.web/sites`
- **Checks:** The minimum inbound TLS version of the app (or of its SCM/Kudu site) is 1.0 or 1.1.
- **Risk:** Microsoft describes TLS 1.0 and 1.1 as legacy protocols that are no longer considered secure.
- **Evidence and verdicts:** minTlsVersion and scmMinTlsVersion from the app's configuration (GET …/config/web, collected per app; Resource Graph does not return them). 1.0 or 1.1 fails; 1.2 or 1.3 passes. Uncollected or unrecognized values are unknown.
- **Applicability:** Web apps, API apps and function apps. The default minimum is TLS 1.2.
- **Exceptions:** Clients that cannot use TLS 1.2 (migrate them first).
- **Remediation:** Set 'Minimum Inbound TLS Version' (and the SCM site's minimum) to 1.2 or higher in Configuration > General settings after migrating clients.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Azure App Service TLS overview](https://learn.microsoft.com/en-us/azure/app-service/overview-tls)
  - [Web Apps – Get Configuration (REST)](https://learn.microsoft.com/en-us/rest/api/appservice/web-apps/get-configuration)

## `app.no_managed_identity` — App Service has no managed identity

- **Severity:** informational. Informational: a hygiene improvement, not an exposure.
- **Resource types:** `microsoft.web/sites`
- **Checks:** Azure reports that the app has no system- or user-assigned managed identity.
- **Risk:** Not a vulnerability by itself. Apps without a managed identity usually authenticate to other services with stored secrets, which must be rotated and protected.
- **Evidence and verdicts:** identity.type as reported by Azure (None, SystemAssigned, UserAssigned, or both). None fails; an identity passes. An absent identity is unknown (F-07: Resource Graph may omit it).
- **Applicability:** Web apps, API apps and function apps.
- **Exceptions:** Apps that call no other service, or only services without Microsoft Entra support.
- **Remediation:** Where the app calls Azure services that support Microsoft Entra authentication, enable a managed identity and use it instead of stored secrets.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Use managed identities for App Service and Azure Functions](https://learn.microsoft.com/en-us/azure/app-service/overview-managed-identity)

## `keyvault.network_open` — Key Vault is reachable from all networks

- **Severity:** medium. Medium: secrets are high value; authorization still applies.
- **Resource types:** `microsoft.keyvault/vaults`
- **Checks:** Public network access is enabled and the vault firewall's default action is Allow.
- **Risk:** The vault endpoint accepts requests from any network. Access still requires authorization, but network restrictions provide defense in depth for high-value secrets.
- **Evidence and verdicts:** publicNetworkAccess (enabled, disabled) and networkAcls.defaultAction (Allow, Deny). Disabled passes; enabled with Allow fails; Deny passes whatever the access setting. Access not returned with Allow is unknown (the REST default is not inferred from an omission, CX-VREM4-02). Missing networkAcls or unrecognized values are unknown.
- **Applicability:** Every key vault.
- **Exceptions:** Trusted Microsoft services can bypass the firewall when bypass is AzureServices; vaults that must be reachable from the internet.
- **Remediation:** In the vault's Networking settings allow access from selected networks only, or disable public access and use a private endpoint.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Vaults – Get (Key Vault REST, 2024-11-01)](https://learn.microsoft.com/en-us/rest/api/keyvault/keyvault/vaults/get)

## `keyvault.purge_protection` — Key Vault purge protection is not enabled

- **Severity:** medium. Medium: needs a deletion first (by mistake or by a privileged attacker), but the loss is permanent.
- **Resource types:** `microsoft.keyvault/vaults`
- **Checks:** Purge protection is not enabled on the vault.
- **Risk:** Deleted keys, secrets and certificates can be purged permanently during the soft-delete retention period, by mistake or by an attacker.
- **Evidence and verdicts:** enablePurgeProtection. true passes; false fails. Absent or null is unknown: Azure does not accept false for this property, so a vault without purge protection may return no value, but an omission cannot be told apart from an incomplete document (F-05, CX-VREM4-02). Anything else is unknown.
- **Applicability:** Every key vault (soft delete is a prerequisite).
- **Exceptions:** Vaults whose contents must be purgeable before the retention period ends (for example short-lived test vaults).
- **Remediation:** Enable purge protection in the vault's Properties after checking retention needs: it cannot be disabled afterwards.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Vaults – Get (Key Vault REST, 2024-11-01)](https://learn.microsoft.com/en-us/rest/api/keyvault/keyvault/vaults/get)
  - [Integrate Azure Key Vault with Azure Policy](https://learn.microsoft.com/en-us/azure/key-vault/general/azure-policy)

## `monitoring.no_diagnostics` — Security audit logging is not configured

- **Severity:** low. Low: missing logs do not expose anything themselves; they limit detection and investigation.
- **Resource types:** `microsoft.keyvault/vaults`, `microsoft.sql/servers`, `microsoft.network/networksecuritygroups`
- **Checks:** Key vaults: no diagnostic setting sends AuditEvent logs to a destination. Network security groups: no diagnostic setting sends the group's event or rule-counter logs. SQL servers: server-level auditing is disabled.
- **Risk:** Security investigations lack the resource's audit trail.
- **Evidence and verdicts:** Key Vault / NSG: the resource's diagnostic settings (GET {resource}/providers/Microsoft.Insights/diagnosticSettings, collected per resource): an enabled log category of the type (AuditEvent; NetworkSecurityGroupEvent or NetworkSecurityGroupRuleCounter) or allLogs with a destination passes. Fails only when every setting has a destination resource ID and a log list and none enables such a category; a setting without a readable destination or log list (CX-VREM-R-02), another category group, or a relevant entry whose enabled flag is not a boolean (CX-VREM4-03), or an enabled entry with neither a category nor a category group (CX-VREM-R2-02) is unknown. SQL: auditingSettings/default state Enabled passes, Disabled fails. Uncollected evidence is unknown.
- **Applicability:** Key vaults, network security groups and SQL logical servers (server-level auditing covers all databases).
- **Exceptions:** Database-level auditing instead of server-level auditing; logs collected by another tool.
- **Remediation:** Key Vault / NSG: create a diagnostic setting that sends the audit categories (or allLogs) to Log Analytics, a storage account or an event hub. SQL: enable server-level auditing in the server's Auditing settings.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Azure Key Vault logging](https://learn.microsoft.com/en-us/azure/key-vault/general/logging)
  - [Resource logging for a network security group](https://learn.microsoft.com/en-us/azure/virtual-network/virtual-network-nsg-manage-log)
  - [Diagnostic Settings – List (REST, 2021-05-01-preview)](https://learn.microsoft.com/en-us/rest/api/monitor/diagnostic-settings/list)
  - [Auditing for Azure SQL Database and Azure Synapse Analytics](https://learn.microsoft.com/en-us/azure/azure-sql/database/auditing-overview?view=azuresql)
  - [Server Blob Auditing Policies – Get (REST, 2023-08-01)](https://learn.microsoft.com/en-us/rest/api/sql/server-blob-auditing-policies/get?view=rest-sql-2023-08-01)

## `nsg.management_ports_open` — Network security group allows management ports from the internet

- **Severity:** critical. Critical: directly reachable administrative services are among the most exploited entry points.
- **Resource types:** `microsoft.network/networksecuritygroups`
- **Checks:** Processing this group's inbound rules in priority order, the first rule matching internet traffic to SSH (22), RDP (3389) or WinRM (5985/5986) over TCP allows it.
- **Risk:** Internet-exposed management ports are continuously scanned and brute-forced; RDP exposure in particular is a leading ransomware entry point.
- **Evidence and verdicts:** securityRules (access, direction, priority, protocol, sourceAddressPrefix(es), sourcePortRange(s), destinationAddressPrefix(es), destinationPortRange(s)). Rules are processed by priority and processing stops at the first rule that matches the traffic's five-tuple (Microsoft). Each address family is judged separately (CX-VREM-R-01): * and Any cover IPv4 and IPv6, 0.0.0.0/0 only IPv4, ::/0 only IPv6, and the Internet service tag IPv4 (its IPv6 coverage is not documented, so for IPv6 it neither proves exposure nor blocks: unknown). A source or destination value that is not a documented form (Any/*, an IP address or CIDR block, a service tag name) gives unknown (CX-VREM-R2-01b). An allow from the whole internet of a family fails when its destination and source-port fields were read; with unreadable fields it is unknown (CX-VREM-R2-01c). Sources narrower than the whole internet are not flagged (documented scope, CBD-17d; broader public-source evaluation is a C4 review item). A deny before it blocks it only when it covers that family's whole internet, every destination and every source port; a deny from the whole internet that names destinations or source ports gives unknown. A deny from narrower sources leaves the rest of the internet to later rules (several narrower denies that together cover the internet are still reported, never passed: known limitation CX-VREM-R2-01d). Malformed or missing rule fields are unknown. This is the configuration of this group only: the other group on the subnet or NIC and routing also decide reachability.
- **Applicability:** Every network security group. The default rules never allow internet traffic.
- **Exceptions:** Non-default management ports; sources narrower than the whole internet are not flagged.
- **Remediation:** Remove the rule and use Azure Bastion, just-in-time VM access or a VPN; otherwise restrict the source to known IP ranges.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Network security groups overview](https://learn.microsoft.com/en-us/azure/virtual-network/network-security-groups-overview)
  - [Network Security Groups – Get (REST)](https://learn.microsoft.com/en-us/rest/api/virtualnetwork/network-security-groups/get)

## `sql.allow_azure_services` — SQL server allows access from all Azure services

- **Severity:** medium. Medium: the exposure is limited to Azure-hosted sources, but it includes other tenants; authentication still applies.
- **Resource types:** `microsoft.sql/servers`
- **Checks:** The 'Allow Azure services and resources to access this server' rule (start and end 0.0.0.0) is enabled.
- **Risk:** Connections from any Azure service — including services in other customers' subscriptions — reach the server endpoint. Authentication still applies.
- **Evidence and verdicts:** publicNetworkAccess and the firewallRules child collection. Disabled passes; a rule with start and end 0.0.0.0 fails, whatever other rules say (rules only allow; CX-R2-03). Uncollected rules, or without such a rule a malformed one, are unknown.
- **Applicability:** Azure SQL Database logical servers.
- **Exceptions:** Azure services without virtual network or private endpoint support that must connect to the server.
- **Remediation:** Turn off 'Allow Azure services and resources to access this server' in the server's Networking settings and use virtual network rules or private endpoints for the services that need access.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Azure SQL Database and Azure Synapse IP firewall rules](https://learn.microsoft.com/en-us/azure/azure-sql/database/firewall-configure?view=azuresql)
  - [Firewall Rules – List By Server (REST, 2023-08-01)](https://learn.microsoft.com/en-us/rest/api/sql/firewall-rules/list-by-server?view=rest-sql-2023-08-01)

## `sql.firewall_open_to_internet` — SQL server firewall allows the entire internet

- **Severity:** critical. Critical: a directly reachable database endpoint open to every address is a frequent target of automated attacks.
- **Resource types:** `microsoft.sql/servers`
- **Checks:** Public network access is enabled and a server-level firewall rule covers the whole public IPv4 address space (for example 0.0.0.0–255.255.255.255).
- **Risk:** The server endpoint accepts connection attempts from any IP address and is exposed to credential stuffing and brute-force attacks.
- **Evidence and verdicts:** publicNetworkAccess and the server's firewall rules, read from the firewallRules child collection (properties.startIpAddress / endIpAddress, all pages). Disabled passes (public connections are denied). A rule from ≤ 1.0.0.0 to ≥ 223.255.255.255 fails, whatever other rules say (rules only allow; CX-R2-03). Uncollected rules, or without such a rule a malformed address or SecuredByPerimeter, are unknown.
- **Applicability:** Azure SQL Database logical servers.
- **Exceptions:** None documented; database-level firewall rules are not evaluated.
- **Remediation:** Remove the broad rule in the server's Networking settings and allow only required client IP ranges, or disable public network access and use a private endpoint.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Azure SQL Database and Azure Synapse IP firewall rules](https://learn.microsoft.com/en-us/azure/azure-sql/database/firewall-configure?view=azuresql)
  - [Firewall Rules – List By Server (REST, 2023-08-01)](https://learn.microsoft.com/en-us/rest/api/sql/firewall-rules/list-by-server?view=rest-sql-2023-08-01)
  - [Azure SQL connectivity settings](https://learn.microsoft.com/en-us/azure/azure-sql/database/connectivity-settings?view=azuresql)

## `sql.min_tls` — SQL server accepts TLS versions below 1.2

- **Severity:** medium. Medium, were an older protocol accepted; currently the platform enforces TLS 1.2.
- **Resource types:** `microsoft.sql/servers`
- **Checks:** Checks the server's minimal TLS version against Microsoft's current behavior: TLS 1.0 and 1.1 are retired for Azure SQL Database and the lowest supported version is TLS 1.2, so no recognized setting (including the default 'None') accepts an older version.
- **Risk:** Older TLS versions have known weaknesses.
- **Evidence and verdicts:** minimalTlsVersion (None, 1.0, 1.1, 1.2, 1.3). Every recognized value passes with the effective minimum TLS 1.2 (F-11: 'None' is not a failure). Missing or unrecognized values are unknown.
- **Applicability:** Azure SQL Database logical servers.
- **Exceptions:** None needed: since 31 August 2025 Azure SQL refuses TLS 1.0 and 1.1 for every server, so no server can fail this check.
- **Remediation:** No change is needed for TLS 1.0/1.1: Microsoft no longer accepts them. Setting an explicit minimum is optional and cannot be reverted to the default afterwards.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Azure SQL connectivity settings](https://learn.microsoft.com/en-us/azure/azure-sql/database/connectivity-settings?view=azuresql)

## `storage.https_only` — Storage account accepts insecure HTTP traffic

- **Severity:** medium. Medium: interception requires a network position; data and SAS tokens are still exposed in transit.
- **Resource types:** `microsoft.storage/storageaccounts`
- **Checks:** Secure transfer required (HTTPS only) is disabled.
- **Risk:** Requests and shared access signatures can be sent over HTTP in clear text and intercepted.
- **Evidence and verdicts:** supportsHttpsTrafficOnly. false fails, true passes; missing, null or any other value is unknown (Microsoft does not document an unset meaning for current API versions).
- **Applicability:** Every storage account. Enabled by default for new accounts (Microsoft).
- **Exceptions:** Custom domains on blob endpoints served over HTTP; Azure Files over SMB without encryption-capable clients.
- **Remediation:** Enable 'Secure transfer required' in the storage account's Configuration settings after confirming no client uses HTTP.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Require secure transfer to ensure secure connections](https://learn.microsoft.com/en-us/azure/storage/common/storage-require-secure-transfer)
  - [Storage Accounts – Get Properties (REST)](https://learn.microsoft.com/en-us/rest/api/storagerp/storage-accounts/get-properties)

## `storage.min_tls` — Storage account minimum TLS version is below TLS 1.2

- **Severity:** medium. Medium: a weaker protocol is negotiable only by clients that request it; it reduces transport security rather than exposing data directly.
- **Resource types:** `microsoft.storage/storageaccounts`
- **Checks:** The account's minimum TLS version setting is TLS 1.0 or 1.1, or is not set.
- **Risk:** The setting does not require TLS 1.2, which Microsoft recommends; older TLS versions have known weaknesses.
- **Evidence and verdicts:** minimumTlsVersion. TLS1_0 or TLS1_1 fails; TLS1_2 or TLS1_3 passes. Not set (null or absent) is unknown: Microsoft documents that an unset value permits TLS 1.0 or greater, but an omission in the returned document is not proof that the value is unset (CX-VREM4-02). Other values are unknown.
- **Applicability:** Every storage account.
- **Exceptions:** Legacy clients that cannot use TLS 1.2 (migrate them before changing the setting).
- **Remediation:** Set 'Minimum TLS version' to Version 1.2 in the storage account's Configuration settings after confirming that clients support it.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Enforce a minimum required version of TLS for requests to a storage account](https://learn.microsoft.com/en-us/azure/storage/common/transport-layer-security-configure-minimum-version)
  - [Azure Policy built-in: Storage accounts should have the specified minimum TLS version](https://github.com/Azure/azure-policy/blob/master/built-in-policies/policyDefinitions/Storage/StorageAccountMinimumTLSVersion_Audit.json)

## `storage.network_open` — Storage account firewall allows all networks

- **Severity:** low. Low: authentication remains required; network restriction is defense in depth.
- **Resource types:** `microsoft.storage/storageaccounts`
- **Checks:** Public network access is Enabled and the storage firewall's default action is Allow, so requests from any network reach the account's endpoints.
- **Risk:** Authentication still applies, but leaked keys or SAS tokens can be used from anywhere.
- **Evidence and verdicts:** publicNetworkAccess (Enabled, Disabled, SecuredByPerimeter) and networkAcls.defaultAction (Allow, Deny). Disabled passes; Enabled with Allow fails, with Deny passes. SecuredByPerimeter is unknown: perimeter rules override the storage firewall and CloudLedger does not read them (F-104). Missing or unrecognized values are unknown.
- **Applicability:** Every storage account.
- **Exceptions:** Workloads that must be reachable from the internet; resource instance and trusted-service exceptions are not evaluated.
- **Remediation:** Restrict access in the storage account's Networking settings to selected virtual networks and IP ranges, or disable public network access and use private endpoints. Public access may be intentional for public workloads.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Storage Accounts – Get Properties (REST)](https://learn.microsoft.com/en-us/rest/api/storagerp/storage-accounts/get-properties)
  - [Network security perimeter for Azure Storage](https://learn.microsoft.com/en-us/azure/storage/common/storage-network-security-perimeter)

## `storage.public_blob_access` — Storage account allows anonymous blob access

- **Severity:** high. High: anonymous access needs no credentials and data leaks through public containers are a common cause of breaches; the setting is the account-wide control.
- **Resource types:** `microsoft.storage/storageaccounts`
- **Checks:** The storage account does not disallow anonymous (public) read access: containers in it can be configured for anonymous access.
- **Risk:** A container set to anonymous access exposes its blobs to anyone on the internet without authentication. This setting allows it; it does not prove a container is public.
- **Evidence and verdicts:** allowBlobPublicAccess. true fails, false passes. Not set (null or absent) is unknown: Microsoft treats an unset value as not disallowing anonymous access, but the presence of other account properties does not prove the provider document was complete, so an omission is not read as unset (CX-VREM4-02). Any other value is unknown.
- **Applicability:** Every Azure Resource Manager storage account.
- **Exceptions:** Accounts that intentionally serve anonymous content (for example public static assets) — accept the finding as risk with a justification.
- **Remediation:** Set 'Allow Blob anonymous access' to Disabled in the storage account's Configuration settings unless anonymous access is an explicit requirement. Check first that no application relies on anonymous access.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Remediate anonymous read access to blob data (Azure Resource Manager deployments)](https://learn.microsoft.com/en-us/azure/storage/blobs/anonymous-read-access-prevent)
  - [Azure Policy built-in: Storage account public access should be disallowed](https://github.com/Azure/azure-policy/blob/master/built-in-policies/policyDefinitions/Storage/ASC_Storage_DisallowPublicBlobAccess_Audit.json)

## `vm.no_backup` — Virtual machine is not protected by Azure Backup

- **Severity:** medium. Medium: data loss is permanent, but it needs a destructive event first.
- **Resource types:** `microsoft.compute/virtualmachines`
- **Checks:** No active Azure Backup protection for this VM was found in the subscriptions this connection can read.
- **Risk:** Without backups, ransomware, accidental deletion or disk corruption can cause permanent data loss.
- **Evidence and verdicts:** Azure VM backup items from Resource Graph (RecoveryServicesResources, protectedItems with backupManagementType AzureIaasVM, properties.sourceResourceId and currentProtectionState) across the connection's subscriptions. ProtectionConfigured passes; no item, or only ProtectionStopped/SoftDeleted items, fails; other states or an incomplete query are unknown.
- **Applicability:** Every virtual machine.
- **Exceptions:** VMs protected by another backup product, stateless VMs that are rebuilt from images, or a vault in a subscription this connection cannot read (cross-subscription backup is supported within a tenant).
- **Remediation:** Enable Azure Backup for the VM with a Recovery Services vault in the same region and a policy that matches its recovery objectives.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Query your backups using Azure Resource Graph](https://learn.microsoft.com/en-us/azure/backup/query-backups-using-azure-resource-graph)
  - [Support matrix for Azure VM backups](https://learn.microsoft.com/en-us/azure/backup/backup-support-matrix-iaas)

## `vm.public_ip_exposure` — Virtual machine has a public IP address on a network interface

- **Severity:** low. Low: association alone does not prove reachable services; it widens exposure.
- **Resource types:** `microsoft.compute/virtualmachines`
- **Checks:** A public IP address is associated with an IP configuration of one of the VM's network interfaces.
- **Risk:** Direct exposure increases the attack surface. This can be intentional; review it together with the network security groups on the NIC and subnet.
- **Evidence and verdicts:** The VM's network interfaces and their IP configurations' properties.publicIPAddress.id, read in this run from Azure Resource Manager: the VM (Virtual Machines – Get, networkProfile.networkInterfaces) and each NIC it lists (Network Interfaces – Get). Resource Graph is not strongly consistent and omits what the caller may not read, so its documents can prove an association but never its absence (CX-R2-01). Fails on any association: on a NIC IP configuration (even when another field of that configuration is unreadable, CX-R2-03), or from a public IP address whose properties.ipConfiguration.id points at a NIC whose current ARM document was not read. Passes only when the VM and every NIC it lists were read from ARM in this run, each IP configuration is readable (recognized privateIPAllocationMethod) without publicIPAddress, and no public IP address returned in this run points at one of them. An absent publicIPAddress is read as no public IP bound: Azure omits the property when none is bound (Network Interfaces – Get, response examples; owner decision CBD-17d). A public IP address that points at an IP configuration whose current ARM document shows no association is conflicting evidence: unknown, since the reads are separate and not one atomic snapshot. An ARM read that failed or was not made (read budget), a NIC missing from inventory, an unreadable IP configuration or binding, or a NIC or public IP address Azure did not return (CX-R1-01) leaves the check unknown unless an association is proven (CX-R1-02).
- **Applicability:** Every virtual machine.
- **Exceptions:** Intentionally internet-facing VMs protected by network security groups.
- **Remediation:** Front the workload with a load balancer, application gateway or Bastion where possible and remove the direct public IP.
- **Sources (Microsoft, verified 2026-12-07):**
  - [Network Interfaces – Get (REST)](https://learn.microsoft.com/en-us/rest/api/virtualnetwork/network-interfaces/get)
  - [Virtual Machines – Get (REST)](https://learn.microsoft.com/en-us/rest/api/compute/virtual-machines/get)
  - [Azure Resource Graph overview](https://learn.microsoft.com/en-us/azure/governance/resource-graph/overview)
  - [Run a Windows VM on Azure (reference architecture: network)](https://learn.microsoft.com/en-us/azure/architecture/reference-architectures/n-tier/windows-vm)
