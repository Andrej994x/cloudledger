# C7.1 — Baseline responsiveness audit

The baseline is the accepted Business Core on `main`, commit `8328eaf`, built and measured without any
change. All numbers come from Chromium on an isolated, disposable local environment with synthetic data.

## How it was measured

1. **Matrix.** 159 screens at 43 viewports: 6,837 combinations. In each one a script looks for things a
   person would run into: the page scrolls sideways, content lies outside the screen, text or controls are
   cut, a control cannot be pressed, a target is too small, a table column is gone, or a scrolling area
   cannot be reached with the keyboard (`tests/e2e/responsive/probe.ts`).
2. **Interactions, dialogs and print.** The tests written for C7.1 were also run against the unchanged
   baseline.
3. **Review by eye** of screenshots of all screens at five sizes.

The viewports are the owner's 23 sizes, six low (landscape) sizes, both sides of the breakpoints at 640,
768, 1024, 1280 and 1536 px, and the sizes that browser zoom of 125, 150, 200 and 400 % produces.

## Result

**5,313 of 6,837 combinations had no problem (78 %); 1,524 had at least one.**

| Problem                                              | Screens | Where                                                                                                                       |
| ---------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------- |
| The page scrolls sideways, content outside the screen | 20      | 15 of 16 report previews (up to 1194 px), Clients and Dashboard with long names, Monitoring maintenance                    |
| Table columns hidden without a message               | 16      | Inventory (37 of 43 viewports), Recommendations (32), Microsoft security (25), Costs (16), for every kind of user           |
| Shortened text without a way to read it              | 20      | Connections, Dashboard, Budgets, Audit log, client projects, all tabs of a resource with a long name                        |
| Scrolling areas the keyboard cannot reach            | 17      | Audit log, Defender plans, Azure RBAC, Azure Policy, backup jobs, change history, rules, resource configuration             |
| Controls that cannot be pressed                      | 2       | Client cards at 320×568                                                                                                     |
| Targets below 24 × 24 px without space around them   | 2       | Client cards; links in Service Health events                                                                                |

Of the 49 interaction and print tests, **24 failed** on the baseline: navigation targets, table and column
behavior, map on a phone (upright and sideways), field size on touch devices, demo tour at two sizes, the open
tab, focus behind the header (four pages), focus after closing the navigation or a dialog, keyboard scrolling of
a table, and the paper width of six reports.

Of the 35 dialogs, sheets and menus measured on the baseline, 8 left the screen at some size. At 320×568 a new client could not be
created, because the button was out of reach.

The review by eye added what a script does not notice: a map that is too small to read, period buttons in two
lines, tabs cut without a hint, a squeezed Secure Score, and unused width on very large screens.

## What already worked

No module was unusable. The sidebar turned into a menu, most forms and cards changed to one column, the main
data tables scrolled in their own box, and at 1440 and 1920 px 297 of 318
measurements were free of problems.

Every finding with its steps, fix and evidence: [04_FINDINGS_AND_REMEDIATION.md](./04_FINDINGS_AND_REMEDIATION.md).
