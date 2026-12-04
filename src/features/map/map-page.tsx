"use client";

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
import { Crosshair, ExternalLink, List, Network, X } from "lucide-react";
import { useTheme } from "next-themes";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { memo, useMemo, useState } from "react";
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
import { useClients, useRepoQuery, useSubscriptions } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useHref } from "@/lib/data/workspace-context";
import { RELATIONSHIP_INVERSE_LABELS, RELATIONSHIP_LABELS } from "@/lib/domain/metrics";
import { CATEGORY_LABELS, typeLabel } from "@/lib/domain/resource-types";
import {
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
type ColumnNodeData = { label: string; count: number };

const ResourceNode = memo(function ResourceNode({
  data,
  selected,
}: NodeProps<Node<ResourceNodeData>>) {
  const r = data.resource;
  return (
    <button
      type="button"
      aria-pressed={!!selected}
      aria-label={`${r.name}, ${typeLabel(r.providerType, r.kind)}, health ${r.healthState}`}
      className={cn(
        "flex h-full w-full flex-col justify-center rounded-md border border-l-4 bg-surface px-2.5 text-left shadow-xs transition-opacity outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected && "ring-2 ring-ring",
        data.focused && "border-primary",
        data.dimmed && "opacity-30",
      )}
      style={{ borderLeftColor: HEALTH_COLOR[r.healthState] }}
      title={`${r.name} · ${typeLabel(r.providerType, r.kind)} · ${r.healthState}`}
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
    <div className="w-full truncate text-xs font-semibold tracking-wide text-muted-foreground uppercase">
      {data.label} <span className="font-normal">({data.count})</span>
    </div>
  );
}

const nodeTypes = { resource: ResourceNode, column: ColumnNode };

export function MapPage() {
  const params = useSearchParams();
  const { clientId: scopeClient } = useScope();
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
  clientPicker,
  initialFocus,
}: {
  clientId: string;
  clientPicker: React.ReactNode;
  initialFocus: string | null;
}) {
  const href = useHref();
  const { resolvedTheme } = useTheme();
  const { data: subs = [] } = useSubscriptions(clientId);
  const [subscriptionId, setSubscriptionId] = useState<string | null>(null);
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
    const all = topo.data?.resources ?? [];
    const rels = topo.data?.relationships ?? [];
    const byId = new Map(all.map((r) => [r.id, r]));
    let visible = all.filter((r) => categories.length === 0 || categories.includes(r.category));
    const focusSet = focus && byId.has(focus) ? neighborhood(focus, rels, depth) : null;
    if (focusSet) visible = visible.filter((r) => focusSet.has(r.id) || r.id === focus);
    const ids = new Set(visible.map((r) => r.id));
    const edges = rels.filter((x) => ids.has(x.sourceId) && ids.has(x.targetId));
    return { all, byId, visible, edges, focusSet };
  }, [topo.data, categories, focus, depth]);

  const q = search.trim().toLowerCase();
  const tooLarge = model.visible.length > MAX_NODES;

  const { nodes, edges } = useMemo(() => {
    if (tooLarge) return { nodes: [], edges: [] };
    const layout = layoutTopology(model.visible, grouping);
    const nodes: Node[] = [
      ...layout.columns.map<Node<ColumnNodeData>>((c) => ({
        id: `col:${c.key}`,
        type: "column",
        position: { x: c.x, y: 0 },
        data: { label: c.label, count: c.count },
        draggable: false,
        selectable: false,
        focusable: false,
        // Explicit dimensions: controlled nodes never receive measured sizes, and the minimap
        // only draws nodes whose size is known.
        width: c.width,
        height: 20,
        style: { width: c.width },
      })),
      ...model.visible.map<Node<ResourceNodeData>>((r) => ({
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
    const edges: Edge[] = model.edges.map((x) => {
      const active = selected === x.sourceId || selected === x.targetId;
      const sx = layout.positions.get(x.sourceId)!.x;
      const tx = layout.positions.get(x.targetId)!.x;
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
        source: x.sourceId,
        target: x.targetId,
        ...routing,
        label: active ? RELATIONSHIP_LABELS[x.type] : undefined,
        animated: false,
        style: {
          strokeDasharray: x.origin === "inferred" ? "5 4" : undefined,
          stroke: active ? "var(--primary)" : "var(--chart-axis)",
          strokeWidth: active ? 2 : 1.25,
        },
        labelStyle: { fontSize: 11, fill: "var(--foreground)" },
        labelBgStyle: { fill: "var(--surface)" },
        zIndex: active ? 1 : 0,
      };
    });
    return { nodes, edges };
  }, [model, grouping, focus, selected, q, tooLarge]);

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
        <Select
          value={subscriptionId ?? "__all__"}
          onValueChange={(v) => setSubscriptionId(v === "__all__" ? null : v)}
        >
          <SelectTrigger className="h-8 w-52" aria-label="Subscription">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">All subscriptions</SelectItem>
            {subs.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.displayName}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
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
          title={`${model.visible.length} resources is too many to draw clearly`}
          description="Filter by subscription or category, or open a resource and choose “Show on map” to focus on its neighbourhood."
        />
      ) : (
        <div className="grid gap-3 lg:grid-cols-[1fr_18rem]">
          <Card className="relative h-[min(70vh,720px)] overflow-hidden p-0">
            <ReactFlow
              // Re-fit the viewport whenever the set of drawn resources changes.
              key={`${focus}|${depth}|${grouping}|${categories.join(",")}|${subscriptionId}`}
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
            {h === "unknown" ? "Unknown" : h[0]!.toUpperCase() + h.slice(1)}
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
        <HealthBadge state={r.healthState} />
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
