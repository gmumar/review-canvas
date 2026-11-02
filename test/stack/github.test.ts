import { expect, test } from 'vitest';
import { fetchOpenPrs, githubChain } from '../../src/stack/github.ts';
import type { PrMeta } from '../../src/graph/types.ts';

const pr = (number: number, head: string, base: string): PrMeta =>
  ({ number, title: `t${number}`, body: '', url: `u${number}`, headRefName: head, baseRefName: base });

test('parses gh output', async () => {
  let seen: string[] = [];
  const out = await fetchOpenPrs(async args => {
    seen = args;
    return JSON.stringify([pr(1, 'a', 'main'), pr(2, 'b', 'a')]);
  });
  expect(out).toHaveLength(2);
  expect(out![1].headRefName).toBe('b');
  expect(seen.slice(0, 2)).toEqual(['pr', 'list']);
});

test('returns null when gh fails', async () => {
  expect(await fetchOpenPrs(async () => { throw new Error('gh: not found'); })).toBeNull();
  expect(await fetchOpenPrs(async () => 'not json')).toBeNull();
});

test('githubChain orders bottom first and ignores unrelated PRs', () => {
  const prs = [pr(3, 'feat-3', 'feat-2'), pr(2, 'feat-2', 'feat-1'), pr(1, 'feat-1', 'main'), pr(9, 'x', 'main')];
  expect(githubChain(prs, 'feat-3', 'main').map(p => p.number)).toEqual([1, 2, 3]);
});

test('githubChain terminates on a loop', () => {
  const prs = [pr(1, 'a', 'b'), pr(2, 'b', 'a')];
  expect(githubChain(prs, 'a', 'main').length).toBeLessThanOrEqual(2);
});

test('drops cross-repository PRs', async () => {
  let seen: string[] = [];
  const out = await fetchOpenPrs(async args => {
    seen = args;
    return JSON.stringify([
      { ...pr(1, 'patch-1', 'main'), isCrossRepository: true },
      { ...pr(2, 'patch-1', 'main'), isCrossRepository: false },
    ]);
  });
  expect(out!.map(p => p.number)).toEqual([2]);
  expect(seen[seen.indexOf('--json') + 1]).toContain('isCrossRepository');
});
