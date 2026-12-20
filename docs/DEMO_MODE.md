# Demo modes

CloudLedger has two demo experiences. Neither ever touches a real cloud account.

|                       | **Public demo** (`/demo`)                                                              | **Authenticated demo workspace**                                       |
| --------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Audience              | Anyone, no account                                                                     | A signed-in user exploring before connecting Azure                     |
| Data lives in         | The visitor's browser (memory + `localStorage`)                                        | The user's own organization in Supabase, flagged `is_demo`             |
| Changes               | Budgets, finding and recommendation status, classification, saved state — browser only | Everything a real workspace allows, except cloud connections and syncs |
| Account-level actions | Refused (clients, projects, members, invitations, settings, connections)               | Allowed inside the demo organization                                   |
| Reset                 | _Reset Demo_ clears `localStorage`                                                     | _Reset demo workspace_ re-seeds the organization                       |
| Cost per visitor      | No database, worker or Azure use; page and asset delivery counts against the host plan | A few thousand rows in the user's organization                         |

## The synthetic estate

`src/lib/demo` generates a realistic MSP estate for the fictional **Atlas Cloud Partners**
with three clients — Northstar Technologies, Meridian Commerce and Horizon Digital:

- 5–6 subscriptions and roughly 120 Azure resources across networking, compute, app hosting,
  data, containers, identity and monitoring, with typed relationships for the map;
- projects and environments (production, staging, development, …) assigned by tags and rules;
- 60+ days of daily costs in each client's own currency (EUR and USD), including a temporary
  database scale-up, and budgets at different utilizations;
- fixed synthetic Microsoft records marked `synthetic`: Defender for Cloud findings, Secure
  Score per subscription and Azure Advisor recommendations (states New, InProgress, Postponed,
  Completed; individual savings estimates including an annual-only one; an impact not
  provided), one archived earlier CloudLedger recommendation, health states, metrics,
  changes with diffs, governance results, notifications and audit events. No savings total.

The generator uses a seeded PRNG (FNV-1a hash + mulberry32) anchored to the current hour, so the
estate is identical for every visitor at a given time while dates stay recent. Entity IDs are
stable across anchor changes, so a visitor's saved changes keep pointing at the same
resources. All names use reserved example domains and documentation IP ranges.
`tests/unit/demo-dataset.test.ts` verifies determinism, size and coverage, referential
integrity, single currency per client and the reserved domains.

## Public demo isolation

```mermaid
flowchart LR
  V["Visitor browser"] -->|static JS/CSS| N["Next.js /demo"]
  V --> G["generateDemoDataset()<br/>in the browser"]
  G --> R["DemoRepository"]
  R <--> LS[("localStorage<br/>cloudledger.demo.overlay.v1")]
  R -. never .-> S[("Supabase")]
  R -. never .-> A["Azure"]
```

- `/demo` renders the same feature components as `/app` with a `DemoRepository`, which has no
  Supabase client and no network code. The demo layout never reads cookies or sessions.
- No shared demo account exists; there are no demo credentials anywhere.
- Writes that would need an account throw `DemoActionUnavailableError` and show
  "Not available in the public demo".
- No emails, no sync jobs, no cloud API calls; generation runs once per page load in the
  browser.
- Verified by `tests/e2e/demo.spec.ts`: across all 18 demo pages there is **no** request to
  the Supabase URL, `/api/*` or `/app/*`, and no page error; browser-local changes survive a
  reload and are removed by _Reset Demo_; account-level actions are refused.

### Demo UI

- A persistent banner: "Demo Mode — Synthetic Data", with _Back to Home_, _View Source Code_,
  _Tour_, _Reset Demo_ and _Create Account_.
- An optional guided tour opens on the first visit (remembered in `localStorage`
  `cloudledger.demo.tour.v1`).
- Every page works at 1440, 1280, 768 and 390 px wide (E2E overflow test at 768 and 390).

## Authenticated demo workspace

From onboarding (or the organization switcher) a user can create **one** private demo
workspace. `createDemoWorkspace` creates the organization through `create_organization` with
the user's own session (which enforces one demo workspace per user), then writes the synthetic
estate with the admin client after re-validating that the target organization is a demo
organization owned by the caller. Connections in it are `is_synthetic`; database triggers
refuse credentials for them and `request_sync` refuses to queue them.

Tests: `tests/integration/demo-workspace.test.ts` — visible to its owner and invisible to
others through RLS, only synthetic connections that can never hold credentials, one demo
workspace per user, and `LiveRepository` ↔ `DemoRepository` parity (cost summaries, facets,
findings, recommendations, changes, search) on the same data.
