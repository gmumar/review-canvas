import { expect, test } from 'vitest';
import { back, canBack, canForward, emptyHistory, forward, visit } from '../../web/shell/detail-history.ts';

const a = { id: 'file:a', title: 'a' };
const b = { id: 'sym:b', title: 'b' };
const c = { id: 'file:c', title: 'c' };

test('visiting builds a trail; back and forward walk it', () => {
  let h = visit(visit(visit(emptyHistory, a), b), c);
  expect(canBack(h)).toBe(true);
  expect(canForward(h)).toBe(false);
  h = back(h);
  expect(h.items[h.at]).toEqual(b);
  h = back(h);
  expect(h.items[h.at]).toEqual(a);
  expect(canBack(h)).toBe(false);
  expect(back(h)).toBe(h);
  h = forward(h);
  expect(h.items[h.at]).toEqual(b);
  expect(canForward(h)).toBe(true);
});

test('opening something new after going back drops the forward entries', () => {
  const h = visit(back(visit(visit(emptyHistory, a), b)), c);
  expect(h.items).toEqual([a, c]);
  expect(canForward(h)).toBe(false);
});

test('re-opening the current entry adds nothing', () => {
  const h = visit(visit(emptyHistory, a), a);
  expect(h.items).toEqual([a]);
});

test('keeps at most 50 entries', () => {
  let h = emptyHistory;
  for (let i = 0; i < 60; i++) h = visit(h, { id: `file:${i}`, title: String(i) });
  expect(h.items).toHaveLength(50);
  expect(h.items[0]!.id).toBe('file:10');
  expect(h.at).toBe(49);
});
