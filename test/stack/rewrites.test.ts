import { describe, expect, it } from 'vitest';
import { findRewrites } from '../../src/stack/rewrites.ts';
import type { ChangeKind, SymbolChange } from '../../src/diff/symbols.ts';

const c = (kind: ChangeKind, id: string, baseId?: string): SymbolChange => ({
  kind, id, ...(baseId ? { baseId } : {}), path: 'a.ts', name: 'X', qualifiedName: 'X', startLine: 1, endLine: 2,
});

describe('findRewrites', () => {
  it('tracks a symbol through modify and rename', () => {
    const r = findRewrites([
      { index: 0, changes: [c('added', 'X')] },
      { index: 1, changes: [c('modified', 'X', 'X')] },
      { index: 2, changes: [c('renamed', 'Y', 'X')] },
    ]);
    expect(r.map((x) => [x.id, x.introducedIn, x.rewrittenIn, x.kind])).toEqual([
      ['X', 0, 1, 'modified'],
      ['X', 0, 2, 'renamed'],
    ]);
  });

  it('ignores format-only and comment-only', () => {
    const r = findRewrites([
      { index: 0, changes: [c('added', 'X')] },
      { index: 1, changes: [c('format-only', 'X', 'X'), c('comment-only', 'X', 'X')] },
    ]);
    expect(r).toEqual([]);
  });

  it('keeps tracking after a rename and stops after removal', () => {
    const r = findRewrites([
      { index: 0, changes: [c('added', 'X')] },
      { index: 1, changes: [c('renamed', 'Y', 'X')] },
      { index: 2, changes: [c('modified', 'Y', 'Y')] },
      { index: 3, changes: [c('removed', 'Y')] },
      { index: 4, changes: [c('modified', 'Y', 'Y')] },
    ]);
    expect(r.map((x) => [x.rewrittenIn, x.kind])).toEqual([[1, 'renamed'], [2, 'modified'], [3, 'removed']]);
  });
});
