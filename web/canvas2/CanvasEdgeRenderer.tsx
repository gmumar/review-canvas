import { memo, useEffect, useRef } from 'react';
import { useStoreApi } from '@xyflow/react';
import type { Pt } from './tree-layout.ts';
import type { TreeLink } from '../api.ts';
import { drawArrowhead, drawRoutePath, HIDDEN_STUB_STYLE, hiddenStub, type BoundedRoute } from './edge-canvas.ts';

export interface CanvasLinkItem extends BoundedRoute {
  link: TreeLink;
  bright: boolean;
  inPage: boolean;
  /** Lit by the pointer (a hovered box, edge, or call in the drawer): drawn as a moving dashed line. */
  pointer?: boolean;
  /** Which end of the route is at a hidden card: only a stub from the other end is drawn, ending in a break and "hidden"
   *  (HIDDEN_STUB_STYLE). `arrowIn`: the link points at the visible end, so the stub gets an arrowhead there. */
  hiddenAt?: 'start' | 'end';
  arrowIn?: boolean;
}

interface CanvasEdgeRendererProps {
  host: React.RefObject<HTMLDivElement | null>;
  items: CanvasLinkItem[];
  /** The id of the currently hovered edge, or null. Maintained by parent via onHoverEdge. */
  hoverEdge: string | null;
  settled: boolean;
  /** Reduced motion: flow links are drawn dashed but do not move. */
  reduced: boolean;
}

const FAINT_COLOR = 'rgba(75, 83, 112, 0.5)';
const BRIGHT_COLOR = '#A7AFCC';
const HOVER_COLOR = '#ECEEF3';
const FLOW_COLOR = '#93A2FF';
const IN_PAGE_COLOR = '#485069';
const STUB_COLOR = '#8A92B0';

function CanvasEdgeRendererImpl({ host, items, hoverEdge, settled, reduced }: CanvasEdgeRendererProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const store = useStoreApi();
  const animRef = useRef<number | null>(null);
  const offsetRef = useRef(0);

  // Keep a ref to the latest items and hoverEdge so the draw closure never goes stale.
  // This is the key: items/hoverEdge changes do NOT re-run the effect (no teardown/setup
  // of the store subscription on every hover), they just update the ref and trigger a draw.
  const itemsRef = useRef(items);
  const hoverEdgeRef = useRef(hoverEdge);
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;

  useEffect(() => {
    itemsRef.current = items;
    hoverEdgeRef.current = hoverEdge;
    // Trigger a draw synchronously when items or hover changes (no store change needed).
    drawRef.current?.();
  }, [items, hoverEdge]);

  // drawRef holds the current draw function so the rAF callback always calls the latest one.
  const drawRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = host.current;
    if (canvas === null || container === null) return;

    let width = 0;
    let height = 0;
    let dpr = 1;

    const resize = () => {
      dpr = window.devicePixelRatio || 1;
      width = container.clientWidth;
      height = container.clientHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };
    resize();

    const ro = new ResizeObserver(() => {
      resize();
      draw();
    });
    ro.observe(container);

    const draw = () => {
      const ctx = canvas.getContext('2d');
      if (ctx === null || width === 0 || height === 0) return;

      const state = store.getState();
      const [tx, ty, zoom] = state.transform;
      const currentItems = itemsRef.current;
      const currentHover = hoverEdgeRef.current;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // Apply viewport pan and zoom
      ctx.translate(tx, ty);
      ctx.scale(zoom, zoom);

      // Visible bounding box in graph coordinates for culling
      const minX = -tx / zoom - 50;
      const minY = -ty / zoom - 50;
      const maxX = (-tx + width) / zoom + 50;
      const maxY = (-ty + height) / zoom + 50;

      // Group routes by visual style for single-pass GPU batch drawing
      const hiddenStubs: { route: Pt[]; at: 'start' | 'end'; arrowIn: boolean }[] = [];
      const faintSolid: Pt[][] = [];
      const faintAi: Pt[][] = [];
      const brightSolid: Pt[][] = [];
      const brightAi: Pt[][] = [];
      const inPageRoutes: Pt[][] = [];
      const flowRoutes: Pt[][] = [];
      const hoverRoutes: Pt[][] = [];

      let hasFlow = false;

      for (const item of currentItems) {
        const b = item.bounds;
        // Bounding box culling: skip routes entirely off screen
        if (b.maxX < minX || b.minX > maxX || b.maxY < minY || b.minY > maxY) continue;

        const isHover = item.id === currentHover || item.pointer === true;

        if (isHover) {
          hasFlow = true;
          hoverRoutes.push(item.route);
        } else if (item.link.flow) {
          hasFlow = true;
          flowRoutes.push(item.route);
        } else if (item.hiddenAt !== undefined) {
          hiddenStubs.push({ route: item.route, at: item.hiddenAt, arrowIn: item.arrowIn === true });
        } else if (item.bright) {
          if (item.link.trust === 'ai') brightAi.push(item.route);
          else brightSolid.push(item.route);
        } else if (item.inPage) {
          inPageRoutes.push(item.route);
        } else {
          if (item.link.trust === 'ai') faintAi.push(item.route);
          else faintSolid.push(item.route);
        }
      }

      // Helper: batch-stroke and batch-arrowhead a collection of routes in one GPU call each
      const strokeBatch = (routes: Pt[][], color: string, lineWidth: number, opacity: number, dash?: number[], dashOffset = 0) => {
        if (routes.length === 0) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.globalAlpha = opacity;
        if (dash !== undefined) {
          ctx.setLineDash(dash);
          ctx.lineDashOffset = dashOffset;
        }

        // All paths in one GPU call
        ctx.beginPath();
        for (const r of routes) drawRoutePath(ctx, r);
        ctx.stroke();

        // All arrowheads in one GPU call
        ctx.beginPath();
        for (const r of routes) {
          if (r.length >= 2) drawArrowhead(ctx, r[r.length - 2]!, r[r.length - 1]!);
        }
        ctx.fill();
        ctx.restore();
      };

      if (hiddenStubs.length > 0) {
        // Stub line, then a `//` break across it, then "hidden"; an arrowhead at the visible end when the hidden end calls it.
        ctx.save();
        ctx.strokeStyle = STUB_COLOR; ctx.fillStyle = STUB_COLOR;
        ctx.lineWidth = HIDDEN_STUB_STYLE.width; ctx.globalAlpha = HIDDEN_STUB_STYLE.opacity;
        const stubs = hiddenStubs.map((h) => ({ ...hiddenStub(h.route, h.at, HIDDEN_STUB_STYLE.length), arrowIn: h.arrowIn }));
        ctx.beginPath();
        for (const s of stubs) {
          drawRoutePath(ctx, s.path);
          const n = { x: -s.dir.y, y: s.dir.x };
          const slash = { x: n.x * 0.85 + s.dir.x * 0.5, y: n.y * 0.85 + s.dir.y * 0.5 };
          for (const off of [-2.5, 2.5]) {
            const c = { x: s.cut.x + s.dir.x * (off + 4), y: s.cut.y + s.dir.y * (off + 4) };
            ctx.moveTo(c.x - slash.x * 6, c.y - slash.y * 6);
            ctx.lineTo(c.x + slash.x * 6, c.y + slash.y * 6);
          }
        }
        ctx.stroke();
        ctx.beginPath();
        for (const s of stubs) if (s.arrowIn && s.path.length >= 2) drawArrowhead(ctx, s.path[1]!, s.path[0]!);
        ctx.fill();
        ctx.font = '11px system-ui, sans-serif';
        ctx.textBaseline = 'middle';
        for (const s of stubs) {
          ctx.textAlign = s.dir.x < -0.3 ? 'right' : s.dir.x > 0.3 ? 'left' : 'center';
          const gap = Math.abs(s.dir.x) > 0.3 ? 14 : 18;
          ctx.fillText('hidden', s.cut.x + s.dir.x * gap, s.cut.y + s.dir.y * gap);
        }
        ctx.restore();
      }
      strokeBatch(faintSolid, FAINT_COLOR, 1.25, 0.35);
      strokeBatch(faintAi, FAINT_COLOR, 1.25, 0.35, [6, 5]);
      strokeBatch(inPageRoutes, IN_PAGE_COLOR, 1, 1);
      strokeBatch(brightSolid, BRIGHT_COLOR, 2, 1);
      strokeBatch(brightAi, BRIGHT_COLOR, 2, 1, [6, 5]);
      strokeBatch(flowRoutes, FLOW_COLOR, 2.5, 1, [8, 6], -offsetRef.current);
      strokeBatch(hoverRoutes, HOVER_COLOR, 2, 1, [8, 6], -offsetRef.current);

      ctx.restore();

      // Start or stop the rAF ticker for flow animation based on current items
      if (hasFlow && !reducedRef.current && animRef.current === null) {
        const tick = () => {
          offsetRef.current = (offsetRef.current + 0.4) % 14;
          draw();
          animRef.current = requestAnimationFrame(tick);
        };
        animRef.current = requestAnimationFrame(tick);
      } else if ((!hasFlow || reducedRef.current) && animRef.current !== null) {
        cancelAnimationFrame(animRef.current);
        animRef.current = null;
      }
    };

    // Expose draw so the items/hoverEdge effect can call it
    drawRef.current = draw;

    // Subscribe to store: redraws on every viewport transform update (pan, zoom)
    const unsubscribe = store.subscribe(() => draw());

    // Initial draw
    draw();

    return () => {
      ro.disconnect();
      unsubscribe();
      drawRef.current = null;
      if (animRef.current !== null) {
        cancelAnimationFrame(animRef.current);
        animRef.current = null;
      }
    };
  // Only depends on host and store — both are stable refs. Items/hoverEdge updates
  // go through itemsRef/hoverEdgeRef and trigger draw() via the separate effect above.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, store]);

  return <canvas ref={canvasRef} className={`tree-canvas-edges${settled ? ' settled' : ''}`} />;
}

export const CanvasEdgeRenderer = memo(CanvasEdgeRendererImpl);
