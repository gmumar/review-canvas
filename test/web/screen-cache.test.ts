import { expect, test } from 'vitest';
import { createScreenCache, screenKey } from '../../web/screens/screen-cache.ts';
import type { CachedScreen } from '../../web/screens/screen-cache.ts';

const val = (at: string): CachedScreen => ({
  screen: { kind: 'cards', at, crumbs: [], headline: { title: null, text: '' }, cards: [], unchanged: [], links: [], stubs: [], page: { index: 0, total: 1 } },
  layout: null,
});

test('key format is at|layers|page', () => {
  expect(screenKey('dir:api/', 'stack', 2)).toBe('dir:api/|stack|2');
});

test('evicts the least recently used entry', () => {
  const c = createScreenCache(2);
  c.set('a', val('a')); c.set('b', val('b'));
  c.get('a'); // a is now newest
  c.set('c', val('c'));
  expect(c.get('b')).toBeUndefined();
  expect(c.get('a')?.screen.at).toBe('a');
  expect(c.get('c')?.screen.at).toBe('c');
});

test('set on an existing key replaces and refreshes it', () => {
  const c = createScreenCache(2);
  c.set('a', val('a')); c.set('b', val('b'));
  c.set('a', val('a2'));
  c.set('c', val('c'));
  expect(c.get('b')).toBeUndefined();
  expect(c.get('a')?.screen.at).toBe('a2');
});

test('clear empties the cache; default max is 30', () => {
  const c = createScreenCache();
  for (let i = 0; i < 31; i++) c.set(`k${i}`, val(`k${i}`));
  expect(c.get('k0')).toBeUndefined();
  expect(c.get('k1')).toBeDefined();
  c.clear();
  expect(c.get('k1')).toBeUndefined();
});
