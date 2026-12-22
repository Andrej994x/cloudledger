"use client";

import { Segmented, SegmentedItem } from "@/components/ui/segmented";

/**
 * C2 typed inventory views (analysis 10 §13): built-in filters over stored inventory rows for
 * Azure resource types that matter to operations. No new source and no inference: a view only
 * filters by Microsoft's resource type; the rows show what the inventory already stores.
 */
export const TYPED_VIEWS: { id: string; label: string; types: string[] }[] = [
  {
    id: "alert-rules",
    label: "Alert rules",
    types: [
      "microsoft.insights/metricalerts",
      "microsoft.insights/scheduledqueryrules",
      "microsoft.insights/activitylogalerts",
      "microsoft.alertsmanagement/smartdetectoralertrules",
    ],
  },
  { id: "action-groups", label: "Action groups", types: ["microsoft.insights/actiongroups"] },
  {
    id: "vaults",
    label: "Backup vaults",
    types: ["microsoft.recoveryservices/vaults", "microsoft.dataprotection/backupvaults"],
  },
  {
    id: "workspaces",
    label: "Log Analytics workspaces",
    types: ["microsoft.operationalinsights/workspaces"],
  },
  {
    id: "maintenance",
    label: "Maintenance configurations",
    types: ["microsoft.maintenance/maintenanceconfigurations"],
  },
];

/** The typed view whose types equal the current type filter, if any. */
export function typedViewOf(providerTypes: readonly string[]): string {
  const key = [...providerTypes].sort().join(",");
  return TYPED_VIEWS.find((v) => [...v.types].sort().join(",") === key)?.id ?? "all";
}

export function TypedViews({
  providerTypes,
  onChange,
}: {
  providerTypes: readonly string[];
  onChange: (types: string[]) => void;
}) {
  const current = typedViewOf(providerTypes);
  return (
    <div className="mb-3 overflow-x-auto" data-testid="typed-views">
      <Segmented
        value={current === "all" && providerTypes.length ? "" : current}
        onValueChange={(v) => {
          if (!v) return;
          onChange(v === "all" ? [] : (TYPED_VIEWS.find((x) => x.id === v)?.types ?? []));
        }}
        aria-label="Resource type views"
      >
        <SegmentedItem value="all">All types</SegmentedItem>
        {TYPED_VIEWS.map((v) => (
          <SegmentedItem key={v.id} value={v.id}>
            {v.label}
          </SegmentedItem>
        ))}
      </Segmented>
    </div>
  );
}
