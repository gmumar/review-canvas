import { expect, test } from 'vitest';
import { editSignature } from '../../src/analysis/mechanical.ts';

test('editSignature is the token multiset difference', () => {
  expect(editSignature(['x', '=', 'foo', '(', ')'], ['x', '=', 'bar', '(', ')'])).toBe('-foo +bar');
});

test('editSignature is empty for equal tokens', () => {
  expect(editSignature(['a', 'b'], ['a', 'b'])).toBe('');
});

test('editSignature respects multiplicity and sorts', () => {
  expect(editSignature(['a', 'a', 'z'], ['a', 'c', 'b'])).toBe('-a -z +b +c');
});

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, vi } from 'vitest';
import { analyzeStack } from '../../src/analysis/analyze.ts';
import { DEFAULT_CONFIG } from '../../src/config/config.ts';
import { openRepo } from '../../src/git/repo.ts';
import { loadLanguage } from '../../src/lang/registry.ts';
import { openStore } from '../../src/store/store.ts';
import { makeRepo } from '../helpers/repo.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0)) await c(); });

test('a mechanical edit across many symbols of one file parses each blob once on re-open', async () => {
  const r = await makeRepo();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-mech-'));
  const store = openStore(path.join(tmp, 'g.sqlite'));
  cleanups.push(async () => { store.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  const body = (v: string) => Array.from({ length: 8 }, (_, i) => `def f${i}(${v}):\n    return ${v}.x${i}\n`).join('\n');
  await r.write('a.py', body('self')); await r.commit('base');
  await r.git('checkout', '-q', '-b', 'feat');
  await r.write('a.py', body('me')); await r.commit('rename self to me');
  const repo = await openRepo(r.dir);
  const opts = { top: 'feat', base: 'main', fetch: false, gh: async (): Promise<string> => { throw new Error('offline'); }, cfg: DEFAULT_CONFIG, order: 'steps' as const };
  const first = await analyzeStack(repo, store, opts);
  expect(first.groups.some((g) => g.mechanical?.count === 8)).toBe(true);

  const lang = await loadLanguage('python');
  const parse = vi.spyOn(lang.parser, 'parse');
  try {
    await analyzeStack(repo, store, opts);
    expect(parse).toHaveBeenCalledTimes(2); // base blob + head blob, not 16
  } finally { parse.mockRestore(); }
}, 60000);
