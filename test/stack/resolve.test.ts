import { expect, test } from 'vitest';
import { openRepo } from '../../src/git/repo.ts';
import { detectStackFromAncestry } from '../../src/stack/ancestry.ts';
import { resolveStack } from '../../src/stack/resolve.ts';
import type { PrMeta } from '../../src/graph/types.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

const pr = (number: number, head: string, base: string): PrMeta =>
  ({ number, title: `t${number}`, body: '', url: `u${number}`, headRefName: head, baseRefName: base });

async function setup() {
  const { repo: r, shas } = await makeThreeLayerStack();
  const repo = await openRepo(r.dir);
  const ancestry = await detectStackFromAncestry(repo, 'feat-3', 'main');
  return { r, repo, ancestry, shas };
}

test('stacked PRs give stacked mode', async () => {
  const { r, repo, ancestry } = await setup();
  try {
    const prs = [pr(1, 'feat-1', 'main'), pr(2, 'feat-2', 'feat-1'), pr(3, 'feat-3', 'feat-2')];
    const s = await resolveStack(repo, { top: 'feat-3', base: 'main', ancestry, prs });
    expect(s.source).toBe('github');
    expect(s.layers.map(l => l.commentMode)).toEqual(['stacked', 'stacked', 'stacked']);
    expect(s.layers.map(l => l.pr?.number)).toEqual([1, 2, 3]);
    expect(s.notes).toEqual([]);
  } finally { await r.cleanup(); }
});

test('all-target-main gives against-base', async () => {
  const { r, repo, ancestry } = await setup();
  try {
    const prs = [pr(1, 'feat-1', 'main'), pr(2, 'feat-2', 'main'), pr(3, 'feat-3', 'main')];
    const s = await resolveStack(repo, { top: 'feat-3', base: 'main', ancestry, prs });
    expect(s.source).toBe('ancestry');
    expect(s.layers.map(l => l.commentMode)).toEqual(['stacked', 'against-base', 'against-base']);
  } finally { await r.cleanup(); }
});

test('uses ancestry and notes when prs are null', async () => {
  const { r, repo, ancestry } = await setup();
  try {
    const s = await resolveStack(repo, { top: 'feat-3', base: 'main', ancestry, prs: null });
    expect(s.layers.every(l => l.pr === null && l.commentMode === 'unknown')).toBe(true);
    expect(s.notes).toContain('GitHub not reachable; stack from git history');
    expect(s.source).toBe('ancestry');
  } finally { await r.cleanup(); }
});

test('diffBaseSha is the parent head for a rebased stack', async () => {
  const { r, repo, ancestry, shas } = await setup();
  try {
    const s = await resolveStack(repo, { top: 'feat-3', base: 'main', ancestry, prs: null });
    expect(s.baseSha).toBe(shas.main);
    expect(s.layers[0].diffBaseSha).toBe(shas.main);
    expect(s.layers[1].diffBaseSha).toBe(s.layers[0].headSha);
    expect(s.layers[2].diffBaseSha).toBe(s.layers[1].headSha);
    expect(s.layers[1].parentBranch).toBe('feat-1');
  } finally { await r.cleanup(); }
});

test('partial github chain (bottom PR missing) falls back to ancestry', async () => {
  const { r, repo, ancestry } = await setup();
  try {
    const prs = [pr(2, 'feat-2', 'feat-1'), pr(3, 'feat-3', 'feat-2')];
    const s = await resolveStack(repo, { top: 'feat-3', base: 'main', ancestry, prs });
    expect(s.source).toBe('ancestry');
    expect(s.layers).toHaveLength(3);
    expect(s.layers.map(l => l.pr?.number ?? null)).toEqual([null, 2, 3]);
  } finally { await r.cleanup(); }
});

test('origin/ prefix is ignored when comparing base names', async () => {
  const { r, repo, ancestry } = await setup();
  try {
    const prs = [pr(1, 'feat-1', 'origin/main'), pr(2, 'feat-2', 'origin/feat-1'), pr(3, 'feat-3', 'feat-2')];
    const s = await resolveStack(repo, { top: 'feat-3', base: 'main', ancestry, prs });
    expect(s.source).toBe('github');
    expect(s.layers.map(l => l.commentMode)).toEqual(['stacked', 'stacked', 'stacked']);
  } finally { await r.cleanup(); }
});
