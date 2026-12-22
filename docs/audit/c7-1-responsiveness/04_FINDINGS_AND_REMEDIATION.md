# C7.1 — Findings and remediation

Severity: **High** — information or an action cannot be reached or read at a supported size.
**Medium** — it can be reached, but only with difficulty or not in every way (for example not with a
keyboard). **Low** — it works, but looks unfinished. No finding was critical (loss of data, or a module
that cannot be used at all).

"Matrix" is the automated measurement of every screen at 43 viewports; the numbers are in
[03_RESPONSIVE_COVERAGE_MATRIX.md](./03_RESPONSIVE_COVERAGE_MATRIX.md). To reproduce a finding, open the
baseline commit `8328eaf` at the viewport shown.

## Fixed

### C71-01 — Report previews run off the screen

- **Severity:** High · **Status:** Fixed
- **Where:** `/reports/view`, all 8 report types
- **Viewports:** 320 to 1194 px, depending on the report
- **Steps:** Open Reports, then the preview of “Client infrastructure” on a tablet.
- **Expected:** The report adapts; wide tables scroll in their own box.
- **Actual (baseline):** The page scrolled sideways and up to a third of the report lay outside the screen (page overflow on 15 of the 16 previews).
- **Fix:** Grid tracks may shrink, key figures wrap, and report tables scroll in their own box (`TableScroll`).
- **Evidence:** Matrix (page-overflow, offscreen); print test

### C71-02 — Table columns disappear without a message

- **Severity:** High · **Status:** Fixed
- **Where:** Inventory, Costs, Recommendations, Microsoft security
- **Viewports:** 320 to 1535 px, depending on the column
- **Steps:** Open Inventory on a phone and look for Region or Project.
- **Expected:** No information is removed to fit a screen.
- **Actual (baseline):** Up to 8 of 9 columns were hidden by the width alone; nothing said so.
- **Fix:** No column is hidden by width. On a phone the most important ones come first (`narrowOrder`), the others are reached by scrolling sideways; the edge of the table shows that there is more. Users still choose columns themselves.
- **Evidence:** Matrix (hidden-column); interaction tests “a wide table scrolls”, “columns chosen by the user”

### C71-03 — The map cannot be read on a phone

- **Severity:** High · **Status:** Fixed
- **Where:** Infrastructure Map
- **Viewports:** Phones, upright and sideways
- **Steps:** Open the map on a phone.
- **Expected:** Resource names are readable; details can be opened.
- **Actual (baseline):** The whole estate was fitted into the screen at 19 % zoom, so a resource was 41 px wide; the legend covered a third of the map and the filters formed one long column.
- **Fix:** The map starts at the first column in a readable size (70 %), the legend opens on request, filters stand in two columns, details scroll into view after a tap, and the map fits itself again after rotation. The mini map is left out on low screens.
- **Evidence:** Interaction tests “the map shows readable nodes”, “the map refits when the phone is turned”

### C71-04 — Long names are cut without a way to read them

- **Severity:** High · **Status:** Fixed
- **Where:** Dashboard, Clients, Inventory, Connections, Budgets, Audit log and others
- **Viewports:** All, worst below 768 px
- **Steps:** Use a client name of 75 characters and open Clients on a phone.
- **Expected:** Long values wrap or can be opened.
- **Actual (baseline):** Names, ids and messages ended in “…”; on a touch device the full value could not be shown.
- **Fix:** Names and ids wrap (`wrap-anywhere`); messages are shown in full.
- **Evidence:** Matrix (truncated) with names of up to 88 characters

### C71-05 — Dashboard and Clients scroll sideways with long names

- **Severity:** High · **Status:** Fixed
- **Where:** Dashboard, Clients
- **Viewports:** 320 to 667 px
- **Steps:** As above, on 390 px.
- **Expected:** The page keeps the width of the screen.
- **Actual (baseline):** Cards became wider than the page.
- **Fix:** Every grid column may shrink below its content (base rule for `grid`), and text wraps.
- **Evidence:** Matrix (page-overflow)

### C71-06 — Client cards partly out of reach

- **Severity:** Medium · **Status:** Fixed
- **Where:** Clients
- **Viewports:** 320×568
- **Steps:** Open Clients with a long client name and try to open the card.
- **Expected:** The whole card can be pressed.
- **Actual (baseline):** The card reached outside the screen, so its centre could not be pressed.
- **Fix:** As C71-05.
- **Evidence:** Matrix (covered)

### C71-07 — Maintenance records widen the page

- **Severity:** Medium · **Status:** Fixed
- **Where:** Monitoring, maintenance
- **Viewports:** 320 to 568 px
- **Steps:** Open Monitoring, Maintenance with a long resource name.
- **Expected:** Names wrap.
- **Actual (baseline):** An unbroken resource name of 88 characters widened the page.
- **Fix:** The shared resource reference (`ResourceRef`) wraps.
- **Evidence:** Matrix (page-overflow)

### C71-08 — Sideways-scrolling tables cannot be reached with the keyboard

- **Severity:** Medium · **Status:** Fixed
- **Where:** All plain tables: Defender plans, Azure Policy, Azure RBAC, backup jobs, audit log, change history
- **Viewports:** 320 to 1024 px
- **Steps:** Press Tab until the table should have focus, then the right arrow.
- **Expected:** A scrolling area takes focus and scrolls with the arrow keys (WCAG 2.1.1).
- **Actual (baseline):** The hidden columns could only be reached with a mouse or finger.
- **Fix:** `TableScroll` takes focus and has a name, but only while there is something to scroll.
- **Evidence:** Matrix (keyboard-scroll); interaction test “a sideways-scrolling table takes focus”

### C71-09 — Configuration and evidence blocks cannot be scrolled with the keyboard

- **Severity:** Medium · **Status:** Fixed
- **Where:** Resource, Configuration; security finding; recommendation
- **Viewports:** All
- **Steps:** Open Configuration of a resource and press Tab.
- **Expected:** The block takes focus.
- **Actual (baseline):** It did not.
- **Fix:** New shared `CodeBlock`; long lines wrap in print.
- **Evidence:** Matrix (keyboard-scroll)

### C71-10 — Keyboard focus hides behind the sticky header

- **Severity:** Medium · **Status:** Fixed
- **Where:** All module pages
- **Viewports:** All; seen at 390, 640, 1024 px
- **Steps:** Press Tab, then Shift+Tab, through Inventory.
- **Expected:** The focused control is visible (WCAG 2.4.11).
- **Actual (baseline):** Table headings, “Refine” and links were scrolled to the very top, under the header.
- **Fix:** Scrolling to a focused element leaves room for the header (`scroll-padding-top`).
- **Evidence:** Interaction tests “focus is never lost behind the header”

### C71-11 — Focus is lost after closing the navigation or a dialog

- **Severity:** Medium · **Status:** Fixed
- **Where:** Navigation sheet and every dialog opened by a button or menu
- **Viewports:** All
- **Steps:** Open “New budget” with Enter and close it with Escape.
- **Expected:** The focus returns to “New budget” (WCAG 2.4.3).
- **Actual (baseline):** It returned to the top of the page.
- **Fix:** Dialogs, sheets and confirmations remember what opened them (`useReturnFocus`).
- **Evidence:** Interaction tests “closing a dialog gives the focus back”, “phone-width navigation”

### C71-12 — Dialogs and panels reach past the screen

- **Severity:** High · **Status:** Fixed
- **Where:** New client, notifications, filters, map selectors, connection confirmations
- **Viewports:** Small and low screens; “New client” up to 430 px wide
- **Steps:** Open “New client” at 320×568 and try to press “Create client”; open the notifications at 568×320.
- **Expected:** Everything in an open layer can be reached.
- **Actual (baseline):** “Create client”, “Cancel” and several fields could not be reached at 320×568; at low heights notifications and “View all notifications” lay outside the screen. 8 of the 35 layers left the screen at some size.
- **Fix:** Heights follow the visible area (`dvh`), every layer scrolls in itself, and browsers that support it shrink the page above the keyboard (`interactive-widget`).
- **Evidence:** Overlay test at 12 viewports (the same test fails on the baseline); interaction tests with an open keyboard and a shrinking window

### C71-13 — Controls are small for a finger

- **Severity:** Medium · **Status:** Fixed
- **Where:** Buttons, fields, tabs, menu entries, navigation, check boxes
- **Viewports:** Touch devices
- **Steps:** Tap “Refine” or a tab on a phone.
- **Expected:** About 44 × 44 px where practical, never below 24 × 24 px.
- **Actual (baseline):** Many controls were 28 to 36 px high, navigation entries 32 px; the cross of the search was 16 × 16 px.
- **Fix:** Larger sizes on touch devices only (`pointer: coarse`); small symbols keep their look but have a larger area.
- **Evidence:** Matrix (small-target); counts of controls below 44 px in the result files

### C71-14 — iOS zooms into fields

- **Severity:** Medium · **Status:** Fixed
- **Where:** All forms
- **Viewports:** iPhone and iPad
- **Steps:** Tap a field.
- **Expected:** The page keeps its size.
- **Actual (baseline):** Text below 16 px makes Safari zoom in and stay there.
- **Fix:** 16 px in fields on touch devices.
- **Evidence:** Interaction test checks the size; the zoom itself only shows on a real device

### C71-15 — Scope controls crowd the header on phones

- **Severity:** Medium · **Status:** Fixed
- **Where:** Application header
- **Viewports:** 320 to 767 px
- **Steps:** Open any page as a member of two organizations.
- **Expected:** Organization, client and scope can be read and used.
- **Actual (baseline):** They shared one row with search, notifications and account and were cut to a few letters.
- **Fix:** A second row below 768 px; only the first row stays while scrolling.
- **Evidence:** Interaction test “the header keeps its first row”; existing test F-23

### C71-16 — Reports are wider than the paper

- **Severity:** Medium · **Status:** Fixed
- **Where:** Print layout of the executive, optimization, client infrastructure and cost reports
- **Viewports:** A4: 28 to 221 px too wide
- **Steps:** Print the client infrastructure report with long names.
- **Expected:** Every column is on the paper.
- **Actual (baseline):** The last columns reached past the edge, and long project and subscription names were cut.
- **Fix:** In print, long ids and names break and savings estimates wrap. Rows, columns and values are unchanged.
- **Evidence:** Print test: 16 reports on A4, US Letter and A4 landscape, same rows and columns as on screen

### C71-17 — The demo tour leaves the screen

- **Severity:** Medium · **Status:** Fixed
- **Where:** Demo
- **Viewports:** 320 px wide; 720 px high
- **Steps:** Start the tour at 320×568 or 1280×720.
- **Expected:** Every step and its buttons are visible.
- **Actual (baseline):** Step 2 started 12 px left of the screen at 320 px; step 7 ended 12 px below it at 1280×720.
- **Fix:** The card is measured and kept inside the screen.
- **Evidence:** Interaction tests “every step stays on a … screen”

### C71-18 — Period buttons wrap or are cut

- **Severity:** Low · **Status:** Fixed
- **Where:** Costs, Changes, Inventory views, resource metrics
- **Viewports:** 320 to 480 px
- **Steps:** Open Costs on a phone.
- **Expected:** One row that can be scrolled.
- **Actual (baseline):** Labels broke into two lines or were cut.
- **Fix:** Segmented controls scroll sideways in one row.
- **Evidence:** Matrix; screenshots

### C71-19 — Tabs give no hint that there are more

- **Severity:** Low · **Status:** Fixed
- **Where:** Monitoring, resource details, Settings
- **Viewports:** 320 to 768 px
- **Steps:** Open Monitoring on a phone.
- **Expected:** It is visible that the row continues, and the open tab is shown.
- **Actual (baseline):** The row was cut at the edge; an open tab could be outside.
- **Fix:** The edge fades out and the open tab scrolls into view.
- **Evidence:** Interaction test “tabs that do not fit scroll”

### C71-20 — Secure Score is squeezed beside its title

- **Severity:** Low · **Status:** Fixed
- **Where:** Microsoft security
- **Viewports:** 320 to 639 px
- **Steps:** Open Microsoft security on a phone.
- **Expected:** Title and scores are readable.
- **Actual (baseline):** Two narrow columns.
- **Fix:** They stand below each other.
- **Evidence:** Screenshots

### C71-21 — Links in Service Health events are too close together

- **Severity:** Low · **Status:** Fixed
- **Where:** Monitoring, maintenance
- **Viewports:** From 600 px
- **Steps:** Open an event with several resources.
- **Expected:** At least 24 px per target.
- **Actual (baseline):** Lines of 16 px.
- **Fix:** Higher lines in that list.
- **Evidence:** Matrix (small-target)

### C71-22 — Large screens leave most of the width empty

- **Severity:** Low · **Status:** Fixed
- **Where:** All module pages
- **Viewports:** From 2000 px
- **Steps:** Open the dashboard at 3440 px.
- **Expected:** The width is used without very long lines.
- **Actual (baseline):** Content stopped at 1400 px.
- **Fix:** Up to 1760 px from 2000 px on.
- **Evidence:** Screenshots at 3440×1440

### C71-23 — Punctuation moves to a line of its own

- **Severity:** Low · **Status:** Fixed
- **Where:** Reset password, invitation, account
- **Viewports:** 320 to 430 px
- **Steps:** Open a reset link on a phone.
- **Expected:** The sentence flows.
- **Actual (baseline):** The full stop after a long address started a new line.
- **Fix:** The address wraps as text.
- **Evidence:** Screenshots

### C71-24 — Check boxes in a list of clients are too close together

- **Severity:** Medium · **Status:** Fixed
- **Where:** Settings, "Invite member" and "Change role or access" for a member restricted to certain clients;
  subscriptions of a connection on touch devices
- **Viewports:** All
- **Steps:** Open Settings, Members & access, "Change role or access" of a restricted member.
- **Expected:** At least 24 px per check box (WCAG 2.5.8).
- **Actual (baseline):** Check boxes of 16 px stood in lines less than 24 px apart.
- **Fix:** Lines of at least 28 px, and 40 px on touch devices; long client names wrap.
- **Evidence:** Overlay tests "member-role" and "invite-member-clients". They failed before the fix. The first full runs
  had missed it, because they opened the dialog of a member without this list.

## Found, not fixed here

These are not layout defects. By the owner's rule they are documented and not fixed silently; they are
recorded in the [C7 backlog](../../progress/UI_UX_BACKLOG.md).

| ID     | Where                                                        | Steps                                                                    | Actual                                                                                                                      | Expected                                                                                 | Status |
| ------ | ------------------------------------------------------------ | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------ |
| C71-B1 | 15 of the 18 modules, shared error message (`ErrorState`)    | Let CloudLedger's own data requests answer with an error (HTTP 500)      | The page shows the message of the database as it is                                                                         | A friendly explanation; technical details only for administrators                        | Open   |
| C71-B2 | Infrastructure Map                                           | The same, or a refused request (HTTP 403)                                | "No clients yet. Add a client and connect a cloud account" although clients exist and only could not be loaded              | Say that the data could not be loaded                                                    | Open   |
| C71-B3 | Settings, Members & access                                   | The same                                                                 | The list of members is empty, without a message                                                                             | Say that the members could not be loaded                                                 | Open   |
| C71-B4 | Projects & Environments, number tiles                        | The same                                                                 | The tiles show "…" for ever, as if they were still loading                                                                  | Show the values as unavailable                                                           | Open   |
| C71-B6 | Cloud connections (sync history), and by its code Projects, Audit log and client subscriptions | Let the connections load later than the synchronization jobs | The column "Connection" shows "—" for every row until the page is loaded again; the table keeps the value it worked out first | The name appears as soon as it is loaded | Open |
| C71-B7 | Every amount in full form (`formatCurrency`): Costs, Budgets, Projects, Clients, resource details, Dashboard, reports | Show an amount of 1,000 or more first, then a smaller one in the same currency | The first amount decides the decimals of all later ones: €439.85 becomes "€440", €0.42 becomes "€0". If a small amount comes first, all keep their cents | The decimals depend on each amount alone; a real cost is never shown as 0 | Open, **high priority** |

C71-B7 was found in the final acceptance verification, on two screenshots of the Projects page that showed the same
amounts with and without cents, and was reproduced with the function alone. The function is the same in `main` (since
2026-12-04). Stored amounts, calculations and CSV exports do not use it. C71-B6 was seen on the Projects page in the same
pictures.

**O-3** (a report leaves out a Microsoft section it cannot load) is **still open** and stays a mandatory
early C7 fix. C7.1 changed the layout of reports only.
