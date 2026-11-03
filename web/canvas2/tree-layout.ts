import ElkModule from 'elkjs/lib/elk.bundled.js';
import type { ELK, ElkNode, ElkExtendedEdge } from 'elkjs/lib/elk-api.js';

export interface Box { x: number; y: number; w: number; h: number }
export interface LayoutNode { id: string; parent: string | null; label: string; open: boolean }
export interface LayoutLink { src: string; dst: string }

export const PAD = 16;
export const HEADER = 56;
const MIN_W = 150;
const MAX_W = 300;
const CLOSED_H = 44;
const CHAR_W = 8.2;

/** A closed box is about 160×44, wider for a long name. */
export function closedSize(label: string): { w: number; h: number } {
  return { w: Math.round(Math.min(MAX_W, Math.max(MIN_W, label.length * CHAR_W + 76))), h: CLOSED_H };
}
/** An open box is at least as wide as its header. */
const headerWidth = (label: string): number => Math.round(Math.max(220, label.length * 8.2 + 400));

const elk = new (ElkModule as unknown as new () => ELK)();

const ROOT_OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.layered.thoroughness': '1',
  'elk.layered.spacing.nodeNodeBetweenLayers': '130',
  'elk.spacing.nodeNode': '20',
  'elk.spacing.componentComponent': '24',
  'elk.padding': '[top=24,left=24,bottom=24,right=24]',
};

/**
 * Positions every box, children inside their parent's box, as absolute coordinates.
 * The root node is not a box: its children are the top level. Pure and deterministic for the same input.
 */
export async function layoutTree(nodes: LayoutNode[], links: LayoutLink[]): Promise<Map<string, Box>> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const kids = new Map<string, LayoutNode[]>();
  for (const n of nodes) if (n.parent !== null) (kids.get(n.parent) ?? kids.set(n.parent, []).get(n.parent)!).push(n);

  const build = (n: LayoutNode): ElkNode => {
    const inside = kids.get(n.id) ?? [];
    if (!n.open || inside.length === 0) {
      const { w, h } = n.open ? { w: Math.max(closedSize(n.label).w, headerWidth(n.label)), h: HEADER + PAD } : closedSize(n.label);
      return { id: n.id, width: w, height: h };
    }
    return {
      id: n.id,
      layoutOptions: {
        'elk.padding': `[top=${HEADER},left=${PAD},bottom=${PAD},right=${PAD}]`,
        'elk.nodeSize.constraints': 'MINIMUM_SIZE',
        'elk.nodeSize.minimum': `(${headerWidth(n.label)},${HEADER + PAD})`,
      },
      children: inside.map(build),
    };
  };
  const top = kids.get('root') ?? [];
  const ancestors = (id: string): Set<string> => {
    const out = new Set<string>();
    for (let p = byId.get(id)?.parent; p != null; p = byId.get(p)?.parent) out.add(p);
    return out;
  };
  const edges: ElkExtendedEdge[] = [];
  for (const [i, l] of links.entries()) {
    if (!byId.has(l.src) || !byId.has(l.dst) || l.src === 'root' || l.dst === 'root' || l.src === l.dst) continue;
    if (ancestors(l.src).has(l.dst) || ancestors(l.dst).has(l.src)) continue; // a box and what it holds: nothing to route
    edges.push({ id: `e${i}`, sources: [l.src], targets: [l.dst] });
  }
  const laid = await elk.layout({ id: 'root', layoutOptions: ROOT_OPTIONS, children: top.map(build), edges });

  const out = new Map<string, Box>();
  const walk = (n: ElkNode, ox: number, oy: number): void => {
    for (const c of n.children ?? []) {
      const x = ox + (c.x ?? 0);
      const y = oy + (c.y ?? 0);
      out.set(c.id, { x, y, w: c.width ?? 0, h: c.height ?? 0 });
      walk(c, x, y);
    }
  };
  walk(laid, 0, 0);
  return out;
}

/** The smallest box holding all of `boxes`, or null when there are none. */
export function union(boxes: Box[]): Box | null {
  if (boxes.length === 0) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}
