# Roles and permissions

CloudLedger has six organization roles. A member's role applies to every client they can
access; access to clients is either **all clients** or **restricted** to a list of clients.

The database is the enforcement point: `private.role_permissions(role)` in
`supabase/migrations` (the newest definition counts) is what RLS policies and RPCs check. The
TypeScript copy in `src/lib/permissions/index.ts` only adapts the UI (hidden navigation,
disabled buttons). `tests/integration/permissions.test.ts` asserts both matrices are
identical, and `tests/unit/permissions.test.ts` covers the UI helpers.

## Roles

| Role             | Intended for                                                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------- |
| Owner            | Full administration, including members, roles and credentials. At least one owner always remains.  |
| Administrator    | Manages clients, connections, projects, environments and settings. Cannot manage members.          |
| Cloud Engineer   | Investigates infrastructure, triggers syncs, manages findings, recommendations and classification. |
| Finance          | Views costs and financial reports, manages budgets. No access to security data or credentials.     |
| Security Analyst | Investigates and triages security findings; security reports.                                      |
| Viewer           | Read-only access to permitted dashboards and resources.                                            |

## Permission matrix

Generated from `ROLE_PERMISSIONS` (do not edit by hand; regenerate when the matrix changes).

| Permission               | Owner | Administrator | Cloud Engineer | Finance | Security Analyst | Viewer |
| ------------------------ | :---: | :-----------: | :------------: | :-----: | :--------------: | :----: |
| `org.view`               |   ✓   |       ✓       |       ✓        |    ✓    |        ✓         |   ✓    |
| `org.manage`             |   ✓   |       ✓       |       —        |    —    |        —         |   —    |
| `members.manage`         |   ✓   |       —       |       —        |    —    |        —         |   —    |
| `clients.view`           |   ✓   |       ✓       |       ✓        |    ✓    |        ✓         |   ✓    |
| `clients.manage`         |   ✓   |       ✓       |       —        |    —    |        —         |   —    |
| `connections.view`       |   ✓   |       ✓       |       ✓        |    ✓    |        ✓         |   ✓    |
| `connections.manage`     |   ✓   |       ✓       |       —        |    —    |        —         |   —    |
| `sync.trigger`           |   ✓   |       ✓       |       ✓        |    —    |        —         |   —    |
| `inventory.view`         |   ✓   |       ✓       |       ✓        |    ✓    |        ✓         |   ✓    |
| `classification.manage`  |   ✓   |       ✓       |       ✓        |    —    |        —         |   —    |
| `projects.manage`        |   ✓   |       ✓       |       —        |    —    |        —         |   —    |
| `costs.view`             |   ✓   |       ✓       |       ✓        |    ✓    |        —         |   ✓    |
| `budgets.manage`         |   ✓   |       ✓       |       —        |    ✓    |        —         |   —    |
| `security.view`          |   ✓   |       ✓       |       ✓        |    —    |        ✓         |   ✓    |
| `security.manage`        |   ✓   |       ✓       |       ✓        |    —    |        ✓         |   —    |
| `identity.view`          |   ✓   |       ✓       |       ✓        |    —    |        ✓         |   —    |
| `monitoring.view`        |   ✓   |       ✓       |       ✓        |    —    |        ✓         |   ✓    |
| `monitoring.manage`      |   ✓   |       ✓       |       ✓        |    —    |        ✓         |   —    |
| `changes.view`           |   ✓   |       ✓       |       ✓        |    —    |        ✓         |   ✓    |
| `recommendations.view`   |   ✓   |       ✓       |       ✓        |    ✓    |        ✓         |   ✓    |
| `recommendations.manage` |   ✓   |       ✓       |       ✓        |    —    |        —         |   —    |
| `governance.view`        |   ✓   |       ✓       |       ✓        |    ✓    |        ✓         |   ✓    |
| `governance.manage`      |   ✓   |       ✓       |       —        |    —    |        —         |   —    |
| `reports.generate`       |   ✓   |       ✓       |       ✓        |    ✓    |        ✓         |   ✓    |
| `audit.view`             |   ✓   |       ✓       |       —        |    —    |        —         |   —    |
| `notifications.view`     |   ✓   |       ✓       |       ✓        |    ✓    |        ✓         |   ✓    |

`identity.view` (GR-03) opens the Microsoft Entra directory: the Identity module, the Identity tabs of Security and
Changes, names in Azure role assignments, applications in the global search, the "Microsoft identity" report, notices
about applications, and every number of a directory, also in the history of synchronizations (C-16). Without it a member sees
only that a connection exists and whether it works. A directory
covers a whole tenant, so a restricted member who may see one client of a shared tenant sees the whole
directory of that client's connection.

## Client-level access

- `client_access = 'all'`: the member sees every client of the organization.
- `client_access = 'restricted'`: the member sees only clients listed in `client_members`.
  Client-scoped data (connections, resources, costs, findings, budgets, …) follows the same
  rule, enforced by `private.can_access_client()` and `private.accessible_client_ids()`.
- The audit log follows the same rule since migration `20261230000100`: a restricted administrator reads
  the entries of the listed clients. Entries without a client (members, settings, the organization) and
  entries of a deleted client need `client_access = 'all'`, because nothing says whom they concern.
- Other organization-wide data that is not client-specific (organization settings, environments,
  organization-level governance policies) follows the role permission only; client-level
  governance overrides follow the client rule.

## Rules enforced by the database

- Only owners hold `members.manage`: inviting, changing roles and removing members.
- The last owner cannot be removed or demoted (`guard_membership_change` trigger).
- Members cannot change their own role.
- An invitation can grant any role, but only a member with `members.manage` can create it,
  and it can only be accepted by the invited email address.
- Credentials are never readable by any role; `connections.manage` allows replacing or
  revoking them, not reading them.

## Testing a role manually

See [MANUAL_TESTING.md](./MANUAL_TESTING.md#roles-and-client-access) for a checklist that
signs in as each role and verifies what is visible and editable.
