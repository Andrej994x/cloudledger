# Cloud provider extension guide

V1.0 implements **Microsoft Azure** only. AWS, Google Cloud, DigitalOcean and Hetzner are
**planned**; the landing page and the UI label them as such. This guide describes what is
already provider-neutral, what is still Azure-specific, and the steps to add a provider.

## What is already provider-neutral

| Area                                                | Provider-neutral today                                                                                                                                                                   |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database                                            | `provider` column on connections, subscriptions (accounts/projects) and resources, constrained to the five providers                                                                     |
| Resource model                                      | `NormalizedResource` / `RelationshipRef` (`src/lib/cloud/normalization/azure.ts`): ID, account, name, provider type, category, region, group, SKU, status, tags, properties, config hash |
| Categories                                          | `ResourceCategory` and the type catalog in `src/lib/domain/resource-types.ts`; unknown types are kept with their original provider type, never dropped                                   |
| Relationships                                       | Typed (`hosted_on`, `connects_to`, `uses_identity`, `private_link`, …) with an origin (`verified` from configuration, `inferred`, `manual`)                                              |
| Costs                                               | `cost_records`: date, amount, currency, service, meter category, group, region, charge type, resource link                                                                               |
| Security, health, metrics, changes, recommendations | Stored in neutral tables; rule engines work on normalized resources                                                                                                                      |
| UI                                                  | Every page reads the `Repository`; provider shows only as a badge and in resource details                                                                                                |

## What is still Azure-specific

- `src/lib/sync/engine.ts` consumes the `AzureReader` interface
  (`src/lib/cloud/providers/azure/client.ts`) directly: Resource Graph queries, Cost Management,
  activity log, Monitor metrics, Advisor and Defender.
- `src/lib/sync/worker.ts` builds an Azure reader for every connection.
- Connection wizard and credential payloads (`client_secret`) are Azure-shaped.
- CloudLedger security rules (`src/lib/domain/security-rules.ts`) inspect Azure property
  paths.

## Adding a provider

```mermaid
flowchart LR
  T["Transport<br/>signed read-only HTTP"] --> C["Read client<br/>list accounts, inventory, costs, …"]
  C --> N["Normalizer<br/>→ NormalizedResource,<br/>RelationshipRef, cost rows"]
  N --> E["Sync engine stages<br/>(provider-neutral after refactor)"]
  E --> DB[("Existing tables")]
```

1. **Introduce a provider-neutral reader interface.** Extract from `AzureReader` the
   capabilities the engine needs — `listAccounts`, `inventory` (with a `truncated` flag),
   `dailyCosts`, `activity`, `metrics`, `health`, `providerFindings`, `providerRecommendations` —
   each returning normalized records. Make `AzureReader` an implementation and select the
   implementation by `connection.provider` in `worker.ts`. Run the sync-engine integration
   suite to prove Azure behaviour is unchanged.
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
