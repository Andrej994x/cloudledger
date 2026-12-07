import { describe, expect, it } from "vitest";
import {
  INVENTORY_COLUMNS,
  parseInventoryView,
  readHiddenColumns,
  visibilityOf,
  type InventoryView,
} from "@/features/inventory/inventory-view";

/** F-17: inventory column selection and saved views. */

const view: InventoryView = {
  version: 1,
  filters: {
    search: "web",
    categories: ["compute"],
    providerTypes: [],
    regions: ["westeurope"],
    resourceGroups: [],
    healthStates: ["unhealthy"],
    environmentIds: [],
    projectIds: ["unassigned"],
    includeDeleted: true,
  },
  sorting: [{ id: "lastSeenAt", desc: true }],
  hiddenColumns: ["region", "lastSeenAt"],
};

describe("saved inventory views", () => {
  it("round-trips a complete view", () => {
    expect(parseInventoryView(JSON.parse(JSON.stringify(view)))).toEqual(view);
  });

  it("refuses malformed or outdated views instead of applying them partly", () => {
    expect(parseInventoryView(null)).toBeNull();
    expect(parseInventoryView({ ...view, version: 2 })).toBeNull();
    expect(parseInventoryView({ ...view, sorting: [{ id: "cost", desc: false }] })).toBeNull();
    expect(parseInventoryView({ ...view, hiddenColumns: ["name"] })).toBeNull();
    expect(parseInventoryView({ ...view, filters: { ...view.filters, search: 3 } })).toBeNull();
    expect(parseInventoryView({ ...view, filters: { ...view.filters, extra: [] } })).toBeNull();
    expect(
      parseInventoryView({ ...view, filters: { ...view.filters, regions: ["x".repeat(301)] } }),
    ).toBeNull();
  });
});

describe("column selection", () => {
  it("never hides the name and maps hidden columns to table visibility", () => {
    expect(INVENTORY_COLUMNS.find((c) => c.id === "name")?.hideable).toBe(false);
    expect(visibilityOf(["region", "project"])).toEqual({ region: false, project: false });
  });

  it("reads the remembered column choice defensively", () => {
    expect(readHiddenColumns(null)).toEqual([]);
    expect(readHiddenColumns("not json")).toEqual([]);
    expect(readHiddenColumns('["region","region"]')).toEqual(["region"]);
    expect(readHiddenColumns('["name"]')).toEqual([]);
  });
});
