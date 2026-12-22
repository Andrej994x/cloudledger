# C7.1 — Remaining limitations

## What was not tested

1. **No physical device.** Every result comes from desktop builds of Chromium, Firefox and WebKit on
   Windows that emulate a screen size, pixel ratio and touch. This does not show how a real phone or
   tablet behaves: its keyboard, browser bars, notch, gestures, speed or the text size chosen by its
   owner. Real iPhone, iPad and Android checks are still to be done, see
   [MANUAL_TESTING.md](../../MANUAL_TESTING.md).
2. **On-screen keyboard.** It is imitated by making the window half as high. That is what Chrome and
   Firefox on Android do with `interactive-widget=resizes-content`. Safari on iOS ignores this setting
   and lays the keyboard over the page; dialogs scroll in themselves there, but this was not seen on a
   device.
3. **Firefox** cannot emulate a mobile device. Its phone sizes are narrow windows without touch, so the
   touch tests run in Chromium and WebKit only.
4. **WebKit** is Playwright's build, not Safari. The keyboard tests are skipped there because Safari
   reaches links with the Tab key only after a setting is changed.
5. **Browser zoom** is measured as the CSS size it produces (1280 px at 125, 150, 200 and 400 %), not
   with the zoom control of the browser.
6. **Roles** between owner and viewer were not measured separately. Their pages use the same layouts
   with fewer modules or buttons.
7. **Connect Azure, last step.** The page after a successful connection needs a real Azure sign-in,
   which this phase must not make. It was not executed. The steps before it were.
8. **Paper.** PDF files were made with Chromium only and compared as text and by their layout; nothing
   was printed on paper.
9. **Screen readers** were not used.

## What stays as it is

- **Wide tables scroll sideways on small screens, and the inventory also on a 1280 px laptop**, because
  its nine columns are now all shown. Users can hide columns with "Columns".
- **Filters take a lot of height on phones** (Inventory, Map). A collapsible filter panel would be a new
  interaction and belongs to C7.2.
- **Many controls are below the preferred 44 × 44 px on touch devices.** Buttons, fields, tabs and menu
  entries are now 40 to 48 px high, but links in text and tables, and small buttons in table rows, are not:
  about 81 % of all measured controls miss 44 px in width or height (95 % before). All meet the 24 × 24 px
  of WCAG 2.5.8, by their size or by the space around them.
- **The smallest text is 10 px** (badge of unread notifications, some labels), as before.
- **On iOS, the keyboard may cover the lower part of a dialog** until the user scrolls in it (see 2).
- **Chart labels** are thinned out on narrow screens by the chart library; every value stays available by
  tapping the chart.
- **A chart redraws a moment after the window changes.** For a fraction of a second after turning a device it can be too
  wide; see the final rerun in [05](./05_AUTOMATED_TEST_RESULTS.md#final-acceptance-rerun).

## Open defects that are not about layout

C71-B1 to C71-B4, C71-B6, **C71-B7 (high priority)** and **O-3** are open; see [04_FINDINGS_AND_REMEDIATION.md](./04_FINDINGS_AND_REMEDIATION.md#found-not-fixed-here)
and the [C7 backlog](../../progress/UI_UX_BACKLOG.md).
