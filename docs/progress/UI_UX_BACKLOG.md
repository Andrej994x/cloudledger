# UI/UX backlog (input to phase C7)

> Recorded at the C1–C6 closure on 2026-12-22. **C7 has not started** and needs separate owner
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

## Items

| ID               | Where                                                                                                | Current behavior                                                                                                                             | What C7 should achieve                                                                           | Limits                                                                                       |
| ---------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| O-1              | Monitoring, event history; Operational health report                                                 | An event is called "Ended" once its impact window has passed, although Microsoft may still return "Active"                                   | Show Microsoft's status and CloudLedger's label clearly apart                                    | Never infer mitigation from an end date                                                      |
| O-2              | Action Center, Alerts                                                                                | An alert resolved in Azure stays open until the customer closes it                                                                           | Show Microsoft's condition and the internal workflow status clearly apart                        | Provider state never overwrites the workflow                                                 |
| LIM-POLICY-ID    | Governance, Azure Policy; reports                                                                    | Policy definitions are shown by id, a GUID for built-in policies                                                                             | Make policies readable                                                                           | Never invent names. Microsoft's display names need a new read and an owner decision          |
| CX-C2C6-R-01     | Infrastructure Map                                                                                   | While connections load, a known error of the badge records is hidden                                                                         | Show the known error at once                                                                     | Low, non-blocking (Codex)                                                                    |
| O-3              | Reports: Microsoft sections of the cost, executive, security, health, changes and governance reports | If CloudLedger cannot load the data for such a section, or it is still loading, the section is left out without a message, also when printed | **Mandatory early fix:** say that the section is loading, failed or not available, also in print | Found by code review at closure, not seen in use. Owner decision 2026-12-22: fix early in C7 |
| UX-FORECAST-TEXT | Costs, Dashboard                                                                                     | The explanation of an unavailable forecast is long and repeated                                                                              | Shorten it and show it once                                                                      | Keep Microsoft's reason; the code goes to the administrator diagnostics                      |
