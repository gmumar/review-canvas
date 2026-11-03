import { expect, test } from 'vitest';
import { compactPrs } from '../../web/screens/pills.ts';

test('a contiguous run is one pill', () => {
  expect(compactPrs([0, 1, 2, 3, 4, 5, 6, 7, 8])).toEqual([{ text: 'PR 1\u20139' }]);
});
test('single and split runs', () => {
  expect(compactPrs([0])).toEqual([{ text: 'PR 1' }]);
  expect(compactPrs([2, 0, 1, 4])).toEqual([{ text: 'PR 1\u20133' }, { text: 'PR 5' }]);
});
test('at most 3 pills, then +N with the rest in the title', () => {
  const p = compactPrs([0, 2, 4, 6, 7, 9]);
  expect(p.map((x) => x.text)).toEqual(['PR 1', 'PR 3', 'PR 5', '+3']);
  expect(p[3]!.title).toBe('PR 7\u20138, PR 10');
  expect(compactPrs([0, 2, 4]).length).toBe(3);
});
test('duplicates and empty input', () => {
  expect(compactPrs([1, 1, 2])).toEqual([{ text: 'PR 2\u20133' }]);
  expect(compactPrs([])).toEqual([]);
});
