import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BaseEdge, EdgeLabelRenderer, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, getViewportForBounds, useReactFlow, useStore, type Edge, type EdgeProps, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { TreeDto, TreeLink, TreeNode } from '../api.ts';
import { centre, exitPoint, mergeFar, mostlyIn, placePills, type FarLink, type Rect } from './edge-exit.ts';
import { edgeEqual, edgeFocus, type EdgeInfo, type EdgeLook } from './edge-focus.ts';
import { CanvasEdgeRenderer, type CanvasLinkItem } from './CanvasEdgeRenderer.tsx';
import { findHitEdge, routeBounds } from './edge-canvas.ts';
import { linkLabel, linkTitle } from './link-label.ts';
import { compactPrs } from './pills.ts';
import { boxKind, KIND_NAME } from './box-kind.ts';
import { KindIcon } from './KindIcon.tsx';
import { rowName } from './page-layout.ts';
import { contains, pickView, readableUnion } from './view-pick.ts';
import { labelPoint, routePath } from './route.ts';
import { layoutTree, linkKey, union, type Box, type Layout } from './tree-layout.ts';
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

/** `look`: a box, an open file drawn as a page, or a row on a page (a symbol in an open file). */
const num = (n: number): string => n.toLocaleString('en');
/** Lines added over lines removed, stacked (green +N above red −N); nothing when neither changed. */
function LineCounts({ n }: { n: TreeNode }): React.JSX.Element | null {
  const added = n.added ?? 0; const removed = n.removed ?? 0;
  if (added + removed === 0) return null;
  return (
    <span className="bx-ar" title={`${num(added)} ${added === 1 ? 'line' : 'lines'} added, ${num(removed)} removed`}>
      <span className={`ar-add${added === 0 ? ' zero' : ''}`}>+{num(added)}</span>
      <span className={`ar-del${removed === 0 ? ' zero' : ''}`}>−{num(removed)}</span>
    </span>
  );
}

interface BoxData extends Record<string, unknown> { n: TreeNode; look: 'box' | 'page' | 'row'; opacity: number; leaving: boolean; onClick: (n: TreeNode) => void; onHover: (id: string | null) => void }

function BoxImpl({ data }: NodeProps<Node<BoxData>>) {
  const { n, look, opacity, leaving, onClick, onHover } = data;
  const changed = n.tone === 'changed';
  const kind = boxKind(n);
  if (look === 'row') {
    const rcls = `bx row k-${kind}${n.kind === 'more' ? ' more' : changed ? ' changed' : ' plain'}${n.gone === true ? ' gone' : ''}${n.kept ? ' kept' : ''}${leaving ? ' leaving' : ''}`;
    return (
      <div className={rcls} style={{ opacity }} onMouseEnter={() => onHover(n.id)} onMouseLeave={() => onHover(null)}>
        <Handle type="target" position={Position.Left} isConnectable={false} />
        <button className="bx-head nodrag nopan" onClick={() => onClick(n)} title={`${KIND_NAME[kind]} ${n.label}${n.gone === true ? `, removed (was line ${n.line ?? '?'})` : n.line !== undefined ? `, line ${n.line}` : ''}${n.desc !== undefined ? ` — ${n.desc.text}` : ''}`} tabIndex={leaving ? -1 : 0}>
          <span className="row-ln">{n.gone === true ? '−' : n.line ?? ''}</span>
          <KindIcon kind={kind} />
          <span className="bx-label">{rowName(n)}</span>
          {n.risk !== undefined && <span className="cd-badge icon-only" title={n.risk}><Warn /></span>}
          <LineCounts n={n} />
        </button>
        <Handle type="source" position={Position.Right} isConnectable={false} />
      </div>
    );
  }
  const cls = `bx k-${kind}${look === 'page' ? ' page' : ''} ${n.open ? 'open' : 'closed'}${n.kind === 'more' ? ' more' : changed ? ' changed' : ' plain'}${n.kept ? ' kept' : ''}${leaving ? ' leaving' : ''}`;
  return (
    <div className={cls} style={{ opacity }} onMouseEnter={() => onHover(n.id)} onMouseLeave={() => onHover(null)}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <button className="bx-head nodrag nopan" onClick={() => onClick(n)} aria-expanded={n.kind === 'symbol' ? undefined : n.open} title={`${KIND_NAME[kind]} ${n.label}${n.desc !== undefined ? ` — ${n.desc.text}` : ''}`} tabIndex={leaving ? -1 : 0}>
        <span className={`cd-dot${changed ? '' : ' off'}`} />
        <KindIcon kind={kind} />
        <span className="bx-label">{n.label}</span>
        {n.open && n.risk !== undefined && (look === 'page' ? <span className="cd-badge icon-only" title={n.risk}><Warn /></span> : <span className="cd-badge" title={n.risk}><Warn />{riskBadge(n.risk)}</span>)}
        {n.open && look !== 'page' && n.steps > 0 && <span className="pill pill-steps">{plural(n.steps, 'step')}</span>}
        {n.open && look !== 'page' && compactPrs(n.layers).map((p, i) => <span key={p.text} className="pill" title={p.title} style={{ background: `var(--pr-${(i % PR_COLOURS) + 1}-bg)`, color: `var(--pr-${(i % PR_COLOURS) + 1}-fg)` }}>{p.text}</span>)}
        {n.open ? n.lines !== undefined && <span className="bx-lines" title={`${n.lines.toLocaleString('en')} ${n.lines === 1 ? 'line' : 'lines'} changed`}>{n.lines.toLocaleString('en')} {n.lines === 1 ? 'line' : 'lines'} changed</span> : <LineCounts n={n} />}
      </button>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}

interface LinkData extends Record<string, unknown> { link: TreeLink; route: { x: number; y: number }[]; label: boolean; force: boolean }
/** Edge labels are hidden when zoomed out this far, and show on hover. */
const LABEL_MIN_ZOOM = 0.6;

/** A link drawn along its own route (right-angled, corners rounded), faded in once the boxes have settled. */
function LinkEdgeImpl({ id, data, markerEnd, style }: EdgeProps<Edge<LinkData>>) {
  const labelZoom = useStore((st) => st.transform[2] >= LABEL_MIN_ZOOM);
  const [hover, setHover] = useState(false);
  const { link, route, label, force } = data!;
  const path = useMemo(() => routePath(route), [route]);
  const at = useMemo(() => labelPoint(route), [route]);
  return (
    <g onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={hover ? { ...style, opacity: 1, stroke: 'var(--muted)', strokeWidth: 2 } : style} interactionWidth={16} />
      {(hover || (label && (force || labelZoom))) && (
        <EdgeLabelRenderer>
          <div className={`lk-label${link.flow ? ' flow' : ''}${hover ? ' hover' : ''}`} style={{ transform: `translate(-50%, -50%) translate(${at.x}px, ${at.y}px)` }} title={linkTitle(link)}
            onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>{linkLabel(link)}</div>
        </EdgeLabelRenderer>
      )}
    </g>
  );
}

const nodeTypes = { box: memo(BoxImpl) };
const edgeTypes = { link: memo(LinkEdgeImpl, edgeEqual) };

const reducedMotion = (): boolean => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

const FIT_MAX_ZOOM = 1.1;

interface ExitPillsProps {
  host: React.RefObject<HTMLDivElement | null>;
  target: Map<string, Box> | null;
  tree: TreeDto;
  infos: EdgeInfo[];
  looks: Map<string, EdgeLook>;
  inset: () => number;
  reduced: boolean;
}

function ExitPills({ host, target, tree, infos, looks, inset, reduced }: ExitPillsProps) {
  const rf = useReactFlow();
  const view = useStore((st) => ({ x: st.transform[0], y: st.transform[1], k: st.transform[2], w: st.width, h: st.height }), (a, b) => a.x === b.x && a.y === b.y && a.k === b.k && a.w === b.w && a.h === b.h);
  const byNode = useMemo(() => new Map(tree.nodes.map((n) => [n.id, n])), [tree.nodes]);

  const pills = useMemo(() => {
    const el = host.current;
    if (el === null || view.w === 0 || target === null) return [];
    const width = el.clientWidth - inset(); const height = el.clientHeight;
    const rect: Rect = { x: -view.x / view.k, y: -view.y / view.k, w: width / view.k, h: height / view.k };
    const far: FarLink[] = [];
    for (const e of infos) {
      if (!looks.get(e.id)?.bright) continue;
      const a = target.get(e.src); const b = target.get(e.dst);
      if (a === undefined || b === undefined) continue;
      const aIn = mostlyIn(a, rect); const bIn = mostlyIn(b, rect);
      if (aIn === bIn) continue;
      // Links run from what is used (dst) into its user (src): an off-screen dst is where the arrow comes from.
      const [near, other, farId, dir] = aIn ? [a, b, e.dst, 'from'] as const : [b, a, e.src, 'to'] as const;
      far.push({ far: farId, farLabel: byNode.get(farId)?.label ?? farId, dir, near: centre(near), farAt: centre(other) });
    }
    const merged = mergeFar(far).slice(0, 12);
    const px = (p: { x: number; y: number }): { x: number; y: number } => ({ x: p.x * view.k + view.x, y: p.y * view.k + view.y });
    const placed = placePills(merged.map((m) => ({ key: m.far, text: m.text, want: px(exitPoint(m.near, m.farAt, rect, 90 / view.k)) })), width, height);
    return placed.map((p) => ({ ...p, far: target.get(p.key)! }));
  }, [infos, looks, target, byNode, view, host, inset]);

  const goTo = (far: Rect): void => {
    const el = host.current;
    if (el === null) return;
    const { zoom } = rf.getViewport();
    const vp = getViewportForBounds({ x: far.x, y: far.y, width: far.w, height: far.h }, el.clientWidth - inset(), el.clientHeight, 0.05, Math.min(zoom, FIT_MAX_ZOOM), 0.4);
    void rf.setViewport(vp, { duration: reduced ? 0 : 300 });
  };

  return (
    <>
      {pills.map((p) => (
        <button key={p.key} className="exit-pill" style={{ left: p.x, top: p.y, width: p.w, height: p.h }} title={`Go to ${p.text.replace(/^\S+ (from |to )?/, '')}`} onClick={() => goTo(p.far)}>{p.text}</button>
      ))}
    </>
  );
}

function Canvas({ tree, onBox, onSymbol, fitToken, openIds, focus, keep }: TreeCanvasProps) {
  const rf = useReactFlow();
  const host = useRef<HTMLDivElement>(null);
  const [hoverBox, setHoverBox] = useState<string | null>(null);
  // hoverEdge drives canvas highlighting (via ref → no React re-render on move)
  // and the DOM label layer (via state → re-renders only when edge identity changes).
  const [hoverEdge, setHoverEdge] = useState<string | null>(null);
  const hoverEdgeRef = useRef<string | null>(null);  const [target, setTarget] = useState<Map<string, Box> | null>(null);
  const [routes, setRoutes] = useState<Layout['routes']>(new Map());
  const [laidFor, setLaidFor] = useState<TreeDto | null>(null);
  const known = useRef(new Map<string, TreeNode>()); // nodes seen before, for boxes that fade out
  const parents = useRef(new Map<string, string | null>());

  useEffect(() => {
    let alive = true;
    layoutTree(tree.nodes, tree.links).then(({ boxes, routes }) => {
      if (!alive) return;
      parents.current = new Map(tree.nodes.map((n) => [n.id, n.parent]));
      setTarget(boxes); setRoutes(routes); setLaidFor(tree);
    }, () => { /* keep the last layout */ });
    return () => { alive = false; };
  }, [tree]);

  const reduced = useMemo(reducedMotion, []);
  const { frame, settled } = useTween(target, (id) => parents.current.get(id) ?? null, reduced);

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
      // A clicked function's view keeps as many of its neighbours whole as fit at a readable zoom, nearest first.
      // Its own file or class (a link from module code, say) is not a neighbour to fit: it holds the function already.
      const cb = clicked === null ? undefined : boxOf(clicked);
      const u = cb !== undefined ? readableUnion(cb, boxes.filter((b) => b !== cb && !contains(b, cb)), el.clientWidth - inset(), el.clientHeight, 0.15) : union(boxes.length > 0 ? boxes : tops);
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

  const nodes = useMemo(() => {
    const live = new Map(tree.nodes.map((n) => [n.id, n]));
    for (const n of tree.nodes) known.current.set(n.id, n);
    const depth = (id: string): number => { let d = 0; for (let p = (live.get(id) ?? known.current.get(id))?.parent; p != null; p = (live.get(p) ?? known.current.get(p))?.parent) d++; return d; };
    // In a box open only because something inside it is kept, what is not kept sits back.
    const mine = new Set(openIds);
    const faded = new Set(tree.nodes.filter((n) => n.parent !== null && n.parent !== 'root' && !n.kept && !n.open && (live.get(n.parent)?.open ?? false) && !mine.has(n.parent)).map((n) => n.id));
    const onClick = (n: TreeNode): void => (n.kind === 'symbol' ? onSymbol(n) : onBox(n.id));
    const hasKids = new Set(tree.nodes.map((c) => c.parent));
    const isPage = (n: TreeNode | undefined): boolean => n !== undefined && n.kind === 'file' && n.open && hasKids.has(n.id);
    const lookOf = (n: TreeNode): BoxData['look'] => (isPage(n) ? 'page' : n.parent !== null && isPage(live.get(n.parent) ?? known.current.get(n.parent)) ? 'row' : 'box');
    const nodes: Node[] = [];
    for (const [id, placed] of frame) {
      const n = live.get(id) ?? known.current.get(id);
      if (n === undefined || n.kind === 'root') continue;
      nodes.push({
        id, type: 'box', position: { x: placed.box.x, y: placed.box.y }, width: placed.box.w, height: placed.box.h,
        zIndex: depth(id), focusable: false, selectable: false, draggable: false,
        data: { n, look: lookOf(n), opacity: placed.opacity * (faded.has(id) ? FADED : 1), leaving: placed.leaving, onClick, onHover: setHoverBox } satisfies BoxData,
      } as Node);
    }
    return nodes;
  }, [frame, tree, openIds, onBox, onSymbol]);

  const { canvasItems, edges, infos, looks } = useMemo<{ canvasItems: CanvasLinkItem[]; edges: Edge[]; infos: EdgeInfo[]; looks: Map<string, EdgeLook> }>(() => {
    if (target === null) return { canvasItems: [], edges: [], infos: [], looks: new Map() };
    const live = new Map(tree.nodes.map((n) => [n.id, n]));
    const depth = (id: string): number => { let d = 0; for (let p = (live.get(id) ?? known.current.get(id))?.parent; p != null; p = (live.get(p) ?? known.current.get(p))?.parent) d++; return d; };
    const hasKids = new Set(tree.nodes.map((c) => c.parent));
    const isPage = (n: TreeNode | undefined): boolean => n !== undefined && n.kind === 'file' && n.open && hasKids.has(n.id);
    const lookOf = (n: TreeNode): BoxData['look'] => (isPage(n) ? 'page' : n.parent !== null && isPage(live.get(n.parent) ?? known.current.get(n.parent)) ? 'row' : 'box');
    const shown = new Set(target.keys());
    // Only links with a route in the current layout are drawn.
    const drawnLinks = tree.links.flatMap((l) => { const route = routes.get(linkKey(l)); return route === undefined || !shown.has(l.src) || !shown.has(l.dst) ? [] : [{ l, route }]; });
    const infos: EdgeInfo[] = drawnLinks.map(({ l, route }) => {
      const at = labelPoint(route);
      return { id: linkKey(l), src: l.src, dst: l.dst, flow: l.flow, text: linkLabel(l), cx: at.x, cy: at.y };
    });
    const kept = new Set(tree.nodes.filter((n) => n.kept).map((n) => n.id));
    const only = focus !== null && kept.has(focus) && live.get(focus)?.kind === 'symbol' ? focus : null;
    const blocks: { x: number; y: number; w: number; h: number }[] = [];
    for (const [id, box] of target) {
      const n = live.get(id);
      if (n !== undefined && !n.open) blocks.push(box);
    }
    const looks = edgeFocus(infos, { hoverBox, hoverEdge, at: focus, kept, only, blocks });

    const canvasItems: CanvasLinkItem[] = drawnLinks.map(({ l, route }) => {
      const id = linkKey(l);
      const look = looks.get(id) ?? { bright: false, label: false, force: false };
      const sp = live.get(l.src)?.parent ?? null;
      const inPage = sp !== null && sp === live.get(l.dst)?.parent && lookOf(live.get(sp)!) === 'page';
      return {
        id,
        route,
        bounds: routeBounds(route),
        link: l,
        bright: look.bright,
        inPage,
      };
    });

    // Only edges that need DOM presence (in-page file lanes, active labels, or hover) are handed to React Flow.
    // The vast sea of background links is handled exclusively by the GPU hardware-accelerated canvas layer.
    const activeLinks = drawnLinks.filter(({ l }) => {
      const id = linkKey(l);
      const look = looks.get(id);
      const sp = live.get(l.src)?.parent ?? null;
      const inPage = sp !== null && sp === live.get(l.dst)?.parent && lookOf(live.get(sp)!) === 'page';
      return inPage || (look?.label ?? false) || id === hoverEdge;
    });

    const edges: Edge[] = activeLinks.map(({ l, route }) => {
      const id = linkKey(l);
      const look = looks.get(id) ?? { bright: false, label: false, force: false };
      const sp = live.get(l.src)?.parent ?? null;
      const inPage = sp !== null && sp === live.get(l.dst)?.parent && lookOf(live.get(sp)!) === 'page';
      const colour = l.flow ? 'var(--accent)' : (look.bright || id === hoverEdge) ? '#A7AFCC' : inPage ? '#485069' : 'rgba(75, 83, 112, 0.5)';
      return {
        id, source: l.dst, target: l.src, type: 'link', animated: l.flow,
        ...(inPage ? { zIndex: depth(sp) + 1 } : {}),
        data: { link: l, route, label: (look.label || id === hoverEdge) && !inPage, force: (look.force || id === hoverEdge) && !inPage } satisfies LinkData,
        style: { stroke: colour, strokeWidth: l.flow ? 2.5 : (look.bright || id === hoverEdge) ? 2 : inPage ? 1 : 1.25, opacity: l.flow || look.bright || inPage || id === hoverEdge ? 1 : 0.35, ...(l.trust === 'ai' ? { strokeDasharray: '6 5' } : {}) },
        markerEnd: { type: MarkerType.ArrowClosed, color: colour, width: 12, height: 12 },
      };
    });
    return { canvasItems, edges, infos, looks };
  }, [target, routes, tree, focus, hoverBox, hoverEdge]);

  // canvasItemsRef lets the pointer-move handler always see the latest routes
  // without the handler being recreated on every render.
  const canvasItemsRef = useRef(canvasItems);
  useEffect(() => { canvasItemsRef.current = canvasItems; }, [canvasItems]);

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 0) {
      if (hoverEdgeRef.current !== null) { hoverEdgeRef.current = null; setHoverEdge(null); }
      return;
    }
    if ((e.target as HTMLElement).closest('.bx') !== null) {
      if (hoverEdgeRef.current !== null) { hoverEdgeRef.current = null; setHoverEdge(null); }
      return;
    }
    const el = host.current;
    if (el === null || canvasItemsRef.current.length === 0) return;
    const rect = el.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const vp = rf.getViewport();
    const gx = (mx - vp.x) / vp.zoom;
    const gy = (my - vp.y) / vp.zoom;
    const hit = findHitEdge(canvasItemsRef.current, gx, gy, Math.max(6, Math.min(20, 10 / vp.zoom)));
    if (hit !== hoverEdgeRef.current) {
      hoverEdgeRef.current = hit;
      setHoverEdge(hit);  // Triggers re-render only when edge identity changes
    }
  }, [rf]);  // rf is a stable reference from useReactFlow

  const onPointerLeave = useCallback(() => {
    if (hoverEdgeRef.current !== null) { hoverEdgeRef.current = null; setHoverEdge(null); }
  }, []);

  return (
    <div className={`tree-canvas${settled ? ' settled' : ''}`} ref={host} onPointerMove={onPointerMove} onPointerLeave={onPointerLeave}>
      <CanvasEdgeRenderer host={host} items={canvasItems} hoverEdge={hoverEdge} settled={settled} />
      <ReactFlow<Node, Edge> nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} minZoom={0.05} maxZoom={1.5}
        panOnDrag zoomOnScroll nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} edgesFocusable={false}
        zoomOnDoubleClick={false} onlyRenderVisibleElements proOptions={{ hideAttribution: true }} colorMode="dark" />
      <ExitPills host={host} target={target} tree={tree} infos={infos} looks={looks} inset={inset} reduced={reduced} />
    </div>
  );
}

/** The whole repo as nested boxes. Clicking expands in place; layouts glide from one tree to the next. */
export function TreeCanvas(p: TreeCanvasProps) {
  return <ReactFlowProvider><Canvas {...p} /></ReactFlowProvider>;
}
