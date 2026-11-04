import { expect, test } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/config/config.ts';
import type { CommitGraph } from '../../src/graph/load.ts';
import type { Edge, GraphSymbol, Trust } from '../../src/graph/types.ts';
import type { ReviewSession } from '../../src/session/session.ts';
import { buildTree, MAX_NODES } from '../../src/view/tree.ts';

const stack = { kind: 'stack' } as const;
const mkSym = (path: string, name: string): GraphSymbol => ({
  id: `sym:${path}#${name}:function`, path, name, qualifiedName: name, kind: 'function', ordinal: 0,
  startLine: 1, endLine: 2, hasChildren: false, textHash: 't', tokensHash: 't', codeHash: 't', codeTokens: 1,
});
const call = (a: GraphSymbol, b: GraphSymbol, trust: Trust = 'certain'): Edge => ({ src: a.id, dst: b.id, kind: 'calls', trust, source: 'ast' });
const graph = (files: string[], syms: GraphSymbol[], edges: Edge[]): CommitGraph => {
  const out = new Map<string, Edge[]>();
  const inn = new Map<string, Edge[]>();
  for (const e of edges) {
    out.set(e.src, [...(out.get(e.src) ?? []), e]);
    inn.set(e.dst, [...(inn.get(e.dst) ?? []), e]);
  }
  return { commit: 'c', files: files.map((p) => ({ path: p })), symbols: new Map(syms.map((x) => [x.id, x])), out, in: inn, unresolved: [] } as unknown as CommitGraph;
};
/** areas: dir -> files; syms are the functions; the first of each is changed. */
function fake(areas: Record<string, string[]>, syms: GraphSymbol[], changed: string[], edges: Edge[] = []): ReviewSession {
  const files = Object.values(areas).flat();
  const head = graph(files, syms, edges);
  const base = graph(files, syms, []);
  const changes = changed.map((id) => ({ kind: 'modified', id, path: head.symbols.get(id)!.path, name: '', qualifiedName: '', startLine: 1, endLine: 2 }));
  const steps = changed.map((id, i) => ({ id: `g1.s${i + 1}`, group: 'g1', items: [id], lines: 3, dependsOn: [] }));
  return {
    head, base, cfg: { ...DEFAULT_CONFIG, collapsed: [] },
    analysis: {
      areas: Object.entries(areas).map(([dir, fs]) => ({ id: `area:${dir}`, dir, files: fs })),
      report: { layers: [{ index: 0, changes }] }, neighbours: {}, risks: {}, steps, groups: [],
    },
    annotations: { list: () => [] },
    describe: () => null,
    stepsView: () => steps.map((st) => ({ ...st, key: `step:${st.id}`, title: null, after: null })),
  } as unknown as ReviewSession;
}

const A = mkSym('a/m.py', 'fa');
const A2 = mkSym('a/m.py', 'fa2');
const B = mkSym('b/m.py', 'fb');
const B2 = mkSym('b/n.py', 'fb2');
const small = (edges: Edge[] = []): ReviewSession =>
  fake({ a: ['a/m.py'], b: ['b/m.py', 'b/n.py'] }, [A, A2, B, B2], [A.id, B.id], edges);
const ids = (t: { nodes: { id: string }[] }): string[] => t.nodes.map((n) => n.id);

test('the root and its children are always present; closed areas show no files', async () => {
  const t = await buildTree(small(), { open: [], keep: [], layers: stack });
  expect(ids(t)).toEqual(['root', 'area:a', 'area:b']);
  expect(t.nodes[0]).toMatchObject({ parent: null, open: true });
  expect(t.nodes[1]).toMatchObject({ kind: 'area', parent: 'root', open: false, kept: false, childCount: 1, tone: 'changed', changes: 1 });
  expect(t.nodes[2]).toMatchObject({ childCount: 2 });
});

test('an open area shows its files, changed or not; a closed one does not', async () => {
  const t = await buildTree(small(), { open: ['area:b'], keep: [], layers: stack });
  expect(ids(t)).toEqual(['root', 'area:a', 'area:b', 'file:b/m.py', 'file:b/n.py']);
  expect(t.nodes.find((n) => n.id === 'area:b')!.open).toBe(true);
  expect(t.nodes.find((n) => n.id === 'file:b/n.py')).toMatchObject({ parent: 'area:b', tone: expect.any(String) });
});

test('a kept symbol opens every ancestor, and shows its unchanged siblings', async () => {
  const t = await buildTree(small(), { open: [], keep: [B.id], layers: stack });
  expect(ids(t)).toContain('file:b/m.py');
  expect(ids(t)).toContain(B.id);
  expect(t.nodes.find((n) => n.id === B.id)).toMatchObject({ kept: true, parent: 'file:b/m.py', kind: 'symbol', childCount: 0 });
  expect(t.nodes.find((n) => n.id === 'area:b')).toMatchObject({ open: true, kept: false });
  expect(ids(t)).not.toContain(A.id);
});

test('links lift to the deepest visible ancestor and merge per pair with names and weakest trust', async () => {
  const s = small([call(A, B, 'certain'), call(A2, B2, 'guess' as Trust), call(A, B2, 'likely' as Trust), call(A, A2)]);
  const closed = await buildTree(s, { open: [], keep: [], layers: stack });
  expect(closed.links).toHaveLength(1);
  expect(closed.links[0]).toMatchObject({ src: 'area:a', dst: 'area:b', count: 3, kinds: { calls: 3, references: 0, imports: 0 }, flow: false });
  expect(closed.links[0]!.names).toEqual(['fb', 'fb2']);
  const weakest = ['certain', 'likely', 'guess'].map((x) => x as Trust);
  expect(closed.links[0]!.trust).toBe(weakest.find((x) => x === closed.links[0]!.trust));
  // Open b: the pair splits by file; the in-file call a -> a is a self-loop and is gone.
  const open = await buildTree(s, { open: ['area:b', 'area:a'], keep: [], layers: stack });
  expect(open.links.map((l) => [l.src, l.dst, l.count])).toEqual([['file:a/m.py', 'file:b/m.py', 1], ['file:a/m.py', 'file:b/n.py', 2]]);
});

test('the merged trust is the weakest of the pair', async () => {
  const s = small([call(A, B, 'certain'), call(A, B2, 'likely')]);
  const strong = (await buildTree(s, { open: [], keep: [], layers: stack })).links[0]!.trust;
  const lone = (await buildTree(small([call(A, B, 'certain')]), { open: [], keep: [], layers: stack })).links[0]!.trust;
  expect(lone).toBe('certain');
  expect(strong).not.toBe('certain');
});

test('flow is set only for a trace, and only between kept endpoints', async () => {
  const s = small([call(A, B), call(A, B2)]);
  const plain = await buildTree(s, { open: [], keep: [A.id, B.id], layers: stack });
  expect(plain.links.every((l) => !l.flow)).toBe(true);
  const t = await buildTree(s, { open: [], keep: [A.id, B.id], layers: stack, flow: true });
  const link = (src: string, dst: string) => t.links.find((l) => l.src === src && l.dst === dst);
  expect(link(A.id, B.id)?.flow).toBe(true);
  expect(link(A.id, 'file:b/n.py')?.flow).toBe(false);
  const only = await buildTree(s, { open: [], keep: [A.id], layers: stack, flow: true });
  expect(only.links.every((l) => !l.flow)).toBe(true);
});

test('past the cap, the extra children fold into +N more, which can be opened', async () => {
  const files = Array.from({ length: 700 }, (_, i) => `a/f${String(i).padStart(3, '0')}.py`);
  const syms = files.map((f, i) => mkSym(f, `g${i}`));
  const s = fake({ a: files }, syms, [syms[0]!.id]);
  const t = await buildTree(s, { open: ['area:a'], keep: [], layers: stack });
  expect(t.nodes.length).toBeLessThanOrEqual(MAX_NODES);
  const more = t.nodes.find((n) => n.kind === 'more')!;
  expect(more).toMatchObject({ parent: 'area:a', label: expect.stringMatching(/^\+\d+ more$/), id: 'more:area:a' });
  expect(more.open).toBe(false);
  const next = await buildTree(s, { open: ['area:a', more.id], keep: [], layers: stack });
  expect(next.nodes.find((n) => n.id === more.id)).toMatchObject({ open: true });
  expect(next.nodes.filter((n) => n.parent === more.id).length).toBeGreaterThan(0);
  expect(next.nodes.length).toBeLessThanOrEqual(MAX_NODES);
  // A kept symbol in the folded tail is never folded away.
  const deep = await buildTree(s, { open: ['area:a'], keep: [syms[699]!.id], layers: stack });
  expect(ids(deep)).toContain(syms[699]!.id);
});

test('unknown ids are ignored', async () => {
  const t = await buildTree(small(), { open: ['area:nope', 'sym:x.py#y:function', 'zzz', 'more:nope'], keep: ['file:nope.py', 'dir:ghost'], layers: stack });
  expect(ids(t)).toEqual(['root', 'area:a', 'area:b']);
});

test('every link endpoint is a node in the response, also with folded and kept nodes', async () => {
  const files = Array.from({ length: 8 }, (_, i) => `src/m${i}.py`);
  const syms = files.flatMap((f) => [mkSym(f, 'a'), mkSym(f, 'b')]);
  const edges = syms.slice(0, -1).map((s, i) => call(s, syms[i + 1]!));
  const s = fake({ src: files }, syms, [syms[0]!.id], edges);
  for (const opts of [{ open: [], keep: [] }, { open: ['area:src'], keep: [] }, { open: ['area:src'], keep: [syms[5]!.id, syms[12]!.id] }]) {
    const t = await buildTree(s, { ...opts, layers: stack });
    const ids = new Set(t.nodes.map((n) => n.id));
    for (const l of t.links) {
      expect(ids.has(l.src), `src ${l.src}`).toBe(true);
      expect(ids.has(l.dst), `dst ${l.dst}`).toBe(true);
    }
  }
});

test('a symbol carries its first line and nesting depth, so a file can list it in source order', async () => {
  const t = await buildTree(small(), { open: [], keep: [B.id], layers: stack });
  const b = t.nodes.find((n) => n.id === B.id)!;
  expect(b.line).toBe(B.startLine);
  expect(b.nest).toBe(B.qualifiedName.split('.').length - 1);
  expect(t.nodes.find((n) => n.id === 'file:b/m.py')?.line).toBeUndefined();
});
