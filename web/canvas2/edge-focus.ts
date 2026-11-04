/** One link as the canvas draws it: where its label would sit and what it would say. */
export interface EdgeInfo { id: string; src: string; dst: string; flow: boolean; text: string; cx: number; cy: number }
export interface FocusCtx {
  /** The box under the pointer, and the edge under the pointer. */
  hoverBox: string | null;
  hoverEdge: string | null;
  /** The last box clicked. */
  at: string | null;
  kept: Set<string>;
  /** A clicked function: only its own links light up, not the links among its neighbours. */
  only?: string | null;
  /** Closed boxes, in the same coordinates as the labels: a label never covers one (it would hide its name and take its clicks). */
  blocks?: { x: number; y: number; w: number; h: number }[];
}
/** `bright`: drawn strongly. `label`: its label is drawn. `force`: it is there because of the pointer, at any zoom. */
export interface EdgeLook { bright: boolean; label: boolean; force: boolean }

const LABEL_W = 130;
const CHAR_W = 6.2;
const LINE_H = 15;

/** The box a label would cover, estimated from its text (wrapped at 130 px). */
function rectOf(e: EdgeInfo): { x0: number; y0: number; x1: number; y1: number } {
  const w = Math.min(LABEL_W, e.text.length * CHAR_W + 16);
  const lines = Math.min(4, Math.max(1, Math.ceil((e.text.length * CHAR_W) / (LABEL_W - 16))));
  const h = lines * LINE_H + 8;
  return { x0: e.cx - w / 2, y0: e.cy - h / 2, x1: e.cx + w / 2, y1: e.cy + h / 2 };
}

/**
 * Which edges are bright and which are labelled. Edges are faint and unlabelled until they matter:
 * flow edges, edges of the hovered box, the hovered edge, edges of the last clicked box and of kept boxes.
 * Labels never overlap: they are handed out in order of importance (flow and pointer first), and one that would
 * cover an earlier label or a closed box stays off (its edge is still bright, and the full text is in the edge's title).
 */
export function edgeFocus(edges: EdgeInfo[], ctx: FocusCtx): Map<string, EdgeLook> {
  const rank = (e: EdgeInfo): number => {
    if (e.id === ctx.hoverEdge) return 0;
    if (ctx.hoverBox !== null && (e.src === ctx.hoverBox || e.dst === ctx.hoverBox)) return 1;
    if (e.flow) return 2;
    if (e.src === ctx.at || e.dst === ctx.at) return 3;
    if ((ctx.only ?? null) === null && (ctx.kept.has(e.src) || ctx.kept.has(e.dst))) return 3;
    return 4;
  };
  const ranked = edges.map((e, i) => ({ e, i, r: rank(e) }));
  const out = new Map<string, EdgeLook>();
  const taken: ReturnType<typeof rectOf>[] = [];
  for (const { e, r } of [...ranked].sort((a, b) => a.r - b.r || a.i - b.i)) {
    if (r === 4) { out.set(e.id, { bright: false, label: false, force: false }); continue; }
    const box = rectOf(e);
    const clash = taken.some((t) => box.x0 < t.x1 && t.x0 < box.x1 && box.y0 < t.y1 && t.y0 < box.y1)
      || (ctx.blocks ?? []).some((b) => box.x0 < b.x + b.w && b.x < box.x1 && box.y0 < b.y + b.h && b.y < box.y1);
    if (!clash) taken.push(box);
    out.set(e.id, { bright: true, label: !clash, force: r <= 1 });
  }
  return out;
}

/** Memo comparison for React Flow edge components: avoids re-rendering edges whose appearance has not changed. */
export function edgeEqual(
  prev: { id: string; data?: unknown; style?: { stroke?: string; strokeWidth?: string | number; opacity?: string | number }; markerEnd?: string | { color?: string } },
  next: { id: string; data?: unknown; style?: { stroke?: string; strokeWidth?: string | number; opacity?: string | number }; markerEnd?: string | { color?: string } },
): boolean {
  return (
    prev.id === next.id &&
    prev.data === next.data &&
    prev.style?.stroke === next.style?.stroke &&
    prev.style?.strokeWidth === next.style?.strokeWidth &&
    prev.style?.opacity === next.style?.opacity &&
    (typeof prev.markerEnd === 'string' ? prev.markerEnd : prev.markerEnd?.color) ===
      (typeof next.markerEnd === 'string' ? next.markerEnd : next.markerEnd?.color)
  );
}
