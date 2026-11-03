import { Controls, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow, useStore, type NodeMouseHandler } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getView, postSelect, type GraphView, type LayersParam } from '../api.ts';
import { toFlow, levelForZoom, litToDim, nearestContainer, type Box, type FlowNode, type Overlay } from './elements.ts';
import { addExpand, areaOfPath, expansionFor, pathOfSymbol } from '../flow/flow-state.ts';
import { layout } from './layout.ts';
import { edgeTypes } from './edges.tsx';
import { CanvasActions, nodeTypes } from './nodes.tsx';

export interface CanvasProps {
  layers: LayersParam;
  /** Called with the clicked node id, after the selection is posted. */
  onSelect(id: string): void;
  /** The selected node id (it may be absent from the view: the nearest container is highlighted). */
  selected?: string | null;
  /** Called when the empty canvas is clicked. */
  onPaneClick?(): void;
  focus?: Set<string>;
  dim?: Set<string> | null;
  /** Light only these nodes (and their ancestors); every other node is dimmed. Overrides `dim`. */
  lit?: Set<string> | null;
  /** With `lit`: only these edge ids stay bright (ViewEdge id format). */
  litEdges?: Set<string> | null;
  /** Trust of each lit edge, so agent-filled links draw dotted with an AI badge. */
  litTrust?: Map<string, import('../api.ts').Trust> | null;
  /** Before/after colouring for nodes and edges. */
  overlay?: Overlay | null;
  /** Node ids that must be visible; hidden ones get their area and file expanded and the view re-fetched. */
  reveal?: string[];
  /** Fit the viewport to these nodes whenever the list changes. */
  fit?: string[] | null;
  /** Bump to re-fetch the view (live annotation updates). */
  refresh?: number;
  /** Called with each freshly fetched view. */
  onView?(view: GraphView): void;
}
const NO_FOCUS = new Set<string>();

function Inner({ layers, onSelect, selected = null, onPaneClick, focus = NO_FOCUS, dim: dimProp = null, lit = null, litEdges = null, litTrust = null, overlay = null, reveal, fit = null, refresh = 0, onView }: CanvasProps) {
  const [expand, setExpand] = useState<Set<string>>(new Set());
  const [laid, setLaid] = useState<{ view: GraphView; positions: Map<string, Box> } | null>(null);
  const [error, setError] = useState<string | null>(null);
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
      if (live) { setLaid({ view, positions }); setError(null); onView?.(view); }
    })().catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [expand, layers, refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  const dim = useMemo(() => (lit === null || !laid ? dimProp : litToDim(laid.view, lit)), [lit, laid, dimProp]);

  const { nodes, edges } = useMemo(
    () => (laid ? toFlow(laid.view, laid.positions, { level, focus, dim, litEdges, litTrust, overlay }) : { nodes: [] as FlowNode[], edges: [] }),
    [laid, level, focus, dim, litEdges, litTrust, overlay],
  );

  // Path nodes that are not in the view: expand their area and file, which re-fetches the view.
  // A few passes per reveal at most: a reveal wider than the expand cap would otherwise prune and re-add forever.
  const revealPasses = useRef<{ key: string; n: number }>({ key: '', n: 0 });
  useEffect(() => {
    if (!laid || !reveal || reveal.length === 0) return;
    const key = reveal.join('\n');
    if (revealPasses.current.key !== key) revealPasses.current = { key, n: 0 };
    if (revealPasses.current.n >= 3) return;
    const need = expansionFor(laid.view, reveal, { fileOf: pathOfSymbol, areaOf: (p) => areaOfPath(laid.view, p) }).filter((id) => !expand.has(id));
    if (need.length > 0) { revealPasses.current.n++; setExpand((s) => addExpand(s, need)); }
  }, [laid, reveal, expand]);

  // Open fitted to the changed nodes (§8.2), once per load and on a layer change; refetches keep the viewport.
  useEffect(() => {
    if (!laid || !fitNext.current) return;
    fitNext.current = false;
    const changed = laid.view.nodes.filter((n) => n.tone === 'changed' && !(n.expanded && n.childCount > 0));
    const target = (changed.length > 0 ? changed : laid.view.nodes).map((n) => ({ id: n.id }));
    const t = setTimeout(() => { void flow.fitView({ nodes: target, padding: 0.2, maxZoom: 1 }); }, 0);
    return () => clearTimeout(t);
  }, [laid, flow]);

  // Fit once per fit target; later refetches keep the user's pan and zoom.
  const fitted = useRef<string | null>(null);
  useEffect(() => {
    if (!fit || fit.length === 0) { fitted.current = null; return; }
    const key = fit.join('\0');
    if (!laid || fitted.current === key) return;
    const present = new Set(laid.view.nodes.map((n) => n.id));
    const target = fit.filter((id) => present.has(id)).map((id) => ({ id }));
    if (target.length === 0) return;
    const t = setTimeout(() => { fitted.current = key; void flow.fitView({ nodes: target, padding: 0.3, maxZoom: 1, duration: 200 }); }, 0);
    return () => clearTimeout(t);
  }, [laid, fit, flow]);

  const actions = useMemo(() => ({
    collapse: (id: string) => setExpand((s) => { const n = new Set(s); n.delete(id); return n; }),
    canCollapse: (id: string) => expand.has(id),
  }), [expand]);

  const onNodeClick: NodeMouseHandler = useCallback((_e, n) => {
    if (n.id.startsWith('collapsed:')) return; // pseudo-node for generated/vendored files, not a graph id
    postSelect([n.id]).catch(() => { /* selection is advisory; the panel still opens */ });
    onSelect(n.id);
  }, [onSelect]);

  const onNodeDoubleClick: NodeMouseHandler = useCallback((_e, n) => {
    const vn = laid?.view.nodes.find((x) => x.id === n.id);
    if (!vn || vn.kind === 'symbol' || vn.id.startsWith('collapsed:') || vn.expanded) return;
    setExpand((s) => addExpand(s, [vn.id]));
  }, [laid]);

  const highlighted = useMemo(() => (selected !== null && laid ? nearestContainer(laid.view, selected) : undefined), [selected, laid]);
  const shown = useMemo(() => nodes.map((n) => (n.id === highlighted ? { ...n, selected: true } : n)), [nodes, highlighted]);

  return (
    <CanvasActions.Provider value={actions}>
      {error !== null && <div className="error" role="alert">{error}</div>}
      {laid?.view.truncated && <div className="rc-truncated" role="status">View truncated to fit 2,000 elements; expand fewer areas.</div>}
      <ReactFlow nodes={shown} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        onlyRenderVisibleElements nodesDraggable={false} nodesConnectable={false} elementsSelectable
        zoomOnDoubleClick={false} minZoom={0.05} maxZoom={2} proOptions={{ hideAttribution: true }}
        onNodeClick={onNodeClick} onPaneClick={() => onPaneClick?.()} onNodeDoubleClick={onNodeDoubleClick}>
        <MiniMap pannable zoomable nodeColor={(n) => ((n as FlowNode).data?.colour ?? 'var(--line)')} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </CanvasActions.Provider>
  );
}

export function Canvas(props: CanvasProps) {
  return <ReactFlowProvider><Inner {...props} /></ReactFlowProvider>;
}
