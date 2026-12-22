# CloudLedger V1.0 — Master Development Specification

> This is the complete product and engineering specification that CloudLedger V1.0 was built
> against. It is reproduced from the original master development prompt with
> environment-specific details removed: the Supabase project reference, project URL and local
> workstation paths were replaced with placeholders such as `<SUPABASE_PROJECT_REF>`.
>
> Requirement-by-requirement implementation status, evidence and tests are tracked in
> [REQUIREMENTS_TRACEABILITY.md](./REQUIREMENTS_TRACEABILITY.md).
>
> **Amended on 2026-12-14 by the V1 product contract ([PRODUCT_CONTRACT.md](./PRODUCT_CONTRACT.md),
> CBD-28), which wins where they differ.** Microsoft provides the technical intelligence;
> CloudLedger provides organization, visibility and workflow. In particular:
>
> | Section | Amendment |
> | --- | --- |
> | §14 Global dashboard | No CloudLedger posture, governance or urgency score, forecast or savings estimate. Microsoft Secure Score per subscription, as Microsoft reports it |
> | §20 FinOps | Actual costs and internal budgets only. No CloudLedger forecast or anomaly detection; the Cost Management Forecast arrives in C3 |
> | §21 Security posture | The CloudLedger security rules, posture score and evidence collection are retired. Defender for Cloud assessments, Secure Score and controls (and Defender plan coverage in C4), in Microsoft's terms |
> | §22 Monitoring | Resource Health in Microsoft's states for every type it returns; missing metrics are a collection fact, never a health verdict |
> | §23 Changes | CloudLedger-observed differences and the Activity Log; Resource Graph change history in C2 |
> | §24 Recommendations and Action Center | Azure Advisor is the only recommendation source, one record per Advisor identity; no CloudLedger rules, confidence, priority or savings. The Action Center is a work queue without scoring |
> | §25 Governance | Customer governance requirements as factual indicators, labelled as the organization's own; no composite score; Azure Policy compliance in C5 |
> | §26–§27 Reports and notifications | The same semantics as the application; no retired engine output |
> | §29–§30 Landing page and demo | No claims of proprietary security assessment, optimization or prediction; the demo follows the contract and stays synthetic. Since the owner's C7.2 redesign (2026-12-22) the public pages address customers only: the headline, sections, provider list, footer and demo banner of §29–§30, and their source code, technology and engineering content, are replaced by [PUBLIC_SITE.md](./PUBLIC_SITE.md) |

---

## 1. Role and mission

Act as a Principal Software Engineer, Cloud Architect, Security Engineer, Product Designer and QA Lead.

Your mission is to design, implement, test and document a complete, professional, production-oriented SaaS application called CloudLedger.

Work autonomously using available terminal commands, MCP servers, specialized agents, skills, GitHub CLI, Docker and browser testing tools.

Do not stop after scaffolding, planning, creating a dashboard mockup or implementing basic CRUD functionality.

Deliver a complete, locally runnable and thoroughly tested CloudLedger V1.0 release candidate.

Organize implementation into internal milestones, but treat all functionality described in this document as part of one unified product release.

Prioritize:

- Practical business value.
- Exceptional UI/UX.
- Security and tenant isolation.
- Reliable cloud integrations.
- Maintainable architecture.
- Low operational costs.
- Extensibility.
- Performance.
- Professional portfolio presentation.
- Simplicity over unnecessary engineering complexity.

Avoid overengineering, unnecessary abstractions, microservices and paid dependencies.

Make reasonable engineering decisions independently. Request user input only when genuinely required.

## 2. Product vision

**Product name:** CloudLedger

**Tagline:** Your entire cloud estate. One clear view.

**Product positioning:** Unified Cloud Intelligence for IT Teams and Managed Service Providers.

CloudLedger is a centralized multi-client, multi-cloud visibility, analytics and operational intelligence platform.

Target users:

- Cloud Administrators.
- Cloud Engineers.
- DevOps Engineers.
- Managed Service Providers (MSPs).
- IT consulting companies.
- Infrastructure teams.
- FinOps teams.
- Security teams.
- Companies managing multiple cloud environments.

The primary problem is that administrators managing multiple companies, cloud tenants, subscriptions, accounts and providers must constantly switch between different cloud portals and tools.

CloudLedger provides a unified operational overview of their entire cloud estate.

The administrator should be able to open CloudLedger every morning and immediately understand:

- Which clients require attention.
- What changed in their infrastructure.
- Where security risks exist.
- Where cloud costs are increasing.
- Which resources have operational issues.
- Where potential savings exist.
- Which cloud connections require attention.
- What actions should be prioritized.

### Product differentiation

CloudLedger must NOT attempt to recreate Azure Portal, Azure Lighthouse, AWS Console or Google Cloud Console.

Instead, provide a simplified, provider-independent intelligence layer focused on:

- Centralized visibility.
- Multi-client management.
- Multi-cloud inventory.
- Cost intelligence.
- Security posture.
- Infrastructure relationships.
- Operational health.
- Configuration changes.
- Governance.
- Actionable recommendations.
- Management reporting.

Azure Lighthouse and Azure Portal already provide substantial Azure management functionality.

CloudLedger's differentiation is its provider-independent architecture, simplified user experience, multi-client reporting and consistent operational experience across cloud platforms.

The long-term product should support Azure, AWS, Google Cloud, DigitalOcean, Hetzner Cloud and additional providers.

Azure is the first fully implemented provider.

### Read-only principle

CloudLedger is a read-only cloud intelligence platform.

It must never automatically:

- Create cloud resources.
- Delete cloud resources.
- Restart cloud resources.
- Resize infrastructure.
- Modify network configuration.
- Modify security configuration.
- Modify cloud tags.
- Modify cloud policies.
- Change provider-side budgets.

For remediation, provide clear explanations, instructions and links to the relevant native cloud portal.

CloudLedger may modify its own internal application data, classifications, budgets, findings and settings.

## 3. Existing development environment

The project directory already exists: `<PROJECT_DIRECTORY>`

The following tools and infrastructure have already been prepared:

- Windows development environment.
- VS Code.
- Claude Code extension.
- Claude Code CLI.
- Docker Desktop.
- Supabase Free organization: CloudLedger.
- Supabase development project: cloudledger-dev.
- PostgreSQL database hosted in Europe.
- Supabase MCP configured at project level.
- Supabase MCP authenticated and connected.
- Supabase MCP configured in read-only mode.
- Supabase CLI available through npx.
- Supabase CLI authenticated.

Supabase project reference: `<SUPABASE_PROJECT_REF>`

Supabase project URL: `https://<SUPABASE_PROJECT_REF>.supabase.co`

Supabase security configuration:

- Data API enabled.
- Automatic API grants for new tables disabled.
- Automatic RLS on new public tables enabled.

Respect these settings.

All required database permissions, grants and RLS policies must be explicitly defined through version-controlled SQL migrations.

Do not disable RLS or weaken security settings to make implementation easier.

### Windows PowerShell note

PowerShell execution policy blocks unsigned npm PowerShell scripts on this machine.

Use `npx.cmd`, `npm.cmd` and `pnpm.cmd` when necessary.

Do not change Windows execution policies.

## 4. Environment preflight

Before implementation, inspect the existing environment.

Verify:

- Node.js version.
- npm availability.
- pnpm availability.
- Git.
- GitHub CLI.
- GitHub authentication.
- Docker Desktop and Docker Engine.
- Supabase CLI.
- Supabase MCP connectivity.
- Existing project files.
- Existing environment variable configuration.
- Available Claude skills and tools.

Use the existing `.mcp.json` configuration without overwriting it unnecessarily.

Install official Supabase agent skills if appropriate, after inspecting their source and installation scope:

`npx.cmd skills add supabase/agent-skills`

If Supabase has not been initialized, initialize it.

If the project is not linked, link it:

`npx.cmd supabase link --project-ref <SUPABASE_PROJECT_REF>`

Verify the linked project before executing remote database operations.

Use local Docker-based Supabase for:

- Development.
- Migration validation.
- Database testing.
- RLS testing.
- Integration testing.
- Destructive test operations.

Never reset or destroy the remote Supabase database.

If a required credential or interactive authentication is missing, request only the necessary action from the user.

Do not ask the user to manually perform tasks that you can safely complete yourself.

Never print, expose or commit credentials.

## 5. GitHub repository and development workflow

Create a public GitHub repository:

- Owner: Andrej994x
- Repository name: cloudledger
- Visibility: Public
- Default branch: main
- License: MIT

Expected repository URL: `https://github.com/Andrej994x/cloudledger`

Verify the authenticated GitHub account before creating the repository.

If the repository already exists, inspect it and avoid destructive changes.

Use a professional development workflow:

- Feature branches.
- Logical, atomic commits.
- Clear commit messages.
- Pull requests.
- Automated CI checks.
- Documented implementation decisions.
- No direct destructive changes to main.

Create an initial repository structure and development baseline.

Organize implementation into manageable feature branches and pull requests.

Do not create one enormous, unreviewable commit or pull request.

Do not force-push or bypass failing CI checks.

If merging requires user approval or repository permissions, leave the PR ready for review and report the blocker.

Before the first public push, verify that the repository contains no:

- Secrets.
- Access tokens.
- Passwords.
- Private infrastructure data.
- Sensitive customer information.
- Private test credentials.

Keep local MCP configuration out of the public repository unless a sanitized example is provided.

Maintain an implementation progress tracker inside the repository.

## 6. Technology stack

Use modern, stable and mutually compatible technology versions.

### Application

- Next.js with App Router.
- React.
- TypeScript with strict mode.
- Tailwind CSS.
- shadcn/ui.
- Lucide icons.
- TanStack Query where client-side server-state management is useful.
- TanStack Table for advanced data tables.
- React Hook Form.
- Zod.
- Recharts for charts and analytics.
- React Flow or an equivalent lightweight library for infrastructure visualization.

### Database and authentication

- Supabase PostgreSQL.
- Supabase Auth.
- Supabase SSR integration.
- Supabase JavaScript SDK.
- PostgreSQL SQL migrations.
- Row Level Security.
- Generated TypeScript database types.

Prefer Supabase SDK and SQL migrations over introducing an additional ORM without a clear requirement.

### Cloud integration

- Official Microsoft Azure SDKs where appropriate.
- Azure Resource Graph.
- Azure Resource Manager APIs.
- Azure Cost Management APIs.
- Azure Monitor APIs.
- Azure Advisor APIs.
- Azure Service Health APIs where supported.
- Azure Resource Health APIs where supported.
- Azure Activity Log APIs.
- Microsoft Defender for Cloud APIs where accessible.
- Microsoft Entra ID.

Use current official documentation and supported API versions.

### Testing

- Vitest.
- React Testing Library.
- Playwright.
- PostgreSQL and RLS integration tests.
- Docker-based local Supabase testing.

### Development tooling

- pnpm.
- ESLint.
- Prettier.
- GitHub Actions.
- Dependency scanning.
- Secret scanning.

Use stable package versions and commit the lockfile.

Do not introduce paid UI components or commercial dependencies.

## 7. Application architecture

Build CloudLedger as a modular monolith.

Use clear separation between:

- UI components.
- Application features.
- Domain logic.
- Data access.
- Authentication.
- Authorization.
- Cloud provider integrations.
- Synchronization.
- Security rules.
- Cost analysis.
- Reporting.

Use Server Components by default where appropriate.

Use Client Components for interactive functionality.

All sensitive cloud API operations must execute server-side.

Never expose Azure credentials or privileged Supabase keys to the browser.

Suggested project organization:

```
src/
  app/
    (marketing)/
    (auth)/
    (application)/
    demo/
    api/
  components/
    ui/
    layout/
    marketing/
    shared/
  features/
    dashboard/
    organizations/
    clients/
    cloud-connections/
    inventory/
    infrastructure/
    costs/
    security/
    monitoring/
    changes/
    recommendations/
    governance/
    reports/
    notifications/
    audit/
    settings/
    demo/
  lib/
    auth/
    supabase/
    cloud/
      contracts/
      providers/
        azure/
      normalization/
      synchronization/
    security/
    encryption/
    validation/
    permissions/
    logging/
  types/

supabase/
  migrations/
  tests/
  seed.sql

tests/
  unit/
  integration/
  e2e/

docs/
public/
.github/
```

Adapt the structure when justified, but maintain clear feature boundaries.

Avoid unnecessary layers, generic repository abstractions and excessive design patterns.

## 8. Multi-tenant and multi-client architecture

Multi-client management is a core product requirement.

Distinguish between:

1. CloudLedger organizations.
2. Client companies managed by an organization.
3. External cloud identity tenants.
4. Cloud subscriptions or accounts.
5. Business projects.
6. Environments.
7. Cloud resources.

A CloudLedger organization can represent an MSP, consulting company or internal IT department.

One organization can manage multiple client companies.

Each client can have multiple cloud connections, subscriptions, accounts, projects and environments.

Example:

```
CloudLedger Organization
  Client A
    Microsoft Azure
      Tenant A
        Subscription 1
          Production
          Development
        Subscription 2
          Testing

  Client B
    Microsoft Azure
      Tenant B
        Subscription 3

  Client C
    AWS — future provider
    Google Cloud — future provider
```

The application must support:

- Multiple CloudLedger organizations.
- Multiple clients within each organization.
- Multiple cloud connections per client.
- Multiple Azure tenants.
- Multiple Azure subscriptions.
- Organization-wide consolidated dashboards.
- Client-specific dashboards.
- Subscription-specific views.
- Project-specific views.
- Environment-specific views.

Users must be able to switch context without logging out.

Every page must clearly communicate the currently selected scope.

Prevent all cross-organization data leakage.

Do not confuse a CloudLedger organization with an Azure Entra tenant.

## 9. Authentication and authorization

Implement complete authentication using Supabase Auth.

Support:

- Email and password registration.
- Login.
- Logout.
- Email verification.
- Password reset.
- Secure session management.
- Protected routes.
- User profile.
- Organization creation.
- Organization invitations.
- Organization switching.

Prepare and implement Microsoft OAuth support with documented external configuration requirements.

Microsoft application login and authorization to access Azure infrastructure are separate concerns.

Do not assume that logging in with a Microsoft account automatically grants Azure subscription access.

### Roles

**Owner**

- Full organization administration.
- Manage members and roles.
- Manage clients.
- Manage cloud connections.
- Access all organization data.

**Administrator**

- Manage clients and connections.
- Manage projects and environments.
- Manage application settings.
- Access organization dashboards.

**Cloud Engineer**

- View infrastructure.
- Trigger authorized synchronization.
- Investigate security findings.
- Manage operational recommendations and classifications.

**Finance**

- View costs, budgets and financial reports.
- Manage budgets and financial alert preferences.
- No access to cloud credentials.

**Security Analyst**

- View security findings and relevant infrastructure.
- Investigate and acknowledge findings.
- Access security reports.

**Viewer**

- Read-only access to permitted dashboards and resources.

Implement a clear permission matrix.

Support client-level access restrictions for organization members.

Enforce authorization in:

- Database RLS policies.
- Server-side application logic.
- API handlers.
- Server actions.

UI visibility alone is not authorization.

Prevent privilege escalation, unauthorized role changes and removal of the last organization owner.

## 10. Multi-cloud provider architecture

Azure is the only fully implemented real provider in V1.0.

However, design a provider-independent domain model and integration contract.

The core application must not depend directly on Azure-specific resource structures.

Define normalized provider contracts for capabilities such as:

- Connection validation.
- Account discovery.
- Subscription discovery.
- Resource discovery.
- Resource relationships.
- Cost retrieval.
- Metrics retrieval.
- Security recommendations.
- Operational recommendations.
- Activity events.
- Service health.

Support capability detection.

Not every cloud provider or subscription supports every capability.

The UI must gracefully handle:

- Unsupported capabilities.
- Missing permissions.
- Unavailable data.
- Partial synchronization.
- Provider-specific limitations.

Use normalized resource categories:

- Compute.
- Containers.
- Networking.
- Storage.
- Databases.
- Identity.
- Security.
- Monitoring.
- Application hosting.
- Messaging.
- AI services.
- Other.

Preserve original provider resource types and identifiers.

Support unknown resource types through generic inventory rendering.

Do not require custom code for every individual Azure resource type before it can appear in inventory.

Prepare documented extension points for:

- AWS.
- Google Cloud.
- DigitalOcean.
- Hetzner Cloud.
- Additional providers.

Do not implement fake provider integrations.

Display future providers as planned or coming later, without suggesting they are currently functional.

The core architecture should allow future providers to reuse:

- Authentication.
- Organizations.
- Clients.
- Inventory.
- Dashboards.
- Cost analysis.
- Security findings.
- Recommendations.
- Reporting.
- Notifications.
- Infrastructure visualization.

Document Azure Lighthouse as a possible future delegated-access integration, without making it a mandatory dependency.

## 11. Azure cloud connection experience

Connecting an Azure environment must be simple and understandable.

Build a guided connection wizard.

**Step 1 — Select client.** Choose an existing client or create a new one.

**Step 2 — Select provider.** Azure is available. Other providers are clearly marked as future integrations.

**Step 3 — Authentication method.** Implement a secure Azure service principal connection using:

- Tenant ID.
- Application / Client ID.
- Client Secret.
- Authorized subscription scope.

Provide a guided setup explaining how to create the required Microsoft Entra application and assign permissions.

Also implement a guided multi-tenant application consent and connection flow where supported by the chosen Microsoft Entra configuration.

The administrator should be able to connect their Azure environment without manually entering a list of resource IDs.

If application registration, tenant consent or RBAC assignment requires manual intervention, provide exact instructions.

Do not claim that OAuth consent automatically assigns Azure RBAC roles.

Do not require Global Administrator privileges unless a specific consent operation genuinely requires them.

**Step 4 — Validate connection.** Validate:

- Tenant.
- Authentication.
- Subscription access.
- Resource inventory permissions.
- Cost permissions.
- Monitoring permissions.
- Advisor permissions.
- Activity Log permissions.
- Security and health capabilities where supported.

Show clear results per capability.

**Step 5 — Discover subscriptions.** Discover accessible subscriptions automatically where supported. Allow the administrator to select subscriptions.

**Step 6 — Initial synchronization.** Start synchronization and show progress.

**Step 7 — Completion.** Show:

- Connected subscriptions.
- Discovered resources.
- Available capabilities.
- Missing permissions.
- Synchronization status.
- Link to the new dashboard.

### Azure permissions

Follow least privilege.

Use Reader and additional read-only roles only where necessary.

Cost Management Reader and monitoring permissions must be evaluated according to the subscription and API requirements.

Do not require Contributor or Owner access for CloudLedger's runtime integration.

Do not modify customer Azure infrastructure.

## 12. Cloud credential security

Cloud connection credentials are highly sensitive.

Implement:

- Server-side credential handling.
- Authenticated encryption at rest using a well-established cryptographic implementation.
- A server-side encryption key supplied through environment variables.
- Unique nonces and authentication tags.
- Encryption key versioning.
- Credential rotation support.
- Credential replacement and revocation workflow.
- Redaction of secrets from logs and errors.

Never return stored secrets through API responses.

Never store plaintext Azure client secrets in public tables.

Store encrypted credential material in a restricted private schema or equivalent secure server-only storage.

Keep public connection metadata separate from credential material.

Do not persist access tokens unless technically necessary.

Prefer short-lived tokens acquired server-side.

Do not invent a custom cryptographic algorithm.

Document production secret management and key rotation requirements for the future deployment phase.

## 13. Cloud synchronization engine

Implement a reliable synchronization engine.

Support:

- Initial full synchronization.
- Manual synchronization.
- Scheduled synchronization architecture.
- Incremental synchronization where supported.
- Resource inventory synchronization.
- Cost synchronization.
- Security and Advisor synchronization.
- Metrics synchronization.
- Activity Log synchronization.
- Connection health validation.

Synchronization must be:

- Idempotent.
- Tenant-aware.
- Retryable.
- Observable.
- Rate-limit aware.
- Paginated.
- Resistant to partial failures.

Implement:

- Persistent synchronization jobs.
- Job status.
- Progress tracking.
- Start and completion timestamps.
- Error summaries.
- Retry counters.
- Last successful synchronization.
- Per-capability synchronization status.
- Duplicate job prevention.
- Stale job recovery.
- Backoff and retry handling.
- Atomic job claiming or equivalent concurrency protection.

Use bounded batches and concurrency.

Do not implement synchronization as one fragile, long-running HTTP request.

Use a lightweight persistent job model and a locally runnable worker or processing mechanism.

Design the worker so it can later operate within low-cost hosting constraints.

Do not introduce Redis, Kafka, Kubernetes or a separate paid queue service.

Implement a local scheduled-job execution mechanism and a documented production scheduling interface.

Production scheduler activation is outside the current scope.

Preserve last known good data when synchronization fails.

Do not mark resources as deleted when inventory synchronization is incomplete or fails.

## 14. Global dashboard

Create an excellent executive and operational dashboard.

The global dashboard must answer:

- How many clients are managed?
- How many cloud connections exist?
- How many subscriptions are connected?
- How many resources are managed?
- What is the current cloud cost?
- Which clients have the highest costs?
- Which environments are most expensive?
- Are budgets being exceeded?
- Which security findings require attention?
- Which resources have operational issues?
- Which connections have stale data?
- What changed recently?
- Where are potential savings?

Include:

- KPI cards.
- Cost trends.
- Resource distribution.
- Client cost comparison.
- Environment breakdown.
- Security severity breakdown.
- Operational health summary.
- Recent infrastructure changes.
- Top recommendations.
- Recent synchronization activity.
- Prioritized action center.

Support filters by:

- Organization.
- Client.
- Provider.
- Subscription.
- Project.
- Environment.
- Date range.

Provide useful drill-down interactions.

Avoid decorative charts that do not communicate actionable information.

Every metric must have a clear definition.

Do not show fabricated values for missing provider data.

## 15. Client management

Implement complete client management.

Each client should have:

- Name.
- Description.
- Logo or initials.
- Contact information.
- Assigned team members.
- Cloud connections.
- Subscriptions.
- Projects.
- Environments.
- Tags.
- Budgets.
- Operational notes.

Provide:

- Client list.
- Client creation.
- Client editing.
- Client overview.
- Client archiving.
- Client-specific permissions.
- Client-specific reports.

Each client overview should show:

- Total resources.
- Connected subscriptions.
- Monthly cost.
- Budget utilization.
- Security findings.
- Operational health.
- Recommendations.
- Recent changes.
- Synchronization status.

Make switching between clients extremely easy.

## 16. Resource inventory

Implement a centralized cloud resource inventory.

Azure Resource Graph should be the primary discovery mechanism where appropriate.

Use additional read-only Azure APIs for supported resource types or information not available through Resource Graph.

Support any discoverable Azure resource type through generic normalization.

Do not claim that Resource Graph provides every data-plane object, secret, database record or internal service configuration.

The inventory must support:

- Search.
- Sorting.
- Pagination.
- Column selection.
- Advanced filtering.
- Saved views.
- CSV export.
- Resource detail pages.
- Native cloud portal links.

Resource information should include:

- Resource name.
- Provider.
- Original provider resource ID.
- Resource type.
- Normalized category.
- Client.
- Cloud tenant.
- Subscription.
- Resource group.
- Region.
- Project.
- Environment.
- Tags.
- Status where available.
- Cost where available.
- Security findings.
- Operational findings.
- First discovered date.
- Last synchronized date.

Provide specialized detail sections for important resource categories where supported. Examples:

- Virtual Machines.
- App Services.
- App Service Plans.
- Azure SQL Servers and Databases.
- Storage Accounts.
- Virtual Networks.
- Subnets.
- Network Security Groups.
- Public IP Addresses.
- Managed Disks.
- Key Vaults.
- Container Registries.
- AKS clusters.
- Managed Identities.
- Load Balancers.
- Private Endpoints.
- Log Analytics Workspaces.
- Application Insights.
- Azure Functions.

Unknown resource types must still display correctly.

## 17. Resource detail experience

Create a consistent resource detail page with sections or tabs:

- Overview.
- Configuration.
- Relationships.
- Costs.
- Security.
- Monitoring.
- Change History.
- Recommendations.

Include:

- Resource metadata.
- Relevant normalized properties.
- Original provider information where safe.
- Related resources.
- Applicable findings.
- Available metrics.
- Recent activity.
- Native portal link.

Clearly distinguish:

- Provider-reported information.
- CloudLedger-derived information.
- User-defined classifications.
- Estimated values.
- Unavailable data.

Do not display secrets or sensitive raw provider payloads.

## 18. Project and environment management

CloudLedger must allow administrators to organize infrastructure independently of native cloud structures.

Implement business projects.

A project may contain resources from:

- Multiple resource groups.
- Multiple subscriptions.
- Multiple cloud providers in the future.

Support environments:

- Production.
- Development.
- Testing.
- Staging.
- UAT.
- Custom environments.
- Unclassified.

Allow resource classification through:

- Manual assignment.
- Tag-based rules.
- Subscription-based rules.
- Resource group rules.
- Resource naming rules.

Define deterministic rule precedence.

Show whether classification was manual or automatic.

Never modify native cloud tags automatically.

Provide:

- Project overview.
- Environment overview.
- Cost per project.
- Cost per environment.
- Security findings per project.
- Infrastructure relationships.
- Unclassified resource detection.

## 19. Infrastructure maps

Implement interactive infrastructure visualization.

Use React Flow or a suitable equivalent.

Support views by:

- Client.
- Subscription.
- Resource group.
- Project.
- Environment.
- Individual resource.

Visualize relationships where reliably available. Examples:

- App Service to App Service Plan.
- Virtual Machine to Network Interface.
- Network Interface to Subnet.
- Subnet to Virtual Network.
- Network Security Group to Subnet.
- Network Security Group to Network Interface.
- Public IP to Network Interface or Load Balancer.
- Virtual Machine to Managed Disk.
- Private Endpoint to target resource.
- Managed Identity associations.
- AKS to associated infrastructure where discoverable.

Support:

- Zoom.
- Pan.
- Fit to view.
- Node selection.
- Resource detail side panel.
- Category filters.
- Search.
- Relationship highlighting.
- Grouped layouts.
- Expand and collapse.
- Full-screen mode.
- Export where practical.

Use recognizable cloud resource icons where licensing permits.

Distinguish verified relationships from inferred relationships and manually defined relationships.

Do not invent connections.

For example, an App Service and SQL Database existing in the same resource group does not prove that the application connects to that database.

Only display application dependencies when supported by trustworthy configuration, telemetry or explicit user-defined relationships.

Keep maps readable for large inventories through filtering and grouping.

## 20. FinOps and cost management

Implement a comprehensive cost management module.

Retrieve real cost information through Azure Cost Management APIs where authorized and supported.

Support:

- Daily costs.
- Monthly costs.
- Historical trends.
- Cost by client.
- Cost by subscription.
- Cost by resource group.
- Cost by resource.
- Cost by service.
- Cost by region.
- Cost by project.
- Cost by environment.

Provide:

- Current month cost.
- Previous month cost.
- Month-over-month change.
- Daily spending trend.
- Top cost contributors.
- Cost anomaly detection.
- End-of-month forecast.
- Potential savings.
- Budget utilization.

Forecasts must be clearly labeled as estimates.

Use understandable forecasting methods.

Handle:

- Missing cost permissions.
- Delayed billing data.
- Partial resource-level attribution.
- Credits.
- Refunds.
- Unsupported subscription types.
- Multiple currencies.

Never add amounts in different currencies without a valid conversion mechanism.

Do not display unavailable cost data as zero.

Keep cost data separate from resource inventory snapshots.

### Budgets

Implement CloudLedger-managed budgets at:

- Organization level.
- Client level.
- Subscription level.
- Project level.
- Environment level.

Support configurable thresholds such as:

- 50%.
- 80%.
- 90%.
- 100%.

Generate in-app alerts.

Implement budget history and status.

CloudLedger budgets are internal application budgets.

Do not create or modify Azure budgets automatically.

## 21. Security posture management

Implement a practical, read-only security posture module.

Use provider-reported security recommendations where available.

Also implement a deterministic CloudLedger security rule engine.

Examples of supported checks, where sufficient configuration data exists:

- Public network access enabled on sensitive resources.
- SQL firewall configurations allowing broad access.
- Storage accounts allowing public blob access.
- Insecure HTTP configuration.
- Outdated TLS configuration.
- Missing managed identity on applicable services.
- Public IP exposure.
- Network Security Group rules exposing sensitive management ports broadly.
- Missing diagnostic settings where verifiable.
- Missing required resource tags.
- Missing backup or recovery configuration where applicable.
- Potentially risky Key Vault network configuration.
- Missing security-related configuration on supported resources.

Do not treat every public endpoint or missing managed identity as a confirmed vulnerability.

Use appropriate severity and contextual explanation.

Each finding must contain:

- Title.
- Severity.
- Affected resource.
- Client.
- Subscription.
- Description.
- Evidence.
- Risk explanation.
- Recommended remediation.
- Native portal link.
- Source.
- Detection timestamp.
- Last observed timestamp.
- Status.

Severity levels:

- Critical.
- High.
- Medium.
- Low.
- Informational.

Finding lifecycle:

- Open.
- Acknowledged.
- In progress.
- Resolved.
- Accepted risk.
- False positive.

Support notes and audit history.

Findings should automatically update when verified resource configuration changes.

Do not resolve findings solely because synchronization failed or evidence is unavailable.

Security checks must support:

- Pass.
- Fail.
- Not applicable.
- Unknown.

If implementing a CloudLedger security score, document its calculation and assessment coverage.

Do not present it as an official Microsoft Secure Score.

Do not claim formal compliance certification or complete security coverage.

## 22. Cloud monitoring and operational health

Implement an operational monitoring module.

Use Azure Monitor APIs where supported.

Display relevant metrics for supported resource categories. Examples:

- CPU utilization.
- Memory utilization when available.
- Request count.
- HTTP error rates.
- Response times.
- Database utilization.
- Storage utilization.
- Availability.
- Resource health.

Provide:

- Healthy resources.
- Warning resources.
- Unhealthy resources.
- Unknown health.
- Resources without monitoring data.
- Stale metrics.
- Recent operational incidents.
- Provider service health information where accessible.

Allow time-range selection.

Use sensible aggregation and downsampling.

Do not attempt to recreate a full observability platform.

Do not ingest unrestricted raw application logs.

Do not install monitoring agents or enable paid Azure services.

If metrics require unavailable diagnostic configuration, agents or additional permissions, explain this in the UI.

Clearly distinguish provider health from CloudLedger synchronization health.

## 23. Change detection and configuration history

Implement infrastructure change tracking.

Detect:

- Newly discovered resources.
- Removed resources after verified complete synchronization.
- Configuration changes.
- Tag changes.
- Resource status changes.
- Project or environment classification changes.
- Security finding changes.

Use normalized configuration snapshots and deterministic comparisons.

Avoid false changes caused by:

- Property ordering.
- Volatile timestamps.
- Temporary provider metadata.
- Incomplete responses.

Where authorized, integrate Azure Activity Logs.

Display:

- What changed.
- Affected resource.
- Previous value.
- New value.
- Detection time.
- Provider event time where available.
- Actor where reliably available.
- Source.

Do not invent actor identities.

Provide:

- Global change timeline.
- Client change history.
- Resource change history.
- Filters.
- Before-and-after comparison.
- Change detail drawer or page.

Use bounded retention and avoid storing unnecessary full provider payloads.

Never retain secrets in configuration snapshots.

## 24. Recommendation engine and action center

Create a unified recommendation and action center.

Combine:

- Azure Advisor recommendations.
- CloudLedger security rules.
- Cost optimization rules.
- Operational recommendations.
- Governance recommendations.

Examples:

- Unattached managed disks.
- Unused public IP addresses where verifiable.
- Underutilized compute resources.
- Potentially oversized hosting plans.
- Missing ownership tags.
- Missing environment classification.
- Missing budget configuration.
- Stale cloud connections.
- Resources without available monitoring.
- Security configuration improvements.

Only classify a resource as underutilized when sufficient metrics support that conclusion.

Each recommendation should include:

- Category.
- Priority.
- Resource.
- Client.
- Explanation.
- Evidence.
- Recommended action.
- Estimated savings where supported.
- Confidence or data limitations.
- Source.
- Status.

Support:

- Acknowledge.
- Assign.
- Dismiss.
- Accept risk where appropriate.
- Add notes.
- Mark completed.
- Re-evaluate after synchronization.

Deduplicate overlapping provider and CloudLedger recommendations where possible.

Provide a consolidated action center answering which issues should be investigated first across all managed clients.

Do not automatically remediate resources.

## 25. Governance and tag management

Implement a governance overview.

Support configurable required tags. Examples:

- Owner.
- Environment.
- Project.
- CostCenter.
- Application.

Provide:

- Tag coverage.
- Missing tags.
- Unclassified resources.
- Resource ownership overview.
- Environment classification coverage.
- Budget coverage.
- Governance findings.
- Client-level governance summary.

Allow organization-level and client-level governance policies.

These are CloudLedger assessment policies, not Azure Policy assignments.

Do not modify provider-side policies or tags.

## 26. Reporting and exports

Implement useful management reports.

Report types:

- Executive Cloud Overview.
- Client Infrastructure Report.
- Monthly Cost Report.
- Security Posture Report.
- Operational Health Report.
- Infrastructure Change Report.
- Optimization Recommendations Report.
- Governance Report.

Support:

- Organization scope.
- Client scope.
- Subscription scope.
- Project scope.
- Environment scope.
- Date range.
- Preview.
- CSV export for relevant datasets.
- Print-friendly PDF-ready reports.

Use a lightweight PDF generation solution if necessary.

Reports must be professionally formatted and suitable for sharing with clients.

Include:

- Report title.
- Client or organization.
- Date range.
- Generation timestamp.
- Executive summary.
- Relevant metrics.
- Charts or tables.
- Findings.
- Recommendations.
- Data freshness.
- Data limitations.

Enforce authorization during report generation.

Do not leak another client's data through exports.

Do not include credentials or sensitive raw provider configurations.

## 27. Notifications and alerts

Implement a complete in-app notification center.

Notification categories:

- Budget threshold exceeded.
- Cost anomaly.
- New high-priority security finding.
- Resource health issue.
- Failed synchronization.
- Expiring cloud connection credentials where expiry is known.
- Infrastructure change.
- New recommendation.

Support:

- Read and unread state.
- Notification preferences.
- Severity.
- Client scope.
- Related resource links.
- Deduplication.
- Notification history.

Prepare a provider-independent email delivery interface and email templates.

Use a local development transport or safe email preview mechanism.

Do not require a paid email service.

Production email provider configuration and scheduled delivery will be completed during deployment.

## 28. Audit logging

Implement application-level audit logging.

Track relevant actions:

- Organization creation.
- Client creation and updates.
- Member invitations.
- Role changes.
- Cloud connection creation.
- Credential replacement.
- Connection removal.
- Synchronization triggers.
- Budget changes.
- Security finding status changes.
- Recommendation status changes.
- Report generation.
- Settings changes.

Audit records should include:

- Organization.
- Actor.
- Action.
- Target type.
- Target ID.
- Timestamp.
- Safe metadata.

Audit logs must not contain secrets.

Normal users must not be able to modify or delete audit records.

Separate CloudLedger audit events from provider activity events.

## 29. Public marketing landing page — mandatory

CloudLedger is both a practical SaaS product and a professional software engineering portfolio project.

Create an exceptional public product landing page.

The root route `/` must be a publicly accessible marketing landing page, not a login screen or an authenticated dashboard.

The landing page must be accessible without:

- Registration.
- Authentication.
- Azure connection.
- Payment.
- Credit card.

The landing page should communicate the product's purpose and value within the first few seconds.

### Navigation

Include:

- CloudLedger logo.
- Features.
- How It Works.
- Security.
- Supported Providers.
- GitHub.
- Sign In.
- Explore Live Demo.

Provide responsive desktop and mobile navigation.

### Hero section

Use the primary headline: **Your entire cloud estate. One clear view.**

Suggested supporting copy: "Manage cloud infrastructure, costs, security and operational insights across multiple clients from one unified platform."

Primary CTA: **Explore Live Demo**

Secondary CTA: **Get Started**

Additional supporting text: "No registration required to explore the demo."

Include a visually impressive preview of the actual CloudLedger dashboard.

Use real screenshots or rendered application previews containing synthetic data.

Do not use unrelated stock images or generic dashboard mockups.

### Problem and solution section

Explain:

- Managing multiple clients requires switching between cloud portals.
- Cloud information is distributed across different tools.
- Administrators need a consolidated operational overview.
- CloudLedger brings infrastructure, costs, security and recommendations together.

### Feature showcase

Present:

- Multi-client management.
- Multi-cloud architecture.
- Resource inventory.
- Interactive infrastructure maps.
- FinOps and budget management.
- Security posture.
- Operational monitoring.
- Configuration change tracking.
- Actionable recommendations.
- Governance.
- Management reports.

Use actual product screenshots and meaningful visual previews.

### How it works

Explain the product in three simple steps:

1. Connect your cloud environment.
2. Discover and synchronize infrastructure.
3. Monitor, analyze and prioritize actions.

### Supported providers

Clearly show:

- Microsoft Azure — implemented integration, subject to live validation.
- Amazon AWS — planned.
- Google Cloud — planned.
- DigitalOcean — planned.
- Hetzner Cloud — planned.

Do not claim future providers are already supported.

### Infrastructure visualization showcase

Include an actual interactive or screenshot-based infrastructure map preview using synthetic data.

Demonstrate how resources and relationships can be understood visually.

### Security section

Explain:

- Read-only cloud access.
- Least-privilege permissions.
- Encrypted credentials.
- Tenant isolation.
- Role-based access control.
- Audit logging.

Avoid unsupported security certifications or guarantees.

### Target audience section

Explain practical use cases for:

- Cloud administrators.
- MSPs.
- DevOps teams.
- IT consulting companies.
- FinOps teams.
- Security teams.

### Open-source and engineering section

Include a professional section explaining the technical implementation:

- Next.js.
- React.
- TypeScript.
- Supabase PostgreSQL.
- Microsoft Azure APIs.
- Multi-tenant architecture.
- Provider abstraction.
- Automated testing.
- GitHub Actions.

Include links to:

- Public GitHub repository.
- Project documentation.
- Architecture documentation.

Make this section particularly useful for recruiters and technical interviewers.

Do not turn the entire marketing page into a developer résumé.

### Final CTA

Provide a strong final call to action: **Explore CloudLedger**

With buttons:

- Explore Live Demo.
- Create Account.
- View Source Code.

### Footer

Include:

- Product navigation.
- Documentation.
- GitHub.
- Privacy information.
- Security information.
- Supported provider status.
- Copyright and license information.

Do not invent customer testimonials, customer logos, usage statistics or commercial success claims.

### SEO and metadata

Implement:

- Page title.
- Meta description.
- Open Graph metadata.
- Social sharing preview.
- Favicon.
- Canonical URL configuration.
- Sitemap.
- Robots configuration.
- Semantic headings.
- Accessible page structure.

Use environment-based application URL configuration for future deployment.

Do not configure actual production hosting.

### Landing page quality

The landing page must:

- Be visually polished.
- Look like a genuine SaaS product.
- Load quickly.
- Be responsive.
- Support light and dark themes.
- Use consistent CloudLedger branding.
- Avoid excessive animations.
- Avoid generic AI-generated design patterns.
- Provide clear navigation into the public demo.

## 30. Public interactive recruiter demo — mandatory

The public demo is a critical product requirement.

A recruiter, hiring manager or potential customer must be able to open the landing page, click Explore Live Demo, and immediately enter a fully interactive CloudLedger experience.

Do not require:

- Account registration.
- Email verification.
- Login credentials.
- Azure credentials.
- Supabase credentials.
- Credit card.
- Manual setup.

### Public demo route

Provide a dedicated public route: `/demo`

Use the same application design system, layout and reusable feature components as the authenticated application.

Do not create a simplified fake dashboard that is unrelated to the actual product.

The public demo should showcase the real CloudLedger application experience using deterministic synthetic data.

### Demo dataset

Create a coherent, realistic synthetic cloud estate.

Suggested fictional clients:

- Northstar Technologies.
- Meridian Commerce.
- Horizon Digital.

Include multiple Azure subscriptions and environments.

Suggested dataset size:

- 3 fictional client companies.
- 5–6 subscriptions.
- Approximately 80–150 resources.
- 60–90 days of cost history.
- Multiple business projects.
- Production, development, staging and testing environments.
- Realistic security findings.
- Operational health events.
- Infrastructure configuration changes.
- Cost optimization recommendations.
- Governance findings.
- Budgets.
- Notifications.
- Audit history.

Include representative resources:

- Virtual Machines.
- App Services.
- App Service Plans.
- Azure SQL Servers and Databases.
- Storage Accounts.
- Virtual Networks.
- Subnets.
- Network Security Groups.
- Managed Identities.
- Public IP Addresses.
- Managed Disks.
- Key Vaults.
- Private Endpoints.
- AKS clusters.
- Application Insights.
- Log Analytics Workspaces.

Create consistent relationships between resources.

Cost records, security findings, metrics, recommendations and configuration changes must reference appropriate resources.

Use realistic values rather than random unrelated numbers.

All fictional data must be clearly identified as synthetic demonstration data.

### Demo navigation

The public demo must allow visitors to explore:

- Global Dashboard.
- Clients.
- Client dashboards.
- Resource Inventory.
- Resource Details.
- Projects and Environments.
- Infrastructure Maps.
- Cost Management.
- Budgets.
- Security Posture.
- Monitoring.
- Change History.
- Recommendations.
- Governance.
- Reports.
- Notifications.
- Representative settings and role permissions.

Support actual interactions:

- Client switching.
- Subscription filtering.
- Date-range selection.
- Searching resources.
- Sorting and filtering tables.
- Opening resource details.
- Exploring infrastructure maps.
- Reviewing findings.
- Viewing recommendations.
- Viewing and exporting safe synthetic reports.
- Switching themes.
- Responsive navigation.

The public demo must not consist of screenshots only.

### Safe interactive actions

Where useful, allow temporary simulated interactions such as:

- Acknowledging a security finding.
- Changing a budget threshold.
- Updating a recommendation status.
- Changing filters.
- Marking a notification as read.

Use isolated browser-local state or another safe ephemeral mechanism.

Public demo actions must never modify shared real application data.

Provide a Reset Demo action.

### Demo security

Prefer deterministic fixtures and browser-local state for the unauthenticated public demo.

Avoid creating persistent anonymous database accounts or workspaces for every public visitor unless there is a compelling, documented reason.

The public demo must:

- Never access real customer data.
- Never access real Azure credentials.
- Never call privileged cloud APIs.
- Never start real synchronization jobs.
- Never send emails.
- Never modify real database records.
- Never expose a shared privileged account.
- Never consume significant cloud resources per visitor.

Reuse real application components through a clearly separated demo data source.

Do not implement a second independent application solely for the demo.

### Demo indicators

Display a persistent, unobtrusive indicator: "Demo Mode — Synthetic Data"

Provide:

- Back to Home.
- View Source Code.
- Reset Demo.
- Create Account.

Make it impossible to confuse synthetic demo data with real cloud data.

### Recruiter experience

The demo should demonstrate the engineering quality of the project without requiring technical knowledge of Azure.

Provide an optional short guided product tour. Suggested tour:

1. Global dashboard.
2. Multi-client management.
3. Resource inventory.
4. Infrastructure map.
5. Cost intelligence.
6. Security findings.
7. Change history.
8. Recommendations and reports.

Allow visitors to skip the tour.

The demo should make the following engineering capabilities apparent:

- Modern frontend architecture.
- Complex data visualization.
- Advanced data tables.
- Multi-tenant SaaS design.
- Cloud integration architecture.
- Authentication and authorization design.
- Security engineering.
- Responsive design.
- Automated testing.
- Maintainable software architecture.

## 31. Connected mode and authenticated demo workspaces

CloudLedger must distinguish between:

1. Public unauthenticated demo.
2. Authenticated demo workspace.
3. Real connected cloud workspace.

### Authenticated demo workspace

Registered users should be able to explore CloudLedger with synthetic data before connecting Azure.

Use isolated demo workspaces or another secure isolation strategy.

Authenticated demo users may explore additional application workflows without modifying real cloud data.

Provide a safe demo reset mechanism that affects only their demo workspace.

Do not provide a publicly shared privileged account.

### Connected Mode

Use real provider integrations.

Show actual synchronized data.

Clearly display:

- Connection status.
- Data source.
- Last synchronization.
- Missing capabilities.
- Missing permissions.
- Data freshness.

Do not silently substitute demo data when real Azure requests fail.

Never mix demo data with real connected cloud data.

## 32. Database design

Design a normalized PostgreSQL schema with appropriate indexes, constraints and relationships.

Expected domain entities include, but are not limited to:

- profiles
- organizations
- organization_members
- organization_invitations
- clients
- client_members
- cloud_connections
- cloud_accounts
- cloud_subscriptions
- projects
- environments
- classification_rules
- resources
- resource_relationships
- resource_snapshots
- resource_changes
- cost_records
- budgets
- budget_alerts
- security_findings
- security_finding_history
- recommendations
- recommendation_history
- metric_records
- health_events
- provider_activity_events
- governance_policies
- notifications
- notification_preferences
- sync_jobs
- sync_job_events
- audit_logs
- report_metadata

Use a private schema for sensitive internal data, including encrypted credential material.

This list is a domain model guideline, not a requirement to create unnecessary tables.

Choose the simplest schema that satisfies the complete functional requirements.

Database requirements:

- UUID primary keys where appropriate.
- Foreign keys.
- Unique constraints.
- Check constraints.
- Organization and client isolation.
- Appropriate indexes.
- UTC timestamps.
- Efficient pagination.
- Safe deletion and archival behavior.
- Idempotent synchronization.
- Explicit data retention rules.

Use composite constraints or equivalent mechanisms to prevent cross-tenant references where appropriate.

Use SQL migrations as the source of truth.

Do not make undocumented schema changes through the Supabase Dashboard.

Generate TypeScript database types from the schema.

## 33. Database security and RLS

Security is a critical acceptance criterion.

Every tenant-scoped table must have appropriate RLS policies.

Because automatic API grants are disabled, explicitly grant only necessary privileges.

Requirements:

- Anonymous users cannot access private application data.
- Public demo visitors cannot access real database records.
- Authenticated users can access only authorized organizations.
- Client-level restrictions are enforced.
- Cross-tenant resource IDs cannot be used to bypass isolation.
- Finance users cannot access credentials.
- Viewers cannot perform unauthorized writes.
- Members cannot elevate their own roles.
- Users cannot insert records into unrelated organizations.
- Users cannot change ownership fields to bypass policies.
- Audit logs cannot be arbitrarily modified.
- Private schemas are not exposed through the public Data API.

Use secure database functions only when necessary.

For SECURITY DEFINER functions:

- Use a safe search_path.
- Validate authorization explicitly.
- Restrict execution privileges.
- Avoid recursive or unsafe RLS behavior.

Prefer user-scoped Supabase clients for normal application operations.

Use privileged server-side credentials only for justified background processing and administrative operations.

Every privileged operation must explicitly validate its organization and client scope.

Implement automated tests using at least two independent organizations and multiple roles.

Prove that unauthorized cross-tenant reads and writes fail.

Do not consider security implementation complete without these tests.

## 34. UI/UX design — highest priority

The user experience is one of CloudLedger's most important differentiators.

Create a polished, modern, professional enterprise SaaS interface.

The application should feel like a real commercial product, not a generic admin template or AI-generated prototype.

Take inspiration from the clarity of modern cloud management, analytics and developer platforms without copying their branding.

### Design principles

- Extremely intuitive.
- Clean information hierarchy.
- Consistent navigation.
- Minimal visual noise.
- Professional typography.
- Balanced whitespace.
- Clear status indicators.
- Accessible colors.
- Consistent components.
- Fast interactions.
- Meaningful empty states.
- Helpful onboarding.
- Progressive disclosure of advanced information.

An administrator should be able to use the application without extensive training.

Avoid:

- Excessive gradients.
- Excessive rounded cards.
- Decorative visual clutter.
- Unnecessary animations.
- Too many competing colors.
- Giant headings that waste dashboard space.
- Overcrowded charts.
- Excessive nesting of menus.
- Placeholder buttons.
- Non-functional controls.

### Visual identity

Create an original CloudLedger identity.

Use a restrained enterprise visual system. Suggested direction:

- Deep navy or slate neutrals.
- Blue or indigo primary accent.
- Green for healthy and successful states.
- Amber for warnings.
- Red for critical findings.
- Muted neutral colors for secondary information.

Support light and dark themes.

Use accessible contrast and semantic color tokens.

Create a simple original CloudLedger logo and favicon using SVG or equivalent lightweight assets.

Maintain consistent branding across:

- Public landing page.
- Public demo.
- Authentication pages.
- Authenticated application.
- Reports.
- Documentation screenshots.

### Application shell

Use a collapsible left sidebar. Suggested navigation:

**Overview** — Dashboard; Action Center.

**Cloud Estate** — Clients; Cloud Connections; Resource Inventory; Projects & Environments; Infrastructure Maps.

**Intelligence** — Cost Management; Security; Monitoring; Change History; Recommendations; Governance.

**Management** — Reports; Notifications; Audit Log; Settings.

Group navigation logically.

Adapt visible navigation to permissions.

Provide:

- Organization switcher.
- Client scope switcher.
- Breadcrumbs.
- Global search.
- Notification indicator.
- Synchronization status.
- User menu.
- Theme switcher.

Implement a global search or command palette with keyboard navigation.

### Dashboard experience

Dashboard cards and charts must support meaningful drill-down.

Users should reach important details in as few interactions as reasonably possible.

Make it easy to answer:

- What is wrong?
- Where is it?
- Why does it matter?
- What should I do next?

### Data tables

Implement reusable professional data tables with:

- Search.
- Sorting.
- Pagination.
- Filters.
- Column visibility.
- Saved views where required.
- Export.
- Status indicators.
- Responsive behavior.
- Loading skeletons.
- Empty states.
- Error states.

### Responsive design

Optimize primarily for desktop administrators.

Also provide usable tablet and mobile layouts.

Complex infrastructure maps and tables may use appropriate scrolling or simplified mobile views.

Do not simply shrink the desktop UI.

### Accessibility

Follow WCAG 2.2 AA principles where practical.

Include:

- Keyboard navigation.
- Visible focus indicators.
- Accessible form labels.
- Accessible dialogs.
- Semantic HTML.
- Screen reader-friendly controls.
- Reduced motion support.
- Non-color-only status indicators.

## 35. Onboarding experience

Implement a guided first-run experience.

After registration, users should be able to:

1. Create an organization.
2. Choose an organization type.
3. Create their first client.
4. Connect Azure or explore an authenticated Demo Mode.
5. Review discovered subscriptions.
6. Synchronize resources.
7. Open their dashboard.

Provide contextual guidance.

Do not force users to understand every Azure authentication detail before exploring the product.

Provide a clear connection setup guide for administrators who want to connect real infrastructure.

Show useful next actions when no resources exist.

Public demo visitors must be able to bypass registration and onboarding entirely.

## 36. Settings and administration

Implement a complete settings experience.

Include:

- User profile.
- Account settings.
- Organization settings.
- Organization members.
- Invitations.
- Role management.
- Client access management.
- Cloud connection management.
- Synchronization preferences.
- Notification preferences.
- Governance configuration.
- Data retention settings where appropriate.
- Theme preferences.
- Default currency and timezone preferences.
- Credential replacement and connection removal.

Ensure every settings action is appropriately authorized.

Use confirmation dialogs for destructive internal application actions.

Removing a CloudLedger cloud connection must not delete or modify resources in the actual cloud provider.

## 37. Performance and low-cost engineering

CloudLedger will later be hosted using free or very low-cost infrastructure.

Design accordingly from the beginning.

Requirements:

- Efficient database queries.
- Appropriate indexes.
- Server-side pagination.
- Bounded synchronization batches.
- Selective API requests.
- Controlled concurrency.
- Cached or precomputed dashboard aggregates where justified.
- Minimal client bundle size.
- Lazy loading of heavy visualization components.
- Reasonable metrics retention.
- Configurable synchronization frequency.
- Data deduplication.
- Avoid unnecessary cloud API polling.
- Efficient public demo delivery.
- Static or cached public landing page where appropriate.

Use normalized summaries instead of storing unlimited raw telemetry.

Avoid expensive background processing.

Do not implement an unrestricted log ingestion platform.

Do not require:

- Redis.
- Kafka.
- Elasticsearch.
- Kubernetes.
- Dedicated paid workers.
- Paid AI APIs.
- Paid observability services.
- Paid component libraries.

Implement deterministic rules and analytics without requiring an LLM API.

Document scaling limits and trade-offs.

Do not promise that free-tier infrastructure can support unlimited organizations or resources.

Do not select or activate production hosting during this task.

## 38. Error handling and observability

Implement consistent error handling.

Handle:

- Invalid cloud credentials.
- Expired credentials.
- Missing Azure permissions.
- API throttling.
- Network failures.
- Partial synchronization.
- Database errors.
- Unsupported resource types.
- Missing cost data.
- Missing metrics.
- Unauthorized access.
- Invalid input.

Provide understandable messages to administrators.

Use structured server-side logging.

Include correlation identifiers where useful.

Redact sensitive values.

Provide retry options for recoverable errors.

Avoid exposing internal stack traces to users.

Implement connection diagnostics and synchronization history.

## 39. Environment variables

Create a documented `.env.example`.

Include only placeholders and safe example values.

Expected configuration includes:

- NEXT_PUBLIC_SUPABASE_URL
- NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
- SUPABASE_SECRET_KEY, only if needed
- Application URL
- Credential encryption key
- Encryption key version
- Optional Microsoft OAuth configuration
- Optional Azure multi-tenant application configuration
- Optional local worker configuration
- Optional email transport configuration

Use clear environment variable validation.

Separate browser-safe configuration from server-only configuration.

Create `.gitignore` before storing secrets or making commits.

Exclude:

- `.env`
- `.env.local`
- Environment-specific secret files.
- Supabase temporary files.
- Local credential files.
- Local MCP configuration containing private project details.
- Test artifacts containing sensitive information.

Use local Supabase-generated credentials for local development where appropriate.

If real remote Supabase keys are required and unavailable, request the user to configure them locally.

Never ask the user to paste secret keys into a chat prompt.

## 40. Testing strategy

Testing is mandatory.

Do not implement features and postpone all tests until the end.

### Unit tests

Cover:

- Provider normalization.
- Resource categorization.
- Classification rules.
- Cost calculations.
- Forecast calculations.
- Budget thresholds.
- Security rule evaluation.
- Recommendation deduplication.
- Configuration comparison.
- Permission evaluation.
- Credential encryption and decryption.
- Input validation.
- Demo dataset consistency.

### Integration tests

Cover:

- Authentication.
- Organization management.
- Client management.
- Database migrations.
- RLS.
- Explicit SQL grants.
- Cross-tenant isolation.
- Role permissions.
- Client-level access.
- Resource synchronization.
- Job processing.
- Idempotency.
- Partial synchronization.
- Failed synchronization.
- Cost ingestion.
- Finding lifecycle.
- Notification deduplication.
- Audit logging.
- Report authorization.
- Demo and real data isolation.

Use local Supabase with Docker.

### Azure provider tests

Use realistic sanitized fixtures and mocked Azure API responses.

Test:

- Authentication failures.
- Subscription discovery.
- Resource Graph pagination.
- Unknown resource types.
- Resource normalization.
- Relationship extraction.
- Missing permissions.
- Rate limiting.
- Cost API failures.
- Missing metrics.
- Activity Log processing.
- Partial provider responses.

Do not claim real Azure integration has been validated until live testing is completed.

### Playwright E2E tests

Cover critical user journeys:

- Public landing page navigation.
- Explore Live Demo CTA.
- Demo access without registration.
- Demo navigation.
- Demo client switching.
- Demo filters and resource details.
- Demo infrastructure map.
- Demo report preview.
- Demo reset.
- Demo isolation from real application data.
- Registration and login.
- Organization creation.
- Client creation.
- Authenticated Demo Mode onboarding.
- Organization switching.
- Client switching.
- Dashboard filters.
- Resource inventory.
- Resource details.
- Infrastructure map interactions.
- Cost management.
- Budget creation.
- Security finding investigation.
- Recommendation management.
- Change history.
- Report generation.
- Notification management.
- Role restrictions.
- Settings.
- Light and dark themes.
- Responsive navigation.

Use isolated test data.

Avoid flaky timing-based assertions.

Capture screenshots of important application pages for UI review.

Do not include real credentials or real customer infrastructure in test screenshots.

## 41. Visual quality assurance

Use Playwright or available browser tools to inspect the running application.

Review actual rendered pages.

Do not rely only on code inspection.

Verify at representative viewport sizes:

- Desktop 1440px.
- Laptop 1280px.
- Tablet 768px.
- Mobile 390px.

Inspect:

- Public landing page.
- Public interactive demo.
- Dashboard.
- Clients.
- Connection wizard.
- Resource inventory.
- Resource details.
- Infrastructure maps.
- Cost management.
- Security.
- Monitoring.
- Change history.
- Recommendations.
- Reports.
- Settings.
- Authentication.
- Onboarding.

Check:

- Alignment.
- Spacing.
- Typography.
- Overflow.
- Responsive behavior.
- Chart readability.
- Dark mode.
- Empty states.
- Loading states.
- Error states.
- Keyboard interactions.
- Navigation consistency.
- CTA functionality.

Fix visual defects before considering implementation complete.

Ensure all visible controls perform their advertised functionality.

Generate high-quality screenshots of the completed application using synthetic data.

Use those screenshots on the public landing page and GitHub README where appropriate.

## 42. GitHub Actions CI

Implement automated CI for pull requests and pushes to main.

Include appropriate checks for:

- Dependency installation.
- Formatting.
- ESLint.
- TypeScript type checking.
- Unit tests.
- Application build.
- Local database migration validation.
- Database and RLS tests.
- Integration tests.
- Playwright E2E tests.
- Secret scanning.
- Dependency vulnerability scanning.

Use reasonable caching and timeouts.

Use minimal GitHub Actions permissions.

Do not expose secrets to untrusted pull request workflows.

Do not use production credentials in CI.

Do not configure automatic production deployment.

Do not automatically push migrations to the remote Supabase database from untrusted branches.

Ensure CI is practical for a public repository and avoids unnecessary paid services.

## 43. Documentation and portfolio presentation

Create professional documentation.

### README.md

The README is a critical portfolio artifact.

Include:

- CloudLedger logo.
- Product overview.
- Business problem.
- Main features.
- Actual application screenshots.
- Landing page screenshot.
- Dashboard screenshot.
- Infrastructure map screenshot.
- FinOps screenshot.
- Security screenshot.
- Architecture overview.
- Technology stack.
- Multi-tenant architecture.
- Multi-cloud provider architecture.
- Local setup.
- Public Demo Mode instructions.
- Azure integration overview.
- Testing commands.
- CI status.
- Security principles.
- Current limitations.
- Future provider support.
- License.

Add a live demo URL only after a real deployment exists.

Do not invent a hosted URL.

Make the README understandable to both recruiters and senior technical reviewers.

### Additional documentation

Create:

- `docs/ARCHITECTURE.md`
- `docs/DATABASE.md`
- `docs/SECURITY.md`
- `docs/AZURE_CONNECTION_GUIDE.md`
- `docs/CLOUD_PROVIDER_EXTENSION_GUIDE.md`
- `docs/LOCAL_DEVELOPMENT.md`
- `docs/TESTING.md`
- `docs/MANUAL_TESTING.md`
- `docs/ROLE_PERMISSIONS.md`
- `docs/SYNCHRONIZATION.md`
- `docs/COST_MANAGEMENT.md`
- `docs/DEMO_MODE.md`
- `docs/DEPLOYMENT_READINESS.md`
- `docs/KNOWN_LIMITATIONS.md`

Include Mermaid diagrams where helpful.

Document:

- Application architecture.
- Multi-tenant data model.
- Cloud provider abstraction.
- Azure connection flow.
- Credential handling.
- Synchronization lifecycle.
- Authorization model.
- Database relationships.
- Public demo isolation.
- Important engineering trade-offs.

Create a comprehensive manual testing checklist.

Prepare a specific live Azure integration test plan for the next phase.

### Portfolio summary

Include a concise technical project summary suitable for later use in a CV or LinkedIn portfolio.

Describe only implemented functionality.

Clearly distinguish fixture-tested Azure functionality from live-validated Azure functionality.

Do not fabricate usage statistics, commercial customers or production adoption.

## 44. Implementation milestones

Use the following internal milestones. All milestones belong to the same V1.0 release.

**Milestone 0 — Foundation:** environment preflight; repository setup; technology initialization; design system; application shell; CI baseline; local Supabase setup.

**Milestone 1 — Identity and tenancy:** authentication; organizations; membership; roles; clients; client permissions; RLS; security tests.

**Milestone 2 — Cloud integration foundation:** provider contracts; Azure authentication; connection wizard; credential encryption; subscription discovery; synchronization engine.

**Milestone 3 — Infrastructure management:** resource inventory; resource details; projects; environments; classification; infrastructure maps.

**Milestone 4 — Cloud intelligence:** cost management; budgets; security posture; monitoring; change detection; recommendations; governance; Action Center.

**Milestone 5 — Management experience:** global dashboard; client dashboards; reports; notifications; audit logs; settings; onboarding; Authenticated Demo Mode.

**Milestone 6 — Public product experience:** public marketing landing page; public interactive recruiter demo; realistic synthetic dataset; optional guided demo tour; public demo isolation; product screenshots; SEO and metadata; portfolio presentation.

**Milestone 7 — Quality and hardening:** automated tests; security review; performance review; visual QA; accessibility review; documentation; CI validation; local release candidate.

Maintain a progress tracker in the repository.

Update it as milestones are completed.

Do not stop after any individual milestone unless blocked by an essential user action.

If context limits or session interruptions occur, persist the current implementation state, remaining work, test results and next actions in the repository.

Resume from that state without repeating completed work.

## 45. Remote Supabase database policy

The remote Supabase project is a development environment.

Use local Supabase first.

Before applying remote migrations:

1. Verify the linked project reference.
2. Confirm all migrations pass locally.
3. Confirm database and RLS tests pass.
4. Inspect the migration plan.
5. Check for destructive operations.
6. Request approval before destructive or irreversible changes.

Non-destructive, validated development migrations may be applied to the prepared cloudledger-dev project.

Never execute a remote database reset.

Never weaken database security to resolve test failures.

Never upload synthetic demo data into an unrelated organization.

Keep remote development data and local test data clearly separated.

The unauthenticated public demo should not require persistent database writes.

## 46. Security review before completion

Perform a dedicated security review.

Check for:

- Cross-tenant data leakage.
- Insecure direct object references.
- Missing authorization.
- Privilege escalation.
- Unsafe service-role usage.
- Exposed environment variables.
- Unencrypted credentials.
- Sensitive logging.
- SQL injection.
- XSS.
- CSRF where applicable.
- Open redirects.
- Unsafe OAuth state handling.
- Server-side request forgery.
- Unvalidated provider URLs.
- Unsafe report exports.
- Spreadsheet formula injection in CSV exports.
- Missing input validation.
- Unrestricted synchronization requests.
- Abuse of public Demo Mode.
- Public demo access to authenticated APIs.
- Dependency vulnerabilities.
- Secrets in Git history.

Use official cloud API endpoints or strictly validated provider endpoints.

Do not allow arbitrary user-controlled URLs to be fetched by privileged backend services.

Implement reasonable rate limiting and abuse protection for sensitive operations.

Document residual risks honestly.

Fix critical and high-severity application security issues before completion.

## 47. Definition of done

The pre-deployment CloudLedger V1.0 release candidate is complete only when:

- The application runs locally.
- The public GitHub repository exists.
- The codebase is organized and documented.
- The database schema is version-controlled.
- Authentication works.
- Multi-tenant isolation is tested.
- Client-level access restrictions are tested.
- Role-based authorization works.
- Azure connection flows are implemented.
- Azure API integrations are implemented and tested against realistic fixtures.
- Synchronization works with supported test data.
- Resource inventory is functional.
- Infrastructure maps are functional.
- Cost management is functional.
- Security posture is functional.
- Monitoring is functional.
- Change history is functional.
- Recommendations are functional.
- Governance is functional.
- Action Center is functional.
- Reporting is functional.
- Notifications are functional.
- Audit logging is functional.
- Authenticated Demo Mode is fully usable.
- Public marketing landing page is complete.
- Public interactive demo is accessible without registration.
- Public demo uses the real application design and reusable components.
- Public demo data is clearly labeled and isolated.
- Public demo visitors cannot access real cloud data.
- Landing page CTAs work.
- GitHub and documentation links work.
- Product screenshots reflect the actual application.
- UI is polished and responsive.
- Light and dark themes work.
- Unit tests pass.
- Integration tests pass.
- RLS tests pass.
- E2E tests pass.
- Type checking passes.
- Linting passes.
- Production build succeeds locally.
- CI checks pass or any external blocker is explicitly documented.
- No credentials are committed.
- No critical security issues remain.
- Documentation is complete.
- The application is ready for live Azure integration testing.

Do not claim that the product is production-ready solely because local tests pass.

Real Azure validation and deployment validation are separate release gates.

## 48. Strict out-of-scope requirements

Do not perform production hosting or deployment during this task.

Do not:

- Deploy to Vercel.
- Configure production hosting.
- Purchase a domain.
- Create a production Supabase project.
- Activate paid services.
- Configure production email delivery.
- Activate production scheduled jobs.
- Create paid Azure resources.
- Modify existing Azure resources.
- Connect to the user's existing CloudOps Lab without explicit approval.
- Implement real AWS or Google Cloud integrations.
- Add billing or payment processing.
- Add paid AI services.
- Introduce unnecessary infrastructure.

Do not request real Azure credentials until the live integration testing phase.

The public landing page and public demo must be fully implemented and locally testable, but they will not be publicly hosted during this task.

Prepare the application and documentation so hosting can be completed in a separate follow-up task.

## 49. Final delivery report

After completing implementation, provide a detailed final report containing:

1. GitHub repository URL.
2. Implemented functionality.
3. Architecture summary.
4. Database schema summary.
5. Security implementation summary.
6. Azure API integration summary.
7. Local startup instructions.
8. Public landing page local URL.
9. Public interactive demo local URL.
10. Authenticated application access instructions.
11. Environment variable requirements.
12. Migration status.
13. Unit test results.
14. Integration test results.
15. RLS test results.
16. Playwright test results.
17. Build results.
18. GitHub Actions status.
19. Pull request and branch status.
20. UI screenshots.
21. Public demo dataset summary.
22. Known limitations.
23. Remaining external configuration.
24. Live Azure integration testing checklist.
25. Deployment readiness checklist.

Clearly distinguish:

- Fully implemented and tested.
- Implemented and fixture-tested.
- Requires real Azure validation.
- Requires external credentials or configuration.
- Intentionally deferred.

Do not fabricate test results or claim completion of unimplemented features.

Do not hide blockers.

## 50. Execution instructions

Begin immediately.

First:

1. Inspect the current CloudLedger directory.
2. Perform the environment preflight.
3. Verify Supabase MCP and CLI access.
4. Verify Docker.
5. Verify GitHub authentication.
6. Establish safe secret handling.
7. Create the public GitHub repository.
8. Create the implementation plan and progress tracker.
9. Start implementation.

Use available specialized agents when they provide real value.

Use independent review passes for:

- Architecture.
- Security.
- Database and RLS.
- Azure integrations.
- UI/UX.
- Public landing page.
- Public demo.
- Testing.

Keep implementation decisions consistent across agents.

Do not create duplicate implementations or conflicting architectural patterns.

Do not stop at planning.

Do not repeatedly request confirmation for routine, reversible development decisions.

Request user input only when genuinely required for credentials, permissions, interactive authentication, destructive operations or other external blockers.

Deliver CloudLedger as a complete, professional, maintainable and locally tested V1.0 release candidate.

The final product must be suitable both for practical cloud administration and as an impressive professional software engineering portfolio project.

Start development now.

---

### Addendum — audit preparation (added during development)

- Save this specification in the repository with environment-specific sensitive information removed.
- Maintain `docs/REQUIREMENTS_TRACEABILITY.md`, mapping every product requirement to its implementation, relevant files, automated tests and completion status.
- Prepare the entire repository for an independent architecture, security, functionality and code-quality audit.
- Do not mark requirements as completed without implementation and verification evidence.
