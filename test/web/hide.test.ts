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

test('links to a hidden box or anything inside it end at the stub, one per pair, marked with the hidden end; the visible end counts them', () => {
  const t = applyHidden(tree, new Set(['tests']), []);
  expect(t.links.map((l) => `${l.src}>${l.dst}:${l.hiddenEnd ?? '-'}:${l.count}`)).toEqual(['tests>app/a:src:2', 'tests>app/b:src:1', 'app/a>lib:-:1', 'lib>tests:dst:1']);
  const by = new Map(t.nodes.map((n) => [n.id, n.hiddenLinks ?? 0]));
  expect(by.get('app/a')).toBe(2);
  expect(by.get('app/b')).toBe(1);
  expect(by.get('lib')).toBe(1);
  expect(by.get('tests')).toBe(0);
});

test('two links from the same visible box into one hidden box become one stub', () => {
  const t2: TreeDto = { nodes: tree.nodes, links: [link('app/a', 'tests/t1'), link('app/a', 'tests/t2', 3)] };
  expect(applyHidden(t2, new Set(['tests']), []).links).toMatchObject([{ src: 'app/a', dst: 'tests', count: 4, hiddenEnd: 'dst' }]);
});

test('a hidden leaf keeps its links as stubs', () => {
  const t = applyHidden(tree, new Set(['lib']), []);
  expect(t.links.map((l) => `${l.src}>${l.dst}:${l.hiddenEnd ?? '-'}`)).toEqual(['tests/t1>app/a:-', 'tests/t2>app/b:-', 'tests/t1>tests/t2:-', 'app/a>lib:dst', 'lib>tests:src']);
  expect(t.nodes.find((n) => n.id === 'app/a')?.hiddenLinks).toBe(1);
});

test('a hidden box holding a kept item (a step or traced flow) stays open; its links become stubs', () => {
  const t = applyHidden(tree, new Set(['tests']), ['tests/t1']);
  expect(t.nodes.map((n) => n.id)).toContain('tests/t1');
  expect(t.nodes.find((n) => n.id === 'tests')).toMatchObject({ open: true, hidden: 'kept' });
  // Links with one end inside the hidden box are stubs; a link with both ends inside it is not drawn.
  expect(t.links.map((l) => `${l.src}>${l.dst}:${l.hiddenEnd ?? '-'}`)).toEqual(['tests/t1>app/a:src', 'tests/t2>app/b:src', 'app/a>lib:-', 'lib>tests:dst']);
  expect(t.nodes.find((n) => n.id === 'tests/t2')?.inHidden).toBe(true);
  expect(t.nodes.find((n) => n.id === 'app/a')?.inHidden).toBeUndefined();
});

test('hidden ids that are not in the tree are ignored', () => {
  expect(applyHidden(tree, new Set(['nope']), [])).toEqual(tree);
});

test('trace links into a hidden box kept open for the trace stay whole', () => {
  const flowTree: TreeDto = { nodes: tree.nodes, links: [{ ...link('app/a', 'tests/t1'), flow: true }] };
  expect(applyHidden(flowTree, new Set(['tests']), ['tests/t1']).links).toEqual(flowTree.links);
});

test('a link to a hidden card is bright only when the pointer lights it, not because it touches a kept box', async () => {
  const { linkBright } = await import('../../web/canvas2/hide.ts');
  expect(linkBright({ bright: true, label: true, force: false }, false)).toBe(true);
  expect(linkBright({ bright: true, label: true, force: false }, true)).toBe(false);
  expect(linkBright({ bright: true, label: false, force: true }, true)).toBe(true);
  expect(linkBright(undefined, true)).toBe(false);
});
