"use client";

import { HEALTH_LABELS, hasHealthData, healthLabel } from "@/lib/domain/health";
import "@xyflow/react/dist/style.css";
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  useReactFlow,
  useStore,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  Archive,
  BellRing,
  ChevronDown,
  ChevronRight,
  Crosshair,
  ExternalLink,
  LockKeyhole,
  Megaphone,
  List,
  Maximize2,
  Minimize2,
  Network,
  X,
} from "lucide-react";
import { useTheme } from "next-themes";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { HealthBadge } from "@/components/shared/badges";
import { MultiFilter, SearchInput, FilterBar } from "@/components/shared/filters";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DataTable } from "@/components/shared/data-table";
import {
  useClients,
  useEnvironments,
  useProjects,
  useRepoQuery,
  useSubscriptions,
} from "@/lib/data/hooks";
import { useConnections } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { RELATIONSHIP_INVERSE_LABELS, RELATIONSHIP_LABELS } from "@/lib/domain/metrics";
import { CATEGORY_LABELS, typeLabel } from "@/lib/domain/resource-types";
import {
  collapseTopology,
  columnKey,
  groupNodeId,
  layoutTopology,
  neighborhood,
  NODE_HEIGHT,
  NODE_WIDTH,
  type MapGrouping,
} from "@/lib/domain/topology";
import type {
  Capability,
  HealthState,
  Relationship,
  Resource,
  ResourceCategory,
} from "@/lib/domain/types";
import { useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";
import { mapFactsNotice } from "./map-facts";
import { AboutData } from "@/features/shared/capability-read-state";

/** Above this many nodes the full map is unreadable; ask for a filter or focus instead. */
const MAX_NODES = 350;

const HEALTH_COLOR: Record<HealthState, string> = {
  healthy: "var(--success)",
  warning: "var(--warning)",
  unhealthy: "var(--danger)",
  unknown: "var(--muted-foreground)",
};

/** A resource without Resource Health data has no health colour, whatever state is stored. */
const healthColor = (r: Resource) => HEALTH_COLOR[hasHealthData(r) ? r.healthState : "unknown"];

/**
 * C6: Microsoft facts about one resource, each one a record Microsoft returned for exactly this
 * resource (never inherited, never inferred): a lock defined on it, a fired Azure Monitor
 * alert targeting it, a Backup item for it, and a Service Health event listing it as impacted.
 * The absence of a badge is not a statement (not "unlocked", "unprotected" or "unaffected").
 */
type MapFacts = { lock: boolean; alert: boolean; backup: boolean; impacted: boolean };
const FACT_LABELS: Record<keyof MapFacts, string> = {
  lock: "Lock defined on this resource (Azure)",
  alert: "Azure Monitor alert fired (condition Fired)",
  backup: "Backup item returned by Azure Backup",
  impacted: "Listed as impacted by a Service Health event",
};
const FACT_LINKS: Record<keyof MapFacts, string> = {
  lock: "/governance?tab=locks",
  alert: "/monitoring?tab=alerts",
  backup: "/monitoring?tab=backup",
  impacted: "/monitoring?tab=maintenance",
};
const FACT_ICONS = { lock: LockKeyhole, alert: BellRing, backup: Archive, impacted: Megaphone };
const FACT_KEYS = ["lock", "alert", "backup", "impacted"] as const;

export function useMapFacts(clientId: string, subscriptionId: string | null) {
  const can = useCan();
  const governance = can("governance.view");
  const monitoring = can("monitoring.view");
  const q = useRepoQuery(
    ["map-facts", clientId, subscriptionId, governance, monitoring],
    async (r) => {
      const sources = [
        ...(governance ? (["lock"] as const) : []),
        ...(monitoring ? (["backup_item", "impacted_resource"] as const) : []),
      ];
      const [records, alerts] = await Promise.all([
        sources.length
          ? r.listProviderRecords({ clientId, subscriptionId, sources, view: "current" })
          : Promise.resolve([]),
        monitoring ? r.listMonitorAlerts({ clientId, view: "current" }) : Promise.resolve([]),
      ]);
      const out = new Map<string, MapFacts>();
      const mark = (key: string | null, fact: keyof MapFacts) => {
        if (!key) return;
        const f = out.get(key) ?? { lock: false, alert: false, backup: false, impacted: false };
        f[fact] = true;
        out.set(key, f);
      };
      for (const x of records)
        mark(
          x.resourceKey,
          x.source === "lock" ? "lock" : x.source === "backup_item" ? "backup" : "impacted",
        );
      for (const a of alerts)
        if (
          a.monitorCondition === "Fired" &&
          (!subscriptionId || a.subscriptionId === subscriptionId)
        )
          mark(a.targetResourceKey, "alert");
      return out;
    },
  );
  const conns = useConnections(clientId);
  const connections = conns.data ?? [];
  const visible: Capability[] = [
    ...(governance ? (["locks"] as const) : []),
    ...(monitoring ? (["monitor_alerts", "backup_items", "impacted_resources"] as const) : []),
  ];
  return {
    facts: q.error ? null : (q.data ?? null),
    notice:
      q.isLoading || (conns.isLoading && !q.error)
        ? null
        : mapFactsNotice(q.error, connections, visible, conns.error),
  };
}

function FactBadges({ facts }: { facts: MapFacts | undefined }) {
  if (!facts) return null;
  const on = FACT_KEYS.filter((k) => facts[k]);
  if (on.length === 0) return null;
  return (
    <span
      className="absolute top-1 right-1.5 flex gap-0.5 text-muted-foreground"
      data-testid="map-facts"
    >
      {on.map((k) => {
        const Icon = FACT_ICONS[k];
        return <Icon key={k} aria-hidden className="size-3" />;
      })}
      <span className="sr-only">, {on.map((k) => FACT_LABELS[k]).join(", ")}</span>
    </span>
  );
}

type ResourceNodeData = {
  resource: Resource;
  dimmed: boolean;
  focused: boolean;
  facts?: MapFacts;
};
type ColumnNodeData = {
  label: string;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
};
type GroupNodeData = { label: string; count: number; onExpand: () => void };

const ResourceNode = memo(function ResourceNode({
  data,
  selected,
}: NodeProps<Node<ResourceNodeData>>) {
  const r = data.resource;
  return (
    <button
      type="button"
      aria-pressed={!!selected}
      className={cn(
        "relative flex h-full w-full flex-col justify-center rounded-md border border-l-4 bg-surface px-2.5 text-left shadow-xs transition-opacity outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected && "ring-2 ring-ring",
        data.focused && "border-primary",
        data.dimmed && "opacity-30",
      )}
      style={{ borderLeftColor: healthColor(r) }}
      title={`${r.name} · ${typeLabel(r.providerType, r.kind)} · ${healthLabel(r)}`}
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-border" />
      {/* Extra handles so same-column and right-to-left edges do not loop around nodes. */}
      <Handle
        id="out-left"
        type="source"
        position={Position.Left}
        className="!size-1.5 !border-0 !bg-border"
      />
      <FactBadges facts={data.facts} />
      <span className="block w-full truncate pr-10 text-xs font-medium">{r.name}</span>
      <span className="block w-full truncate text-[11px] text-muted-foreground">
        {typeLabel(r.providerType, r.kind)}
      </span>
      {/* The name is the visible text plus the health state, never a different wording (F-16). */}
      <span className="sr-only">, health {healthLabel(r)}</span>
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-border" />
      <Handle
        id="in-right"
        type="target"
        position={Position.Right}
        className="!size-1.5 !border-0 !bg-border"
      />
    </button>
  );
});

function ColumnNode({ data }: NodeProps<Node<ColumnNodeData>>) {
  return (
    <button
      type="button"
      onClick={data.onToggle}
      aria-expanded={!data.collapsed}
      className="flex w-full items-center gap-1 truncate rounded-sm text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      {data.collapsed ? (
        <ChevronRight aria-hidden className="size-3.5 shrink-0" />
      ) : (
        <ChevronDown aria-hidden className="size-3.5 shrink-0" />
      )}
      <span className="truncate">{data.label}</span>
      <span className="font-normal">({data.count})</span>
      <span className="sr-only"> resources</span>
    </button>
  );
}

/** Placeholder for a collapsed group; relationships of its resources end here. */
const GroupNode = memo(function GroupNode({ data }: NodeProps<Node<GroupNodeData>>) {
  return (
    <button
      type="button"
      onClick={data.onExpand}
      className="flex h-full w-full flex-col justify-center rounded-md border border-dashed bg-muted/50 px-2.5 text-left text-xs outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-border" />
      <Handle
        id="out-left"
        type="source"
        position={Position.Left}
        className="!size-1.5 !border-0 !bg-border"
      />
      <span className="sr-only">{data.label}: </span>
      <span className="font-medium">{data.count} resources</span>
      <span className="text-[11px] text-muted-foreground">Collapsed · select to expand</span>
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-border" />
      <Handle
        id="in-right"
        type="target"
        position={Position.Right}
        className="!size-1.5 !border-0 !bg-border"
      />
    </button>
  );
});

const nodeTypes = { resource: ResourceNode, column: ColumnNode, group: GroupNode };
const ALL = "__all__";
/** Two view controls per row on a phone. */
const VIEW_SELECT = "h-8 w-[calc(50%-0.25rem)] sm:w-48";
const FIT = { padding: 0.15, maxZoom: 1.1 };
/** Below this zoom node names cannot be read. */
const READABLE_ZOOM = 0.7;

export function MapPage() {
  const params = useSearchParams();
  const scope = useScope();
  const scopeClient = scope.clientId;
  const listed = useClients();
  const clients = listed.data ?? [];
  const [pickedClient, setPickedClient] = useState<string | null>(params.get("client"));
  const clientId =
    scopeClient ??
    (pickedClient && clients.some((c) => c.id === pickedClient) ? pickedClient : clients[0]?.id) ??
    null;
  return (
    <>
      <PageHeader
        title="Infrastructure Map"
        description="How the resources of one client connect."
        help={
          <AboutData
            title="Infrastructure Map"
            text={
              <p>
                Solid lines are verified from the configuration Azure returned; dashed lines are
                inferred by CloudLedger. A resource without a line or a badge may still have
                connections or records that were not read.
              </p>
            }
          />
        }
      />
      {listed.error ? (
        <ErrorState error={listed.error} onRetry={() => void listed.refetch()} />
      ) : listed.isLoading ? (
        <LoadingBlock rows={6} />
      ) : !clientId ? (
        <EmptyState
          icon={Network}
          title="No clients yet"
          description="Add a client and connect a cloud account to see its map."
        />
      ) : (
        <MapView
          key={clientId}
          clientId={clientId}
          scope={scope}
          clientPicker={
            !scopeClient && (
              <Select value={clientId} onValueChange={setPickedClient}>
                <SelectTrigger className={VIEW_SELECT} aria-label="Client">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {clients.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )
          }
          initialFocus={params.get("focus")}
        />
      )}
    </>
  );
}

function MapView({
  clientId,
  scope,
  clientPicker,
  initialFocus,
}: {
  clientId: string;
  /** Top-bar scope (G-01): its subscription, project and environment fix those map views. */
  scope: Pick<ReturnType<typeof useScope>, "subscriptionId" | "projectId" | "environmentId">;
  clientPicker: React.ReactNode;
  initialFocus: string | null;
}) {
  const href = useHref();
  const { resolvedTheme } = useTheme();
  const { data: subs = [] } = useSubscriptions(clientId);
  const { data: projects = [] } = useProjects(clientId);
  const { data: environments = [] } = useEnvironments();
  const [pickedSubscription, setSubscriptionId] = useState<string | null>(null);
  const [pickedProject, setProjectId] = useState<string | null>(null);
  const [pickedEnvironment, setEnvironmentId] = useState<string | null>(null);
  const [resourceGroup, setResourceGroup] = useState<string | null>(null);
  // Map views by client, subscription, resource group, project, environment and individual
  // resource (spec §19, F-18). The top-bar scope wins over the map's own selection.
  const subscriptionId = scope.subscriptionId ?? pickedSubscription;
  const projectId = scope.projectId ?? pickedProject;
  const environmentId = scope.environmentId ?? pickedEnvironment;
  const [collapsedKeys, setCollapsedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [fullScreen, setFullScreen] = useState(false);
  useEffect(() => {
    if (!fullScreen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setFullScreen(false);
    window.addEventListener("keydown", onKey);
    // The page behind the full-screen map does not scroll.
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [fullScreen]);
  const [grouping, setGrouping] = useState<MapGrouping>("tier");
  const [categories, setCategories] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [focus, setFocus] = useState<string | null>(initialFocus);
  const [depth, setDepth] = useState(1);
  const [selected, setSelected] = useState<string | null>(initialFocus);
  const [view, setView] = useState<"map" | "list">("map");
  const panelRef = useRef<HTMLDivElement>(null);
  const panelBeside = useMediaQuery("(min-width: 80rem)");
  /** Below the map the details would open out of sight, so they are scrolled to. */
  const selectOnMap = (id: string) => {
    setSelected(id);
    if (!panelBeside)
      requestAnimationFrame(() => panelRef.current?.scrollIntoView({ block: "nearest" }));
  };
  const topo = useRepoQuery(["topology", clientId, subscriptionId], (r) =>
    r.getTopology({ clientId, subscriptionId }),
  );
  const { facts, notice: factsNotice } = useMapFacts(clientId, subscriptionId);

  const model = useMemo(() => {
    const loaded = topo.data?.resources ?? [];
    const rels = topo.data?.relationships ?? [];
    const byId = new Map(loaded.map((r) => [r.id, r]));
    const resourceGroups = [
      ...new Set(loaded.map((r) => r.resourceGroup?.toLowerCase()).filter((x): x is string => !!x)),
    ].sort();
    const all = loaded.filter(
      (r) =>
        (!projectId || r.projectId === projectId) &&
        (!environmentId || r.environmentId === environmentId) &&
        (!resourceGroup || r.resourceGroup?.toLowerCase() === resourceGroup),
    );
    let visible = all.filter((r) => categories.length === 0 || categories.includes(r.category));
    const focusSet = focus && byId.has(focus) ? neighborhood(focus, rels, depth) : null;
    if (focusSet) visible = visible.filter((r) => focusSet.has(r.id) || r.id === focus);
    const ids = new Set(visible.map((r) => r.id));
    const edges = rels.filter((x) => ids.has(x.sourceId) && ids.has(x.targetId));
    return { all, byId, visible, edges, focusSet, resourceGroups };
  }, [topo.data, categories, focus, depth, projectId, environmentId, resourceGroup]);

  const folded = useMemo(
    () => collapseTopology(model.visible, model.edges, grouping, collapsedKeys),
    [model.visible, model.edges, grouping, collapsedKeys],
  );
  const groupKeys = useMemo(
    () => [...new Set(model.visible.map((r) => columnKey(r, grouping)))],
    [model.visible, grouping],
  );
  const toggleGroup = (key: string) =>
    setCollapsedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const q = search.trim().toLowerCase();
  const drawnNodes = folded.expanded.length + folded.collapsed.size;
  const tooLarge = drawnNodes > MAX_NODES;

  const { nodes, edges } = useMemo(() => {
    if (tooLarge) return { nodes: [], edges: [] };
    const layout = layoutTopology(folded.expanded, grouping, undefined, folded.collapsed);
    const nodes: Node[] = [
      ...layout.columns.map<Node<ColumnNodeData>>((c) => ({
        id: `col:${c.key}`,
        type: "column",
        position: { x: c.x, y: 0 },
        data: {
          label: c.label,
          count: c.count,
          collapsed: c.collapsed,
          onToggle: () => toggleGroup(c.key),
        },
        draggable: false,
        selectable: false,
        focusable: false,
        // Explicit dimensions: controlled nodes never receive measured sizes, and the minimap
        // only draws nodes whose size is known.
        width: c.width,
        height: 20,
        style: { width: c.width },
      })),
      ...layout.columns
        .filter((c) => c.collapsed)
        .map<Node<GroupNodeData>>((c) => ({
          id: groupNodeId(c.key),
          type: "group",
          position: layout.positions.get(groupNodeId(c.key))!,
          data: { label: c.label, count: c.count, onExpand: () => toggleGroup(c.key) },
          selectable: false,
          focusable: false,
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
          style: { width: NODE_WIDTH, height: NODE_HEIGHT },
        })),
      ...folded.expanded.map<Node<ResourceNodeData>>((r) => ({
        id: r.id,
        type: "resource",
        position: layout.positions.get(r.id)!,
        data: {
          resource: r,
          facts: facts?.get(r.externalId.toLowerCase()),
          focused: r.id === focus,
          dimmed: !!q && !`${r.name} ${r.providerType}`.toLowerCase().includes(q),
        },
        selected: r.id === selected,
        // The node renders its own button, so the wrapper is not a second tab stop.
        focusable: false,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        style: { width: NODE_WIDTH, height: NODE_HEIGHT },
      })),
    ];
    const edges: Edge[] = folded.edges.map((x) => {
      const active = selected === x.source || selected === x.target;
      const sx = layout.positions.get(x.source)!.x;
      const tx = layout.positions.get(x.target)!.x;
      // Forward: right → left (default handles). Same column: a bracket on the left side.
      // Backward: left → right.
      const routing: Partial<Edge> =
        sx < tx
          ? {}
          : sx === tx
            ? { sourceHandle: "out-left", type: "smoothstep" }
            : { sourceHandle: "out-left", targetHandle: "in-right" };
      return {
        id: x.id,
        source: x.source,
        target: x.target,
        ...routing,
        label: active
          ? x.count > 1
            ? `${x.count} relationships`
            : x.type
              ? RELATIONSHIP_LABELS[x.type]
              : undefined
          : undefined,
        animated: false,
        style: {
          // Folded edges that include an inferred relationship stay dashed (never "verified").
          strokeDasharray: x.origin === "verified" ? undefined : "5 4",
          stroke: active ? "var(--primary)" : "var(--chart-axis)",
          strokeWidth: active ? 2 : 1.25,
        },
        labelStyle: { fontSize: 11, fill: "var(--foreground)" },
        labelBgStyle: { fill: "var(--surface)" },
        zIndex: active ? 1 : 0,
      };
    });
    return { nodes, edges };
  }, [folded, grouping, focus, selected, q, tooLarge, facts]);

  const selectedResource = selected ? model.byId.get(selected) : undefined;
  const categoryOptions = useMemo(() => {
    const counts = new Map<ResourceCategory, number>();
    for (const r of model.all) counts.set(r.category, (counts.get(r.category) ?? 0) + 1);
    return [...counts].map(([value, count]) => ({ value, label: CATEGORY_LABELS[value], count }));
  }, [model.all]);

  return (
    <div>
      <FilterBar>
        {clientPicker}
        {!scope.subscriptionId && (
          <ViewSelect
            label="Subscription"
            all="All subscriptions"
            value={pickedSubscription}
            onChange={(v) => {
              setSubscriptionId(v);
              setResourceGroup(null);
            }}
            options={subs.map((x) => ({ value: x.id, label: x.displayName }))}
          />
        )}
        <ViewSelect
          label="Resource group"
          all="All resource groups"
          value={resourceGroup}
          onChange={setResourceGroup}
          options={model.resourceGroups.map((g) => ({ value: g, label: g }))}
        />
        {!scope.projectId && (
          <ViewSelect
            label="Project"
            all="All projects"
            value={pickedProject}
            onChange={setProjectId}
            options={projects.map((x) => ({ value: x.id, label: x.name }))}
          />
        )}
        {!scope.environmentId && (
          <ViewSelect
            label="Environment"
            all="All environments"
            value={pickedEnvironment}
            onChange={setEnvironmentId}
            options={environments.map((x) => ({ value: x.id, label: x.name }))}
          />
        )}
        <Select value={grouping} onValueChange={(v) => setGrouping(v as MapGrouping)}>
          <SelectTrigger className={VIEW_SELECT} aria-label="Arrange by">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="tier">Arrange by layer</SelectItem>
            <SelectItem value="resource_group">Arrange by resource group</SelectItem>
          </SelectContent>
        </Select>
        <MultiFilter
          label="Category"
          options={categoryOptions}
          selected={categories}
          onChange={setCategories}
        />
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Highlight…"
          className="w-full sm:w-48"
        />
        <div className="flex gap-1" role="group" aria-label="Groups">
          <Button
            size="sm"
            variant="ghost"
            disabled={groupKeys.every((k) => collapsedKeys.has(k))}
            onClick={() => setCollapsedKeys(new Set(groupKeys))}
          >
            Collapse all
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={collapsedKeys.size === 0}
            onClick={() => setCollapsedKeys(new Set())}
          >
            Expand all
          </Button>
        </div>
        <div data-keep className="ml-auto flex gap-1" role="group" aria-label="View">
          <Button
            size="sm"
            variant={view === "map" ? "secondary" : "ghost"}
            aria-pressed={view === "map"}
            onClick={() => setView("map")}
          >
            <Network aria-hidden /> Map
          </Button>
          <Button
            size="sm"
            variant={view === "list" ? "secondary" : "ghost"}
            aria-pressed={view === "list"}
            onClick={() => setView("list")}
          >
            <List aria-hidden /> Relationships
          </Button>
        </div>
      </FilterBar>
      {focus && model.byId.get(focus) && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-1.5 text-sm">
          <Crosshair aria-hidden className="size-4 text-primary" />
          Showing resources within
          <Select value={String(depth)} onValueChange={(v) => setDepth(Number(v))}>
            <SelectTrigger className="h-7 w-20" aria-label="Hops">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[1, 2, 3].map((d) => (
                <SelectItem key={d} value={String(d)}>
                  {d} hop{d > 1 ? "s" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          of <strong className="font-medium">{model.byId.get(focus)!.name}</strong>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setFocus(null)}>
            <X aria-hidden /> Show all
          </Button>
        </div>
      )}
      {topo.error ? (
        <ErrorState error={topo.error} onRetry={() => void topo.refetch()} />
      ) : topo.isLoading ? (
        <LoadingBlock rows={8} />
      ) : model.all.length === 0 ? (
        <EmptyState
          icon={Network}
          title="No resources in this scope yet"
          description="The map appears after the first inventory sync."
        />
      ) : view === "list" ? (
        <RelationshipList
          rels={model.edges}
          byId={model.byId}
          href={href}
          listKey={JSON.stringify([
            clientId,
            subscriptionId,
            projectId,
            environmentId,
            resourceGroup,
            categories,
            focus,
            depth,
          ])}
        />
      ) : tooLarge ? (
        <EmptyState
          icon={Network}
          title={`${drawnNodes} resources is too many to draw clearly`}
          description="Narrow the map with a filter, collapse the groups, or open a resource and choose “Show on map”."
          action={
            <Button size="sm" onClick={() => setCollapsedKeys(new Set(groupKeys))}>
              Collapse all groups
            </Button>
          }
        />
      ) : (
        <div
          className={cn(
            "grid gap-3 xl:grid-cols-[minmax(0,1fr)_18rem]",
            // Below `xl` the selection panel is under the map and may take part of the height.
            fullScreen &&
              "fixed inset-0 z-50 bg-background p-3 max-xl:grid-rows-[minmax(0,1fr)_auto]",
          )}
          role={fullScreen ? "dialog" : undefined}
          aria-modal={fullScreen || undefined}
          aria-label={fullScreen ? "Infrastructure map, full screen" : undefined}
          data-testid="map-container"
        >
          <Card
            className={cn(
              "@container relative flex flex-col overflow-hidden p-0",
              fullScreen ? "h-full min-h-0" : "h-[max(16rem,min(70svh,45rem))]",
            )}
          >
            <MapLegend notice={factsNotice} />
            <Button
              size="sm"
              variant="outline"
              className="absolute bottom-2 left-12 z-10 bg-surface"
              aria-pressed={fullScreen}
              onClick={() => setFullScreen((f) => !f)}
            >
              {fullScreen ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
              {fullScreen ? "Exit full screen" : "Full screen"}
            </Button>
            <ReactFlow
              // Re-fit the viewport whenever the set of drawn resources changes.
              key={`${focus}|${depth}|${grouping}|${categories.join(",")}|${subscriptionId}|${projectId}|${environmentId}|${resourceGroup}|${[...collapsedKeys].sort().join(",")}|${fullScreen}`}
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              colorMode={resolvedTheme === "dark" ? "dark" : "light"}
              fitViewOptions={FIT}
              minZoom={0.15}
              nodesDraggable={false}
              nodesConnectable={false}
              edgesFocusable={false}
              onNodeClick={(_, n) => n.type === "resource" && selectOnMap(n.id)}
              onPaneClick={() => setSelected(null)}
              proOptions={{ hideAttribution: false }}
              aria-label="Infrastructure map"
            >
              <FitToWidth />
              <Background gap={24} size={1} />
              <Controls showInteractive={false} />
              <MiniMap
                pannable
                zoomable
                nodeStrokeWidth={2}
                nodeColor={(n) =>
                  n.type === "resource"
                    ? healthColor((n.data as ResourceNodeData).resource)
                    : "transparent"
                }
                className="!hidden md:tall:!block"
              />
            </ReactFlow>
          </Card>
          <div
            ref={panelRef}
            className={cn(
              "min-w-0 scroll-mt-14",
              fullScreen ? "max-h-[35dvh] overflow-y-auto xl:max-h-none" : "scroll-mb-4",
            )}
          >
            <SelectionPanel
              resource={selectedResource}
              facts={
                selectedResource ? facts?.get(selectedResource.externalId.toLowerCase()) : undefined
              }
              rels={model.edges}
              byId={model.byId}
              href={href}
              onFocus={(id) => {
                setFocus(id);
                setSelected(id);
              }}
              onSelect={setSelected}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Fits the drawing when the map is first shown and whenever its size changes (a rotated
 * tablet, a resized window). Where the whole estate would be too small to read, a phone starts
 * at the first column in a readable size; the control "Fit view" still shows everything.
 * It replaces the `fitView` property of React Flow, which would run later and undo it.
 */
function FitToWidth() {
  const width = useStore((s) => s.width);
  const height = useStore((s) => s.height);
  const { fitView, getNodes, getNodesBounds, setViewport } = useReactFlow();
  useEffect(() => {
    if (!width || !height) return;
    const bounds = getNodesBounds(getNodes());
    const fitted = Math.min(width / bounds.width, height / bounds.height) / (1 + 2 * FIT.padding);
    if ((width < 640 || height < 360) && fitted < READABLE_ZOOM)
      void setViewport({
        x: 12 - bounds.x * READABLE_ZOOM,
        y: 52 - bounds.y * READABLE_ZOOM,
        zoom: READABLE_ZOOM,
      });
    else void fitView(FIT);
  }, [width, height, fitView, getNodes, getNodesBounds, setViewport]);
  return null;
}

function MapLegend({ notice }: { notice: string | null }) {
  // Above the map, so that it never covers a resource. On a narrow or low map it opens on request.
  // The notice about records that could not be read is always shown.
  const [open, setOpen] = useState(false);
  return (
    <div className="shrink-0 border-b bg-surface px-3 py-1.5 text-xs text-muted-foreground">
      <Button
        variant="ghost"
        size="xs"
        className="-mx-1.5 -my-1 @2xl:tall:hidden"
        aria-expanded={open}
        aria-controls="map-legend"
        onClick={() => setOpen((o) => !o)}
      >
        Legend{" "}
        <ChevronDown aria-hidden className={cn("transition-transform", open && "rotate-180")} />
      </Button>
      <div
        id="map-legend"
        className={cn(
          "flex flex-wrap items-center gap-x-4 gap-y-0.5",
          !open && "@max-2xl:hidden short:hidden",
        )}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          {(["healthy", "warning", "unhealthy", "unknown"] as const).map((h) => (
            <span key={h} className="flex items-center gap-1">
              <span
                aria-hidden
                className="h-3 w-1 rounded-sm"
                style={{ background: HEALTH_COLOR[h] }}
              />
              {h === "unknown" ? "Unknown or no data" : HEALTH_LABELS[h]}
            </span>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1">
            <svg aria-hidden width="18" height="4">
              <line x1="0" y1="2" x2="18" y2="2" stroke="currentColor" strokeWidth="1.5" />
            </svg>
            Verified
          </span>
          <span className="flex items-center gap-1">
            <svg aria-hidden width="18" height="4">
              <line
                x1="0"
                y1="2"
                x2="18"
                y2="2"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeDasharray="4 3"
              />
            </svg>
            Inferred
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          {FACT_KEYS.map((k) => {
            const Icon = FACT_ICONS[k];
            return (
              <span key={k} className="flex items-center gap-1">
                <Icon aria-hidden className="size-3" />
                {
                  {
                    lock: "Lock",
                    alert: "Fired alert",
                    backup: "Backup item",
                    impacted: "Impacted (Service Health)",
                  }[k]
                }
              </span>
            );
          })}
        </div>
        <p>No badge says nothing about the resource.</p>
      </div>
      {notice && (
        <p role="status" data-testid="map-facts-notice" className="mt-0.5 text-warning">
          {notice}
        </p>
      )}
    </div>
  );
}

function SelectionPanel({
  resource: r,
  facts,
  rels,
  byId,
  href,
  onFocus,
  onSelect,
}: {
  resource: Resource | undefined;
  facts?: MapFacts;
  rels: Relationship[];
  byId: Map<string, Resource>;
  href: (p: string) => string;
  onFocus: (id: string) => void;
  onSelect: (id: string) => void;
}) {
  if (!r)
    return (
      <Card className="p-4 text-sm text-muted-foreground">
        Select a resource to see its connections. The Relationships view lists all of them as a
        table.
      </Card>
    );
  const mine = rels.filter((x) => x.sourceId === r.id || x.targetId === r.id);
  return (
    <Card className="p-4 text-sm xl:max-h-[max(16rem,min(70svh,45rem))] xl:overflow-y-auto">
      <p className="font-semibold wrap-anywhere">{r.name}</p>
      <p className="text-xs text-muted-foreground">{typeLabel(r.providerType, r.kind)}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <HealthBadge state={r.healthState} noData={!hasHealthData(r)} />
        {r.region && <Badge variant="outline">{r.region}</Badge>}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Resource group {r.resourceGroup ?? "—"}</p>
      {facts && FACT_KEYS.some((k) => facts[k]) && (
        <ul className="mt-2 grid gap-1 text-xs" aria-label="Microsoft records for this resource">
          {FACT_KEYS.filter((k) => facts[k]).map((k) => {
            const Icon = FACT_ICONS[k];
            return (
              <li key={k}>
                <Link
                  href={href(FACT_LINKS[k])}
                  className="flex items-center gap-1.5 hover:underline"
                >
                  <Icon aria-hidden className="size-3.5" /> {FACT_LABELS[k]}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => onFocus(r.id)}>
          <Crosshair aria-hidden /> Focus
        </Button>
        <Button size="sm" variant="outline" asChild>
          <Link href={href(`/inventory/${r.id}`)}>
            <ExternalLink aria-hidden /> Details
          </Link>
        </Button>
      </div>
      <p className="mt-4 mb-1 text-xs font-medium text-muted-foreground">
        {mine.length} connection{mine.length === 1 ? "" : "s"} in view
      </p>
      <ul className="divide-y">
        {mine.map((x) => {
          const outgoing = x.sourceId === r.id;
          const other = byId.get(outgoing ? x.targetId : x.sourceId);
          return (
            <li key={x.id} className="py-1.5">
              <span className="text-xs text-muted-foreground">
                {outgoing ? RELATIONSHIP_LABELS[x.type] : RELATIONSHIP_INVERSE_LABELS[x.type]}
                {x.origin === "inferred" && " · inferred"}
              </span>
              <button
                type="button"
                className="block text-left font-medium wrap-anywhere hover:underline"
                onClick={() => other && onSelect(other.id)}
              >
                {other?.name ?? "Unknown resource"}
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function RelationshipList({
  rels,
  byId,
  href,
  listKey,
}: {
  rels: Relationship[];
  byId: Map<string, Resource>;
  href: (p: string) => string;
  listKey: string;
}) {
  if (rels.length === 0)
    return (
      <EmptyState
        title="No relationships in this view"
        description="None was verified or inferred from what Azure returned. That does not prove the resources are unconnected."
      />
    );
  const name = (id: string) => byId.get(id)?.name ?? "Unknown";
  const end = (id: string) => (
    <Link className="font-medium hover:underline" href={href(`/inventory/${id}`)}>
      {name(id)}
    </Link>
  );
  const sorted = [...rels].sort((a, b) => name(a.sourceId).localeCompare(name(b.sourceId)));
  return (
    <DataTable<Relationship>
      caption="Relationships"
      data={sorted}
      filterKey={listKey}
      dense
      getRowId={(x) => x.id}
      columns={[
        {
          id: "from",
          header: "From",
          accessorFn: (x) => name(x.sourceId),
          cell: ({ row }) => end(row.original.sourceId),
          meta: { className: "min-w-48 wrap-anywhere" },
        },
        {
          id: "type",
          header: "Relationship",
          accessorFn: (x) => RELATIONSHIP_LABELS[x.type],
        },
        {
          id: "to",
          header: "To",
          accessorFn: (x) => name(x.targetId),
          cell: ({ row }) => end(row.original.targetId),
          meta: { className: "min-w-48 wrap-anywhere" },
        },
        {
          id: "origin",
          header: "Origin",
          accessorFn: (x) => x.origin,
          meta: { className: "capitalize" },
        },
        {
          id: "evidence",
          header: "Evidence",
          accessorFn: (x) => x.evidence ?? "—",
          enableSorting: false,
          meta: { className: "max-w-md min-w-56 text-xs wrap-anywhere text-muted-foreground" },
        },
      ]}
    />
  );
}

function ViewSelect({
  label,
  all,
  value,
  onChange,
  options,
}: {
  label: string;
  all: string;
  value: string | null;
  onChange: (v: string | null) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <Select value={value ?? ALL} onValueChange={(v) => onChange(v === ALL ? null : v)}>
      <SelectTrigger className={VIEW_SELECT} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>{all}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
