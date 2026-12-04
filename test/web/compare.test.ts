import { describe, expect, it } from 'vitest';
import { baseOptions, baseValid, chipLabel, defaultBase, headGroups, headKey, headOf, type CompareDto } from '../../web/shell/compare.ts';

const c: CompareDto = {
  base: 'main', head: { kind: 'branch', name: 'filings' }, dirty: true, running: false,
  branches: [{ name: 'filings', current: true, date: '' }, { name: 'main', current: false, date: '' }, { name: 'dev', current: false, date: '' }],
  prs: [{ number: 12, title: 'Fix x', branch: 'fix-x', base: 'dev' }],
};

describe('compare helpers', () => {
  it('labels the chip', () => {
    expect(chipLabel(c)).toBe('main ← filings');
    expect(chipLabel({ ...c, head: { kind: 'worktree' } })).toBe('main ← current changes');
    expect(chipLabel({ ...c, base: 'HEAD', head: { kind: 'worktree' } })).toBe('last commit ← current changes');
    expect(chipLabel({ ...c, head: { kind: 'pr', number: 12 } })).toBe('main ← #12 Fix x');
    expect(chipLabel({ ...c, prs: null, head: { kind: 'pr', number: 12 } })).toBe('main ← #12');
  });
  it('round-trips head keys', () => {
    for (const h of [{ kind: 'worktree' }, { kind: 'pr', number: 3 }, { kind: 'branch', name: 'a/b' }] as const) expect(headOf(headKey(h))).toEqual(h);
  });
  it('lists heads: current changes first when dirty, PR group only when listed', () => {
    const g = headGroups(c);
    expect(g[0]!.options.map((o) => o.label)).toEqual(['Current changes (uncommitted)', 'filings (checked out)', 'main', 'dev']);
    expect(g[1]!.label).toBe('Pull requests');
    expect(headGroups({ ...c, dirty: false, prs: null })).toHaveLength(1);
    expect(headGroups({ ...c, dirty: false, prs: null })[0]!.options[0]!.value).toBe('branch:filings');
  });
  it('offers HEAD as a base only for current changes', () => {
    expect(baseOptions(c, { kind: 'worktree' })[0]!.value).toBe('HEAD');
    expect(baseOptions(c, c.head).map((o) => o.value)).toEqual(['filings', 'main', 'dev']);
    expect(baseValid(c, c.head, 'HEAD')).toBe(false);
  });
  it('picks a default base', () => {
    expect(defaultBase(c, c.head)).toBe('main');
    expect(defaultBase(c, { kind: 'pr', number: 12 })).toBe('dev');
    expect(defaultBase(c, { kind: 'branch', name: 'main' })).toBe('filings');
    expect(defaultBase({ ...c, branches: [{ name: 'master', current: true, date: '' }] }, { kind: 'worktree' })).toBe('master');
  });
});
