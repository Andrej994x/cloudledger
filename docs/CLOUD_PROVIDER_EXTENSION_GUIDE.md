# Cloud provider extension guide

V1.0 implements **Microsoft Azure** only. AWS, Google Cloud, DigitalOcean and Hetzner are
**planned**; the landing page and the UI label them as such. This guide describes what is
already provider-neutral, what is still Azure-specific, and the steps to add a provider.

## What is already provider-neutral

| Area                                                | Provider-neutral today                                                                                                                                                        |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database                                            | `provider` column on connections, subscriptions (accounts/projects) and resources, constrained to the five providers                                                          |
| Resource model                                      | `NormalizedResource` / `RelationshipRef` (`src/lib/cloud/contract.ts`): ID, account, name, provider type, category, region, group, SKU, status, tags, properties, config hash |
| Categories                                          | `ResourceCategory` and the type catalog in `src/lib/domain/resource-types.ts`; unknown types are kept with their original provider type, never dropped                        |
| Relationships                                       | Typed (`hosted_on`, `connects_to`, `uses_identity`, `private_link`, …) with an origin (`verified` from configuration, `inferred`, `manual`)                                   |
| Costs                                               | `cost_records`: date, amount, currency, service, meter category, group, region, charge type, resource link                                                                    |
| Security, health, metrics, changes, recommendations | Stored in neutral tables; rule engines work on normalized resources                                                                                                           |
| UI                                                  | Every page reads the `Repository`; provider shows only as a badge and in resource details                                                                                     |

## The provider contract (G-04)

`src/lib/sync/engine.ts` depends only on `CloudProvider` (`src/lib/cloud/contract.ts`):

| Contract member                                                             | Purpose                                                                                      |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `id`, `capabilities`, `requestCount`                                        | Provider id (must equal `cloud_connections.provider`), offered capabilities, request budget  |
| `resourceKey`, `topLevelKey`, `subscriptionOf`, `containerOf`               | Identifier syntax; `resourceKey` must equal the lower-cased id (`lower(external_id)` in SQL) |
| `discoverSubscriptions`, `readInventory`, `listContainerResourceKeys`       | Accounts/projects, normalized inventory with relationships, completeness checks              |
| `readDailyCosts`, `readActivity`, `metricSpecs`, `readMetrics`              | Costs per account and day, change events, metric definitions and series                      |
| `readResourceHealth`, `readServiceHealth`                                   | Resource availability and service incidents                                                  |
| `readSecurityAssessments`, `readRecommendations`, `collectSecurityEvidence` | Provider security findings, provider recommendations, evidence for CloudLedger rules         |

Reads return `ReadResult` (`complete: false` with a reason when the provider truncated or paged
incompletely, so the engine never deletes what it did not see) and throw `ProviderReadError`
with a capability status (`missing_permission`, `unsupported`, `error`). The engine runs a
stage only for a capability the adapter lists; other capabilities are recorded as
`unsupported` and never called. `src/lib/sync/worker.ts` selects the adapter
(`AzureProvider` today) and the engine refuses an adapter whose `id` differs from the
connection's provider. `tests/integration/provider-contract.test.ts` proves this with a
test-only adapter (non-ARM identifiers, three capabilities) against the real engine.

## What is still Azure-specific

- `AzureProvider` and its modules under `src/lib/cloud/providers/azure` (by design).
- `src/lib/sync/worker.ts` builds an Azure adapter for every connection except Microsoft Graph, which
  has its own engine (the database refuses real connections of any other provider until an adapter
  exists).
- Connection wizard, connect-time capability probes and credential payloads (`client_secret`)
  are Azure-shaped.
- Microsoft records (Defender for Cloud, Secure Score, Azure Advisor) are read through
  Azure-specific Resource Graph queries; another provider needs its own provider contracts
  (`docs/AZURE_PROVIDER_CONTRACTS.md` is the Azure one).

## Adding a provider

```mermaid
flowchart LR
  T["Transport<br/>signed read-only HTTP"] --> C["Read client<br/>list accounts, inventory, costs, …"]
  C --> N["Normalizer<br/>→ NormalizedResource,<br/>RelationshipRef, cost rows"]
  N --> E["Sync engine stages<br/>(provider-neutral after refactor)"]
  E --> DB[("Existing tables")]
```

1. **Implement `CloudProvider`.** Add `src/lib/cloud/providers/<provider>/provider.ts`, list
   only the capabilities the provider really offers, and select the adapter by
   `connection.provider` in `worker.ts`. Add a migration that lets
   `private.enforce_connection_mode` accept the provider. Run the provider-contract and
   sync-engine integration suites.
2. **Transport with a read-only guard.** Like `ArmTransport.assertReadOnly`, the new transport
   must reject every write before the request is sent: an allow-list of read API actions
   (for AWS, e.g. `Describe*`, `List*`, `Get*` plus Cost Explorer `GetCostAndUsage`). Add unit
   tests that write actions are blocked.
3. **Credentials.** Add a payload type to `credentialPayloadSchema`
   (`src/lib/encryption/vault.ts`), e.g. an AWS role ARN + external ID (preferred over access
   keys). Encryption, storage and rotation work unchanged.
4. **Normalizer.** Map provider types to categories in `resource-types.ts`, extract
   relationships with evidence, and compute a stable `configHash` over the fields that matter
   for change detection. Unit-test with recorded, sanitized fixtures.
5. **Capability statuses.** Map provider permission errors to `missing_permission`, unsupported
   regions or services to `unsupported`, throttling to retryable errors.
6. **Wizard.** Add a provider step and least-privilege instructions (e.g. AWS `ReadOnlyAccess`
   or a narrower custom policy; GCP `roles/viewer` + `roles/billing.viewer`).
7. **Rules.** Add provider-specific security checks behind the same rule interface.
8. **Docs and status.** Add a connection guide for the provider (like
   [AZURE_CONNECTION_GUIDE.md](./AZURE_CONNECTION_GUIDE.md)) and update this guide, the landing
   page provider status and the traceability matrix.
   Mark the provider "Implemented" only with passing tests, and "live-validated" only after a
   live test.

## Rules that do not change

- Read-only access, enforced in code before any network call.
- Credentials encrypted with the vault; never logged or returned.
- Missing data is unavailable, never zero; currencies are never summed.
