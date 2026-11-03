import ElkModule from 'elkjs/lib/elk.bundled.js';
import type { ELK, ElkNode, ElkExtendedEdge } from 'elkjs/lib/elk-api.js';
import type { Card, CardsScreen } from '../api.ts';

export interface Box { x: number; y: number; w: number; h: number }
export interface CardsLayout { pos: Map<string, Box>; width: number; height: number }

export const CARD_W = 232;
export const cardHeight = (c: Pick<Card, 'risk'>): number => (c.risk ? 176 : 150);
const LAYER_GAP = 72;
const NODE_GAP = 32;
const ROW_SIZE = 4; // unlinked cards wrap after this many per row

// The bundled build runs on the main thread: the page's CSP forbids blob: workers.
// The package is CommonJS and its typings declare the default export as a namespace, hence the cast.
const elk = new (ElkModule as unknown as new () => ELK)();

const OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.layered.thoroughness': '1',
  'elk.layered.spacing.nodeNodeBetweenLayers': String(LAYER_GAP),
  'elk.spacing.nodeNode': String(NODE_GAP),
};

/** Positions for every card of a screen: linked cards in ELK layers, the rest in rows below them. */
export async function layoutCards(screen: CardsScreen): Promise<CardsLayout> {
  const known = new Set(screen.cards.map((c) => c.id));
  const links = screen.links.filter((l) => known.has(l.src) && known.has(l.dst) && l.src !== l.dst);
  const linkedIds = new Set(links.flatMap((l) => [l.src, l.dst]));
  const linked = screen.cards.filter((c) => linkedIds.has(c.id));
  const loose = screen.cards.filter((c) => !linkedIds.has(c.id));
  const pos = new Map<string, Box>();
  let width = 0;
  let height = 0;

  if (linked.length > 0) {
    const seen = new Set<string>();
    const edges: ElkExtendedEdge[] = [];
    for (const l of links) {
      const id = `${l.src}->${l.dst}`;
      if (seen.has(id)) continue;
      seen.add(id);
      edges.push({ id, sources: [l.src], targets: [l.dst] });
    }
    const root: ElkNode = {
      id: 'root', layoutOptions: OPTIONS,
      children: linked.map((c) => ({ id: c.id, width: CARD_W, height: cardHeight(c) })),
      edges,
    };
    const laid = await elk.layout(root);
    for (const n of laid.children ?? []) {
      const b = { x: n.x ?? 0, y: n.y ?? 0, w: n.width ?? CARD_W, h: n.height ?? 0 };
      pos.set(n.id, b);
      width = Math.max(width, b.x + b.w);
      height = Math.max(height, b.y + b.h);
    }
  }

  let y = linked.length > 0 ? height + NODE_GAP : 0;
  for (let i = 0; i < loose.length; i += ROW_SIZE) {
    const row = loose.slice(i, i + ROW_SIZE);
    row.forEach((c, j) => {
      const b = { x: j * (CARD_W + NODE_GAP), y, w: CARD_W, h: cardHeight(c) };
      pos.set(c.id, b);
      width = Math.max(width, b.x + b.w);
      height = Math.max(height, b.y + b.h);
    });
    y += Math.max(...row.map(cardHeight)) + NODE_GAP;
  }
  return { pos, width, height };
}
