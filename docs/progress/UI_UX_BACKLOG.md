# UI/UX backlog (input to phase C7)

> Recorded at the C1–C6 closure on 2026-12-22. **C7.1 (responsiveness) is merged** (PR #56); it closes none of the
> items below. **C7.2 covers requests of the owner only**: scrollbars, the illustration of the sign-in page and its height on
> laptops, and the redesign of the public website with its contact form ([PUBLIC_SITE.md](../PUBLIC_SITE.md)). They are not items of this
> list. **C7.3** (clear data states) answers several items below;
> see [Status after C7.3](#status-after-c73-2026-12-24), and so does the
> [review of all modules](#status-after-the-review-of-all-modules-2026-12-29). Everything else is open and needs separate owner
> approval. Items owned by C7 before this closure stay in
> [DEVELOPMENT_FRAMEWORK.md](../DEVELOPMENT_FRAMEWORK.md#6-finding-ownership).

## Global C7 acceptance requirement

Owner decision, 2026-12-22. It applies to **all 18 modules, reports, print views and exports**, and
C7 is not accepted until each of them meets it:

1. Information is never silently omitted because a provider or application data request failed.
2. These states are clearly distinguished: loading, empty, unavailable, unauthorized, unsupported,
   partial, stale and failed.
3. Users see meaningful, friendly explanations instead of raw Microsoft API errors.
4. Genuine CloudLedger API errors keep appropriate HTTP semantics: an error is never returned as a
   success.
5. Data is never fabricated, and an unavailable value is never replaced with zero.
6. Technical diagnostics (such as Microsoft's status and error code) stay available to authorized
   administrators. They never contain credentials or tokens.

This extends the [integrity contract](../DATA_INTEGRITY_CONTRACT.md) and does not replace it.

CX-J-01 was a task for the whole application (done 2027-01-02) and has [its own section](#application-wide-task-data-already-on-an-open-page-cx-j-01).

## Items

| ID               | Where                                                                                                | Current behavior                                                                                                                             | What C7 should achieve                                                                           | Limits                                                                                       |
| ---------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| O-1              | Monitoring, event history; Operational health report                                                 | An event is called "Ended" once its impact window has passed, although Microsoft may still return "Active"                                   | Show Microsoft's status and CloudLedger's label clearly apart                                    | Never infer mitigation from an end date                                                      |
| O-2              | Action Center, Alerts                                                                                | An alert resolved in Azure stays open until the customer closes it                                                                           | Show Microsoft's condition and the internal workflow status clearly apart                        | Provider state never overwrites the workflow                                                 |
| LIM-POLICY-ID    | Governance, Azure Policy; reports                                                                    | Policy definitions are shown by id, a GUID for built-in policies                                                                             | Make policies readable                                                                           | Never invent names. Microsoft's display names need a new read and an owner decision          |
| CX-C2C6-R-01     | Infrastructure Map                                                                                   | While connections load, a known error of the badge records is hidden                                                                         | Show the known error at once                                                                     | Low, non-blocking (Codex)                                                                    |
| O-3              | Reports: Microsoft sections of the cost, executive, security, health, changes and governance reports | If CloudLedger cannot load the data for such a section, or it is still loading, the section is left out without a message, also when printed | **Mandatory early fix:** say that the section is loading, failed or not available, also in print | Found by code review at closure, not seen in use. Owner decision 2026-12-22: fix early in C7 |
| UX-FORECAST-TEXT | Costs, Dashboard                                                                                     | The explanation of an unavailable forecast is long and repeated                                                                              | Shorten it and show it once                                                                      | Keep Microsoft's reason; the code goes to the administrator diagnostics                      |

## Added by C7.1 (2026-12-22)

Found during the responsiveness work. They are not layout defects, so they were recorded and not fixed. Details:
[04_FINDINGS_AND_REMEDIATION.md](../audit/c7-1-responsiveness/04_FINDINGS_AND_REMEDIATION.md#found-not-fixed-here).

| ID     | Where                                                                                                            | Current behavior                                                                                                                             | What C7 should achieve                                                                           |
| ------ | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| C71-B1 | 15 of 18 modules, shared error message                                                                           | A failed CloudLedger data request shows the message of the database (rule 3 above)                                                           | A friendly explanation; diagnostics only for administrators                                      |
| C71-B2 | Infrastructure Map                                                                                               | If the clients cannot be loaded, it says "No clients yet" (rules 1 and 2)                                                                    | Say that the data could not be loaded                                                            |
| C71-B3 | Settings, Members & access                                                                                       | If the members cannot be loaded, the list is empty without a message (rules 1 and 2)                                                         | Say that the members could not be loaded                                                         |
| C71-B4 | Projects & Environments, number tiles                                                                            | If the counts cannot be loaded, "…" stays, as if still loading (rule 2)                                                                      | Show the values as unavailable                                                                   |
| C71-B5 | Inventory, Infrastructure Map on phones                                                                          | The filters take most of the first screen                                                                                                    | Consider a filter panel that opens on request (a new interaction, so C7.2)                       |
| C71-B6 | Cloud connections (sync history); by its code also Projects, Audit log, client subscriptions                     | A name that loads after the rows of a table stays "—" until the page is loaded again (rule 2)                                                | The name appears as soon as it is loaded                                                         |
| C71-B7 | All amounts in full form: Costs, Budgets, Projects, Clients, resource details, Dashboard, reports (also printed) | The first amount shown in a currency decides whether all later ones get cents. After €1,680.24, €439.85 is shown as "€440" and €0.42 as "€0" | **High priority:** the decimals depend on each amount alone, and a real cost is never shown as 0 |

C71-B6 no longer happens in the sync history: since the redesign of 2026-12-27 it waits for the connections, and its expected failure in
`tests/e2e/responsive/data-states.spec.ts` is a normal test now. The table itself is unchanged, so Projects, the Audit log and the
subscriptions of a client stay open. The expected failure for C71-B1 was turned around in C7.3.

**C71-B7 has high priority**, because "€0" for a real cost breaks
[DATA_INTEGRITY_CONTRACT.md](../DATA_INTEGRITY_CONTRACT.md). It is a display defect only: stored amounts, calculations
and CSV exports are not affected. It has been in `main` since 2026-12-04 (`5bf2d59`) and was not caused by C7.1.
Cause: `formatCurrency` in `src/lib/domain/format.ts` keeps one formatter per currency, but its decimals are taken from
the first amount. The fix needs a test that formats a large and a small amount in both orders.

## Status after C7.3 (2026-12-24)

Owner request after a read-only review of the 18 modules by Codex. On `feature/c7-3-clear-data-states`; the owner approved
the merge of PR #58 once CI passes.

| ID                                                        | Status                                                                                                                                                        |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O-2                                                       | Done: Microsoft's condition and the team's status are shown side by side. The rule is unchanged                                                               |
| O-3                                                       | Done: a section that is loading, failed or not read is named on screen and in print, and printing waits until loading ends. A CSV of an unread source says so |
| UX-FORECAST-TEXT                                          | Done: one short sentence; Microsoft's message and code are under "View details"                                                                               |
| LIM-POLICY-ID                                             | Partly: the display name of the assignment is shown. The name of the definition is open, see below                                                            |
| C71-B1                                                    | Done: a failed request is explained in CloudLedger's words                                                                                                    |
| C71-B4                                                    | Done: the tiles of Projects & Environments say that the count could not be loaded                                                                             |
| O-1, CX-C2C6-R-01, C71-B2, C71-B3, C71-B5, C71-B6, C71-B7 | Open, not part of this request. C71-B7 keeps its high priority                                                                                                |

The full browser suite in CI found four layout defects of C7.3 before the merge, all corrected in the same pull request: a
long state badge left the screen at 320 px; "View details" was only 16 px high; stored messages were cut to two lines, some
without a way to read the rest; and the read state pushed the Inventory table below the first screen of a phone. Complete
reads now take one line there, and a read with something to explain keeps its own row.

Found while testing Microsoft Graph Core (2026-12-25): the Azure connection form checked a field when it was left, and the message
under the last field moved "Verify and connect" while it was being pressed, so the first click was lost. Corrected with the
redesign of connecting (2026-12-26): every form checks on submit.

Open proposals that need an owner decision, because they add a read or a permission:

- **Names of policy definitions:** a new Resource Graph read of `microsoft.authorization/policydefinitions` with the
  existing Reader role. Whether Reader returns every built-in definition must be verified first.
- **Names of users, groups and applications in Azure RBAC:** decided. The owner approved Microsoft Graph Core on
  2026-12-24 as a separate, optional, read-only connection (GR-01, [plan](./MICROSOFT_GRAPH_CORE_PLAN.md)).
  Implemented on 2026-12-25 and tested with synthetic data; the live test is open.

## Status after the review of all modules (2026-12-29)

Owner request: a review of every module in the browser and the improvements it needs, on `feature/microsoft-graph-core`
(draft PR #59). Tested with synthetic data; checks on physical devices are open.

| ID            | Status                                                                                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O-1           | Done: a service event shows Microsoft's status and, apart from it, that its impact window ended or that Microsoft no longer returns it                                 |
| LIM-POLICY-ID | Unchanged: the names of definitions still need the read proposed above                                                                                                 |
| CX-C2C6-R-01  | Done: a known error of the badge records is shown while the connections load                                                                                           |
| C71-B2        | Done: the map says that the clients could not be loaded                                                                                                                |
| C71-B3        | Done: Members & access says that members or invitations could not be loaded                                                                                            |
| C71-B5        | Done: a filter bar with many controls opens on request on a phone; the search stays visible                                                                            |
| C71-B6        | Done in the shared table: it kept the value of a cell for as long as the row existed, so a late name stayed "…" and was sorted as "…". Tested in `pagination.test.tsx` |
| C71-B7        | Done: the decimals depend on each amount alone, and an amount below half a cent reads "<€0.01". Tested in both orders in `format-currency.test.ts`                     |

**Lists.** All lists use one pagination: 25 rows, 10 for detailed records, and a choice of 10, 25 or 50. Another page starts at its first
record. A filter, sorting or client that changes starts the list on page 1. Sorting and CSV files cover the whole list, not the page.
Tested with 0 to 1,200 records in `tests/unit/components/pagination.test.tsx` and against the database in
`tests/e2e/long-lists.spec.ts`.

**Accuracy.** Corrected in this review, apart from the entries above:

| No.   | What was wrong                                                                                                          | Now                                                                                                              |
| ----- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| UR-01 | Inventory and the map said "No data" about the health of every resource: the lists did not read the time of the check   | The time is read; `tests/integration/scopes.test.ts` compares each list with the page of the resource            |
| UR-02 | The map coloured resources without health data like available ones                                                      | Their own colour, "Unknown or no data"                                                                           |
| UR-03 | A page number, or a filter of one client, stayed active for another client                                              | Each list has a key of its search, filters and scope; the table component requires it                            |
| UR-04 | Change history and audit log could repeat or miss rows between pages; their CSV files ended at 5,000 rows               | One total order; files hold the complete list, up to 50,000 rows, and say so when it is cut or changed meanwhile |
| UR-05 | Notifications, sync history, report requests, budget alerts and health events were cut at 200 or 500 without a word     | Read in pages or completely                                                                                      |
| UR-06 | Clients, connections, subscriptions, projects, budgets and the clients of a member ended at 1,000                       | Read completely (`tests/integration/complete-reads.test.ts`)                                                     |
| UR-07 | Two clients with the same Azure resource: a link could open the resource of the other client                            | A resource is found by client and Microsoft id                                                                   |
| UR-08 | Findings with severity Critical were not counted on the dashboard and in reports                                        | Counted; severities Microsoft did not return are named so                                                        |
| UR-09 | A budget without cost data was drawn as 0 % used                                                                        | "No cost data", without a bar                                                                                    |
| UR-10 | The numbers of a client opened the module for the client, or the subscription, chosen before                            | They open the whole client                                                                                       |
| UR-11 | "No impacted resources listed" while the list was loading, failed or incomplete; an unreported extension counted as off | Each state has its own words                                                                                     |
| UR-12 | One directory was "Partial" in Connections and "Degraded" in Identity                                                   | One main state with the same word on the dashboard, in Connections, Clients and Identity                         |
| UR-13 | The dashboard called a source that was read only in part "not available"                                                | "Read only in part", apart from sources that are not available                                                   |

**Independent review** (Codex, read-only, on a separate checkout, three parts). Confirmed and corrected: UR-06, UR-07, the second half
of UR-10, UR-11, a list that changes during an export, the page of an earlier filter that came back, an attempt time shown for sources with
different times, demo and live counting active events differently, no message after a failed export, the wording of a very small negative
amount, a table that kept its page after a filter change, the sorting of the sync history and the report requests (now in the database), the
connection state on the dashboard apart from the last sync, and the list of what the retention period removes. Checked and not a defect: the
first record under the top bar after a page change (the page keeps 72 px free, tested in the browser), and exactly 1,000 rows (the database
answers with an empty page, tested).

A second round looked at these corrections alone. Corrected: "No impacted resources listed" also appeared when the last complete read was
old or a newer one was incomplete; an extension state other than True and False counted as off; impacted resources were matched by the id of
the event without the client; clients, connections, subscriptions, projects, budgets and the clients of a member are read again when the
list changed between two requests, and fail rather than leave a row out.

**Known limitation.** Long lists of synchronized records and CSV files are read in several requests. A row that is added or removed
meanwhile is noticed when a record repeats or the total changes, and the file says so. One removed and one added at the same moment can
stay unnoticed. A reading at one point in time needs a function in the database, so a migration.

**Proposed, not built:** a tenant (directory) filter for the whole application. Today the top bar chooses the client, subscription,
project and environment, and Identity chooses its directory. A tenant filter would need one rule for modules whose data has no tenant
(budgets, projects, audit log), for clients whose Azure and Microsoft Graph tenants differ, and for links and reports. It changes the
scope model and needs its own approval.

## Status after the targeted correction of forms and details (2026-12-30)

Requested by the owner after an independent look at the application with real data: the scope of forms, the three
answers about a connection, and everything that opens inside a page. No new module, no migration, no new Microsoft
source or permission.

**One order for every record.** `src/features/shared/record-panel.tsx` shows a recommendation, finding, alert, policy
state or directory object in the same order: name and state, what Microsoft says and what can be done, the team's part,
technical details (closed), history. The team's part stands beside the text on a wide screen and Save stays in sight.
Closing with unsaved input asks first, also in the forms.

**Corrected**

| No.   | What was wrong                                                                                                                 | Now                                                                                                                   |
| ----- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| UF-01 | A new rule was stored for **all clients** although the page showed one client                                                  | It takes the client of the page. With all clients the form asks, and "Whole organization" is always somebody's choice |
| UF-02 | A member with access to some clients saw "Rule updated" for a rule of the whole organization, although the database refused it | The choice is not offered, and a refused change is an error (`tests/integration/whole-organization-records.test.ts`)  |
| UF-03 | "Last successful sync" was also written for a partial one                                                                      | The last sync has its own result. The connection, the last sync and the age of the data are three answers             |
| UF-04 | A resource said "no maintenance" when only the update assessment had been read                                                 | Update assessment, scheduled maintenance and Service Health impact each answer for themselves                         |
| UF-05 | An identity report with a subscription, project or environment was empty                                                       | The form does not offer these filters and names the directories the report covers                                     |
| UF-06 | "Client: Unspecified" in an Azure change looked like the CloudLedger client                                                    | "Application used", as the field means                                                                                |
| UF-07 | "No data" and "Online" stood beside each other on a resource                                                                   | "Resource Health" and "Resource status" are named                                                                     |
| UF-08 | A connection was called "… (Microsoft Graph) (Microsoft Graph)"                                                                | The service is named once                                                                                             |
| UF-09 | Hourly metrics over two days showed every hour twice, without the day                                                          | The day, and that the times are UTC                                                                                   |
| UF-10 | A report of all clients did not say that it covers only those the member can open                                              | "All clients you have access to"                                                                                      |
| UF-11 | A connection whose secret had expired could still be called "Connected" while earlier data was stored                          | "Failed", with the date of the data that is shown                                                                     |
| UF-12 | A percentage typed into a budget and not added was lost on saving or closing                                                   | It counts as typed: saved, refused with a reason, or asked about                                                      |
| UF-13 | "Apply" used the preview of the rules as it was, also after a rule or a resource had changed                                   | It checks again and applies only what the list shows; otherwise the list is renewed and nothing changes               |
| UF-14 | A note for a recommendation was lost when an earlier record of it was opened                                                   | It asks first                                                                                                         |
| UF-15 | A client card did not say that a count was incomplete                                                                          | "Not completely read: Defender findings"                                                                              |
| UF-16 | A record without a resource was said to concern the subscription                                                               | Only when Microsoft's ID says so                                                                                      |

UF-11 to UF-16 come from the independent review of this change; the first of them existed before it. A second round on
the corrections alone led to three more: an open alert keeps its note when a refresh no longer has the alert, an old count
whose repetition failed says both, and "Azure returned nothing" for Resource Health is said only for a current read.

**Simpler:** configuration as properties or raw JSON, both from the same cleaned copy; the sources of a connection as a
table with a filter by state; budget thresholds as buttons with their amounts; the optional parts of a client closed,
with what they hold; settings in three groups; what a preview of the rules would change, resource by resource; tables
with several lines per row start with 10 rows; Save and Cancel stay in sight in long dialogs; the audit log names a
provider, role or report as the pages do, with the stored code in its details.

**Proposed, not built**

- **Microsoft's own link of an Advisor recommendation.** Advisor can return one (`learnMoreLink`). CloudLedger does not
  read it today, so the panel links to Microsoft's list of recommendations of the same category. Reading it changes the
  provider contract.
- **Checking and applying the classification rules in one step.** "Apply" evaluates the rules again right before it
  stores the result. A change by another person in the moment between the two is not noticed (a manual assignment is
  never overwritten). Closing that gap needs a database function, so a migration.
- **One directory in an identity report.** The report covers all directories of the client, each by itself. Choosing one
  needs a new key in the stored scope of a report, so a migration.

## Application-wide task: data already on an open page (CX-J-01)

Recorded 2026-12-25 by decision of the owner, after the independent review of Microsoft Graph Core. **Done 2027-01-02**, approved as
the security correction before hosting. No migration and no change of the authorization rules.

**What happened before.** The database refused every new request of a member whose role, client or membership was taken away, but what
was already loaded stayed on the open page, in open details and prepared reports, and in the memory of the tab until a reload.

**What happens now.** All modules, dialogs and reports are drawn inside one place, `src/features/live/live-root.tsx`, and read through
its repository. An open page reads the member's own access again:

- every 30 seconds while it is visible, every 2 minutes in a background tab;
- at once when the tab is shown again, the network returns, another page is opened, a request fails or another tab noticed a change.

| The answer                                       | The open page                                                                                                                                                                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The same access                                  | Nothing changes                                                                                                                                                                                                                       |
| More access                                      | Stays, with what was typed, and reads its data again                                                                                                                                                                                  |
| Less: a permission or a client was taken away    | The page, open dialogs, details, search results and reports are removed, all loaded data is dropped, requests still running get no answer, and the page opens again with the current access and the message "Your access has changed" |
| No membership any more                           | All loaded data is dropped and the browser leaves the page: another organization or the start page, which explains it once                                                                                                            |
| Signed out, another person, or the session ended | All loaded data is dropped and the browser goes to the sign-in                                                                                                                                                                        |
| No answer for 5 minutes                          | The page is covered and hidden, also for print and screen readers, until an answer arrives. What was typed is still there                                                                                                             |

- **"Back" and the browser's own copy.** A page that the browser brings back from its memory is hidden until a check that began
  afterwards confirms the access. After a sign-out or removal "Back" loads nothing.
- **Restored tabs** are loaded from the server with the access of that moment. A chosen client that was taken away is forgotten.
- **The next person in the same tab** starts with empty memory, also without a reload in between.

**Limits**

- Up to 30 seconds (2 minutes in a background tab) pass before an unused page notices. Browsers may slow down or freeze background
  tabs; such a tab asks when it is shown.
- What a person already saw, copied, printed or downloaded cannot be taken back.
- What was typed and not saved is lost when access is taken away. The message says so. It is kept in every other case.
- The check costs three small reads each time.
- Chromium currently does not keep our pages in its memory for "Back", because they are marked `no-store`. The test removes the mark to
  prove the protection for browsers and versions that do keep them.
- Row level security stays the protection; this never replaces it.

**Tests:** `tests/unit/components/live-access.test.tsx`, `tests/unit/data/access.test.ts` and, in real pages with synthetic data,
`tests/e2e/access-changes.spec.ts`. The refusal by the database: `tests/integration/rls.test.ts`.
