# C7.1 — Responsive coverage matrix

Generated from the result files of the runs by `scripts/responsive-report.mjs`. A number such as
`43/43` means: measured at 43 viewports, 43 without a problem. A combination that was not executed
is shown as "not run" and is never counted as passed. All engines are emulated on a desktop computer;
**no physical device was tested**.

## Combinations

| Run | Screens | Combinations | Without a problem |
| --- | --- | --- | --- |
| Baseline (`8328eaf`), Chromium | 159 | 6837 | 5313 |
| Final, chromium | 166 | 7138 | 7138 |
| Final, firefox | 166 | 7138 | 7138 |
| Final, webkit | 166 | 7138 | 7138 |

## Problems by kind

One problem is one element at one viewport, so a single cause can appear many times.

| Kind | Baseline (Chromium) | Final chromium | Final firefox | Final webkit |
| --- | --- | --- | --- | --- |
| page-overflow | 241 | 0 | 0 | 0 |
| offscreen | 5116 | 0 | 0 | 0 |
| clipped | 0 | 0 | 0 | 0 |
| truncated | 1560 | 0 | 0 | 0 |
| covered | 4 | 0 | 0 | 0 |
| hidden-column | 1300 | 0 | 0 | 0 |
| keyboard-scroll | 327 | 0 | 0 | 0 |
| small-target | 29 | 0 | 0 | 0 |

## Dialogs, menus and data states

| Group | chromium | firefox | webkit |
| --- | --- | --- | --- |
| Dialogs, sheets, menus and popovers × overlay viewports | 420/420 | 420/420 | 420/420 |
| Failed, refused and loading data × 18 modules × 4 viewports | 216/216 | 216/216 | 216/216 |

## By viewport

Screens without a problem / screens measured.

| Viewport (CSS px) | Baseline | chromium | firefox | webkit |
| --- | --- | --- | --- | --- |
| 1280x720 | **139/159** | 166/166 | 166/166 | 166/166 |
| 1366x768 | **140/159** | 166/166 | 166/166 | 166/166 |
| 1440x900 | **142/159** | 166/166 | 166/166 | 166/166 |
| 1536x864 | **147/159** | 166/166 | 166/166 | 166/166 |
| 1920x1080 | **155/159** | 166/166 | 166/166 | 166/166 |
| 2560x1440 | **155/159** | 166/166 | 166/166 | 166/166 |
| 3440x1440 | **155/159** | 166/166 | 166/166 | 166/166 |
| 3840x2160 | **155/159** | 166/166 | 166/166 | 166/166 |
| 639x900 | **112/159** | 166/166 | 166/166 | 166/166 |
| 640x900 | **110/159** | 166/166 | 166/166 | 166/166 |
| 767x900 | **117/159** | 166/166 | 166/166 | 166/166 |
| 768x900 | **119/159** | 166/166 | 166/166 | 166/166 |
| 1023x900 | **134/159** | 166/166 | 166/166 | 166/166 |
| 1024x900 | **127/159** | 166/166 | 166/166 | 166/166 |
| 1279x900 | **138/159** | 166/166 | 166/166 | 166/166 |
| 1280x900 | **139/159** | 166/166 | 166/166 | 166/166 |
| 1535x900 | **143/159** | 166/166 | 166/166 | 166/166 |
| 1536x900 | **147/159** | 166/166 | 166/166 | 166/166 |
| zoom-125 | **127/159** | 166/166 | 166/166 | 166/166 |
| zoom-150 | **125/159** | 166/166 | 166/166 | 166/166 |
| zoom-200 | **110/159** | 166/166 | 166/166 | 166/166 |
| reflow-400 | **92/159** | 166/166 | 166/166 | 166/166 |
| 320x568 | **92/159** | 166/166 | 166/166 | 166/166 |
| 360x640 | **95/159** | 166/166 | 166/166 | 166/166 |
| 375x667 | **95/159** | 166/166 | 166/166 | 166/166 |
| 390x844 | **95/159** | 166/166 | 166/166 | 166/166 |
| 393x852 | **95/159** | 166/166 | 166/166 | 166/166 |
| 412x915 | **96/159** | 166/166 | 166/166 | 166/166 |
| 430x932 | **98/159** | 166/166 | 166/166 | 166/166 |
| 480x800 | **104/159** | 166/166 | 166/166 | 166/166 |
| 600x960 | **111/159** | 166/166 | 166/166 | 166/166 |
| 768x1024 | **119/159** | 166/166 | 166/166 | 166/166 |
| 820x1180 | **123/159** | 166/166 | 166/166 | 166/166 |
| 834x1194 | **123/159** | 166/166 | 166/166 | 166/166 |
| 1024x768 | **127/159** | 166/166 | 166/166 | 166/166 |
| 1180x820 | **135/159** | 166/166 | 166/166 | 166/166 |
| 1194x834 | **135/159** | 166/166 | 166/166 | 166/166 |
| 568x320 | **110/159** | 166/166 | 166/166 | 166/166 |
| 667x375 | **112/159** | 166/166 | 166/166 | 166/166 |
| 844x390 | **123/159** | 166/166 | 166/166 | 166/166 |
| 932x430 | **130/159** | 166/166 | 166/166 | 166/166 |
| 960x600 | **132/159** | 166/166 | 166/166 | 166/166 |
| 1180x600 | **135/159** | 166/166 | 166/166 | 166/166 |

## By screen

Viewports without a problem / viewports measured. The access names are explained in
[01_ROUTE_AND_COMPONENT_INVENTORY.md](./01_ROUTE_AND_COMPONENT_INVENTORY.md).

| Screen | Route | Access | Baseline | chromium | firefox | webkit |
| --- | --- | --- | --- | --- | --- | --- |
| accept-terms | `/accept-terms` | no-terms | 43/43 | 43/43 | 43/43 | 43/43 |
| connect-azure-credentials | `/app/connections/new` | first-client | not run | 43/43 | 43/43 | 43/43 |
| connect-azure-details | `/app/connections/new` | first-client | not run | 43/43 | 43/43 | 43/43 |
| connect-azure-errors | `/app/connections/new` | first-client | not run | 43/43 | 43/43 | 43/43 |
| connect-azure-prepare | `/app/connections/new` | first-client | not run | 43/43 | 43/43 | 43/43 |
| demo-actions | `/demo/actions` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-audit | `/demo/audit` | demo | **18/43** | 43/43 | 43/43 | 43/43 |
| demo-budgets | `/demo/budgets` | demo | **27/43** | 43/43 | 43/43 | 43/43 |
| demo-changes | `/demo/changes` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-changes-activity | `/demo/changes` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-changes-azure | `/demo/changes` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-client-cloud | `/demo/clients/[id]` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-client-overview | `/demo/clients/[id]` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-client-projects | `/demo/clients/[id]` | demo | **35/43** | 43/43 | 43/43 | 43/43 |
| demo-clients | `/demo/clients` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-connections | `/demo/connections` | demo | **8/43** | 43/43 | 43/43 | 43/43 |
| demo-costs | `/demo/costs` | demo | **27/43** | 43/43 | 43/43 | 43/43 |
| demo-dashboard | `/demo` | demo | **33/43** | 43/43 | 43/43 | 43/43 |
| demo-governance | `/demo/governance` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-governance-locks | `/demo/governance` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-governance-policy | `/demo/governance` | demo | **20/43** | 43/43 | 43/43 | 43/43 |
| demo-inventory | `/demo/inventory` | demo | **6/43** | 43/43 | 43/43 | 43/43 |
| demo-map | `/demo/map` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-map-list | `/demo/map` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-monitoring | `/demo/monitoring` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-monitoring-alerts | `/demo/monitoring` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-monitoring-backup | `/demo/monitoring` | demo | **34/43** | 43/43 | 43/43 | 43/43 |
| demo-monitoring-history | `/demo/monitoring` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-monitoring-maintenance | `/demo/monitoring` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-monitoring-updates | `/demo/monitoring` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-notifications | `/demo/notifications` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-projects | `/demo/projects` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-recommendations | `/demo/recommendations` | demo | **11/43** | 43/43 | 43/43 | 43/43 |
| demo-report-client-infrastructure | `/demo/reports/view` | demo | **35/43** | 43/43 | 43/43 | 43/43 |
| demo-report-executive | `/demo/reports/view` | demo | **25/43** | 43/43 | 43/43 | 43/43 |
| demo-report-governance | `/demo/reports/view` | demo | **41/43** | 43/43 | 43/43 | 43/43 |
| demo-report-infrastructure-changes | `/demo/reports/view` | demo | **30/43** | 43/43 | 43/43 | 43/43 |
| demo-report-monthly-cost | `/demo/reports/view` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-report-operational-health | `/demo/reports/view` | demo | **34/43** | 43/43 | 43/43 | 43/43 |
| demo-report-optimization | `/demo/reports/view` | demo | **25/43** | 43/43 | 43/43 | 43/43 |
| demo-report-security-posture | `/demo/reports/view` | demo | **35/43** | 43/43 | 43/43 | 43/43 |
| demo-reports | `/demo/reports` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-resource-changes | `/demo/inventory/[id]` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-resource-configuration | `/demo/inventory/[id]` | demo | **0/43** | 43/43 | 43/43 | 43/43 |
| demo-resource-costs | `/demo/inventory/[id]` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-resource-metrics | `/demo/inventory/[id]` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-resource-microsoft | `/demo/inventory/[id]` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-resource-overview | `/demo/inventory/[id]` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-resource-relationships | `/demo/inventory/[id]` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-resource-security | `/demo/inventory/[id]` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-security | `/demo/security` | demo | **18/43** | 43/43 | 43/43 | 43/43 |
| demo-security-access | `/demo/security` | demo | **18/43** | 43/43 | 43/43 | 43/43 |
| demo-security-plans | `/demo/security` | demo | **13/43** | 43/43 | 43/43 | 43/43 |
| demo-settings | `/demo/settings` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-settings-data | `/demo/settings` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-settings-members | `/demo/settings` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| demo-settings-profile | `/demo/settings` | demo | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-actions | `/app/actions` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-audit | `/app/audit` | dense | **0/43** | 43/43 | 43/43 | 43/43 |
| dense-budgets | `/app/budgets` | dense | **27/43** | 43/43 | 43/43 | 43/43 |
| dense-changes | `/app/changes` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-changes-activity | `/app/changes` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-changes-azure | `/app/changes` | dense | **28/43** | 43/43 | 43/43 | 43/43 |
| dense-client-cloud | `/app/clients/[id]` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-client-overview | `/app/clients/[id]` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-client-projects | `/app/clients/[id]` | dense | **35/43** | 43/43 | 43/43 | 43/43 |
| dense-clients | `/app/clients` | dense | **27/43** | 43/43 | 43/43 | 43/43 |
| dense-connections | `/app/connections` | dense | **8/43** | 43/43 | 43/43 | 43/43 |
| dense-costs | `/app/costs` | dense | **27/43** | 43/43 | 43/43 | 43/43 |
| dense-dashboard | `/app` | dense | **17/43** | 43/43 | 43/43 | 43/43 |
| dense-governance | `/app/governance` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-governance-locks | `/app/governance` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-governance-policy | `/app/governance` | dense | **18/43** | 43/43 | 43/43 | 43/43 |
| dense-inventory | `/app/inventory` | dense | **6/43** | 43/43 | 43/43 | 43/43 |
| dense-map | `/app/map` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-map-list | `/app/map` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-monitoring | `/app/monitoring` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-monitoring-alerts | `/app/monitoring` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-monitoring-backup | `/app/monitoring` | dense | **34/43** | 43/43 | 43/43 | 43/43 |
| dense-monitoring-history | `/app/monitoring` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-monitoring-maintenance | `/app/monitoring` | dense | **19/43** | 43/43 | 43/43 | 43/43 |
| dense-monitoring-updates | `/app/monitoring` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-notifications | `/app/notifications` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-projects | `/app/projects` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-recommendations | `/app/recommendations` | dense | **11/43** | 43/43 | 43/43 | 43/43 |
| dense-report-client-infrastructure | `/app/reports/view` | dense | **13/43** | 43/43 | 43/43 | 43/43 |
| dense-report-executive | `/app/reports/view` | dense | **25/43** | 43/43 | 43/43 | 43/43 |
| dense-report-governance | `/app/reports/view` | dense | **41/43** | 43/43 | 43/43 | 43/43 |
| dense-report-infrastructure-changes | `/app/reports/view` | dense | **30/43** | 43/43 | 43/43 | 43/43 |
| dense-report-monthly-cost | `/app/reports/view` | dense | **34/43** | 43/43 | 43/43 | 43/43 |
| dense-report-operational-health | `/app/reports/view` | dense | **34/43** | 43/43 | 43/43 | 43/43 |
| dense-report-optimization | `/app/reports/view` | dense | **25/43** | 43/43 | 43/43 | 43/43 |
| dense-report-security-posture | `/app/reports/view` | dense | **35/43** | 43/43 | 43/43 | 43/43 |
| dense-reports | `/app/reports` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-resource-changes | `/app/inventory/[id]` | dense | **4/43** | 43/43 | 43/43 | 43/43 |
| dense-resource-configuration | `/app/inventory/[id]` | dense | **4/43** | 43/43 | 43/43 | 43/43 |
| dense-resource-costs | `/app/inventory/[id]` | dense | **4/43** | 43/43 | 43/43 | 43/43 |
| dense-resource-metrics | `/app/inventory/[id]` | dense | **4/43** | 43/43 | 43/43 | 43/43 |
| dense-resource-microsoft | `/app/inventory/[id]` | dense | **4/43** | 43/43 | 43/43 | 43/43 |
| dense-resource-overview | `/app/inventory/[id]` | dense | **4/43** | 43/43 | 43/43 | 43/43 |
| dense-resource-relationships | `/app/inventory/[id]` | dense | **4/43** | 43/43 | 43/43 | 43/43 |
| dense-resource-security | `/app/inventory/[id]` | dense | **4/43** | 43/43 | 43/43 | 43/43 |
| dense-security | `/app/security` | dense | **18/43** | 43/43 | 43/43 | 43/43 |
| dense-security-access | `/app/security` | dense | **18/43** | 43/43 | 43/43 | 43/43 |
| dense-security-plans | `/app/security` | dense | **9/43** | 43/43 | 43/43 | 43/43 |
| dense-settings | `/app/settings` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-settings-data | `/app/settings` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-settings-members | `/app/settings` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-settings-profile | `/app/settings` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| dense-settings-security | `/app/settings` | dense | 43/43 | 43/43 | 43/43 | 43/43 |
| email-verified | `/auth/verified` | new-user | 43/43 | 43/43 | 43/43 | 43/43 |
| forgot-password | `/forgot-password` | public | 43/43 | 43/43 | 43/43 | 43/43 |
| forgot-password-sent | `/forgot-password` | public | not run | 43/43 | 43/43 | 43/43 |
| invite | `/invite/[token]` | new-user | 43/43 | 43/43 | 43/43 | 43/43 |
| invite-invalid | `/invite/[token]` | new-user | 43/43 | 43/43 | 43/43 | 43/43 |
| landing | `/` | public | 43/43 | 43/43 | 43/43 | 43/43 |
| login | `/login` | public | 43/43 | 43/43 | 43/43 | 43/43 |
| mfa-challenge | `/mfa` | mfa-challenge | 43/43 | 43/43 | 43/43 | 43/43 |
| mfa-enroll | `/mfa` | mfa-enroll | 43/43 | 43/43 | 43/43 | 43/43 |
| mfa-enroll-code | `/mfa` | mfa-enroll | not run | 43/43 | 43/43 | 43/43 |
| not-found | `/not-found` | public | 43/43 | 43/43 | 43/43 | 43/43 |
| onboarding | `/onboarding` | new-user | 43/43 | 43/43 | 43/43 | 43/43 |
| privacy | `/privacy` | public | 43/43 | 43/43 | 43/43 | 43/43 |
| reset-password | `/reset-password` | recovery | 43/43 | 43/43 | 43/43 | 43/43 |
| signup | `/signup` | public | 43/43 | 43/43 | 43/43 | 43/43 |
| signup-errors | `/signup` | public | not run | 43/43 | 43/43 | 43/43 |
| sparse-actions | `/app/actions` | sparse | 43/43 | 43/43 | 43/43 | 43/43 |
| sparse-audit | `/app/audit` | sparse | **14/43** | 43/43 | 43/43 | 43/43 |
| sparse-budgets | `/app/budgets` | sparse | 43/43 | 43/43 | 43/43 | 43/43 |
| sparse-changes | `/app/changes` | sparse | **35/43** | 43/43 | 43/43 | 43/43 |
| sparse-clients | `/app/clients` | sparse | 43/43 | 43/43 | 43/43 | 43/43 |
| sparse-connections | `/app/connections` | sparse | 43/43 | 43/43 | 43/43 | 43/43 |
| sparse-connections-new | `/app/connections/new` | sparse | 43/43 | 43/43 | 43/43 | 43/43 |
| sparse-costs | `/app/costs` | sparse | **27/43** | 43/43 | 43/43 | 43/43 |
| sparse-dashboard | `/app` | sparse | 43/43 | 43/43 | 43/43 | 43/43 |
| sparse-governance | `/app/governance` | sparse | 43/43 | 43/43 | 43/43 | 43/43 |
| sparse-inventory | `/app/inventory` | sparse | **6/43** | 43/43 | 43/43 | 43/43 |
| sparse-map | `/app/map` | sparse | 43/43 | 43/43 | 43/43 | 43/43 |
| sparse-monitoring | `/app/monitoring` | sparse | 43/43 | 43/43 | 43/43 | 43/43 |
| sparse-notifications | `/app/notifications` | sparse | 43/43 | 43/43 | 43/43 | 43/43 |
| sparse-projects | `/app/projects` | sparse | **41/43** | 43/43 | 43/43 | 43/43 |
| sparse-recommendations | `/app/recommendations` | sparse | **11/43** | 43/43 | 43/43 | 43/43 |
| sparse-reports | `/app/reports` | sparse | 43/43 | 43/43 | 43/43 | 43/43 |
| sparse-security | `/app/security` | sparse | **18/43** | 43/43 | 43/43 | 43/43 |
| sparse-settings | `/app/settings` | sparse | 43/43 | 43/43 | 43/43 | 43/43 |
| terms | `/terms` | public | 43/43 | 43/43 | 43/43 | 43/43 |
| verify-email | `/verify-email` | public | 43/43 | 43/43 | 43/43 | 43/43 |
| verify-email-error | `/verify-email` | public | 43/43 | 43/43 | 43/43 | 43/43 |
| viewer-actions | `/app/actions` | viewer | 43/43 | 43/43 | 43/43 | 43/43 |
| viewer-audit | `/app/audit` | viewer | 43/43 | 43/43 | 43/43 | 43/43 |
| viewer-budgets | `/app/budgets` | viewer | 43/43 | 43/43 | 43/43 | 43/43 |
| viewer-changes | `/app/changes` | viewer | 43/43 | 43/43 | 43/43 | 43/43 |
| viewer-clients | `/app/clients` | viewer | **28/43** | 43/43 | 43/43 | 43/43 |
| viewer-connections | `/app/connections` | viewer | 43/43 | 43/43 | 43/43 | 43/43 |
| viewer-costs | `/app/costs` | viewer | **27/43** | 43/43 | 43/43 | 43/43 |
| viewer-dashboard | `/app` | viewer | **17/43** | 43/43 | 43/43 | 43/43 |
| viewer-governance | `/app/governance` | viewer | 43/43 | 43/43 | 43/43 | 43/43 |
| viewer-inventory | `/app/inventory` | viewer | **6/43** | 43/43 | 43/43 | 43/43 |
| viewer-map | `/app/map` | viewer | 43/43 | 43/43 | 43/43 | 43/43 |
| viewer-monitoring | `/app/monitoring` | viewer | 43/43 | 43/43 | 43/43 | 43/43 |
| viewer-notifications | `/app/notifications` | viewer | 43/43 | 43/43 | 43/43 | 43/43 |
| viewer-projects | `/app/projects` | viewer | **34/43** | 43/43 | 43/43 | 43/43 |
| viewer-recommendations | `/app/recommendations` | viewer | **11/43** | 43/43 | 43/43 | 43/43 |
| viewer-reports | `/app/reports` | viewer | 43/43 | 43/43 | 43/43 | 43/43 |
| viewer-security | `/app/security` | viewer | **18/43** | 43/43 | 43/43 | 43/43 |
| viewer-settings | `/app/settings` | viewer | 43/43 | 43/43 | 43/43 | 43/43 |

## Remaining problems in the final runs

None.
