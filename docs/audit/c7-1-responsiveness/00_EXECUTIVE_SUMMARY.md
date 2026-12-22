# C7.1 — Executive summary

**CloudLedger can now be used on phones, tablets, laptops, desktops and very wide screens, as far as browser
emulation can show.** It was not tested on a physical phone or tablet; that is the most important check left for the owner.

|                       |                                                                                                |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| Baseline              | `8328eaf` (accepted C1–C6 Business Core)                                                       |
| Branch                | `feature/c7-1-global-responsiveness`                                                           |
| Routes                | 56 page routes and the "not found" page, all measured, as 166 screens                          |
| Dialogs and menus     | 37                                                                                             |
| Viewports             | 43: the 23 requested sizes, low screens, breakpoint edges and browser zoom                     |
| Baseline result       | 5,313 of 6,837 combinations without a problem                                                  |
| Final result          | 7,138 of 7,138 combinations without a problem in each of Chromium, Firefox and WebKit (emulated) |
| Final acceptance rerun | The same in Chromium and Firefox; 7,136 in WebKit, where two charts were measured before they had redrawn (20 of 20 repetitions passed) |
| Findings              | 24 responsive findings: 0 critical, 6 high, 12 medium, 6 low; all fixed                        |
| Found but not fixed   | 6 defects that are not about layout, one idea for C7.2, and O-3 as before                      |

## What was wrong

- Reports ran off the screen up to tablet size, and some did not fit on A4 paper.
- Inventory, costs, recommendations and security hid table columns on smaller screens without saying so.
- The Infrastructure Map could not be read on a phone.
- Long names were cut, and on some pages they pushed the page out of the screen.
- On the smallest phones a client could not be created, because the button was out of reach.
- With a keyboard, the focus got lost behind the header or after closing a dialog.

## What changed

Most fixes are in the shared shell, tables, dialogs and styles, so they apply to every module. No column, value
or function was removed. No dependency was added. Azure access, synchronization, the database, permissions and
calculations were not touched.

A regression suite now opens every page at every size. It runs in part in CI and completely with `pnpm test:responsive`.

## Needs attention

1. **Real devices.** The steps are in [MANUAL_TESTING.md](../../MANUAL_TESTING.md), section 8a.
2. **Amounts can lose their cents (C71-B7, high priority).** A real cost below 0.50 can be shown as "€0". It is older than
   C7.1 and affects the display only.
3. **Five more defects that are not about layout** (C71-B1 to B4, B6): mostly wrong or raw messages when data
   cannot be loaded. They are in the C7 backlog.
4. **O-3 is still open** and stays a mandatory early C7 fix.

Details: [findings](./04_FINDINGS_AND_REMEDIATION.md), [matrix](./03_RESPONSIVE_COVERAGE_MATRIX.md),
[tests](./05_AUTOMATED_TEST_RESULTS.md), [pictures](./06_VISUAL_VERIFICATION.md),
[limitations](./07_REMAINING_LIMITATIONS.md), [acceptance](./08_C7_1_ACCEPTANCE_REPORT.md).
