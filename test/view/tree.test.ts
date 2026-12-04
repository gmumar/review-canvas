import { expect, test } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/config/config.ts';
import type { CommitGraph } from '../../src/graph/load.ts';
import type { Edge, GraphSymbol, Trust } from '../../src/graph/types.ts';
import type { ReviewSession } from '../../src/session/session.ts';
import { buildTree, MAX_NODES, OTHER_LAST, restSets } from '../../src/view/tree.ts';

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
  return { commit: 'c', files: files.map((p) => ({ path: p, status: 'parsed' })), symbols: new Map(syms.map((x) => [x.id, x])), out, in: inn, unresolved: [] } as unknown as CommitGraph;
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
      report: { layers: [{ index: 0, changes }] }, changed, neighbours: {}, risks: {}, steps, groups: [],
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
  // b/n.py has no change, so it is not counted.
  expect(t.nodes[2]).toMatchObject({ childCount: 1 });
});

test('an open area shows only its changed files; a closed one shows none', async () => {
  const t = await buildTree(small(), { open: ['area:b'], keep: [], layers: stack });
  // b/m.py is the only changed file in b, so it opens by itself.
  expect(ids(t)).toEqual(['root', 'area:a', 'area:b', 'file:b/m.py', B.id]);
  expect(t.nodes.find((n) => n.id === 'area:b')!.open).toBe(true);
});

test('unchanged folders and files are dropped, unless kept or linked to a change', async () => {
  const lone = mkSym('c/x.py', 'fc');
  const s = fake({ a: ['a/m.py'], b: ['b/m.py', 'b/n.py'], c: ['c/x.py'] }, [A, A2, B, B2, lone], [A.id]);
  const t = await buildTree(s, { open: [], keep: [], layers: stack });
  // area:a is the only card left, so it opens by itself, and so does its only file.
  expect(ids(t).slice(0, 3)).toEqual(['root', 'area:a', 'file:a/m.py']);
  expect(t.nodes[0]).toMatchObject({ childCount: 1 });
  // kept: it shows, and its path opens
  const kept = await buildTree(s, { open: [], keep: [lone.id], layers: stack });
  expect(ids(kept)).toContain('area:c');
  // linked to a changed symbol: it shows
  const linked = await buildTree(fake({ a: ['a/m.py'], b: ['b/m.py'], c: ['c/x.py'] }, [A, B, lone], [A.id], [call(A, lone)]), { open: [], keep: [], layers: stack });
  expect(ids(linked)).toEqual(['root', 'area:a', 'area:c']);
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
  // Open both: the pair splits by file. a has one file, which opens by itself, so a's ends are its functions.
  const open = await buildTree(s, { open: ['area:b', 'area:a'], keep: [], layers: stack });
  expect(open.links.map((l) => [l.src, l.dst, l.count]).sort()).toEqual([
    [A.id, A2.id, 1], [A.id, 'file:b/m.py', 1], [A.id, 'file:b/n.py', 1], [A2.id, 'file:b/n.py', 1],
  ].sort());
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
  const s = fake({ a: files }, syms, syms.map((x) => x.id));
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

test('a lone folder or file opens by itself, all the way down to what has a choice', async () => {
  const s = fake({ 'src/ui': ['src/ui/app.py', 'src/ui/form.py'] }, [mkSym('src/ui/app.py', 'app'), mkSym('src/ui/form.py', 'form')],
    ['sym:src/ui/app.py#app:function', 'sym:src/ui/form.py#form:function']);
  const t = await buildTree(s, { open: [], keep: [], layers: stack });
  expect(t.nodes.find((n) => n.id === 'area:src/ui')).toMatchObject({ open: true });
  // Two files: a real choice, so neither opens by itself.
  expect(t.nodes.filter((n) => n.kind === 'file').map((n) => [n.id, n.open])).toEqual([['file:src/ui/app.py', false], ['file:src/ui/form.py', false]]);
});

test('scope all shows unchanged folders and files too', async () => {
  const lone = mkSym('c/x.py', 'fc');
  const s = fake({ a: ['a/m.py'], c: ['c/x.py'] }, [A, lone], [A.id]);
  expect(ids(await buildTree(s, { open: [], keep: [], layers: stack }))).not.toContain('area:c');
  const all = await buildTree(s, { open: [], keep: [], layers: stack, scope: 'all' });
  expect(ids(all)).toEqual(['root', 'area:a', 'area:c']);
});

/** `small()` with a real a/m.py: line 1 import, 2 comment, 3-4 fa, 5 blank, 6 top-level call; base has the import and the call too. */
function withSource(head: string, base: string): ReviewSession {
  const s = small();
  s.head.files.splice(0, s.head.files.length, { path: 'a/m.py', blobSha: 'h1', status: 'parsed' } as never);
  s.base.files.splice(0, s.base.files.length, { path: 'a/m.py', blobSha: 'b1', status: 'parsed' } as never);
  for (const x of s.head.symbols.values()) if (x.path === 'a/m.py') { x.startLine = 3; x.endLine = 4; }
  for (const x of s.base.symbols.values()) if (x.path === 'a/m.py') { x.startLine = 3; x.endLine = 4; }
  const blobs: Record<string, string> = { h1: head, b1: base };
  (s as unknown as Record<string, unknown>).repo = {
    async *readBlobs(shas: string[]) { for (const sha of shas) yield { sha, content: Buffer.from(blobs[sha]!) }; },
  };
  return s;
}
const SRC = (tag: string): string => `import os${tag}\n# c\ndef fa():\n    pass\n\nrun()\n`;
const lines = (s: ReviewSession, added: number[], removed: number[]): void => {
  (s.analysis as unknown as Record<string, unknown>).changedLineNos = { 'a/m.py': added };
  (s.analysis as unknown as Record<string, unknown>).removedLineNos = { 'a/m.py': removed };
};
const rest = async (s: ReviewSession) => (await buildTree(s, { open: ['area:a', 'file:a/m.py'], keep: [], layers: stack })).nodes.filter((n) => n.id.startsWith('rest:'));

test('an open file always has an imports row and an other-lines row, split by where the change is', async () => {
  const s = withSource(SRC('2'), SRC(''));
  lines(s, [1, 2, 6], [1, 6]);
  expect(await rest(s)).toMatchObject([
    { id: 'rest:imports:a/m.py', label: 'imports', parent: 'file:a/m.py', kind: 'symbol', tone: 'changed', added: 1, removed: 1, line: 1, order: 1 },
    // The comment on line 2 changed too: it is not in a symbol or an import, so it counts as other.
    { id: 'rest:other:a/m.py', label: 'other lines', tone: 'changed', added: 2, removed: 1, order: OTHER_LAST },
  ]);
});

test('imports and other lines are faded when nothing changed in them', async () => {
  const s = withSource(SRC(''), SRC(''));
  lines(s, [3], []);
  expect(await rest(s)).toMatchObject([
    { id: 'rest:imports:a/m.py', tone: 'faded', changes: 0, added: 0, removed: 0 },
    { id: 'rest:other:a/m.py', tone: 'faded', changes: 0, order: OTHER_LAST },
  ]);
});

test('other lines show no line number and sit after every symbol', async () => {
  const s = withSource(SRC(''), SRC(''));
  lines(s, [], []);
  const r = (await rest(s)).find((n) => n.id === 'rest:other:a/m.py')!;
  expect(r.line).toBeUndefined();
  const t = await buildTree(s, { open: ['area:a', 'file:a/m.py'], keep: [], layers: stack });
  const kids = t.nodes.filter((n) => n.parent === 'file:a/m.py');
  expect(Math.max(...kids.map((n) => n.order ?? 0))).toBe(r.order);
  expect(kids.at(-1)!.id).toBe('rest:other:a/m.py');
});

test('no rows for a file in no supported language', async () => {
  const s = small();
  expect(await rest(s)).toEqual([]);
});

test('a file the indexer skipped (too large, binary) is never outlined', async () => {
  const s = withSource(SRC('2'), SRC(''));
  s.head.files[0] = { ...s.head.files[0]!, status: 'skipped' } as never;
  s.base.files[0] = { ...s.base.files[0]!, status: 'skipped' } as never;
  let read = 0;
  (s.repo as unknown as { readBlobs: unknown }).readBlobs = async function* () { read++; };
  await restSets(s, 'a/m.py', { added: [1], removed: [] });
  expect(read).toBe(0);
});
