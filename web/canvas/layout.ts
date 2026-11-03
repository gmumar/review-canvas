import ElkModule from 'elkjs/lib/elk.bundled.js';
import type { ELK, ElkNode, ElkExtendedEdge } from 'elkjs/lib/elk-api.js';
import type { GraphView } from '../api.ts';
import type { Box } from './elements.ts';

/** Leaf sizes from the Task 2 spike; compound nodes are sized by ELK from their children. */
const LEAF = { symbol: { w: 160, h: 28 }, other: { w: 120, h: 40 } } as const;

// The bundled build runs on the main thread: the page's CSP forbids blob: workers.
// The package is CommonJS and its typings declare the default export as a namespace, hence the cast.
const elk = new (ElkModule as unknown as new () => ELK)();

const OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.direction': 'RIGHT',
  'elk.layered.thoroughness': '1', // spike: 2.6x faster on edge-heavy views
  'elk.spacing.nodeNode': '16',
  'elk.layered.spacing.nodeNodeBetweenLayers': '40',
};
/** Room for a compound node's header above its children. */
const COMPOUND_PADDING = '[top=30,left=10,bottom=10,right=10]';

/** Absolute boxes for every node in the view; areas and files nest their children as compound nodes. */
export async function layout(view: GraphView): Promise<Map<string, Box>> {
  const elkNodes = new Map<string, ElkNode>();
  for (const n of view.nodes) {
    const size = n.kind === 'symbol' ? LEAF.symbol : LEAF.other;
    elkNodes.set(n.id, { id: n.id, width: size.w, height: size.h });
  }
  const root: ElkNode = { id: 'root', layoutOptions: OPTIONS, children: [], edges: [] };
  for (const n of view.nodes) {
    const self = elkNodes.get(n.id)!;
    const parent = n.parent !== null ? elkNodes.get(n.parent) : undefined;
    if (parent) {
      (parent.children ??= []).push(self);
      parent.layoutOptions = { 'elk.padding': COMPOUND_PADDING };
      delete parent.width; // let ELK size the compound
      delete parent.height;
    } else root.children!.push(self);
  }
  root.edges = view.edges
    .filter((e) => elkNodes.has(e.src) && elkNodes.has(e.dst))
    .map((e): ElkExtendedEdge => ({ id: e.id, sources: [e.src], targets: [e.dst] }));

  const laid = await elk.layout(root);
  const out = new Map<string, Box>();
  const walk = (n: ElkNode, ox: number, oy: number): void => {
    for (const c of n.children ?? []) {
      const x = ox + (c.x ?? 0), y = oy + (c.y ?? 0);
      out.set(c.id, { x, y, w: c.width ?? 0, h: c.height ?? 0 });
      walk(c, x, y);
    }
  };
  walk(laid, 0, 0);
  return out;
}
