import { expect, test } from 'vitest';
import { applyHidden } from '../../web/canvas2/hide.ts';
import type { TreeDto, TreeLink, TreeNode } from '../../web/api.ts';

const node = (id: string, parent: string | null, open = false): TreeNode =>
  ({ id, kind: id === 'root' ? 'root' : 'dir', label: id, parent, open, kept: false, tone: 'changed', changes: 0, steps: 0, layers: [], childCount: 0 }) as TreeNode;
const link = (src: string, dst: string, count = 1): TreeLink =>
  ({ src, dst, count, kinds: { calls: count, references: 0, imports: 0 }, trust: 'certain', names: [], flow: false }) as TreeLink;

// root ─ app (open) ─ app/a, app/b ; root ─ tests (open) ─ tests/t1, tests/t2 ; root ─ lib
const tree: TreeDto = {
  nodes: [node('root', null, true), node('app', 'root', true), node('app/a', 'app'), node('app/b', 'app'),
    node('tests', 'root', true), node('tests/t1', 'tests'), node('tests/t2', 'tests'), node('lib', 'root')],
  links: [link('tests/t1', 'app/a', 2), link('tests/t2', 'app/b'), link('tests/t1', 'tests/t2'), link('app/a', 'lib'), link('lib', 'tests')],
};

test('nothing hidden returns the tree unchanged', () => {
  expect(applyHidden(tree, new Set(), [])).toBe(tree);
});

test('a hidden box collapses: its children go, it stays as a closed stub', () => {
  const t = applyHidden(tree, new Set(['tests']), []);
  expect(t.nodes.map((n) => n.id)).toEqual(['root', 'app', 'app/a', 'app/b', 'tests', 'lib']);
  expect(t.nodes.find((n) => n.id === 'tests')).toMatchObject({ open: false, hidden: 'collapsed' });
});

test('links to a hidden box or anything inside it are dropped and counted on the visible end', () => {
  const t = applyHidden(tree, new Set(['tests']), []);
  expect(t.links.map((l) => `${l.src}>${l.dst}`)).toEqual(['app/a>lib']);
  const by = new Map(t.nodes.map((n) => [n.id, n.hiddenLinks ?? 0]));
  expect(by.get('app/a')).toBe(2);
  expect(by.get('app/b')).toBe(1);
  expect(by.get('lib')).toBe(1);
  expect(by.get('tests')).toBe(0);
});

test('a hidden leaf drops only its own links', () => {
  const t = applyHidden(tree, new Set(['lib']), []);
  expect(t.links.map((l) => `${l.src}>${l.dst}`)).toEqual(['tests/t1>app/a', 'tests/t2>app/b', 'tests/t1>tests/t2']);
  expect(t.nodes.find((n) => n.id === 'app/a')?.hiddenLinks).toBe(1);
  expect(t.nodes.find((n) => n.id === 'tests')?.hiddenLinks).toBe(1);
});

test('a hidden box holding a kept item (a step or traced flow) stays open and keeps its links, marked as hidden', () => {
  const t = applyHidden(tree, new Set(['tests']), ['tests/t1']);
  expect(t.nodes.map((n) => n.id)).toContain('tests/t1');
  expect(t.nodes.find((n) => n.id === 'tests')).toMatchObject({ open: true, hidden: 'kept' });
  expect(t.links).toHaveLength(5);
  // Links touching the hidden box are marked, the rest are not; its other contents are marked as inside it.
  expect(t.links.filter((l) => l.toHidden === true).map((l) => `${l.src}>${l.dst}`)).toEqual(['tests/t1>app/a', 'tests/t2>app/b', 'tests/t1>tests/t2', 'lib>tests']);
  expect(t.nodes.find((n) => n.id === 'tests/t2')?.inHidden).toBe(true);
  expect(t.nodes.find((n) => n.id === 'app/a')?.inHidden).toBeUndefined();
});

test('hidden ids that are not in the tree are ignored', () => {
  expect(applyHidden(tree, new Set(['nope']), [])).toEqual(tree);
});
