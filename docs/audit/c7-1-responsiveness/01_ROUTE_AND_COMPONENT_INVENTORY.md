# C7.1 — Route and component inventory

The inventory comes from the repository, not from a list written by hand: every `page.tsx` in
`src/app` is a route, and `tests/unit/responsive-screens.test.ts` fails when a route has no screen in
the responsive suite (`tests/e2e/responsive/screens.ts`).

- **56 page routes** plus the "not found" page: all covered.
- **166 screens**: a route, or a tab, detail page or state of it with its own layout.

## Access levels

| Name            | Who it is                                                                                     | Screens |
| --------------- | --------------------------------------------------------------------------------------------- | ------- |
| `public` | A visitor who is not signed in | 11 |
| `demo` | A visitor of the public demo (synthetic data in the browser) | 52 |
| `dense` | Owner of a workspace with the full synthetic estate and names as long as Azure and CloudLedger allow | 53 |
| `sparse` | Owner of a new organization without any data | 19 |
| `viewer` | A viewer restricted to one client | 18 |
| `first-client` | Owner with one client and no connection, to open the Connect Azure steps | 4 |
| `new-user` | A confirmed user without an organization, also with an invitation | 4 |
| `mfa-enroll` | A user who sets up an authenticator | 2 |
| `mfa-challenge` | A user who must enter a code | 1 |
| `no-terms` | A user who must accept the current Terms | 1 |
| `recovery` | A user who followed a password reset link | 1 |

All data is synthetic and lives in a disposable local database. The roles between owner and viewer
(Administrator, Cloud Engineer, Security Analyst, Finance) see a subset of the owner's layout; they were not
measured separately (see [07_REMAINING_LIMITATIONS.md](./07_REMAINING_LIMITATIONS.md)).

## Public, sign-in and account routes

| Route              | Screens                                                                      |
| ------------------ | ---------------------------------------------------------------------------- |
| `/`                | Landing page, with its phone menu                                            |
| `/login`           | Sign in; the error of a refused sign-in                                      |
| `/signup`          | Create an account; its validation messages                                   |
| `/forgot-password` | Request a link; "Check your email"                                           |
| `/reset-password`  | Choose a new password, opened through an emailed link                        |
| `/verify-email`    | Request a new link; expired link                                             |
| `/auth/verified`   | Email address confirmed                                                      |
| `/accept-terms`    | Accept the current Terms                                                     |
| `/mfa`             | Enter a code; set up an authenticator; scan the code                         |
| `/onboarding`      | Create an organization or a demo workspace                                   |
| `/invite/[token]`  | Accept an invitation; invalid invitation                                     |
| `/terms`, `/privacy` | Legal texts                                                                |
| "Not found"        | An address that does not exist                                               |
| Error page         | `error.tsx`, shown when a part of the application cannot be loaded           |

## The 18 modules

Each module was measured in the public demo (`/demo/...`) and in the product (`/app/...`): with much
data and very long names, without any data, and as a viewer restricted to one client.

| Module                  | Route              | Tabs, details and views measured as well                                                                                    |
| ----------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Dashboard               | `/`                | —                                                                                                                           |
| Action Center           | `/actions`         | —                                                                                                                           |
| Clients                 | `/clients`         | Client: overview, connections and subscriptions, projects                                                                   |
| Inventory               | `/inventory`       | Resource: overview, relationships, costs, metrics, security and recommendations, changes, Microsoft records, configuration |
| Infrastructure Map      | `/map`             | Map, relationship list, full screen                                                                                         |
| Projects & Environments | `/projects`        | —                                                                                                                           |
| Costs                   | `/costs`           | —                                                                                                                           |
| Budgets                 | `/budgets`         | —                                                                                                                           |
| Microsoft security      | `/security`        | Findings and Secure Score, Defender plans, access (Azure RBAC)                                                              |
| Monitoring              | `/monitoring`      | Health, alerts, backup, updates, maintenance, event history                                                                 |
| Changes                 | `/changes`         | Detected by CloudLedger, Azure change history, activity log                                                                 |
| Recommendations         | `/recommendations` | —                                                                                                                           |
| Governance              | `/governance`      | Your requirements, Azure Policy, management locks                                                                           |
| Cloud connections       | `/connections`     | Connect Azure: details, preparation, credentials, validation messages                                                       |
| Reports                 | `/reports`         | Preview and print layout of all 8 report types                                                                              |
| Notifications           | `/notifications`   | —                                                                                                                           |
| Audit log               | `/audit`           | —                                                                                                                           |
| Settings                | `/settings`        | Organization, members and access, sync and retention, account, security                                                     |

## Dialogs, sheets, menus and popovers

37 of them are opened with touch and with a mouse at 12 viewports, including phones held
sideways, a phone with an open on-screen keyboard and 400 % zoom:

- **Shell:** client switcher, scope refiner, organization menu, account menu, notifications, theme
  menu, search, navigation sheet, reset of the demo and of a demo workspace.
- **Inventory and map:** columns, saved views, save a view, filters, map selectors.
- **Records:** security finding, recommendation, alert, connection.
- **Forms:** client, project, classification rule, budget (new and edit), governance policy,
  invitation (also with a list of clients), member role with a list of clients.
- **Confirmations:** archive a client; delete a rule or budget; remove a member or an authenticator;
  replace, revoke or remove a connection's credential; delete the account.

## Shared components

All of these are used by the measured screens; those marked * were changed in C7.1.

- **Layout:** application shell*, sidebar*, client switcher*, scope refiner*, command palette*,
  notifications*, theme toggle, page skeleton, sign-in shell and card.
- **Shared:** data table*, columns menu, filters*, charts*, page header*, stat tile*, logo*, badges,
  money, history, form fields, empty, error and loading states, error page.
- **Primitives:** table*, tabs*, segmented control*, dialog*, alert dialog*, sheet*, popover*, dropdown
  menu*, select*, command list*, button*, input*, checkbox*, code block* (new), card, badge, label,
  progress, separator, skeleton, toast, tooltip.
