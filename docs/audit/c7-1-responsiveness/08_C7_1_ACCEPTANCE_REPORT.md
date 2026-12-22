# C7.1 — Acceptance report

Status: **verified, ready for the owner's device tests and merge decision.** Nothing was merged or deployed, and C7.2 was not
started.

## Final acceptance verification (2026-12-22)

Made on commit `2b53440`. The commit after it changes documentation only.

| Check                                                    | Result                                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| CI                                                       | All three jobs passed on `2b53440`; for the last commit see the pull request               |
| Complete responsive suite in three engines               | 1,511 passed, 2 failed, 26 skipped                                                         |
| The two failures (WebKit)                                | Timing: a chart was measured before it had redrawn. 20 of 20 repetitions passed ([05](./05_AUTOMATED_TEST_RESULTS.md#final-acceptance-rerun)) |
| Responsive regressions                                   | None found                                                                                 |
| Business logic, database, Azure, worker, permissions, synchronization | Unchanged, identical to `main`                                                |
| Protected jobs                                           | All three unchanged                                                                        |
| Findings that are not about layout                       | In the [backlog](../../progress/UI_UX_BACKLOG.md), with C71-B7 (amounts can lose their cents) added with high priority |
| Physical devices                                         | **Not done**                                                                               |

## Acceptance criteria

| Criterion                                               | Result  | Evidence                                                                                              |
| ------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| Every route is audited                                  | Met     | 56 routes and "not found"; a unit test fails when a route is missing ([01](./01_ROUTE_AND_COMPONENT_INVENTORY.md)) |
| Results are documented                                  | Met     | [03](./03_RESPONSIVE_COVERAGE_MATRIX.md), [04](./04_FINDINGS_AND_REMEDIATION.md)                      |
| No known critical or high responsive defect             | Met     | 6 high findings, all fixed                                                                            |
| No unintended sideways scrolling of a page              | Met     | No lasting case; two brief ones while a chart redraws, see above. Wide tables scroll in their own box |
| Nothing essential is inaccessible                       | Met     | No hidden column, no control out of reach, no scrolling area without keyboard access                  |
| Desktop is preserved                                    | Met     | Compared by eye at 1280, 1440 and 1920 px ([06](./06_VISUAL_VERIFICATION.md)); existing E2E tests      |
| Business Core is preserved                              | Met     | No change in providers, worker, database, permissions or calculations; existing suites                |
| Responsive tests pass                                   | Met, with a note | Two timing failures in the last WebKit run, repeated 20 of 20 ([05](./05_AUTOMATED_TEST_RESULTS.md)) |
| Existing suites pass                                    | Met   | [05](./05_AUTOMATED_TEST_RESULTS.md)                                                                  |
| CI passes                                               | See PR  | The checks of the draft pull request                                                                  |
| Limitations are documented                              | Met     | [07](./07_REMAINING_LIMITATIONS.md)                                                                   |
| Physical devices                                        | **Not done** | Only emulation was possible; steps for the owner in [MANUAL_TESTING.md](../../MANUAL_TESTING.md), section 8a |

## What did not change

- **Code outside the user interface:** the only changes in `src/lib` are three new hooks for the interface
  (`use-media-query`, `use-return-focus`, `use-sideways-scroll`). `src/worker`, `supabase` and the provider code are
  identical to the baseline, and so is `pnpm-lock.yaml`.
- **Reports and exports:** the same rows, columns and values. The print test compares paper and screen.
- **Protected jobs:** the three queued jobs in the development database are unchanged (status, attempts and content compared before and after).
- **Azure:** no request was made. All tests ran on a separate disposable database with synthetic data.

## Try it yourself

The branch is checked out and built in `C:\dev\cloudledger-c71`. The demo needs no account and no database.

### On this computer

1. Start it:

   ```powershell
   pnpm --dir C:\dev\cloudledger-c71 exec next start --hostname 127.0.0.1 --port 3172
   ```

2. Open `http://127.0.0.1:3172/demo` and switch the browser's developer tools to a phone or tablet (Ctrl+Shift+M).
3. Look at Inventory, Infrastructure Map, Costs, Microsoft security and a report preview, upright and sideways.
4. Stop it with Ctrl+C.

If the folder was not built yet, run `pnpm --dir C:\dev\cloudledger-c71 build` first.

### On a real phone or tablet

1. Use a network you trust: everybody in it can open the demo while it runs. The demo contains synthetic data only.

   ```powershell
   pnpm --dir C:\dev\cloudledger-c71 exec next start --hostname 0.0.0.0 --port 3172
   ```

2. Allow the connection if Windows asks, and find the IPv4 address of the computer with `ipconfig`.
3. Open `http://<address>:3172/demo` on the device and follow section 8a of
   [MANUAL_TESTING.md](../../MANUAL_TESTING.md). Stop it with Ctrl+C.

### With your own workspace

The branch has no migration and no new dependency, so the existing development app can show it. In the usual checkout:

```powershell
git -C C:\dev\CloudLedger switch --detach feature/c7-1-global-responsiveness
```

Open the app as usual. To go back:

```powershell
git -C C:\dev\CloudLedger switch feature/c2-c6-azure-expansion
```

Do not start a synchronization or the worker for this check.
