import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, getViewportForBounds, useReactFlow, type Edge, type EdgeProps, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { TreeDto, TreeLink, TreeNode } from '../api.ts';
import { linkLabel, linkTitle } from './link-label.ts';
import { compactPrs } from './pills.ts';
import { layoutTree, union, type Box } from './tree-layout.ts';
import { useTween } from './tween.ts';

export interface TreeCanvasProps {
  tree: TreeDto;
  /** A box (not a function) was clicked. */
  onBox: (id: string) => void;
  /** A function was clicked. */
  onSymbol: (node: TreeNode) => void;
  /** Changes when the canvas should fit the view (first load, a new keep set, a new layer view). */
  fitToken: string;
}

const PR_COLOURS = 4;
const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;

const Warn = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M6 1.5 11 10.5H1z" /><path d="M6 5v2.5" /></svg>
);
/** The short word for a risk's corner badge: the part before the middle dot ("Untested · no test reaches this" → "Untested"). */
export const riskBadge = (risk: string): string => risk.split(' · ')[0]!;

interface BoxData extends Record<string, unknown> { n: TreeNode; opacity: number; leaving: boolean; onClick: (n: TreeNode) => void }

function BoxImpl({ data }: NodeProps<Node<BoxData>>) {
  const { n, opacity, leaving, onClick } = data;
  const changed = n.tone === 'changed';
  const cls = `bx ${n.open ? 'open' : 'closed'}${n.kind === 'more' ? ' more' : changed ? ' changed' : ' plain'}${n.kept ? ' kept' : ''}${leaving ? ' leaving' : ''}`;
  return (
    <div className={cls} style={{ opacity }}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <button className="bx-head nodrag nopan" onClick={() => onClick(n)} aria-expanded={n.kind === 'symbol' ? undefined : n.open} title={n.desc?.text ?? n.label} tabIndex={leaving ? -1 : 0}>
        <span className={`cd-dot${changed ? '' : ' off'}`} />
        <span className="bx-label">{n.label}</span>
        {n.open && n.risk !== undefined && <span className="cd-badge" title={n.risk}><Warn />{riskBadge(n.risk)}</span>}
        {n.open && n.steps > 0 && <span className="pill pill-steps">{plural(n.steps, 'step')}</span>}
        {n.open && compactPrs(n.layers).map((p, i) => <span key={p.text} className="pill" title={p.title} style={{ background: `var(--pr-${(i % PR_COLOURS) + 1}-bg)`, color: `var(--pr-${(i % PR_COLOURS) + 1}-fg)` }}>{p.text}</span>)}
        {n.lines !== undefined && <span className="bx-lines">{n.open ? `${n.lines.toLocaleString('en')} ${n.lines === 1 ? 'line' : 'lines'} changed` : n.lines.toLocaleString('en')}</span>}
      </button>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}

interface LinkData extends Record<string, unknown> { link: TreeLink }
function LinkEdgeImpl({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd, style }: EdgeProps<Edge<LinkData>>) {
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const link = data!.link;
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />
      <EdgeLabelRenderer>
        <div className={`lk-label${link.flow ? ' flow' : ''}`} style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }} title={linkTitle(link)}>{linkLabel(link)}</div>
      </EdgeLabelRenderer>
    </>
  );
}

const nodeTypes = { box: memo(BoxImpl) };
const edgeTypes = { link: memo(LinkEdgeImpl) };

const reducedMotion = (): boolean => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

const FIT_MAX_ZOOM = 1.1;

function Canvas({ tree, onBox, onSymbol, fitToken, host }: TreeCanvasProps & { host: React.RefObject<HTMLDivElement | null> }) {
  const rf = useReactFlow();
  const [target, setTarget] = useState<Map<string, Box> | null>(null);
  const [laidFor, setLaidFor] = useState<TreeDto | null>(null);
  const known = useRef(new Map<string, TreeNode>()); // nodes seen before, for boxes that fade out
  const parents = useRef(new Map<string, string | null>());

  useEffect(() => {
    let alive = true;
    layoutTree(tree.nodes, tree.links).then((boxes) => {
      if (!alive) return;
      parents.current = new Map(tree.nodes.map((n) => [n.id, n.parent]));
      setTarget(boxes); setLaidFor(tree);
    }, () => { /* keep the last layout */ });
    return () => { alive = false; };
  }, [tree]);

  const reduced = useMemo(reducedMotion, []);
  const frame = useTween(target, (id) => parents.current.get(id) ?? null, reduced);

  // Fit on first load and whenever the token changes, once the layout it belongs to is in.
  const fitted = useRef<string | null>(null);
  const first = useRef(true);
  useEffect(() => {
    if (target === null || laidFor === null || fitted.current === fitToken) return;
    fitted.current = fitToken;
    const kept = laidFor.nodes.filter((n) => n.kept).map((n) => target.get(n.id)).filter((b): b is Box => b !== undefined);
    const tops = laidFor.nodes.filter((n) => n.parent === 'root').map((n) => target.get(n.id)).filter((b): b is Box => b !== undefined);
    const u = union(kept.length > 0 ? kept : tops);
    if (u === null) return;
    const el = host.current;
    if (el === null) return;
    const vp = getViewportForBounds({ x: u.x, y: u.y, width: u.w, height: u.h }, el.clientWidth, el.clientHeight, 0.05, FIT_MAX_ZOOM, 0.15);
    void rf.setViewport(vp, { duration: reduced || first.current ? 0 : 300 });
    first.current = false;
  }, [target, laidFor, fitToken, rf, reduced, host]);

  const { nodes, edges } = useMemo(() => {
    const live = new Map(tree.nodes.map((n) => [n.id, n]));
    for (const n of tree.nodes) known.current.set(n.id, n);
    const depth = (id: string): number => { let d = 0; for (let p = (live.get(id) ?? known.current.get(id))?.parent; p != null; p = (live.get(p) ?? known.current.get(p))?.parent) d++; return d; };
    const onClick = (n: TreeNode): void => (n.kind === 'symbol' ? onSymbol(n) : onBox(n.id));
    const nodes: Node[] = [];
    for (const [id, placed] of frame) {
      const n = live.get(id) ?? known.current.get(id);
      if (n === undefined || n.kind === 'root') continue;
      nodes.push({
        id, type: 'box', position: { x: placed.box.x, y: placed.box.y }, width: placed.box.w, height: placed.box.h,
        zIndex: depth(id), focusable: false, selectable: false, draggable: false,
        data: { n, opacity: placed.opacity, leaving: placed.leaving, onClick } satisfies BoxData,
      } as Node);
    }
    const shown = new Set(nodes.map((n) => n.id));
    const edges: Edge[] = tree.links.filter((l) => shown.has(l.src) && shown.has(l.dst)).map((l) => {
      const colour = l.flow ? 'var(--accent)' : 'var(--edge)';
      return {
        id: `${l.src}>${l.dst}`, source: l.src, target: l.dst, type: 'link', animated: l.flow, data: { link: l } satisfies LinkData,
        style: { stroke: colour, strokeWidth: l.flow ? 2.5 : 1.5, ...(l.trust === 'ai' ? { strokeDasharray: '6 5' } : {}) },
        markerEnd: { type: MarkerType.ArrowClosed, color: colour, width: 14, height: 14 },
      };
    });
    return { nodes, edges };
  }, [frame, tree, onBox, onSymbol]);

  return (
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} minZoom={0.05} maxZoom={1.5}
      panOnDrag zoomOnScroll nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} edgesFocusable={false}
      zoomOnDoubleClick={false} onlyRenderVisibleElements proOptions={{ hideAttribution: true }} colorMode="dark" />
  );
}

/** The whole repo as nested boxes. Clicking expands in place; layouts glide from one tree to the next. */
export function TreeCanvas(p: TreeCanvasProps) {
  const host = useRef<HTMLDivElement>(null);
  return <div className="tree-canvas" ref={host}><ReactFlowProvider><Canvas {...p} host={host} /></ReactFlowProvider></div>;
}
