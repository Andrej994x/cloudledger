# Visual review (R41)

Page-by-page review of the public pages at the four widths in the specification (1440, 1280,
768 and 390 px), in the light and the dark theme. This closes gap G-08 from the independent
audit. It is a review by the developer during remediation, **not an independent review**.

## How it was done

- `pnpm visual-review` captures every page in both themes at all four widths:
  - 21 pages: the landing page, sign-in, sign-up and the 18 demo pages;
  - output: `visual-review/<theme>/<width>/<page>.png` (git-ignored);
  - before each capture it scrolls the page, so lazy images load.
- For each capture it also writes `clipping.json`: elements whose text is cut off without an
  ellipsis. Visually hidden text (`sr-only`) is excluded.
- Automated checks run in `pnpm test:e2e`:
  - no horizontal overflow on any demo page at the four widths (`tests/e2e/demo.spec.ts`);
  - no overflow on 19 signed-in pages at 390 and 768 px (`tests/e2e/responsive-app.spec.ts`);
  - axe in both themes (`tests/e2e/accessibility.spec.ts`).
- Signed-in pages (`/app`) share their components with the demo. They were checked through
  those automated tests and the role matrix (`tests/e2e/role-routes.spec.ts`), not
  screenshot by screenshot.

Data is synthetic. No real Azure tenant was used.

## Results

Reviewed on 2026-12-08 against the production build of branch `fix/b6-a11y-responsive`.

| Page               | 1440 | 1280 | 768 | 390 | Notes                                                                                                                                                                   |
| ------------------ | ---- | ---- | --- | --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Landing            | ✅   | ✅   | ✅  | ✅  | Lazy screenshots load once scrolled (an earlier capture without scrolling showed blanks).                                                                               |
| Sign in / sign up  | ✅   | ✅   | ✅  | ✅  | Inline links underlined.                                                                                                                                                |
| Dashboard          | ✅   | ✅   | ✅  | ✅  | Long "needs attention" titles truncate with an ellipsis.                                                                                                                |
| Action Center      | ✅   | ✅   | ✅  | ✅  |                                                                                                                                                                         |
| Clients            | ✅   | ✅   | ✅  | ✅  |                                                                                                                                                                         |
| Inventory          | ✅   | ✅   | ✅  | ✅  | At 390 the table shows name and health; other columns via Columns. Health "Unknown" for non-VM types is intended (F-12).                                                |
| Infrastructure map | ✅   | ✅   | ✅  | ⚠️  | **Fixed:** select values were cut mid-letter. At 390 the fitted overview is too small to read; zoom, full screen and the Relationships table remain. Accepted, see V-2. |
| Projects           | ✅   | ✅   | ✅  | ✅  |                                                                                                                                                                         |
| Costs              | ✅   | ✅   | ✅  | ✅  | Date-range segments wrap to two lines at 390; readable.                                                                                                                 |
| Budgets            | ✅   | ✅   | ✅  | ✅  |                                                                                                                                                                         |
| Security           | ✅   | ✅   | ✅  | ✅  |                                                                                                                                                                         |
| Monitoring         | ✅   | ✅   | ✅  | ✅  | Metric-gap table scrolls inside its card at 390.                                                                                                                        |
| Changes            | ✅   | ✅   | ✅  | ✅  | **Fixed:** at 390 the Change column was crushed to about 80 px; it now keeps 16 rem and the table scrolls sideways.                                                     |
| Recommendations    | ✅   | ✅   | ✅  | ✅  | Table scrolls inside its card at 390.                                                                                                                                   |
| Governance         | ✅   | ✅   | ✅  | ✅  |                                                                                                                                                                         |
| Connections        | ✅   | ✅   | ✅  | ✅  | Sync-history table scrolls inside its card at 768 and 390.                                                                                                              |
| Reports            | ✅   | ✅   | ✅  | ✅  |                                                                                                                                                                         |
| Notifications      | ✅   | ✅   | ✅  | ✅  | Read items are told apart by weight, not opacity (F-16).                                                                                                                |
| Audit log          | ✅   | ✅   | ✅  | ✅  | Action column scrolls at 390.                                                                                                                                           |
| Settings           | ✅   | ✅   | ✅  | ✅  |                                                                                                                                                                         |

✅ no defect found · ⚠️ accepted limitation (see below)

This table records the light theme. For the dark theme see [Dark theme](#dark-theme).

## Dark theme

All 21 pages were captured in the dark theme at the four widths. They were reviewed at 1440
and 390 px in full, and at 1280 and 768 px through the clipped-text report and the automated
checks. No dark-only defect was found:

- surfaces, borders and charts keep their contrast;
- status colours keep their labels and icons;
- the clipped-text report is empty at every width.

Colour contrast in both themes is checked by axe (`tests/e2e/accessibility.spec.ts`).

## Defects found and fixed

| ID  | Defect                                                                                                  | Fix                                                                     |
| --- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| V-1 | Every select trigger clipped long values without an ellipsis (`line-clamp-1` with `nowrap`).            | `src/components/ui/select.tsx`: the value is `truncate` and may shrink. |
| V-3 | Change history at 390 px: the Change column had no minimum width and wrapped a few characters per line. | `src/features/changes/changes-page.tsx`: `min-w-64` on the column.      |

Defects found by the automated checks in the same batch (F-16 accessibility, F-23 header
overflow) are recorded in [the remediation tracker](./remediation/REMEDIATION_PROGRESS.md).

## Accepted limitations

- **V-2: map overview on a phone.** At 390 px the map fits the whole estate (about 120 nodes)
  into the canvas, so labels are too small to read. On a phone the map remains usable:
  - zoom in with pinch or the zoom controls;
  - open full screen;
  - use the Relationships view, which lists every connection as a table;
  - narrow the map with the client, subscription, group and category filters.

  Changing the fit on phones would hide most of the graph behind panning, so the overview is
  kept.

## Not covered

- Signed-in pages screenshot by screenshot (covered by automated overflow, axe and role tests).
- Real browsers other than Chromium, and real devices.
- Print layout of reports beyond the existing report tests.
