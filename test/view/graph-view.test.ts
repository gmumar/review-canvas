import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/config/config.ts';
import type { CommitGraph } from '../../src/graph/load.ts';
import type { Edge, GraphSymbol } from '../../src/graph/types.ts';
import { openSession, type ReviewSession } from '../../src/session/session.ts';
import { buildView } from '../../src/view/graph-view.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

const offlineGh = async (): Promise<string> => { throw new Error('offline'); };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  delete process.env.REVIEW_CANVAS_HOME;
});

async function setup(): Promise<ReviewSession> {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-view-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
  cleanups.push(async () => { session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  return session;
}

const stack = { kind: 'stack' } as const;
const ONE = 'sym:f1.py#one:function';
const TWO = 'sym:f2.py#two:function';

test('areas holding changed nodes are expanded and changed symbols carry tone and layers', async () => {
  const v = buildView(await setup(), { expand: [], layers: stack });
  const area = v.nodes.find((n) => n.kind === 'area')!;
  expect(area.expanded).toBe(true);
  const one = v.nodes.find((n) => n.id === ONE)!;
  expect(one).toMatchObject({ kind: 'symbol', tone: 'changed', layers: [0], parent: 'file:f1.py' });
  expect(v.nodes.find((n) => n.id === TWO)!.layers).toEqual([1]);
  expect(v.truncated).toBe(false);
}, 60000);

test('layer mode limits which symbols are changed', async () => {
  const s = await setup();
  const one = buildView(s, { expand: [], layers: { kind: 'one', layer: 0 } });
  expect(one.nodes.find((n) => n.id === ONE)!.tone).toBe('changed');
  expect(one.nodes.some((n) => n.id === TWO && n.tone === 'changed')).toBe(false);
  const upTo = buildView(s, { expand: [], layers: { kind: 'upTo', layer: 1 } });
  expect(upTo.nodes.find((n) => n.id === TWO)!.tone).toBe('changed');
  expect(upTo.nodes.some((n) => n.id === 'sym:f3.py#three:function' && n.tone === 'changed')).toBe(false);
}, 60000);

test('edges are unique per triple and only join visible nodes', async () => {
  const v = buildView(await setup(), { expand: [], layers: stack });
  const ids = new Set(v.nodes.map((n) => n.id));
  const triples = v.edges.map((e) => `${e.src}\0${e.dst}\0${e.kind}`);
  expect(new Set(triples).size).toBe(triples.length);
  for (const e of v.edges) {
    expect(ids.has(e.src) && ids.has(e.dst)).toBe(true);
    expect(e.id).toBe(`${e.src}->${e.dst}:${e.kind}`);
  }
}, 60000);

// A hand-built session: only what buildView reads.
const mkSym = (path: string, name: string, line = 1): GraphSymbol => ({
  id: `sym:${path}#${name}:function`, path, name, qualifiedName: name, kind: 'function', ordinal: 0,
  startLine: line, endLine: line + 1, hasChildren: false, textHash: 't', tokensHash: 't', codeHash: 't', codeTokens: 1,
});
function fake(files: string[], syms: GraphSymbol[], changedIds: string[], edges: Edge[] = [], collapsed: string[] = [], areas?: Record<string, string[]>, labelRows: unknown[] = []): ReviewSession {
  const out = new Map<string, Edge[]>();
  for (const e of edges) out.set(e.src, [...(out.get(e.src) ?? []), e]);
  const head = { commit: 'c', files: files.map((p) => ({ path: p })), symbols: new Map(syms.map((x) => [x.id, x])), out, in: new Map(), unresolved: [] } as unknown as CommitGraph;
  const changes = changedIds.map((id) => ({ kind: 'modified', id, path: head.symbols.get(id)!.path, name: '', qualifiedName: '', startLine: 1, endLine: 2 }));
  return {
    head, cfg: { ...DEFAULT_CONFIG, collapsed },
    analysis: { areas: Object.entries(areas ?? { '.': files }).map(([dir, fs]) => ({ id: `area:${dir}`, dir, files: fs })), report: { layers: [{ index: 0, changes }] }, neighbours: {}, risks: {} },
    annotations: { list: () => labelRows }, describe: () => null,
  } as unknown as ReviewSession;
}

test('cap: 3000 faded files stay within 2000 elements, changed nodes survive', () => {
  const files = ['main.ts', ...Array.from({ length: 3000 }, (_, i) => `lib/f${i}.ts`)];
  const syms = [mkSym('main.ts', 'run'), ...files.slice(1).map((f) => mkSym(f, 'x'))];
  const edges: Edge[] = syms.slice(1).map((x) => ({ src: syms[0]!.id, dst: x.id, kind: 'calls', trust: 'certain', source: 'ast' }));
  const v = buildView(fake(files, syms, [syms[0]!.id], edges), { expand: ['area:.'], layers: stack });
  expect(v.nodes.length + v.edges.length).toBeLessThanOrEqual(2000);
  expect(v.truncated).toBe(true);
  expect(v.nodes.find((n) => n.id === syms[0]!.id)?.tone).toBe('changed');
});

test('edges roll up to the nearest visible ancestor with weakest trust and a count', () => {
  const a = mkSym('a/a.ts', 'a');
  const b1 = mkSym('b/x.ts', 'b1');
  const b2 = mkSym('b/y.ts', 'b2');
  const e = (dst: string, trust: Edge['trust']): Edge => ({ src: a.id, dst, kind: 'calls', trust, source: 'ast' });
  const s = fake(['a/a.ts', 'b/x.ts', 'b/y.ts'], [a, b1, b2], [a.id], [e(b1.id, 'certain'), e(b2.id, 'likely')], [], { a: ['a/a.ts'], b: ['b/x.ts', 'b/y.ts'] });
  const v = buildView(s, { expand: [], layers: stack });
  expect(v.edges).toEqual([{ id: `${a.id}->area:b:calls`, src: a.id, dst: 'area:b', kind: 'calls', trust: 'likely', count: 2 }]);
  const open = buildView(s, { expand: ['area:b'], layers: stack });
  expect(open.edges.map((x) => x.dst).sort()).toEqual(['file:b/x.ts', 'file:b/y.ts']);
});

test('a collapsed path shows as one generated/vendored file node', () => {
  const m = mkSym('main.ts', 'run');
  const s = fake(['main.ts', 'vendor/a.js', 'vendor/b.js'], [m], [m.id], [], ['**/vendor/**']);
  const v = buildView(s, { expand: ['area:.', 'file:vendor/a.js'], layers: stack });
  const node = v.nodes.find((n) => n.id === 'collapsed:area:.')!;
  expect(node).toMatchObject({ kind: 'file', label: '2 generated/vendored files', parent: 'area:.', expanded: false });
  expect(v.nodes.some((n) => n.id.startsWith('file:vendor'))).toBe(false);
});

test('edge labels show on symbol edges; rejected labels do not', () => {
  const a = mkSym('a.ts', 'a');
  const b = mkSym('b.ts', 'b');
  const c = mkSym('c.ts', 'c');
  const e = (dst: string, kind: Edge['kind']): Edge => ({ src: a.id, dst, kind, trust: 'certain', source: 'ast' });
  const rows = [
    { kind: 'edge-label', target: `edge:${a.id}->${b.id}`, text: 'parses input', status: 'active' },
    { kind: 'edge-label', target: `edge:${a.id}->${c.id}`, text: 'bad', status: 'rejected' },
  ];
  const s = fake(['a.ts', 'b.ts', 'c.ts'], [a, b, c], [a.id, b.id, c.id], [e(b.id, 'references'), e(c.id, 'calls')], [], undefined, rows);
  const v = buildView(s, { expand: [], layers: stack });
  expect(v.edges.find((x) => x.dst === b.id)!.label).toBe('parses input');
  expect(v.edges.find((x) => x.dst === c.id)!.label).toBeUndefined();
});
