import ElkModule from 'elkjs/lib/elk.bundled.js';
import type { ELK, ElkNode, ElkExtendedEdge } from 'elkjs/lib/elk-api.js';
import type { Card, CardsScreen, ScreenLink } from '../api.ts';
import { compactPrs } from './pills.ts';

export interface Box { x: number; y: number; w: number; h: number }
export interface CardsLayout { pos: Map<string, Box>; width: number; height: number }

export const CARD_W = 232;
/** Lines `text` wraps to at `perLine` characters, breaking at spaces where it can (long words break anywhere). */
export function wrapLines(text: string, perLine: number): number {
  let lines = 1, used = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const need = used === 0 ? word.length : used + 1 + word.length;
    if (need <= perLine) { used = need; continue; }
    if (used > 0) lines++;
    lines += Math.ceil(word.length / perLine) - 1;
    used = word.length % perLine || perLine;
  }
  return lines;
}

// Characters per line inside a 232 px card, from the font sizes in styles.css (kept a little conservative).
const LABEL_CHARS = 23; // 13 px JetBrains Mono, beside the dot
const LABEL_CHARS_BADGE = 13; // the same, with a risk badge in the corner
const DESC_CHARS = 28; // 12 px Inter

/** Height from the rows the card's content needs: the wrapped name (narrower beside a risk badge), description, pill rows and the changed-lines line. */
export function cardHeight(c: Pick<Card, 'risk' | 'desc' | 'steps' | 'layers'> & { label?: string; lines?: number }): number {
  const pills = (c.steps > 0 ? 1 : 0) + compactPrs(c.layers).length;
  const sections: number[] = [Math.max(c.risk ? 22 : 0, wrapLines(c.label ?? '', c.risk ? LABEL_CHARS_BADGE : LABEL_CHARS) * 18)];
  if (c.desc !== undefined) sections.push(Math.ceil(wrapLines(c.desc.text, DESC_CHARS) * 17.4));
  if (pills > 0) { const rows = Math.ceil(pills / 3); sections.push(rows * 22 + (rows - 1) * 6); }
  if (c.lines !== undefined) sections.push(16);
  return 28 + sections.reduce((n, h) => n + h, 0) + (sections.length - 1) * 8 + 6;
}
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

export interface PairLink {
  a: string; b: string;
  /** Link counts a→b and b→a. */
  ab: number; ba: number;
  kinds: ScreenLink['kind'][];
  /** True when every merged link is AI-inferred. */
  ai: boolean;
}

/** One entry per unordered card pair; kinds and both directions merge. Self links and links to cards not on screen are dropped. */
export function pairLinks(links: ScreenLink[], known: Set<string>): PairLink[] {
  const out = new Map<string, PairLink>();
  for (const l of links) {
    if (l.src === l.dst || !known.has(l.src) || !known.has(l.dst)) continue;
    const k = l.src < l.dst ? `${l.src}\u0000${l.dst}` : `${l.dst}\u0000${l.src}`;
    // The first link seen fixes the pair's direction (a -> b), so layers flow the way the code calls.
    const p = out.get(k) ?? { a: l.src, b: l.dst, ab: 0, ba: 0, kinds: [], ai: true };
    if (l.src === p.a) p.ab += l.count; else p.ba += l.count;
    if (!p.kinds.includes(l.kind)) p.kinds.push(l.kind);
    if (l.trust !== 'ai') p.ai = false;
    out.set(k, p);
  }
  return [...out.values()];
}

export const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;
const EDGE_WORD: Record<ScreenLink['kind'], string> = { calls: 'call', references: 'reference', imports: 'import' };

/** "6 calls", "6 ⇄ 2 calls", or with mixed kinds "6 links". */
export function pairLabel(p: Pick<PairLink, 'ab' | 'ba' | 'kinds'>): string {
  const word = p.kinds.length === 1 ? EDGE_WORD[p.kinds[0]!] : 'link';
  if (p.ab > 0 && p.ba > 0) return `${p.ab} \u21C4 ${p.ba} ${word}${p.ab + p.ba === 2 ? '' : 's'}`;
  return plural(p.ab + p.ba, word);
}


/** Positions for every card of a screen: linked cards in ELK layers, the rest in rows below them. */
export async function layoutCards(screen: CardsScreen): Promise<CardsLayout> {
  const known = new Set(screen.cards.map((c) => c.id));
  const links = pairLinks(screen.links, known);
  const linkedIds = new Set(links.flatMap((l) => [l.a, l.b]));
  const linked = screen.cards.filter((c) => linkedIds.has(c.id));
  const loose = screen.cards.filter((c) => !linkedIds.has(c.id));
  const pos = new Map<string, Box>();
  let width = 0;
  let height = 0;

  if (linked.length > 0) {
    const edges: ElkExtendedEdge[] = links.map((l) => ({ id: `${l.a}->${l.b}`, sources: [l.a], targets: [l.b] }));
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
