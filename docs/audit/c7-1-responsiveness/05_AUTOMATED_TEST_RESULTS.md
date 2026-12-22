# C7.1 — Automated test results

All runs were made on 2026-12-22 on one Windows computer, against a production build and a separate, disposable
local database with synthetic data. No request went to Azure.

## Responsive suite

`pnpm test:responsive`, on the final code. Emulated engines of Playwright 1.65.1, no physical device.

| Engine   | Passed    | Failed | Skipped | Duration |
| -------- | --------- | ------ | ------- | -------- |
| Chromium | 509       | 0      | 0       | 14.0 min |
| Firefox  | 490       | 0      | 18      | 23.5 min |
| WebKit   | 499       | 2, then 0 (below) | 8 | 22.8 min |

Skipped tests need something the engine does not have in emulation: touch in Firefox, Tab to links in WebKit, PDF
output outside Chromium.

**The two WebKit failures were mistakes of the test, not of the application.** One compared a link with a button of
the sticky header, beside which it only stood because the page was scrolled. The other measured a page before the
browser had redrawn it. The checks were corrected and both cases repeated: 59 of
59 tests passed.

**After the full runs, one more finding was fixed (C71-24)** and three dialog tests were added or changed. The production
build was made again, and all 37 dialogs and the settings and connections pages were run again:

| Engine   | Passed | Failed |
| -------- | ------ | ------ |
| Chromium | 106    | 0      |
| Firefox  | 106    | 0      |
| WebKit   | 106    | 0      |

### Final acceptance rerun

The complete suite was run again on the final commit `2b53440`, after a clean production build, with all three engines in
one run of 74 minutes:

| Engine   | Passed | Failed | Skipped | Screen combinations | Dialogs    | Data states |
| -------- | ------ | ------ | ------- | ------------------- | ---------- | ----------- |
| Chromium | 513    | 0      | 0       | 7,138 of 7,138      | 444 of 444 | 216 of 216  |
| Firefox  | 495    | 0      | 18      | 7,138 of 7,138      | 444 of 444 | 216 of 216  |
| WebKit   | 503    | 2      | 8       | 7,136 of 7,138      | 444 of 444 | 216 of 216  |

**The two WebKit failures are a matter of timing.** The numbers above are left as measured.

| Screen               | Viewport                     | Measured                                                                  |
| -------------------- | ---------------------------- | ------------------------------------------------------------------------- |
| Demo dashboard       | 568×320, after 1194×834      | The page was 329 px too wide                                              |
| Demo client overview | zoom 125 %, after 1536×900   | The page was 46 px too wide, and the chart covered a link                 |

- **Cause:** a chart redraws shortly after the window changes. The test waits about 120 ms and then measures. Both
  failures came at the largest reduction of width in their group; the page itself already had the new width.
- **Measurement:** these two size changes were made 72 times in WebKit with six pages open at once. The chart always
  settled, after 266 ms at most; 10 times it took longer than 120 ms. Without load it took 117 ms at most.
- **Repetition:** both screens were run again five times with touch and five times with a mouse, with the unchanged test:
  **20 of 20 passed.**

The test was not changed, so this can happen again on a busy computer. A first attempt at the rerun was stopped and is not
counted: the test stack had been started with a wrong CAPTCHA test key, so signing in failed.

The tables in [03](./03_RESPONSIVE_COVERAGE_MATRIX.md) were generated from the runs before this one.

What the suite contains:

| File                    | Checks                                                                                                                  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `matrix.spec.ts`        | 166 screens at 43 viewports                                                                                             |
| `overlays.spec.ts`      | 37 dialogs, sheets and menus at 12 viewports                                                                            |
| `data-states.spec.ts`   | Failed, refused and loading data on the 18 modules; two known defects as expected failures (C71-B1, C71-B6)             |
| `print.spec.ts`         | 16 reports on A4, US Letter and A4 landscape: paper width, no cut text, same rows and columns as on screen              |
| `interactions.spec.ts`  | Navigation, tables, map, forms with an open keyboard, tour, rotation, resizing, focus, keyboard, emulated phones and tablets |
| `error-page.spec.ts`    | The error page                                                                                                          |

`tests/unit/responsive-screens.test.ts` compares the list of screens with the pages in `src/app`.

## The tests find the defects

The same tests were run on the unchanged baseline: 1,524 of 6,837 matrix combinations showed a problem, 24 of 49
interaction and print tests failed, and so did 5 of 70 dialog tests, although that run only recorded layout problems.

## Existing suites

| Suite                             | Result  |
| --------------------------------- | ------- |
| Formatting, lint, types           | Passed   |
| Unit and component tests          | 1,098 passed (113 files)   |
| Integration tests                 | 553 passed, 5 skipped   |
| End-to-end tests                  | 637 passed (128 existing, 509 responsive), 23 min |
| Production build                  | Passed   |

The 5 integration tests were skipped by conditions that already existed: some need a mock sign-in provider, the
others a stack that is not isolated (those run in CI). No existing test was removed or weakened. To keep CI short,
`pnpm test:e2e` was reduced after this run to 365 responsive tests: Chromium, 7 viewports, without the demo pages that
have the same page in the product. The result of CI is shown in the pull request.

The first CI run of the pull request failed because of C71-24, and only because of it: 487 tests passed, and the dialog
"member-role" failed. The unit and component tests and 73 end-to-end tests of the changed pages passed after the fix.
