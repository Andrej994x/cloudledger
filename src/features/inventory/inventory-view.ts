import { z } from "zod";

/**
 * Inventory columns, filters and sorting as a reusable view (F-17, spec §16 "column selection"
 * and "saved views"). Saved views are stored per user and organization; their state is
 * validated on every load, so a malformed or outdated view is never applied half-way.
 */

export const INVENTORY_COLUMNS = [
  { id: "name", label: "Name", hideable: false },
  { id: "category", label: "Category", hideable: true },
  { id: "client", label: "Client", hideable: true },
  { id: "resourceGroup", label: "Resource group", hideable: true },
  { id: "region", label: "Region", hideable: true },
  { id: "environment", label: "Environment", hideable: true },
  { id: "project", label: "Project", hideable: true },
  { id: "healthState", label: "Health", hideable: true },
  { id: "lastSeenAt", label: "Last seen", hideable: true },
] as const;

export type InventoryColumnId = (typeof INVENTORY_COLUMNS)[number]["id"];

const HIDEABLE = INVENTORY_COLUMNS.filter((c) => c.hideable).map((c) => c.id) as [
  InventoryColumnId,
  ...InventoryColumnId[],
];
const SORTABLE = [
  "name",
  "providerType",
  "resourceGroup",
  "region",
  "healthState",
  "lastSeenAt",
  "category",
] as const;

const values = z.array(z.string().min(1).max(300)).max(200);

export const inventoryViewSchema = z
  .object({
    version: z.literal(1),
    filters: z
      .object({
        search: z.string().max(200),
        categories: values,
        providerTypes: values,
        regions: values,
        resourceGroups: values,
        healthStates: values,
        environmentIds: values,
        projectIds: values,
        includeDeleted: z.boolean(),
      })
      .strict(),
    sorting: z.array(z.object({ id: z.enum(SORTABLE), desc: z.boolean() }).strict()).max(1),
    hiddenColumns: z.array(z.enum(HIDEABLE)).max(HIDEABLE.length),
  })
  .strict();

export type InventoryView = z.infer<typeof inventoryViewSchema>;

/** A stored view, or null when it is not a valid inventory view (never applied partly). */
export function parseInventoryView(state: unknown): InventoryView | null {
  const parsed = inventoryViewSchema.safeParse(state);
  return parsed.success ? parsed.data : null;
}

/** Column visibility for the table: hidden columns map to false. */
export function visibilityOf(hidden: readonly InventoryColumnId[]): Record<string, boolean> {
  return Object.fromEntries(hidden.map((id) => [id, false]));
}

/** Locally remembered column choice (outside saved views), per workspace. */
export function readHiddenColumns(raw: string | null): InventoryColumnId[] {
  if (!raw) return [];
  try {
    const parsed = z.array(z.enum(HIDEABLE)).max(HIDEABLE.length).safeParse(JSON.parse(raw));
    return parsed.success ? [...new Set(parsed.data)] : [];
  } catch {
    return [];
  }
}
