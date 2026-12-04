import type { Relationship, Resource, ResourceCategory } from "./types";

/**
 * Deterministic layered layout for the infrastructure map. Pure and dependency-free so it can
 * be unit-tested and gives the same picture for the same estate on every render.
 */
export type MapGrouping = "tier" | "resource_group";

/** Left-to-right reading order: entry points, hosting, data, then supporting services. */
export const TIER_ORDER: { key: string; label: string; categories: ResourceCategory[] }[] = [
  { key: "network", label: "Networking", categories: ["networking"] },
  {
    key: "compute",
    label: "Compute & apps",
    categories: ["compute", "containers", "app_hosting", "ai"],
  },
  { key: "data", label: "Data & messaging", categories: ["databases", "storage", "messaging"] },
  { key: "security", label: "Identity & security", categories: ["identity", "security"] },
  { key: "ops", label: "Monitoring & other", categories: ["monitoring", "other"] },
];

const TIER_OF = new Map<ResourceCategory, string>(
  TIER_ORDER.flatMap((t) => t.categories.map((c) => [c, t.key] as const)),
);

export const NODE_WIDTH = 220;
export const NODE_HEIGHT = 56;
const COLUMN_GAP = 90;
const ROW_GAP = 16;
const SUB_GAP = 24;
const HEADER = 44;

export interface LayoutColumn {
  key: string;
  label: string;
  x: number;
  /** Width including wrapped sub-columns. */
  width: number;
  count: number;
}

export interface LayoutResult {
  positions: Map<string, { x: number; y: number }>;
  columns: LayoutColumn[];
  width: number;
  height: number;
}

function columnKey(r: Resource, grouping: MapGrouping): string {
  return grouping === "tier"
    ? (TIER_OF.get(r.category) ?? "ops")
    : (r.resourceGroup?.toLowerCase() ?? "(no resource group)");
}

/**
 * Lays out the map. Long columns wrap into sub-columns; the row count is chosen so the whole
 * map best fits a viewport of the given aspect ratio (width / height), which maximizes the
 * zoom level at which everything is visible.
 */
export function layoutTopology(
  resources: readonly Resource[],
  grouping: MapGrouping,
  aspect = 1.4,
): LayoutResult {
  let best: LayoutResult | null = null;
  let bestScale = -1;
  const largest = Math.max(1, resources.length);
  for (let rows = 4; rows <= Math.min(40, largest); rows++) {
    const candidate = layoutWithRows(resources, grouping, rows);
    const width = Math.max(1, candidate.width);
    const scale = Math.min(aspect / width, 1 / candidate.height);
    if (scale > bestScale + 1e-12) {
      best = candidate;
      bestScale = scale;
    }
  }
  return best ?? layoutWithRows(resources, grouping, 4);
}

function layoutWithRows(
  resources: readonly Resource[],
  grouping: MapGrouping,
  maxRows: number,
): LayoutResult {
  const groups = new Map<string, Resource[]>();
  for (const r of resources) {
    const k = columnKey(r, grouping);
    const list = groups.get(k) ?? [];
    list.push(r);
    groups.set(k, list);
  }
  const keys =
    grouping === "tier"
      ? TIER_ORDER.map((t) => t.key).filter((k) => groups.has(k))
      : [...groups.keys()].sort((a, b) => a.localeCompare(b));
  const positions = new Map<string, { x: number; y: number }>();
  const columns: LayoutColumn[] = [];
  let height = 0;
  let x = 0;
  for (const k of keys) {
    const items = [...groups.get(k)!].sort(
      (a, b) =>
        a.category.localeCompare(b.category) ||
        (a.resourceGroup ?? "").localeCompare(b.resourceGroup ?? "") ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    );
    const subColumns = Math.ceil(items.length / maxRows);
    items.forEach((r, i) => {
      const sub = Math.floor(i / maxRows);
      const row = i % maxRows;
      positions.set(r.id, {
        x: x + sub * (NODE_WIDTH + SUB_GAP),
        y: HEADER + row * (NODE_HEIGHT + ROW_GAP),
      });
    });
    const rows = Math.min(items.length, maxRows);
    height = Math.max(height, HEADER + rows * (NODE_HEIGHT + ROW_GAP));
    const width = subColumns * NODE_WIDTH + (subColumns - 1) * SUB_GAP;
    columns.push({
      key: k,
      label: grouping === "tier" ? TIER_ORDER.find((t) => t.key === k)!.label : k,
      x,
      width,
      count: items.length,
    });
    x += width + COLUMN_GAP;
  }
  const width = Math.max(0, x - COLUMN_GAP);
  return { positions, columns, width, height };
}

/** Resource ids within `depth` hops of `focusId`, following relationships in both directions. */
export function neighborhood(
  focusId: string,
  relationships: readonly Relationship[],
  depth = 1,
): Set<string> {
  const adjacent = new Map<string, string[]>();
  for (const rel of relationships) {
    adjacent.set(rel.sourceId, [...(adjacent.get(rel.sourceId) ?? []), rel.targetId]);
    adjacent.set(rel.targetId, [...(adjacent.get(rel.targetId) ?? []), rel.sourceId]);
  }
  const seen = new Set([focusId]);
  let frontier = [focusId];
  for (let d = 0; d < depth; d++) {
    const next: string[] = [];
    for (const id of frontier)
      for (const n of adjacent.get(id) ?? [])
        if (!seen.has(n)) {
          seen.add(n);
          next.push(n);
        }
    frontier = next;
  }
  return seen;
}
