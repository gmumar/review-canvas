import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlow, ReactFlowProvider, useReactFlow, useStore, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { TreeDto, TreeNode } from '../api.ts';
import { edgeFocus, type EdgeInfo } from './edge-focus.ts';
import { CanvasEdgeRenderer, type CanvasLinkItem } from './CanvasEdgeRenderer.tsx';
import { findHitEdge, routeBounds, routeEndAt } from './edge-canvas.ts';
import { linkLabel, linkTitle } from './link-label.ts';
import { compactPrs } from './pills.ts';
import { boxKind, KIND_NAME } from './box-kind.ts';
import { KindIcon } from './KindIcon.tsx';
import { rowName } from './page-layout.ts';
import { shouldHandleKey } from '../keys.ts';
import { follow, nudge, onScreen, pickView, readableUnion, type Viewport } from './view-pick.ts';
import { labelPoint } from './route.ts';
import { HEADER, layoutTree, linkKey, union, type Box, type Layout, type Pt } from './tree-layout.ts';
import { linkBright, type ShownLink, type ShownNode, type ShownTree } from './hide.ts';
import { EyeOff } from '../shell/HiddenChip.tsx';
import { DURATION_MS, easeOut, useTween, type Frame } from './tween.ts';
import { FN_TAG_ZOOM, FOLDER_TAG_ZOOM, placeTags, type TagBox } from './folder-tags.ts';

export interface TreeCanvasProps {
  /** The tree with hidden boxes applied (see hide.ts). */
  tree: ShownTree;
  /** Hide a box; a hidden box's marker shows it again. */
  onHide?: (n: TreeNode) => void;
  onUnhide?: (id: string) => void;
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
  /** The keep set is a trace: a fit shows the whole path, not just the function clicked. */
  trace: boolean;
  /** A call pointed at in the drawer's code: the arrow between the two (or the boxes holding them) lights up. */
  lightLink?: { from: string; to: string } | null;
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
/** Lines added and removed (green +N, red −N): stacked on a closed box, side by side (`inline`) in an open header; only the side that is not zero, nothing when both are. */
function LineCounts({ n, inline = false }: { n: TreeNode; inline?: boolean }): React.JSX.Element | null {
  const added = n.added ?? 0; const removed = n.removed ?? 0;
  if (added + removed === 0) return null;
  return (
    <span className={`bx-ar${inline ? ' inline' : ''}`} title={`${num(added)} ${added === 1 ? 'line' : 'lines'} added, ${num(removed)} removed`}>
      {added > 0 && <span className="ar-add">+{num(added)}</span>}
      {removed > 0 && <span className="ar-del">−{num(removed)}</span>}
    </span>
  );
}

interface BoxData extends Record<string, unknown> { n: ShownNode; look: 'box' | 'page' | 'row'; at: boolean; opacity: number; leaving: boolean; onClick: (n: TreeNode) => void; onHover: (id: string | null) => void; onHide?: (n: TreeNode) => void; onUnhide?: (id: string) => void }

/** `+N hidden`: links of this box that lead to hidden boxes. */
function HiddenLinks({ n }: { n: ShownNode }) {
  const c = n.hiddenLinks ?? 0;
  return c > 0 ? <span className="hid-links" title={`${c} ${c === 1 ? 'link' : 'links'} to hidden cards`}>+{c} hidden</span> : null;
}

/** The corner button: hide a box, or show a hidden one that stays open for the current step or trace. */
function HideToggle({ n, leaving, onHide, onUnhide }: { n: ShownNode; leaving: boolean; onHide?: (n: TreeNode) => void; onUnhide?: (id: string) => void }) {
  if (n.kind === 'more' || n.kind === 'root' || n.id.startsWith('rest:') || onHide === undefined || onUnhide === undefined) return null;
  const shown = n.hidden === undefined;
  return (
    <button className={`bx-hide nodrag nopan${shown ? '' : ' on'}`} tabIndex={leaving ? -1 : 0} aria-label={shown ? `Hide ${n.label}` : `Show ${n.label}`} title={shown ? 'Hide this card and its links' : 'Hidden (kept open for this step): show'}
      onClick={(e) => { e.stopPropagation(); if (shown) onHide(n); else onUnhide(n.id); }}>
      <EyeOff />
    </button>
  );
}

/** A hidden box: a closed stub with a marker; clicking it shows the box again. */
function HiddenStub({ n, row, opacity, leaving, onUnhide }: { n: ShownNode; row: boolean; opacity: number; leaving: boolean; onUnhide?: (id: string) => void }) {
  const kind = boxKind(n);
  return (
    <div className={`bx ${row ? 'row' : 'closed'} k-${kind} hid${leaving ? ' leaving' : ''}`} style={{ opacity }}>
      <button className="bx-head nodrag nopan" onClick={() => onUnhide?.(n.id)} title={`${KIND_NAME[kind]} ${n.label} is hidden. Click to show it.`} tabIndex={leaving ? -1 : 0}>
        <KindIcon kind={kind} />
        <span className="bx-label">{row ? rowName(n) : n.label}</span>
        <span className="hid-mark"><EyeOff /> hidden</span>
      </button>
    </div>
  );
}

function BoxImpl({ data }: NodeProps<Node<BoxData>>) {
  const { n, look, at, opacity, leaving, onClick, onHover, onHide, onUnhide } = data;
  if (n.hidden === 'collapsed') return <HiddenStub n={n} row={look === 'row'} opacity={opacity} leaving={leaving} onUnhide={onUnhide} />;
  const changed = n.tone === 'changed';
  const kind = boxKind(n);
  if (look === 'row') {
    const rcls = `bx row k-${kind}${n.kind === 'more' ? ' more' : changed ? ' changed' : ' plain'}${n.gone === true ? ' gone' : ''}${n.kept ? ' kept' : ''}${at ? ' at' : ''}${leaving ? ' leaving' : ''}`;
    return (
      <div className={rcls} style={{ opacity }} onMouseEnter={() => onHover(n.id)} onMouseLeave={() => onHover(null)}>
        <button className="bx-head nodrag nopan" onClick={() => onClick(n)} title={`${KIND_NAME[kind]} ${n.label}${n.gone === true ? `, removed (was line ${n.line ?? '?'})` : n.line !== undefined ? `, line ${n.line}` : ''}${n.desc !== undefined ? ` — ${n.desc.text}` : ''}`} tabIndex={leaving ? -1 : 0}>
          <span className="row-ln">{n.gone === true ? '−' : n.line ?? ''}</span>
          <KindIcon kind={kind} />
          <span className="bx-label">{rowName(n)}</span>
          {n.risk !== undefined && <span className="cd-badge icon-only" title={n.risk} aria-label={n.risk}><Warn /></span>}
          <LineCounts n={n} />
          <HiddenLinks n={n} />
        </button>
        <HideToggle n={n} leaving={leaving} onHide={onHide} onUnhide={onUnhide} />
      </div>
    );
  }
  const cls = `bx k-${kind}${look === 'page' ? ' page' : ''}${n.hidden === 'kept' ? ' hid' : ''} ${n.open ? 'open' : 'closed'}${n.kind === 'more' ? ' more' : changed ? ' changed' : ' plain'}${n.kept ? ' kept' : ''}${leaving ? ' leaving' : ''}`;
  return (
    <div className={cls} style={{ opacity }} onMouseEnter={() => onHover(n.id)} onMouseLeave={() => onHover(null)}>
      <button className="bx-head nodrag nopan" onClick={() => onClick(n)} aria-expanded={n.kind === 'symbol' ? undefined : n.open} title={`${KIND_NAME[kind]} ${n.label}${n.desc !== undefined ? ` — ${n.desc.text}` : ''}`} tabIndex={leaving ? -1 : 0}>
        {n.id !== 'area:.' && <span className={`cd-dot${changed ? '' : ' off'}`} />}
        <KindIcon kind={kind} />
        <span className="bx-label">{n.label}</span>
        {n.open && n.risk !== undefined && (look === 'page' ? <span className="cd-badge icon-only" title={n.risk} aria-label={n.risk}><Warn /></span> : <span className="cd-badge" title={n.risk}><Warn />{riskBadge(n.risk)}</span>)}
        {n.open && look !== 'page' && n.steps > 0 && <span className="pill pill-steps">{plural(n.steps, 'step')}</span>}
        {n.open && look !== 'page' && compactPrs(n.layers).map((p, i) => <span key={p.text} className="pill" title={p.title} style={{ background: `var(--pr-${(i % PR_COLOURS) + 1}-bg)`, color: `var(--pr-${(i % PR_COLOURS) + 1}-fg)` }}>{p.text}</span>)}
        <LineCounts n={n} inline={n.open} />
        <HiddenLinks n={n} />
      </button>
      <HideToggle n={n} leaving={leaving} onHide={onHide} onUnhide={onUnhide} />
    </div>
  );
}

/** Edge labels are hidden when zoomed out this far, unless the pointer is on the edge or its box. */
const LABEL_MIN_ZOOM = 0.6;

/** A column of linked boxes: a faint strip behind them, what is used on the left, its users to the right. */
function BandImpl({ data }: NodeProps<Node<{ opacity: number }>>) {
  return <div className="col-band" style={{ opacity: data.opacity }} />;
}
/** How far a column's strip reaches past its boxes. */
const BAND_PAD = 16;

const nodeTypes = { box: memo(BoxImpl), band: memo(BandImpl) };
const NO_EDGES: Edge[] = [];

const reducedMotion = (): boolean => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

const FIT_MAX_ZOOM = 1.1;
const MIN_ZOOM = 0.05;

const sameView = (a: readonly [number, number, number], b: readonly [number, number, number]): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** One edge label: where it sits (canvas coordinates) and what it says. */
interface LabelItem { id: string; x: number; y: number; text: string; flow: boolean; force: boolean }

/**
 * Edge labels, drawn in screen space above the edge canvas so arrows never cross their text.
 * They take no pointer events, so they never block a pan, a zoom or a click on a box.
 */
function EdgeLabels({ items, settled }: { items: LabelItem[]; settled: boolean }) {
  const [tx, ty, k] = useStore((st) => st.transform, sameView);
  return (
    <div className={`lk-layer${settled ? ' settled' : ''}`} aria-hidden="true">
      {items.filter((l) => l.force || k >= LABEL_MIN_ZOOM).map((l) => (
        <div key={l.id} className={`lk-label${l.flow ? ' flow' : ''}`} style={{ transform: `translate(-50%, -50%) translate(${l.x * k + tx}px, ${l.y * k + ty}px)` }}>{l.text}</div>
      ))}
    </div>
  );
}

/**
 * Folder names, open file names and highlighted function names that stay readable at every zoom:
 * when the boxes' own text is too small, a tag sits over it.
 */
function FolderTags({ frame, nodeOf, depth, focus }: { frame: Frame; nodeOf: (id: string) => ShownNode | undefined; depth: (id: string) => number; focus: string | null }) {
  const [tx, ty, k] = useStore((st) => st.transform, sameView);
  const size = useStore((st) => ({ w: st.width, h: st.height }), (a, b) => a.w === b.w && a.h === b.h);
  const tags = useMemo(() => {
    if (k >= FN_TAG_ZOOM) return [];
    const boxes: TagBox[] = [];
    for (const [id, p] of frame) {
      const n = nodeOf(id);
      if (p.leaving || p.opacity < 0.5 || n === undefined || n.kind === 'root') continue;
      const at = { x: p.box.x * k + tx, y: p.box.y * k + ty, w: 0, depth: depth(id), boxW: p.box.w * k, boxH: p.box.h * k, changed: n.tone === 'changed' };
      if (n.kind === 'symbol' && (n.kept || id === focus)) boxes.push({ id, text: rowName(n), ...at, fn: id === focus ? 'at' : 'kept' });
      else if (k < FOLDER_TAG_ZOOM && (boxKind(n) === 'folder' || id === 'area:.')) boxes.push({ id, text: `${n.label === '.' ? 'root files' : n.label}${n.hidden !== undefined ? ' · hidden' : ''}`, ...at, hid: n.hidden !== undefined });
      else if (k < FOLDER_TAG_ZOOM && boxKind(n) === 'file' && n.open) boxes.push({ id, text: `${n.label}${n.hidden !== undefined ? ' · hidden' : ''}`, ...at, file: true, hid: n.hidden !== undefined });
    }
    return placeTags(boxes, size.w, size.h);
  }, [frame, nodeOf, depth, focus, tx, ty, k, size]);
  return (
    <div className="folder-layer" aria-hidden="true">
      {tags.map((t) => <div key={t.id} className={`folder-tag${t.fn !== undefined ? ` fn ${t.fn}` : ''}${t.file === true ? ' file' : ''}${t.fn === undefined && t.changed ? ' changed' : ''}${t.hid === true ? ' hid' : ''}`} style={{ left: t.x, top: t.y, width: t.w }}>{t.text}</div>)}
    </div>
  );
}

/** Compute the target viewport for a fit/step/symbol-click navigation. Returns null if there is nothing to show. */
function computeFitVp(laidFor: TreeDto, target: Map<string, Box>, focus: string | null, keep: string[], trace: boolean, w: number, h: number, currentZoom: number): Viewport | null {
  const boxOf = (id: string): Box | undefined => target.get(id);
  const keptIds = laidFor.nodes.filter((n) => n.kept).map((n) => n.id);
  // A clicked function: itself and its direct callers and callees. A step or a trace: everything kept.
  const clicked = !trace && focus !== null && keptIds.includes(focus) && laidFor.nodes.find((n) => n.id === focus)?.kind === 'symbol' ? focus : null;
  const near = clicked === null ? keptIds : [clicked, ...laidFor.links.flatMap((l) => (l.src === clicked ? [l.dst] : l.dst === clicked ? [l.src] : []))];
  const primary = clicked ?? keep.find((id) => keptIds.includes(id)) ?? null;
  const boxes = near.map(boxOf).filter((b): b is Box => b !== undefined);
  const tops = laidFor.nodes.filter((n) => n.parent === 'root').map((n) => boxOf(n.id)).filter((b): b is Box => b !== undefined);
  // A clicked function's view keeps as many of its neighbours whole as fit at a readable zoom, nearest first.
  // Its own file or class is not a neighbour to fit: it holds the function already.
  const cb = clicked === null ? undefined : boxOf(clicked);
  const parentId = clicked !== null ? laidFor.nodes.find((n) => n.id === clicked)?.parent : undefined;
  const parentBox = parentId != null ? boxOf(parentId) : undefined;
  const u = cb !== undefined
    ? readableUnion(cb, boxes.filter((b) => b !== cb && b !== parentBox), w, h, 0.15)
    : union(boxes.length > 0 ? boxes : tops);
  if (u === null) return null;
  // A function click never zooms out more than 40% below the current zoom, so it stays readable.
  const minZoom = clicked !== null ? currentZoom * 0.6 : undefined;
  return pickView(u, primary !== null ? boxOf(primary) ?? null : null, w, h, { padding: 0.15, maxZoom: FIT_MAX_ZOOM, ...(minZoom !== undefined ? { minZoom } : {}) });
}

function Canvas({ tree, onBox, onSymbol, onHide, onUnhide, fitToken, openIds, focus, keep, trace, lightLink = null }: TreeCanvasProps) {
  const rf = useReactFlow();
  const host = useRef<HTMLDivElement>(null);
  const [hoverBox, setHoverBox] = useState<string | null>(null);
  // The edge under the pointer. The ref is read by the pointer handler; the state re-renders only when the edge changes.
  const [hoverEdge, setHoverEdge] = useState<string | null>(null);
  const hoverEdgeRef = useRef<string | null>(null);
  const [target, setTarget] = useState<Map<string, Box> | null>(null);
  const [routes, setRoutes] = useState<Layout['routes']>(new Map());
  const [columns, setColumns] = useState<Layout['columns']>(new Map());
  const [laidFor, setLaidFor] = useState<ShownTree | null>(null);
  const known = useRef(new Map<string, ShownNode>()); // nodes seen before, for boxes that fade out
  const parents = useRef(new Map<string, string | null>());

  useEffect(() => {
    let alive = true;
    layoutTree(tree.nodes, tree.links).then(({ boxes, routes, columns }) => {
      if (!alive) return;
      parents.current = new Map(tree.nodes.map((n) => [n.id, n.parent]));
      setTarget(boxes); setRoutes(routes); setColumns(columns); setLaidFor(tree);
    }, () => { /* keep the last layout */ });
    return () => { alive = false; };
  }, [tree]);

  const reduced = useMemo(reducedMotion, []);
  const { frame, settled } = useTween(target, (id) => parents.current.get(id) ?? null, reduced);
  // What is on screen right now: where a clicked box was before the layout moves it.
  const frameRef = useRef(frame);
  frameRef.current = frame;

  // How much of each side an open drawer covers (the detail drawer on the right, a rail drawer on the left), so fits leave it clear.
  const insets = (): { l: number; r: number } => {
    const el = host.current;
    if (el === null) return { l: 0, r: 0 };
    const b = el.getBoundingClientRect();
    const r = document.querySelector('.drawer'); const l = document.querySelector('.rail-drawer');
    const right = r === null ? 0 : Math.max(0, b.right - r.getBoundingClientRect().left);
    const left = l === null ? 0 : Math.max(0, l.getBoundingClientRect().right - b.left);
    return left + right > el.clientWidth - 160 ? { l: 0, r: 0 } : { l: left, r: right }; // a full-screen drawer hides the canvas anyway
  };
  /** The uncovered middle: its size, and how far its left edge is from the canvas's. */
  const area = (): { w: number; h: number; l: number } => {
    const el = host.current!; const { l, r } = insets();
    return { w: el.clientWidth - l - r, h: el.clientHeight, l };
  };
  const slide = (v: Viewport, dx: number): Viewport => ({ ...v, x: v.x + dx });
  const show = (vp: Viewport, instant: boolean): void => { void rf.setViewport(vp, { duration: reduced || instant ? 0 : 300 }); };

  // Camera moves: a fit waits for the boxes to settle; a glide runs alongside them. Either is dropped when the
  // next one starts or the reviewer grabs the canvas.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const glideRaf = useRef<number | null>(null);
  const stopCamera = (): void => {
    if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; }
    if (glideRaf.current !== null) { cancelAnimationFrame(glideRaf.current); glideRaf.current = null; }
  };
  const later = (fn: () => void): void => { timer.current = setTimeout(() => { timer.current = null; fn(); }, reduced ? 0 : DURATION_MS); };
  // Same length and easing as the box tween, so a box the camera follows stays still on screen.
  const glide = (to: Viewport): void => {
    const from = rf.getViewport();
    if (reduced) { void rf.setViewport(to); return; }
    const t0 = performance.now();
    const step = (now: number): void => {
      const t = Math.min(1, (now - t0) / DURATION_MS); const e = easeOut(t);
      void rf.setViewport({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, zoom: from.zoom + (to.zoom - from.zoom) * e });
      glideRaf.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    glideRaf.current = requestAnimationFrame(step);
  };

  const latest = useRef({ target, laidFor, focus, keep, trace });
  latest.current = { target, laidFor, focus, keep, trace };
  // Fit what the first load fits: what a step or trace lights, else everything.
  const fitNow = (): void => {
    const { target: t, laidFor: lf, focus: f, keep: k, trace: tr } = latest.current;
    if (t === null || lf === null) return;
    const a = area();
    const vp = computeFitVp(lf, t, f, k, tr, a.w, a.h, rf.getViewport().zoom);
    if (vp !== null) { stopCamera(); show(slide(vp, a.l), false); }
  };
  // Keys 0 and f fit the view.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey || !shouldHandleKey(e.target as HTMLElement | null)) return;
      if (e.key === '0' || e.key.toLowerCase() === 'f') fitNow();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // A drawer opening or closing: if the focused box is now covered, pan it back into the clear part.
  useEffect(() => {
    let sig = ''; let raf = 0;
    const check = (): void => {
      raf = 0;
      const { l, r } = insets();
      const now = `${Math.round(l)}|${Math.round(r)}`;
      if (now === sig) return;
      sig = now;
      const { target: t, focus: f } = latest.current;
      const box = f === null ? undefined : t?.get(f);
      if (box === undefined || host.current === null) return;
      const a = area(); const vp = rf.getViewport(); const here = slide(vp, -a.l);
      const to = nudge(here, box, a.w, a.h);
      if (Math.abs(to.x - here.x) >= 1 || Math.abs(to.y - here.y) >= 1) { stopCamera(); glide(slide(to, a.l)); }
    };
    sig = (() => { const { l, r } = insets(); return `${Math.round(l)}|${Math.round(r)}`; })();
    const mo = new MutationObserver(() => { if (raf === 0) raf = requestAnimationFrame(check); });
    mo.observe(document.body, { childList: true, subtree: true });
    return () => { mo.disconnect(); if (raf !== 0) cancelAnimationFrame(raf); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const fitted = useRef<string | null>(null);
  const focused = useRef<string | null>(null);
  const first = useRef(true);
  // First load: fit. A step or a trace: fit what it lights, once the boxes have settled. A click on a box or a
  // function: that box stays where it was on screen while the boxes around it open, close and move, and the view
  // pans only if the box itself would end up out of sight. A function that was not on screen (a jump from the
  // drawer) is brought into view once the boxes have settled.
  useEffect(() => {
    // Wait until the layout is for the tree the fit and focus belong to.
    if (target === null || laidFor === null || laidFor !== tree) return;
    const el = host.current;
    if (el === null) return;
    const focusKey = `${focus}|${openIds.join(',')}`;
    const newFit = fitted.current !== fitToken;
    if (!newFit && focused.current === focusKey) return;
    fitted.current = fitToken; focused.current = focusKey;
    stopCamera();
    const fit = (): Viewport | null => { const { w, h, l } = area(); const v = computeFitVp(laidFor, target, focus, keep, trace, w, h, rf.getViewport().zoom); return v === null ? null : slide(v, l); };
    if (first.current) {
      first.current = false;
      const vp = fit();
      if (vp !== null) show(vp, true);
      return;
    }
    const isSymbol = laidFor.nodes.find((n) => n.id === focus)?.kind === 'symbol';
    const clicked = focus !== null && (newFit ? isSymbol && !trace : true);
    if (!clicked) {
      if (newFit) later(() => { const vp = fit(); if (vp !== null) show(vp, false); });
      return;
    }
    const now = target.get(focus);
    if (now === undefined) return;
    // The clicked box, or the nearest box holding it, as it is on screen now and where the new layout puts it.
    const parentOf = (id: string): string | null => parents.current.get(id) ?? known.current.get(id)?.parent ?? null;
    let anchor: string | null = focus;
    while (anchor !== null && anchor !== 'root' && (frameRef.current.get(anchor) === undefined || frameRef.current.get(anchor)!.leaving || !target.has(anchor))) anchor = parentOf(anchor);
    const was = anchor !== null && anchor !== 'root' ? frameRef.current.get(anchor)?.box : undefined;
    const vp = rf.getViewport();
    const { w, h, l } = area();
    // Once the boxes settle, an opened box that does not fit the clear area is zoomed out to fit, its top left kept.
    const fitOpened = (): void => {
      if (isSymbol || !(laidFor.nodes.find((n) => n.id === focus)?.open ?? false)) return;
      later(() => {
        const a = area(); const cur = rf.getViewport();
        const b = target.get(focus);
        if (b === undefined) return;
        const k = Math.min(cur.zoom, (a.w * 0.8) / b.w, (a.h * 0.8) / b.h);
        if (k >= cur.zoom - 0.001) return;
        const zoom = Math.max(k, MIN_ZOOM);
        const m = Math.min(a.w, a.h) * 0.1;
        show({ x: a.l + m - b.x * zoom, y: m - b.y * zoom, zoom }, false);
      });
    };
    if (anchor === null || was === undefined || !onScreen(was, slide(vp, -l), w, h)) {
      later(() => {
        const a = area();
        const next = isSymbol ? fit() : slide(pickView(now, now, a.w, a.h, { padding: 0.15, maxZoom: 1.2, anchor: 'topleft' }), a.l);
        if (next !== null) show(next, false);
      });
      return;
    }
    const to = slide(nudge(follow(slide(vp, -l), was, target.get(anchor)!), now, w, h), l);
    if (Math.abs(to.x - vp.x) < 1 && Math.abs(to.y - vp.y) < 1) { fitOpened(); return; }
    glide(to);
    fitOpened();
  }, [target, laidFor, tree, fitToken, focus, openIds, rf, reduced, host]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => stopCamera(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const nodeOf = useMemo(() => {
    const live = new Map(tree.nodes.map((n) => [n.id, n]));
    for (const n of tree.nodes) known.current.set(n.id, n);
    return (id: string): ShownNode | undefined => live.get(id) ?? known.current.get(id);
  }, [tree]);
  const depth = useMemo(() => (id: string): number => { let d = 0; for (let p = nodeOf(id)?.parent; p != null; p = nodeOf(p)?.parent) d++; return d; }, [nodeOf]);

  const nodes = useMemo(() => {
    // In a box open only because something inside it is kept, what is not kept sits back.
    // A box the server opened by itself (a lone card) holds no kept item, so nothing in it sits back.
    const mine = new Set(openIds);
    const keptIn = new Set<string>();
    for (const n of tree.nodes) if (n.kept) for (let p = n.parent; p != null; p = nodeOf(p)?.parent ?? null) keptIn.add(p);
    const faded = new Set(tree.nodes.filter((n) => n.parent !== null && n.parent !== 'root' && !n.kept && !n.open && (nodeOf(n.parent)?.open ?? false) && !mine.has(n.parent) && keptIn.has(n.parent)).map((n) => n.id));
    const onClick = (n: TreeNode): void => (n.kind === 'symbol' ? onSymbol(n) : onBox(n.id));
    const hasKids = new Set(tree.nodes.map((c) => c.parent));
    const isPage = (n: TreeNode | undefined): boolean => n !== undefined && n.kind === 'file' && n.open && hasKids.has(n.id);
    const lookOf = (n: TreeNode): BoxData['look'] => (isPage(n) ? 'page' : n.parent !== null && isPage(nodeOf(n.parent)) ? 'row' : 'box');
    const nodes: Node[] = [];
    for (const [id, placed] of frame) {
      const n = nodeOf(id);
      if (n === undefined || n.kind === 'root') continue;
      nodes.push({
        id, type: 'box', position: { x: placed.box.x, y: placed.box.y }, width: placed.box.w, height: placed.box.h,
        zIndex: depth(id), focusable: false, selectable: false, draggable: false,
        data: { n, look: lookOf(n), at: n.kind === 'symbol' && id === focus, opacity: placed.opacity * (faded.has(id) || n.hidden === 'kept' || (n.inHidden === true && !n.kept) ? FADED : 1), leaving: placed.leaving, onClick, onHover: setHoverBox, onHide, onUnhide } satisfies BoxData,
      } as Node);
    }
    // Column strips go last, so each sits over its own box but under that box's children.
    for (const [c, cols] of columns) {
      const holder = c === 'root' ? undefined : frame.get(c);
      if (c !== 'root' && holder === undefined) continue;
      const spans = cols.map((col) => union(col.map((id) => frame.get(id)?.box).filter((b): b is Box => b !== undefined)));
      spans.forEach((u, i) => {
        if (u === null) return;
        // Each strip reaches at most a third of the way into the gap beside it, so strips never meet, even mid-glide.
        const room = (a: Box | null | undefined, b: Box | null | undefined): number =>
          (a == null || b == null ? BAND_PAD : Math.max(0, Math.min(BAND_PAD, (b.x - (a.x + a.w)) / 3)));
        const left = room(spans[i - 1], u); const right = room(u, spans[i + 1]);
        const y = holder !== undefined ? holder.box.y + HEADER - BAND_PAD / 2 : u.y - BAND_PAD;
        const h = holder !== undefined ? holder.box.y + holder.box.h - BAND_PAD / 2 - y : u.h + 2 * BAND_PAD;
        nodes.push({
          id: `band:${c}:${i}`, type: 'band', position: { x: u.x - left, y }, width: u.w + left + right, height: h,
          zIndex: c === 'root' ? 0 : depth(c), focusable: false, selectable: false, draggable: false,
          data: { opacity: holder?.opacity ?? 1 },
        } as Node);
      });
    }
    return nodes;
  }, [frame, tree, columns, openIds, focus, onBox, onSymbol, onHide, onUnhide, nodeOf, depth]);

  // The arrow for a call pointed at in the drawer: between the two functions, or the nearest boxes on screen holding them.
  const pointed = useMemo(() => {
    if (lightLink === null || target === null) return null;
    const shownAs = (id: string): string | null => { for (let at: string | null | undefined = id; at != null; at = nodeOf(at)?.parent) if (target.has(at)) return at; return null; };
    const a = shownAs(lightLink.from); const b = shownAs(lightLink.to);
    if (a === null || b === null || a === b) return null;
    const l = tree.links.find((x) => x.src === a && x.dst === b) ?? tree.links.find((x) => x.src === b && x.dst === a);
    return l === undefined ? null : linkKey(l);
  }, [lightLink, target, tree, nodeOf]);
  const lit = hoverEdge ?? pointed;

  const { canvasItems, labels } = useMemo<{ canvasItems: CanvasLinkItem[]; labels: LabelItem[] }>(() => {
    if (target === null) return { canvasItems: [], labels: [] };
    const hasKids = new Set(tree.nodes.map((c) => c.parent));
    const isPage = (n: TreeNode | undefined): boolean => n !== undefined && n.kind === 'file' && n.open && hasKids.has(n.id);
    const shown = new Set(target.keys());
    // Only links with a route in the current layout are drawn.
    const drawnLinks = tree.links.flatMap((l) => { const route = routes.get(linkKey(l)); return route === undefined || !shown.has(l.src) || !shown.has(l.dst) ? [] : [{ l, route }]; });
    const infos: EdgeInfo[] = drawnLinks.map(({ l, route }) => {
      const at = labelPoint(route);
      return { id: linkKey(l), src: l.src, dst: l.dst, flow: l.flow, text: linkLabel(l), cx: at.x, cy: at.y };
    });
    const kept = new Set(tree.nodes.filter((n) => n.kept).map((n) => n.id));
    const only = focus !== null && kept.has(focus) && nodeOf(focus)?.kind === 'symbol' ? focus : null;
    const blocks: Box[] = [];
    for (const [id, box] of target) if (nodeOf(id)?.open === false) blocks.push(box);
    const looks = edgeFocus(infos, { hoverBox, hoverEdge: lit, at: focus, kept, only, blocks });

    // A link to a hidden card: which route end is at that card (layout may run a route either way), and whether it points in.
    const stubLook = (l: ShownLink, route: Pt[]): Pick<CanvasLinkItem, 'hiddenAt' | 'arrowIn'> => {
      if (l.hiddenEnd === undefined) return {};
      const box = target?.get(l.hiddenEnd === 'src' ? l.src : l.dst);
      const hiddenAt = box === undefined ? (l.hiddenEnd === 'src' ? 'start' : 'end') : routeEndAt(route, box);
      return { hiddenAt, arrowIn: l.hiddenEnd === 'src' };
    };
    const canvasItems: CanvasLinkItem[] = drawnLinks.map(({ l, route }) => {
      const sp = nodeOf(l.src)?.parent ?? null;
      const look = looks.get(linkKey(l));
      return { id: linkKey(l), route, bounds: routeBounds(route), link: l, bright: linkBright(look, (l as ShownLink).hiddenEnd !== undefined), pointer: look?.force ?? false, ...stubLook(l as ShownLink, route), inPage: sp !== null && sp === nodeOf(l.dst)?.parent && isPage(nodeOf(sp)) };
    });
    // A link inside one open file runs along the page's gutter: it has no room for a label.
    const inPage = new Set(canvasItems.filter((c) => c.inPage).map((c) => c.id));
    // A stub to a hidden card says "hidden" itself: no edge label.
    const stubbed = new Set(canvasItems.filter((c) => c.hiddenAt !== undefined).map((c) => c.id));
    const labels: LabelItem[] = infos.flatMap((e) => {
      const look = looks.get(e.id);
      return look?.label === true && !inPage.has(e.id) && !stubbed.has(e.id) ? [{ id: e.id, x: e.cx, y: e.cy, text: e.text, flow: e.flow, force: look.force }] : [];
    });
    return { canvasItems, labels };
  }, [target, routes, tree, focus, hoverBox, lit, nodeOf]);

  // The native pointer handler reads the routes through a ref, so it is set up once.
  const canvasItemsRef = useRef(canvasItems);
  useEffect(() => { canvasItemsRef.current = canvasItems; }, [canvasItems]);

  // Edge hover is hit-tested against the canvas routes with native listeners, outside React's event cycle,
  // so it never re-renders between React Flow's pointerdown and click. Grabbing the canvas stops a camera move.
  useEffect(() => {
    const el = host.current;
    if (el === null) return;
    const clear = (): void => { if (hoverEdgeRef.current !== null) { hoverEdgeRef.current = null; setHoverEdge(null); } };
    const onMove = (e: PointerEvent): void => {
      if (e.buttons !== 0) { hoverEdgeRef.current = null; return; } // no state updates while a button is held
      if ((e.target as HTMLElement | null)?.closest('.bx') != null) { clear(); return; }
      const rect = el.getBoundingClientRect();
      const vp = rf.getViewport();
      const gx = (e.clientX - rect.left - vp.x) / vp.zoom;
      const gy = (e.clientY - rect.top - vp.y) / vp.zoom;
      const hit = findHitEdge(canvasItemsRef.current, gx, gy, Math.max(6, Math.min(20, 10 / vp.zoom)));
      if (hit !== hoverEdgeRef.current) { hoverEdgeRef.current = hit; setHoverEdge(hit); }
    };
    const grab = (): void => stopCamera();
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerleave', clear);
    el.addEventListener('pointerup', clear);
    el.addEventListener('pointerdown', grab);
    el.addEventListener('wheel', grab, { passive: true });
    return () => {
      el.removeEventListener('pointermove', onMove); el.removeEventListener('pointerleave', clear); el.removeEventListener('pointerup', clear);
      el.removeEventListener('pointerdown', grab); el.removeEventListener('wheel', grab);
    };
  }, [rf]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`tree-canvas${settled ? ' settled' : ''}`} ref={host}>
      <CanvasEdgeRenderer host={host} items={canvasItems} hoverEdge={lit} settled={settled} reduced={reduced} />
      <ReactFlow<Node, Edge> nodes={nodes} edges={NO_EDGES} nodeTypes={nodeTypes} minZoom={MIN_ZOOM} maxZoom={1.5}
        panOnDrag panOnScroll zoomOnScroll={false} zoomOnPinch nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} edgesFocusable={false}
        zoomOnDoubleClick={false} onlyRenderVisibleElements proOptions={{ hideAttribution: true }} colorMode="dark" />
      <EdgeLabels items={labels} settled={settled} />
      <div className="zoom-ctl nodrag nopan" role="group" aria-label="Zoom">
        <button onClick={() => { stopCamera(); void rf.zoomIn({ duration: 200 }); }} aria-label="Zoom in" title="Zoom in">+</button>
        <button onClick={() => { stopCamera(); void rf.zoomOut({ duration: 200 }); }} aria-label="Zoom out" title="Zoom out">−</button>
        <button onClick={fitNow} title="Fit the view (0 or F)">Fit</button>
      </div>
      <FolderTags frame={frame} nodeOf={nodeOf} depth={depth} focus={focus} />
    </div>
  );
}

/** The whole repo as nested boxes. Clicking expands in place; layouts glide from one tree to the next. */
export function TreeCanvas(p: TreeCanvasProps) {
  return <ReactFlowProvider><Canvas {...p} /></ReactFlowProvider>;
}
