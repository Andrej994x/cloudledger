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
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  ChevronDown,
  ChevronRight,
  Crosshair,
  ExternalLink,
  List,
  Maximize2,
  Minimize2,
  Network,
  X,
} from "lucide-react";
import { useTheme } from "next-themes";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { memo, useEffect, useMemo, useState } from "react";
import { HealthBadge } from "@/components/shared/badges";
import { MultiFilter, SearchInput } from "@/components/shared/filters";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  useClients,
  useEnvironments,
  useProjects,
  useRepoQuery,
  useSubscriptions,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useHref } from "@/lib/data/workspace-context";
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
import type { HealthState, Relationship, Resource, ResourceCategory } from "@/lib/domain/types";
import { cn } from "@/lib/utils";

/** Above this many nodes the full map is unreadable; ask for a filter or focus instead. */
const MAX_NODES = 350;

const HEALTH_COLOR: Record<HealthState, string> = {
  healthy: "var(--success)",
  warning: "var(--warning)",
  unhealthy: "var(--danger)",
  unknown: "var(--muted-foreground)",
};

type ResourceNodeData = { resource: Resource; dimmed: boolean; focused: boolean };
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
        "flex h-full w-full flex-col justify-center rounded-md border border-l-4 bg-surface px-2.5 text-left shadow-xs transition-opacity outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected && "ring-2 ring-ring",
        data.focused && "border-primary",
        data.dimmed && "opacity-30",
      )}
      style={{ borderLeftColor: HEALTH_COLOR[r.healthState] }}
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
      <span className="block w-full truncate text-xs font-medium">{r.name}</span>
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

export function MapPage() {
  const params = useSearchParams();
  const scope = useScope();
  const scopeClient = scope.clientId;
  const { data: clients = [], isLoading: clientsLoading } = useClients();
  const [pickedClient, setPickedClient] = useState<string | null>(params.get("client"));
  const clientId =
    scopeClient ??
    (pickedClient && clients.some((c) => c.id === pickedClient) ? pickedClient : clients[0]?.id) ??
    null;
  return (
    <>
      <PageHeader
        title="Infrastructure Map"
        description="How resources connect: hosting, networking, identity and data paths. Solid lines are verified from provider configuration; dashed lines are inferred."
      />
      {clientsLoading ? (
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
                <SelectTrigger className="h-8 w-48" aria-label="Client">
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
  const topo = useRepoQuery(["topology", clientId, subscriptionId], (r) =>
    r.getTopology({ clientId, subscriptionId }),
  );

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
  }, [folded, grouping, focus, selected, q, tooLarge]);

  const selectedResource = selected ? model.byId.get(selected) : undefined;
  const categoryOptions = useMemo(() => {
    const counts = new Map<ResourceCategory, number>();
    for (const r of model.all) counts.set(r.category, (counts.get(r.category) ?? 0) + 1);
    return [...counts].map(([value, count]) => ({ value, label: CATEGORY_LABELS[value], count }));
  }, [model.all]);

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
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
          <SelectTrigger className="h-8 w-48" aria-label="Arrange by">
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
          className="w-48"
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
        <div className="ml-auto flex gap-1" role="group" aria-label="View">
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
      </div>
      {focus && model.byId.get(focus) && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-1.5 text-sm">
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
        <RelationshipList rels={model.edges} byId={model.byId} href={href} />
      ) : tooLarge ? (
        <EmptyState
          icon={Network}
          title={`${drawnNodes} resources is too many to draw clearly`}
          description="Filter by subscription, resource group, project, environment or category, collapse groups, or open a resource and choose “Show on map” to focus on its neighbourhood."
          action={
            <Button size="sm" onClick={() => setCollapsedKeys(new Set(groupKeys))}>
              Collapse all groups
            </Button>
          }
        />
      ) : (
        <div
          className={cn(
            "grid gap-3 lg:grid-cols-[1fr_18rem]",
            fullScreen && "fixed inset-0 z-50 bg-background p-3",
          )}
          role={fullScreen ? "dialog" : undefined}
          aria-modal={fullScreen || undefined}
          aria-label={fullScreen ? "Infrastructure map, full screen" : undefined}
          data-testid="map-container"
        >
          <Card
            className={cn(
              "relative overflow-hidden p-0",
              fullScreen ? "h-full min-h-0" : "h-[min(70vh,720px)]",
            )}
          >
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
              fitView
              fitViewOptions={{ padding: 0.15, maxZoom: 1.1 }}
              minZoom={0.15}
              nodesDraggable={false}
              nodesConnectable={false}
              edgesFocusable={false}
              onNodeClick={(_, n) => n.type === "resource" && setSelected(n.id)}
              onPaneClick={() => setSelected(null)}
              proOptions={{ hideAttribution: false }}
              aria-label="Infrastructure map"
            >
              <Background gap={24} size={1} />
              <Controls showInteractive={false} />
              <MiniMap
                pannable
                zoomable
                nodeStrokeWidth={2}
                nodeColor={(n) =>
                  n.type === "resource"
                    ? HEALTH_COLOR[(n.data as ResourceNodeData).resource.healthState]
                    : "transparent"
                }
                className="!hidden md:!block"
              />
            </ReactFlow>
            <MapLegend />
          </Card>
          <SelectionPanel
            resource={selectedResource}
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
      )}
    </div>
  );
}

function MapLegend() {
  return (
    <div className="pointer-events-none absolute top-2 right-2 rounded-md border bg-surface/95 px-2.5 py-1.5 text-[11px] text-muted-foreground shadow-xs">
      <div className="flex items-center gap-3">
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
      <div className="mt-1 flex items-center gap-3">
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
    </div>
  );
}

function SelectionPanel({
  resource: r,
  rels,
  byId,
  href,
  onFocus,
  onSelect,
}: {
  resource: Resource | undefined;
  rels: Relationship[];
  byId: Map<string, Resource>;
  href: (p: string) => string;
  onFocus: (id: string) => void;
  onSelect: (id: string) => void;
}) {
  if (!r)
    return (
      <Card className="p-4 text-sm text-muted-foreground">
        Select a resource to see its connections. Each resource is a button you can reach with Tab;
        the Relationships view lists every connection as a table.
      </Card>
    );
  const mine = rels.filter((x) => x.sourceId === r.id || x.targetId === r.id);
  return (
    <Card className="max-h-[min(70vh,720px)] overflow-y-auto p-4 text-sm">
      <p className="font-semibold break-words">{r.name}</p>
      <p className="text-xs text-muted-foreground">{typeLabel(r.providerType, r.kind)}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <HealthBadge state={r.healthState} noData={!hasHealthData(r)} />
        {r.region && <Badge variant="outline">{r.region}</Badge>}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Resource group {r.resourceGroup ?? "—"}</p>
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
                className="block max-w-full truncate text-left font-medium hover:underline"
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
}: {
  rels: Relationship[];
  byId: Map<string, Resource>;
  href: (p: string) => string;
}) {
  if (rels.length === 0) return <EmptyState title="No relationships in this view" />;
  const name = (id: string) => byId.get(id)?.name ?? "Unknown";
  const sorted = [...rels].sort((a, b) => name(a.sourceId).localeCompare(name(b.sourceId)));
  return (
    <Card className="p-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>From</TableHead>
            <TableHead>Relationship</TableHead>
            <TableHead>To</TableHead>
            <TableHead>Origin</TableHead>
            <TableHead>Evidence</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((x) => (
            <TableRow key={x.id}>
              <TableCell>
                <Link
                  className="font-medium hover:underline"
                  href={href(`/inventory/${x.sourceId}`)}
                >
                  {name(x.sourceId)}
                </Link>
              </TableCell>
              <TableCell>{RELATIONSHIP_LABELS[x.type]}</TableCell>
              <TableCell>
                <Link
                  className="font-medium hover:underline"
                  href={href(`/inventory/${x.targetId}`)}
                >
                  {name(x.targetId)}
                </Link>
              </TableCell>
              <TableCell className="capitalize">{x.origin}</TableCell>
              <TableCell
                className="max-w-xs truncate text-xs text-muted-foreground"
                title={x.evidence ?? undefined}
              >
                {x.evidence ?? "—"}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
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
      <SelectTrigger className="h-8 w-48" aria-label={label}>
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
