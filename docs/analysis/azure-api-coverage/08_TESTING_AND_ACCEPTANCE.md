# 08 — Testing and acceptance strategy

## 1. Layers

| Layer                    | Purpose                                                                                                    | Tooling (existing)                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Contract fixtures (EV-S) | Parse documented response shapes, including missing properties, unknown enum values, paging and throttling | Unit tests over recorded or documented JSON; `ScriptedReader`                      |
| Integration              | Capability stage, staging, commit RPC, RLS, retries, partial reads, follow-ups                             | Disposable Supabase test stack (`pnpm test:stack`)                                 |
| Isolated multi-tenant    | New sources across three synthetic organizations, cross-tenant isolation, shared queue                     | `scripts/isolated-fixture.mjs`, `tests/isolated/mock-azure.ts` extended per source |
| UI / E2E                 | Every state renders distinctly in the tab and in exports                                                   | Playwright (standard and isolated)                                                 |
| Live (EV-P / EV-R)       | Confirm documented behaviour and NOT VERIFIED items against real Microsoft data                            | Controlled live runs, owner-authorized (§3)                                        |

## 2. Mocked verification per candidate

| ID    | Mock scenarios (minimum)                                                                                                                                                  |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AZ-01 | Create/Update/Delete with property diffs; `changedBy` user vs application; `clientType` Unknown; duplicate Create rows; 14-day window boundary; Resource Graph truncation |
| AZ-02 | Events across categories; grouped operations; caller missing                                                                                                              |
| AZ-03 | Actual + forecast rows with `CostStatus`; 204; `SubscriptionCostDisabled`; 429 with retry header; multiple currencies; guard rejects any other POST path                  |
| AZ-04 | Free and Standard plans; sub-plans; plan absent; 403                                                                                                                      |
| AZ-05 | Compliant, NonCompliant, Exempt, Conflict, Unknown; large result with paging cap; no assignments                                                                          |
| AZ-06 | Built-in and custom roles; assignments at subscription, resource group and resource scope; principal types; definition missing for an assignment                          |
| AZ-07 | CanNotDelete, ReadOnly at three scope levels; no locks                                                                                                                    |
| AZ-08 | Both vault schemas; job success/failure/in progress; item without last backup time                                                                                        |
| AZ-09 | Fired → Resolved; New → Acknowledged → Closed; alert rule deleted; older than 30 days                                                                                     |
| AZ-14 | Event with and without impacted resources; resource not in inventory                                                                                                      |
| AZ-20 | Summary and per-patch rows; machine without assessment                                                                                                                    |
| AZ-21 | Upcoming maintenance joined to inventory VMs                                                                                                                              |

## 3. Live verification plan

**Preconditions (all mandatory):**

1. **Credential rotation completed by the owner.** The credential shared during the C1-B
   preflight must not be used. A new secret (or certificate) is created by the owner and stored
   only through CloudLedger's credential flow.
2. Written owner authorization per run: tenant, subscriptions, roles, date, budget ceiling,
   rollback owner (DEVELOPMENT_FRAMEWORK C1-B prerequisites).
3. **Active subscriptions with real data.** The owner reports access to multiple subscriptions
   and an existing active connection. The disabled lab subscription is not used.
4. CI green on the run's head; scoped worker; fresh database baseline; no other jobs touched.
5. Read-only: no Azure resource, policy, plan, lock, alert rule or role is created or changed
   to manufacture test data. Live runs observe what exists.

**Data the live runs need** (owner to confirm which subscriptions have it):

| ID    | Needs in the tenant                                                  | What the run confirms                                                               |
| ----- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| AZ-01 | Any recent change (normal operations)                                | Field set, `changedBy` forms, latency, 14-day window, duplicates                    |
| AZ-02 | Normal activity                                                      | Already partly covered by C1-B.2 evidence                                           |
| AZ-03 | **Readable costs** (subscription without `SubscriptionCostDisabled`) | Role sufficiency (Reader vs Cost Management Reader), `CostStatus`, currency, period |
| AZ-04 | Any subscription (Free plans are returned too — ASSUMED)             | Field set, Reader sufficiency                                                       |
| AZ-05 | Policy assignments (default initiatives count)                       | Table schema, volume, states                                                        |
| AZ-06 | Role assignments (always present)                                    | Schema; principal fields; Reader sufficiency                                        |
| AZ-07 | At least one lock (if none exists, the empty case only)              | Child-scope coverage of the subscription list                                       |
| AZ-08 | Azure Backup in use                                                  | Both vault schemas, job window                                                      |
| AZ-09 | At least one alert rule that has fired                               | Schema, state transitions over two syncs                                            |
| AZ-14 | An active Service Health incident (opportunistic)                    | Schema; Resource Graph vs portal "active only"                                      |
| AZ-20 | Periodic assessment enabled on a VM                                  | Schema                                                                              |

The accepted C1 live limitations (live cost ingestion, populated Defender/Secure Score/Resource
Health data, token refresh) are verified in the same runs where the tenant has the data.

**Evidence handling:** raw responses (EV-R) stored only in the Git-ignored audit area, redacted
of identifiers and personal data before any summary; provider-contract rows updated with the
evidence class reached.

## 4. Phase acceptance

Per phase: the generic criteria in `07` §3, the specific criteria for each integration, a phase
report with expected vs observed results and evidence class, CI green, independent verification
(Codex) within its scope, and explicit owner acceptance. Live coverage limitations are recorded
as open, never as verified.

## 5. Round 2 additions (final V1 scope)

### Contract fixtures derived from the documentation (`10`)

| Integration                      | Required fixture cases                                                                                                                                                                                                                                     |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Change history                   | `changedBy` as e-mail, application id and `System`; `clientType` `Unknown` and `Unspecified`; Create/Delete with `changesCount` 0; `isTruncated` property change; record without `propertyChangeType`                                                      |
| Forecast                         | Rows with `CostStatus` `Forecast` only; rows with an unknown `CostStatus` value (stored raw); 204; 429 with `x-ms-ratelimit-microsoft.consumption-retry-after`; 503 with `Retry-After`; two currencies; guard rejects `/query` variants and any other POST |
| Defender plans                   | Free and Standard plans; `subPlan`; `resourcesCoverageStatus` each value and missing; `deprecated`/`replacedBy`; extensions with `isEnabled` false                                                                                                         |
| RBAC                             | All `principalType` values incl. `AgentUser`, `AgentServicePrincipal`; assignment with `condition`; assignment whose definition is missing; paged `nextLink`                                                                                               |
| Locks                            | `CanNotDelete`, `ReadOnly`, `NotSpecified`; locks at subscription, resource-group and resource scope; notes at 512 chars                                                                                                                                   |
| Policy                           | Every state spelling incl. `Conflict`/`Conflicting`, `Exempt`, `Protected`, `Unknown`; exemptions; volume over the cap (partial state)                                                                                                                     |
| Monitor alerts                   | Fired→Resolved; New→Acknowledged→Closed; stateless (always Fired); `lastModifiedUserName` `system` and a user; alert disappearing after 30 days                                                                                                            |
| Backup                           | Recovery Services item and Backup vault instance; jobs from both vault types with each status; item whose source resource is not in inventory                                                                                                              |
| Patch                            | Windows and Linux summaries (`Updates` vs `Other`); `rebootPending`; `errorDetails`; machine without assessment; `kbId`/`Kbid` spelling                                                                                                                    |
| Impacted resources / maintenance | Event with and without impacted resources; `isEventSensitive` event; PlannedMaintenance event with window; resource not in inventory                                                                                                                       |

### Live checks per source (first authorized run)

Reader sufficiency for: forecast, Defender plans, RBAC, locks, alerts, Backup, patch assessment,
and impacted resources. Also:

- whether the subscription lock list includes resource-group and resource locks;
- whether inherited management-group assignments appear;
- whether change history and Activity Log correlation ids match;
- the forecast `CostStatus` values and horizon;
- the Resource Graph property presence for Backup and alerts;
- the Policy state spellings and volume.

Each check produces an EV-R record and updates the provider contract.
