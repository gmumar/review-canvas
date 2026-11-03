import { expect, test } from 'vitest';
import { cardHeight, layoutCards, pairLabel, pairLinks, wrapLines } from '../../web/screens/cards-layout.ts';
import type { Card, CardsScreen } from '../../web/api.ts';

const card = (id: string, over: Partial<Card> = {}): Card =>
  ({ id, kind: 'area', label: id, tone: 'changed', changes: 1, steps: 0, layers: [0], drill: true, ...over });
const screen = (cards: Card[], links: [string, string][]): CardsScreen => ({
  kind: 'cards', at: 'root', crumbs: [], headline: { title: null, text: '' }, cards, unchanged: [],
  links: links.map(([src, dst]) => ({ src, dst, count: 1, trust: 'certain', kind: 'calls' })), stubs: [], page: { index: 0, total: 1 },
});
const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const S = screen(
  [card('a'), card('b', { risk: 'auth' }), card('c'), card('d'), card('e'), card('f')],
  [['a', 'b'], ['b', 'c'], ['a', 'c']],
);

test('cards are 232 wide; height follows the content rows', async () => {
  const { pos } = await layoutCards(S);
  expect(pos.get('a')).toMatchObject({ w: 232, h: cardHeight(S.cards[0]!) });
  expect(pos.get('b')!.h).toBeGreaterThan(pos.get('a')!.h);
  expect(pos.size).toBe(6);
  const base = card('x');
  expect(cardHeight({ ...base, desc: { text: 'd', stale: false } })).toBeGreaterThan(cardHeight(base));
  expect(cardHeight({ ...base, layers: [0, 2, 4, 6, 8], steps: 1 })).toBeGreaterThan(cardHeight({ ...base, layers: [0], steps: 1 }));
  // The risk is a corner badge now: its text length no longer adds rows.
  expect(cardHeight({ ...base, risk: 'x'.repeat(60) })).toBe(cardHeight({ ...base, risk: 'x' }));
});

test('no two cards overlap and all fit in width/height', async () => {
  const { pos, width, height } = await layoutCards(S);
  const boxes = [...pos.values()];
  for (let i = 0; i < boxes.length; i++) {
    expect(boxes[i]!.x + boxes[i]!.w).toBeLessThanOrEqual(width);
    expect(boxes[i]!.y + boxes[i]!.h).toBeLessThanOrEqual(height);
    for (let j = i + 1; j < boxes.length; j++) expect(overlap(boxes[i]!, boxes[j]!)).toBe(false);
  }
});

test('unlinked cards come after the linked ones', async () => {
  const { pos } = await layoutCards(S);
  const linkedBottom = Math.max(...['a', 'b', 'c'].map((id) => pos.get(id)!.y + pos.get(id)!.h));
  for (const id of ['d', 'e', 'f']) expect(pos.get(id)!.y).toBeGreaterThanOrEqual(linkedBottom + 32);
  expect(pos.get('e')!.x).toBeGreaterThan(pos.get('d')!.x);
});

test('linked cards flow left to right, 72 apart between layers', async () => {
  const { pos } = await layoutCards(S);
  expect(pos.get('b')!.x).toBeGreaterThanOrEqual(pos.get('a')!.x + 232 + 72);
});

test('with no links every card is in a row from the origin', async () => {
  const { pos } = await layoutCards(screen([card('x'), card('y')], []));
  expect(pos.get('x')).toMatchObject({ x: 0, y: 0 });
  expect(pos.get('y')!.y).toBe(0);
});

test('the same input gives the same layout', async () => {
  const a = await layoutCards(S);
  const b = await layoutCards(S);
  expect([...a.pos]).toEqual([...b.pos]);
  expect([a.width, a.height]).toEqual([b.width, b.height]);
});

test('links to unknown cards are ignored', async () => {
  const { pos } = await layoutCards(screen([card('a')], [['a', 'zzz']]));
  expect(pos.size).toBe(1);
});

const lk = (src: string, dst: string, count = 1, kind: 'calls' | 'references' | 'imports' = 'calls', trust: 'certain' | 'ai' = 'certain') =>
  ({ src, dst, count, kind, trust });

test('pairLinks: one entry per unordered pair, kinds and directions merged', () => {
  const known = new Set(['a', 'b', 'c']);
  const p = pairLinks([lk('b', 'a', 6), lk('a', 'b', 2), lk('b', 'a', 1, 'imports')], known);
  expect(p).toHaveLength(1);
  expect(p[0]).toMatchObject({ a: 'b', b: 'a', ab: 7, ba: 2, kinds: ['calls', 'imports'], ai: false });
});

test('pairLinks drops self links and links to cards not on screen; ai only when all are ai', () => {
  const known = new Set(['a', 'b']);
  expect(pairLinks([lk('a', 'a'), lk('a', 'zzz'), lk('zzz', 'b')], known)).toEqual([]);
  expect(pairLinks([lk('a', 'b', 1, 'calls', 'ai')], known)[0]!.ai).toBe(true);
  expect(pairLinks([lk('a', 'b', 1, 'calls', 'ai'), lk('a', 'b', 1, 'calls', 'certain')], known)[0]!.ai).toBe(false);
});

test('pairLabel', () => {
  expect(pairLabel({ ab: 6, ba: 0, kinds: ['calls'] })).toBe('6 calls');
  expect(pairLabel({ ab: 1, ba: 0, kinds: ['calls'] })).toBe('1 call');
  expect(pairLabel({ ab: 6, ba: 2, kinds: ['calls'] })).toBe('6 \u21C4 2 calls');
  expect(pairLabel({ ab: 3, ba: 0, kinds: ['calls', 'imports'] })).toBe('3 links');
});

test('a two-way pair lays out as one edge: both cards placed, no overlap', async () => {
  const { pos } = await layoutCards(screen([card('a'), card('b')], [['a', 'b'], ['b', 'a'], ['a', 'b']]));
  expect(overlap(pos.get('a')!, pos.get('b')!)).toBe(false);
  expect(pos.get('b')!.x).toBeGreaterThan(pos.get('a')!.x);
});

test('wrapLines breaks at spaces and splits long words', () => {
  expect(wrapLines('short', 10)).toBe(1);
  expect(wrapLines('one two three', 7)).toBe(2);
  expect(wrapLines('run_discrepancy_analysis_for_entity', 23)).toBe(2);
  expect(wrapLines('', 10)).toBe(1);
});

test('cardHeight grows with a long name and a long description instead of cutting them', () => {
  const base = { steps: 1, layers: [0], drill: true };
  expect(cardHeight({ ...base, label: 'run_discrepancy_analysis_for_entity()' })).toBeGreaterThan(cardHeight({ ...base, label: 'x()' }));
  const long = { text: "Reads an entity's `metadata.chunk_source.source_url` and compares it with the stored copy.", stale: false };
  expect(cardHeight({ ...base, label: 'x()', desc: long })).toBeGreaterThan(cardHeight({ ...base, label: 'x()', desc: { text: 'short', stale: false } }));
});

test('cardHeight: a risk badge narrows the name; a changed-lines row adds height', () => {
  const base = { steps: 1, layers: [0], label: 'run_discrepancy_analysis_all()' };
  expect(cardHeight({ ...base, risk: 'Untested · no test reaches this' })).toBeGreaterThan(cardHeight(base));
  expect(cardHeight({ ...base, lines: 42 })).toBeGreaterThan(cardHeight(base));
});
