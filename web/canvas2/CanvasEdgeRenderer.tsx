import { memo, useEffect, useRef } from 'react';
import { useStoreApi } from '@xyflow/react';
import type { Pt } from './tree-layout.ts';
import type { TreeLink } from '../api.ts';
import { drawArrowhead, drawRoutePath, type BoundedRoute } from './edge-canvas.ts';

export interface CanvasLinkItem extends BoundedRoute {
  link: TreeLink;
  bright: boolean;
  hover: boolean;
  inPage: boolean;
}

interface CanvasEdgeRendererProps {
  host: React.RefObject<HTMLDivElement | null>;
  items: CanvasLinkItem[];
  settled: boolean;
}

const FAINT_COLOR = 'rgba(75, 83, 112, 0.5)';
const BRIGHT_COLOR = '#A7AFCC';
const HOVER_COLOR = '#ECEEF3';
const FLOW_COLOR = '#93A2FF';
const IN_PAGE_COLOR = '#485069';

function CanvasEdgeRendererImpl({ host, items, settled }: CanvasEdgeRendererProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const store = useStoreApi();
  const animRef = useRef<number | null>(null);
  const offsetRef = useRef(0);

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

    const hasFlow = items.some((it) => it.link.flow);

    const draw = () => {
      const ctx = canvas.getContext('2d');
      if (ctx === null || width === 0 || height === 0) return;

      const state = store.getState();
      const [tx, ty, zoom] = state.transform;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // Apply viewport pan and zoom
      ctx.translate(tx, ty);
      ctx.scale(zoom, zoom);

      // Compute visible bounding box in graph coordinates for culling
      const minX = -tx / zoom - 50;
      const minY = -ty / zoom - 50;
      const maxX = (-tx + width) / zoom + 50;
      const maxY = (-ty + height) / zoom + 50;

      // Group routes by visual style for single-pass GPU batch drawing
      const faintSolid: Pt[][] = [];
      const faintAi: Pt[][] = [];
      const brightSolid: Pt[][] = [];
      const brightAi: Pt[][] = [];
      const inPageRoutes: Pt[][] = [];
      const flowRoutes: Pt[][] = [];
      const hoverRoutes: Pt[][] = [];

      for (const item of items) {
        const b = item.bounds;
        // Bounding box culling: skip routes entirely off screen
        if (b.maxX < minX || b.minX > maxX || b.maxY < minY || b.minY > maxY) {
          continue;
        }

        if (item.hover) {
          hoverRoutes.push(item.route);
        } else if (item.link.flow) {
          flowRoutes.push(item.route);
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

      // Helper to batch-stroke and batch-arrowhead a collection of routes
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

        // Draw all paths in one GPU call
        ctx.beginPath();
        for (const r of routes) {
          drawRoutePath(ctx, r);
        }
        ctx.stroke();

        // Draw all arrowheads in one GPU call
        ctx.beginPath();
        for (const r of routes) {
          if (r.length >= 2) {
            drawArrowhead(ctx, r[r.length - 2]!, r[r.length - 1]!);
          }
        }
        ctx.fill();
        ctx.restore();
      };

      // 1. Batch draw standard faint solid routes (the vast majority: 1 stroke + 1 fill GPU call)
      strokeBatch(faintSolid, FAINT_COLOR, 1.25, 0.35);

      // 2. Batch draw faint AI dashed routes
      strokeBatch(faintAi, FAINT_COLOR, 1.25, 0.35, [6, 5]);

      // 3. In-page routes (file internal dependencies)
      strokeBatch(inPageRoutes, IN_PAGE_COLOR, 1, 1);

      // 4. Bright solid routes (hovered box / kept / clicked)
      strokeBatch(brightSolid, BRIGHT_COLOR, 2, 1);

      // 5. Bright AI routes
      strokeBatch(brightAi, BRIGHT_COLOR, 2, 1, [6, 5]);

      // 6. Flow routes (animated marching dashes)
      strokeBatch(flowRoutes, FLOW_COLOR, 2.5, 1, [8, 6], -offsetRef.current);

      // 7. Hovered route (drawn strongly on top)
      strokeBatch(hoverRoutes, HOVER_COLOR, 2, 1);

      ctx.restore();
    };

    // Synchronous store subscription: updates alongside React Flow viewport transforms
    const unsubscribe = store.subscribe(() => {
      draw();
    });

    draw();

    if (hasFlow) {
      const tick = () => {
        offsetRef.current = (offsetRef.current + 0.4) % 14;
        draw();
        animRef.current = requestAnimationFrame(tick);
      };
      animRef.current = requestAnimationFrame(tick);
    }

    return () => {
      ro.disconnect();
      unsubscribe();
      if (animRef.current !== null) {
        cancelAnimationFrame(animRef.current);
        animRef.current = null;
      }
    };
  }, [host, items, store]);

  return <canvas ref={canvasRef} className={`tree-canvas-edges${settled ? ' settled' : ''}`} />;
}

export const CanvasEdgeRenderer = memo(CanvasEdgeRendererImpl);
