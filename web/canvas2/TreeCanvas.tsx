import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, getViewportForBounds, useReactFlow, useStore, type Edge, type EdgeProps, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { TreeDto, TreeLink, TreeNode } from '../api.ts';
import { centre, exitPoint, intersects, type Rect } from './edge-exit.ts';
import { edgeFocus, type EdgeInfo } from './edge-focus.ts';
import { linkLabel, linkTitle } from './link-label.ts';
import { compactPrs } from './pills.ts';
import { pickView } from './view-pick.ts';
import { layoutTree, union, type Box } from './tree-layout.ts';
import { useTween } from './tween.ts';

export interface TreeCanvasProps {
  tree: TreeDto;
  /** A box (not a function) was clicked. */
  onBox: (id: string) => void;
  /** A function was clicked. */
  onSymbol: (node: TreeNode) => void;
  /** Boxes the reviewer opened (the rest of the open ones are open only because something inside is kept). */
  openIds: string[];
  /** The box last clicked: after it opens, the view pans and zooms until it is fully in sight. */
  focus: string | null;
  /** The keep set in the order it was set: the first kept box is the one a step or trace is about. */
  keep: string[];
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

const FADED = 0.45;

interface BoxData extends Record<string, unknown> { n: TreeNode; opacity: number; leaving: boolean; onClick: (n: TreeNode) => void; onHover: (id: string | null) => void }

function BoxImpl({ data }: NodeProps<Node<BoxData>>) {
  const { n, opacity, leaving, onClick, onHover } = data;
  const changed = n.tone === 'changed';
  const cls = `bx ${n.open ? 'open' : 'closed'}${n.kind === 'more' ? ' more' : changed ? ' changed' : ' plain'}${n.kept ? ' kept' : ''}${leaving ? ' leaving' : ''}`;
  return (
    <div className={cls} style={{ opacity }} onMouseEnter={() => onHover(n.id)} onMouseLeave={() => onHover(null)}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <button className="bx-head nodrag nopan" onClick={() => onClick(n)} aria-expanded={n.kind === 'symbol' ? undefined : n.open} title={n.desc?.text ?? n.label} tabIndex={leaving ? -1 : 0}>
        <span className={`cd-dot${changed ? '' : ' off'}`} />
        <span className="bx-label">{n.label}</span>
        {n.open && n.risk !== undefined && <span className="cd-badge" title={n.risk}><Warn />{riskBadge(n.risk)}</span>}
        {n.open && n.steps > 0 && <span className="pill pill-steps">{plural(n.steps, 'step')}</span>}
        {n.open && compactPrs(n.layers).map((p, i) => <span key={p.text} className="pill" title={p.title} style={{ background: `var(--pr-${(i % PR_COLOURS) + 1}-bg)`, color: `var(--pr-${(i % PR_COLOURS) + 1}-fg)` }}>{p.text}</span>)}
        {n.lines !== undefined && <span className="bx-lines" title={`${n.lines.toLocaleString('en')} ${n.lines === 1 ? 'line' : 'lines'} changed`}>{n.open ? `${n.lines.toLocaleString('en')} ${n.lines === 1 ? 'line' : 'lines'} changed` : `±${n.lines.toLocaleString('en')}`}</span>}
      </button>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}

interface LinkData extends Record<string, unknown> { link: TreeLink; label: boolean; force: boolean; onHover: (id: string | null) => void }
/** Edge labels are hidden when zoomed out this far, and show on hover. */
const LABEL_MIN_ZOOM = 0.6;

function LinkEdgeImpl({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd, style }: EdgeProps<Edge<LinkData>>) {
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const zoom = useStore((st) => st.transform[2]);
  const [local, setLocal] = useState(false);
  const { link, label, force, onHover } = data!;
  const hover = local;
  const setHover = (on: boolean): void => { setLocal(on); onHover(on ? id : null); };
  return (
    <g onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={hover ? { ...style, opacity: 1, stroke: 'var(--muted)', strokeWidth: 2 } : style} interactionWidth={16} />
      {(hover || (label && (force || zoom >= LABEL_MIN_ZOOM))) && (
        <EdgeLabelRenderer>
          <div className={`lk-label${link.flow ? ' flow' : ''}${hover ? ' hover' : ''}`} style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }} title={linkTitle(link)}
            onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>{linkLabel(link)}</div>
        </EdgeLabelRenderer>
      )}
    </g>
  );
}

const nodeTypes = { box: memo(BoxImpl) };
const edgeTypes = { link: memo(LinkEdgeImpl) };

const reducedMotion = (): boolean => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

const FIT_MAX_ZOOM = 1.1;

function Canvas({ tree, onBox, onSymbol, fitToken, openIds, focus, keep, host }: TreeCanvasProps & { host: React.RefObject<HTMLDivElement | null> }) {
  const rf = useReactFlow();
  const [hoverBox, setHoverBox] = useState<string | null>(null);
  const [hoverEdge, setHoverEdge] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null); // an edge picked from a pill
  const view = useStore((st) => ({ x: st.transform[0], y: st.transform[1], k: st.transform[2], w: st.width, h: st.height }), (a, b) => a.x === b.x && a.y === b.y && a.k === b.k && a.w === b.w && a.h === b.h);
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

  // How much of the right edge an open drawer covers, so fits leave it clear.
  const inset = (): number => {
    const el = host.current; const drawer = document.querySelector('.drawer');
    if (el === null || drawer === null) return 0;
    const covered = Math.max(0, el.getBoundingClientRect().right - drawer.getBoundingClientRect().left);
    return covered > el.clientWidth - 160 ? 0 : covered; // a full-screen drawer hides the canvas anyway
  };
  const show = (vp: { x: number; y: number; zoom: number }, instant: boolean): void => { void rf.setViewport(vp, { duration: reduced || instant ? 0 : 300 }); };

  // Fit on first load and whenever the token changes, once the layout it belongs to is in.
  // Otherwise, after the clicked box changes, bring that box fully into view (zooming out only if it needs to).
  const fitted = useRef<string | null>(null);
  const focused = useRef<string | null>(null);
  const first = useRef(true);
  useEffect(() => {
    // Wait until the layout is for the tree the fit and focus belong to.
    if (target === null || laidFor === null || laidFor !== tree) return;
    const focusKey = `${focus}|${openIds.join(',')}`;
    if (fitted.current !== fitToken) {
      fitted.current = fitToken; focused.current = focusKey;
      const el = host.current;
      if (el === null) return;
      const boxOf = (id: string): Box | undefined => target.get(id);
      const keptIds = laidFor.nodes.filter((n) => n.kept).map((n) => n.id);
      // A clicked function: itself and its direct callers and callees. A step or trace: everything kept.
      const clicked = focus !== null && keptIds.includes(focus) && laidFor.nodes.find((n) => n.id === focus)?.kind === 'symbol' ? focus : null;
      const near = clicked === null ? keptIds : [clicked, ...laidFor.links.flatMap((l) => (l.src === clicked ? [l.dst] : l.dst === clicked ? [l.src] : []))];
      const primary = clicked ?? keep.find((id) => keptIds.includes(id)) ?? null;
      const boxes = near.map(boxOf).filter((b): b is Box => b !== undefined);
      const tops = laidFor.nodes.filter((n) => n.parent === 'root').map((n) => boxOf(n.id)).filter((b): b is Box => b !== undefined);
      const u = union(boxes.length > 0 ? boxes : tops);
      if (u === null) return;
      show(pickView(u, primary !== null ? boxOf(primary) ?? null : null, el.clientWidth - inset(), el.clientHeight, { padding: 0.15, maxZoom: FIT_MAX_ZOOM }), first.current);
      first.current = false;
      return;
    }
    if (focused.current === focusKey) return;
    focused.current = focusKey;
    const b = focus === null ? undefined : target.get(focus);
    const el = host.current;
    if (b === undefined || el === null) return;
    // The box that was just opened fills the view.
    show(pickView(b, b, el.clientWidth - inset(), el.clientHeight, { padding: 0.1, maxZoom: 1.2, anchor: 'topleft' }), false);
  }, [target, laidFor, tree, fitToken, focus, openIds, rf, reduced, host]); // eslint-disable-line react-hooks/exhaustive-deps

  const { nodes, edges, infos, looks, drawn } = useMemo(() => {
    const live = new Map(tree.nodes.map((n) => [n.id, n]));
    for (const n of tree.nodes) known.current.set(n.id, n);
    const depth = (id: string): number => { let d = 0; for (let p = (live.get(id) ?? known.current.get(id))?.parent; p != null; p = (live.get(p) ?? known.current.get(p))?.parent) d++; return d; };
    // In a box open only because something inside it is kept, what is not kept sits back.
    const mine = new Set(openIds);
    const faded = new Set(tree.nodes.filter((n) => n.parent !== null && n.parent !== 'root' && !n.kept && !n.open && (live.get(n.parent)?.open ?? false) && !mine.has(n.parent)).map((n) => n.id));
    const onClick = (n: TreeNode): void => (n.kind === 'symbol' ? onSymbol(n) : onBox(n.id));
    const nodes: Node[] = [];
    for (const [id, placed] of frame) {
      const n = live.get(id) ?? known.current.get(id);
      if (n === undefined || n.kind === 'root') continue;
      nodes.push({
        id, type: 'box', position: { x: placed.box.x, y: placed.box.y }, width: placed.box.w, height: placed.box.h,
        zIndex: depth(id), focusable: false, selectable: false, draggable: false,
        data: { n, opacity: placed.opacity * (faded.has(id) ? FADED : 1), leaving: placed.leaving, onClick, onHover: setHoverBox } satisfies BoxData,
      } as Node);
    }
    const shown = new Set(nodes.map((n) => n.id));
    // An end that is not drawn (a folded node, a box that just closed) points at the nearest drawn box above it.
    const drawn = (id: string): string | null => {
      for (let c: string | null | undefined = id; c != null && c !== 'root'; c = (live.get(c) ?? known.current.get(c))?.parent) if (shown.has(c)) return c;
      return null;
    };
    const placedOf = new Map(nodes.map((nd) => [nd.id, nd]));
    const infos: EdgeInfo[] = [];
    const pairs = tree.links.flatMap((l) => { const src = drawn(l.src); const dst = drawn(l.dst); return src === null || dst === null || src === dst ? [] : [{ l, src, dst }]; });
    for (const { l, src, dst } of pairs) {
      const a = placedOf.get(src); const b = placedOf.get(dst);
      if (a === undefined || b === undefined) continue;
      // Between the source's right edge and the target's left edge: where the curve's middle is.
      const cx = (a.position.x + (a.width ?? 0) + b.position.x) / 2;
      const cy = (a.position.y + (a.height ?? 0) / 2 + b.position.y + (b.height ?? 0) / 2) / 2;
      infos.push({ id: `${l.src}>${l.dst}`, src, dst, flow: l.flow, text: linkLabel(l), cx, cy });
    }
    const looks = edgeFocus(infos, { hoverBox, hoverEdge: hoverEdge ?? pinned, at: focus, kept: new Set(tree.nodes.filter((n) => n.kept).map((n) => n.id)) });
    const drawnLinks = tree.links.flatMap((l) => {
      const src = drawn(l.src); const dst = drawn(l.dst);
      return src === null || dst === null || src === dst ? [] : [{ l, src, dst }];
    });
    const edges: Edge[] = drawnLinks.map(({ l, src, dst }) => {
      const id = `${l.src}>${l.dst}`;
      const look = looks.get(id) ?? { bright: false, label: false, force: false };
      const colour = l.flow ? 'var(--accent)' : look.bright ? '#8A93B2' : 'rgba(75, 83, 112, 0.5)';
      return {
        // Arrows run from what is used into the code that uses it (a dependency flows into its user).
        id, source: dst, target: src, type: 'link', animated: l.flow,
        data: { link: l, label: look.label, force: look.force, onHover: setHoverEdge } satisfies LinkData,
        style: { stroke: colour, strokeWidth: l.flow ? 2.5 : look.bright ? 2 : 1, opacity: l.flow || look.bright ? 1 : 0.35, ...(l.trust === 'ai' ? { strokeDasharray: '6 5' } : {}) },
        markerEnd: { type: MarkerType.ArrowClosed, color: colour, width: 12, height: 12 },
      };
    });
    return { nodes, edges, infos, looks, drawn };
  }, [frame, tree, openIds, focus, hoverBox, hoverEdge, pinned, onBox, onSymbol]);

  // A bright edge whose far end is out of sight gets a pill where it leaves the view; clicking it pans there.
  const pills = useMemo(() => {
    const el = host.current;
    if (el === null || view.w === 0) return [];
    const rect: Rect = { x: -view.x / view.k, y: -view.y / view.k, w: (el.clientWidth - inset()) / view.k, h: el.clientHeight / view.k };
    const boxes = new Map(nodes.map((nd) => [nd.id, { x: nd.position.x, y: nd.position.y, w: nd.width ?? 0, h: nd.height ?? 0 }]));
    const byNode = new Map(tree.nodes.map((n) => [n.id, n]));
    const out: { id: string; text: string; sx: number; sy: number; far: Rect }[] = [];
    const taken: Rect[] = [];
    for (const e of infos) {
      const look = looks.get(e.id);
      if (!look?.bright) continue;
      const a = boxes.get(e.src); const b = boxes.get(e.dst);
      if (a === undefined || b === undefined) continue;
      const aIn = intersects(a, rect); const bIn = intersects(b, rect);
      if (aIn === bIn) continue;
      // Links run from what is used (dst) into its user (src): an off-screen dst is where the arrow comes from.
      const [near, far, farId, arrow] = aIn ? [a, b, e.dst, '← from'] as const : [b, a, e.src, '→ to'] as const;
      const p = exitPoint(centre(near), centre(far), rect, 90 / view.k);
      const text = `${arrow} ${byNode.get(farId)?.label ?? farId}`;
      const pw = text.length * 7 + 20;
      const pill: Rect = { x: p.x * view.k + view.x - pw / 2, y: p.y * view.k + view.y - 11, w: pw, h: 22 };
      if (taken.some((t) => intersects(t, pill))) continue;
      taken.push(pill);
      out.push({ id: e.id, text, sx: p.x * view.k + view.x, sy: p.y * view.k + view.y, far });
      if (out.length >= 12) break;
    }
    return out;
  }, [infos, looks, nodes, tree, view]); // eslint-disable-line react-hooks/exhaustive-deps
  void drawn;
  const goTo = (far: Rect, edge: string): void => {
    setPinned(edge);
    const el = host.current;
    if (el === null) return;
    const vp = getViewportForBounds({ x: far.x, y: far.y, width: far.w, height: far.h }, el.clientWidth - inset(), el.clientHeight, 0.05, Math.min(view.k, FIT_MAX_ZOOM), 0.4);
    void rf.setViewport(vp, { duration: reduced ? 0 : 300 });
  };

  return (
    <>
    <ReactFlow onPaneClick={() => setPinned(null)} nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} minZoom={0.05} maxZoom={1.5}
      panOnDrag zoomOnScroll nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} edgesFocusable={false}
      zoomOnDoubleClick={false} onlyRenderVisibleElements proOptions={{ hideAttribution: true }} colorMode="dark" />
    {pills.map((p) => (
      <button key={p.id} className="exit-pill" style={{ left: p.sx, top: p.sy }} title={`Go to ${p.text.slice(2)}`} onClick={() => goTo(p.far, p.id)}>{p.text}</button>
    ))}
    </>
  );
}

/** The whole repo as nested boxes. Clicking expands in place; layouts glide from one tree to the next. */
export function TreeCanvas(p: TreeCanvasProps) {
  const host = useRef<HTMLDivElement>(null);
  return <div className="tree-canvas" ref={host}><ReactFlowProvider><Canvas {...p} host={host} /></ReactFlowProvider></div>;
}
