import { expect, test } from 'vitest';
import { layoutCards } from '../../web/screens/cards-layout.ts';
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

test('cards have a fixed size: 232 wide, 150 or 176 tall with a risk', async () => {
  const { pos } = await layoutCards(S);
  expect(pos.get('a')).toMatchObject({ w: 232, h: 150 });
  expect(pos.get('b')).toMatchObject({ w: 232, h: 176 });
  expect(pos.size).toBe(6);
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
