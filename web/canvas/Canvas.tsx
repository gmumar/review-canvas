import { Controls, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow, useStore, type NodeMouseHandler } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getView, postSelect, type GraphView, type LayersParam } from '../api.ts';
import { toFlow, levelForZoom, type Box, type FlowNode } from './elements.ts';
import { layout } from './layout.ts';
import { edgeTypes } from './edges.tsx';
import { CanvasActions, nodeTypes } from './nodes.tsx';

export interface CanvasProps {
  layers: LayersParam;
  /** Called with the clicked node id, after the selection is posted. */
  onSelect(id: string): void;
  focus?: Set<string>;
  dim?: Set<string> | null;
  /** Light only these nodes (and their ancestors); every other node is dimmed. Overrides `dim`. */
  lit?: Set<string> | null;
}
const NO_FOCUS = new Set<string>();

function Inner({ layers, onSelect, focus = NO_FOCUS, dim: dimProp = null, lit = null }: CanvasProps) {
  const [expand, setExpand] = useState<Set<string>>(new Set());
  const [laid, setLaid] = useState<{ view: GraphView; positions: Map<string, Box> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const flow = useReactFlow();
  const zoom = useStore((s) => s.transform[2]);
  const level = levelForZoom(zoom);
  const fitNext = useRef(true);

  // A new layer selection starts a fresh view, fitted to the changed nodes.
  useEffect(() => { setExpand(new Set()); fitNext.current = true; }, [layers]);

  useEffect(() => {
    let live = true;
    (async () => {
      const view = await getView({ expand: [...expand], layers });
      const positions = await layout(view);
      if (live) { setLaid({ view, positions }); setError(null); }
    })().catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [expand, layers]);

  const dim = useMemo(() => {
    if (lit === null || !laid) return dimProp;
    const byId = new Map(laid.view.nodes.map((n) => [n.id, n]));
    const keep = new Set<string>();
    for (const id of lit) for (let c: string | null = id; c !== null && byId.has(c) && !keep.has(c); c = byId.get(c)!.parent) keep.add(c);
    return new Set(laid.view.nodes.filter((n) => !keep.has(n.id)).map((n) => n.id));
  }, [lit, laid, dimProp]);

  const { nodes, edges } = useMemo(
    () => (laid ? toFlow(laid.view, laid.positions, { level, focus, dim }) : { nodes: [] as FlowNode[], edges: [] }),
    [laid, level, focus, dim],
  );

  // Open fitted to the changed nodes (§8.2).
  useEffect(() => {
    if (!laid || !fitNext.current) return;
    fitNext.current = false;
    const changed = laid.view.nodes.filter((n) => n.tone === 'changed' && !(n.expanded && n.childCount > 0));
    const target = (changed.length > 0 ? changed : laid.view.nodes).map((n) => ({ id: n.id }));
    const t = setTimeout(() => { void flow.fitView({ nodes: target, padding: 0.2, maxZoom: 1 }); }, 0);
    return () => clearTimeout(t);
  }, [laid, flow]);

  const actions = useMemo(() => ({
    collapse: (id: string) => setExpand((s) => { const n = new Set(s); n.delete(id); return n; }),
    canCollapse: (id: string) => expand.has(id),
  }), [expand]);

  const onNodeClick: NodeMouseHandler = useCallback((_e, n) => {
    if (n.id.startsWith('collapsed:')) return; // pseudo-node for generated/vendored files, not a graph id
    setSelected(n.id);
    postSelect([n.id]).catch(() => { /* selection is advisory; the panel still opens */ });
    onSelect(n.id);
  }, [onSelect]);

  const onNodeDoubleClick: NodeMouseHandler = useCallback((_e, n) => {
    const vn = laid?.view.nodes.find((x) => x.id === n.id);
    if (!vn || vn.kind === 'symbol' || vn.id.startsWith('collapsed:') || vn.expanded) return;
    setExpand((s) => new Set(s).add(vn.id));
  }, [laid]);

  const shown = useMemo(() => nodes.map((n) => (n.id === selected ? { ...n, selected: true } : n)), [nodes, selected]);

  return (
    <CanvasActions.Provider value={actions}>
      {error !== null && <div className="error" role="alert">{error}</div>}
      {laid?.view.truncated && <div className="rc-truncated" role="status">View truncated to fit 2,000 elements; expand fewer areas.</div>}
      <ReactFlow nodes={shown} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        onlyRenderVisibleElements nodesDraggable={false} nodesConnectable={false} elementsSelectable
        zoomOnDoubleClick={false} minZoom={0.05} maxZoom={2} proOptions={{ hideAttribution: true }}
        onNodeClick={onNodeClick} onNodeDoubleClick={onNodeDoubleClick}>
        <MiniMap pannable zoomable nodeColor={(n) => ((n as FlowNode).data?.colour ?? 'var(--line)')} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </CanvasActions.Provider>
  );
}

export function Canvas(props: CanvasProps) {
  return <ReactFlowProvider><Inner {...props} /></ReactFlowProvider>;
}
