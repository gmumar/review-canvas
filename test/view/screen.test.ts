import { expect, test, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/config/config.ts';
import type { CommitGraph } from '../../src/graph/load.ts';
import type { Edge, GraphSymbol } from '../../src/graph/types.ts';
import type { ReviewSession } from '../../src/session/session.ts';
import { buildScreen, MAX_CARDS, orderStepIndices, screenForStep, type CardsScreen, type FocusScreen, type Screen } from '../../src/view/screen.ts';

vi.mock('../../src/view/diff.ts', () => ({
  symbolDiff: async (_s: unknown, id: string) => {
    if (!id.includes('#a:')) throw new Error(`not found: ${id}`);
    return { lines: [{ kind: 'add' }, { kind: 'add' }, { kind: 'same' }, { kind: 'del' }] };
  },
}));

const stack = { kind: 'stack' } as const;
const mkSym = (path: string, name: string, line = 1, end = line + 1): GraphSymbol => ({
  id: `sym:${path}#${name}:function`, path, name, qualifiedName: name, kind: 'function', ordinal: 0,
  startLine: line, endLine: end, hasChildren: false, textHash: 't', tokensHash: 't', codeHash: 't', codeTokens: 1,
});
const call = (a: GraphSymbol, b: GraphSymbol): Edge => ({ src: a.id, dst: b.id, kind: 'calls', trust: 'certain', source: 'ast' });
const graph = (files: string[], syms: GraphSymbol[], edges: Edge[]): CommitGraph => {
  const out = new Map<string, Edge[]>();
  const inn = new Map<string, Edge[]>();
  for (const e of edges) {
    out.set(e.src, [...(out.get(e.src) ?? []), e]);
    inn.set(e.dst, [...(inn.get(e.dst) ?? []), e]);
  }
  return { commit: 'c', files: files.map((p) => ({ path: p })), symbols: new Map(syms.map((x) => [x.id, x])), out, in: inn, unresolved: [] } as unknown as CommitGraph;
};

interface Spec {
  areas: Record<string, string[]>; syms: GraphSymbol[]; changed: string[]; removed?: GraphSymbol[];
  edges?: Edge[]; steps?: { items: string[]; range?: { startLine: number; endLine: number }; lines?: number }[];
  descriptions?: Record<string, string>;
}
function fake(sp: Spec): ReviewSession {
  const files = Object.values(sp.areas).flat();
  const head = graph(files, sp.syms, sp.edges ?? []);
  const removed = sp.removed ?? [];
  const base = graph(files, [...sp.syms, ...removed], []);
  const changes = [
    ...sp.changed.map((id) => ({ kind: 'modified', id, path: head.symbols.get(id)!.path, name: '', qualifiedName: '', startLine: 1, endLine: 2 })),
    ...removed.map((r) => ({ kind: 'removed', id: r.id, path: r.path, name: r.name, qualifiedName: r.name, startLine: 1, endLine: 2 })),
  ];
  const steps = (sp.steps ?? sp.changed.map((id): NonNullable<Spec['steps']>[number] => ({ items: [id] }))).map((st, i) => ({
    id: `g1.s${i + 1}`, group: 'g1', items: st.items, lines: st.lines ?? 3, dependsOn: [], ...(st.range ? { range: st.range } : {}),
  }));
  return {
    head, base, cfg: { ...DEFAULT_CONFIG, collapsed: [] },
    analysis: {
      areas: Object.entries(sp.areas).map(([dir, fs]) => ({ id: `area:${dir}`, dir, files: fs })),
      report: { layers: [{ index: 0, changes }] }, neighbours: {}, risks: {}, steps, groups: [],
    },
    annotations: { list: () => [] },
    describe: (t: string) => (sp.descriptions?.[t] !== undefined ? { text: sp.descriptions[t]!, stale: false, author: 'agent' } : null),
    stepsView: () => steps.map((st) => ({ ...st, key: `step:${st.id}`, title: null, after: null })),
  } as unknown as ReviewSession;
}

/** n areas `a<i>` at the top level, one file and one changed function each. */
function flat(n: number, prefix = ''): Spec {
  const areas: Record<string, string[]> = {};
  const syms: GraphSymbol[] = [];
  for (let i = 0; i < n; i++) {
    const dir = `${prefix}a${String(i).padStart(2, '0')}`;
    areas[dir] = [`${dir}/m.py`];
    syms.push(mkSym(`${dir}/m.py`, `f${i}`));
  }
  return { areas, syms, changed: syms.map((x) => x.id) };
}
const cards = (s: Screen): CardsScreen => { expect(s.kind).toBe('cards'); return s as CardsScreen; };
const focus = (s: Screen): FocusScreen => { expect(s.kind).toBe('focus'); return s as FocusScreen; };

/** Walks every screen reachable from root; returns the screens seen. */
async function crawl(s: ReviewSession): Promise<Map<string, CardsScreen>> {
  const seen = new Map<string, CardsScreen>();
  const visit = async (at: string, page: number): Promise<void> => {
    const key = `${at}#${page}`;
    if (seen.has(key)) return;
    const scr = await buildScreen(s, at, { layers: stack, page });
    if (scr.kind !== 'cards') return;
    seen.set(key, scr);
    for (const c of scr.cards) {
      if (c.kind === 'more') await visit(scr.at, scr.page.index + 1);
      else await visit(c.id, 0);
    }
  };
  await visit('root', 0);
  return seen;
}

test('root with 3 changed areas shows 3 cards and says "3 areas"', async () => {
  const s = fake({ ...flat(3), descriptions: { 'dir:.': 'The whole thing' } });
  const r = cards(await buildScreen(s, 'root', { layers: stack }));
  expect(r.cards.map((c) => c.id)).toEqual(['area:a00', 'area:a01', 'area:a02']);
  expect(r.headline.title).toBe('The whole thing');
  expect(r.headline.text).toBe('3 changes across 3 areas, in 3 steps. Start with step 1 in a00/.');
  expect(r.cards[0]).toMatchObject({ kind: 'area', tone: 'changed', changes: 1, steps: 1, layers: [0], drill: true, start: true });
  expect(r.cards[1]!.start).toBeUndefined();
  expect(r.crumbs.map((c) => c.id)).toEqual(['root']);
  expect(r.page).toEqual({ index: 0, total: 1 });
});

test('singular wording and no start sentence when no step starts inside', async () => {
  const sp = flat(1);
  const one = cards(await buildScreen(fake(sp), 'area:a00', { layers: stack }));
  // One changed card only: the area screen is skipped and the file's screen is shown.
  expect(one.at).toBe('file:a00/m.py');
  expect(one.headline.text).toBe('1 change across 1 function, in 1 step. Start with step 1 in f0().');
  const none = cards(await buildScreen(fake({ ...sp, steps: [] }), 'area:a00', { layers: stack }));
  expect(none.headline.text).toBe('1 change across 1 function, in 0 steps.');
});

test('12 changed areas in different folders: no screen shows more than 8 changed cards, every area is reachable', async () => {
  const sp = flat(12);
  const screens = await crawl(fake(sp));
  for (const scr of screens.values()) expect(scr.cards.length).toBeLessThanOrEqual(MAX_CARDS);
  const reached = new Set([...screens.values()].flatMap((scr) => scr.cards.map((c) => c.id)));
  for (const dir of Object.keys(sp.areas)) expect(reached.has(`area:${dir}`)).toBe(true);
});

test('areas under two folders group into dir cards', async () => {
  const areas: Record<string, string[]> = {};
  const syms: GraphSymbol[] = [];
  for (const top of ['svc', 'web']) {
    for (let i = 0; i < 5; i++) {
      const dir = `${top}/p${i}`;
      areas[dir] = [`${dir}/m.py`];
      syms.push(mkSym(`${dir}/m.py`, `f${top}${i}`));
    }
  }
  const s = fake({ areas, syms, changed: syms.map((x) => x.id) });
  const r = cards(await buildScreen(s, 'root', { layers: stack }));
  expect(r.cards.map((c) => [c.id, c.kind, c.label, c.changes])).toEqual([['dir:svc', 'dir', 'svc/', 5], ['dir:web', 'dir', 'web/', 5]]);
  const d = cards(await buildScreen(s, 'dir:svc', { layers: stack }));
  expect(d.cards.map((c) => c.id)).toEqual(['area:svc/p0', 'area:svc/p1', 'area:svc/p2', 'area:svc/p3', 'area:svc/p4']);
  expect(d.crumbs.map((c) => c.id)).toEqual(['root', 'dir:svc']);
  expect(d.headline.text).toContain('5 areas');
});

test('areas sharing one folder: the root skips the one-card levels and pages the folder (ruling BE)', async () => {
  const s = fake(flat(12, 'svc/'));
  const p0 = cards(await buildScreen(s, 'root', { layers: stack }));
  expect(p0.at).toBe('dir:svc');
  expect(p0.crumbs).toEqual([{ id: 'root', label: 'All changes', skipped: true }, { id: 'dir:svc', label: 'svc/' }]);
  expect(p0.cards).toHaveLength(MAX_CARDS);
  expect(p0.cards.at(-1)).toMatchObject({ kind: 'more', id: 'more:dir:svc:1', drill: true });
  expect(p0.page).toEqual({ index: 0, total: 2 });
  const p1 = cards(await buildScreen(s, 'dir:svc', { layers: stack, page: 1 }));
  expect(p1.cards.map((c) => c.kind)).toEqual(['area', 'area', 'area', 'area', 'area']);
  expect(p0.cards.filter((c) => c.kind === 'area').length + p1.cards.length).toBe(12);
  expect(p1.page).toEqual({ index: 1, total: 2 });
});

test('a chain of one-card folders is skipped, and every skipped crumb is marked', async () => {
  const s = fake(flat(12, 'src/pkg/'));
  const r = cards(await buildScreen(s, 'root', { layers: stack }));
  expect(r.at).toBe('dir:src/pkg');
  expect(r.crumbs.map((c) => [c.id, c.skipped === true])).toEqual([['root', true], ['dir:src', true], ['dir:src/pkg', false]]);
  const down = cards(await buildScreen(s, 'area:src/pkg/a00', { layers: stack }));
  expect(down.crumbs.map((c) => [c.id, c.skipped === true])).toEqual([['root', true], ['dir:src', true], ['dir:src/pkg', false], ['area:src/pkg/a00', true], ['file:src/pkg/a00/m.py', false]]);
});

test('unchanged children fold into the unchanged list, sorted by label', async () => {
  const a = mkSym('a/m.py', 'f');
  const b = mkSym('b/m.py', 'g');
  const c = mkSym('c/m.py', 'h');
  const s = fake({ areas: { a: ['a/m.py'], b: ['b/m.py'], c: ['c/m.py'] }, syms: [a, b, c], changed: [b.id, c.id] });
  const r = cards(await buildScreen(s, 'root', { layers: stack }));
  expect(r.cards.map((x) => x.id)).toEqual(['area:b', 'area:c']);
  expect(r.unchanged.map((x) => [x.id, x.tone])).toEqual([['area:a', 'faded']]);
});

test('file shows its symbols; sym is a focus screen with callers and callees', async () => {
  const a = mkSym('m.py', 'a', 1);
  const b = mkSym('m.py', 'b', 5);
  const c = mkSym('m.py', 'c', 10);
  const other = mkSym('n.py', 'z', 1);
  const d = mkSym('m.py', 'd', 15);
  const s = fake({
    areas: { '.': ['m.py', 'n.py'] }, syms: [a, b, c, other, d], changed: [a.id, b.id, c.id],
    edges: [call(a, b), call(b, c), call(other, b)], descriptions: { [b.id]: 'does b' },
  });
  const f = cards(await buildScreen(s, 'file:m.py', { layers: stack }));
  expect(f.cards.map((x) => [x.id, x.label, x.kind, x.path])).toEqual([
    [a.id, 'a()', 'symbol', 'm.py'], [b.id, 'b()', 'symbol', 'm.py'], [c.id, 'c()', 'symbol', 'm.py'],
  ]);
  expect(f.headline.text).toContain('across 3 functions');
  expect(f.links.map((l) => [l.src, l.dst, l.count, l.kind])).toEqual([[a.id, b.id, 1, 'calls'], [b.id, c.id, 1, 'calls']]);
  const x = focus(await buildScreen(s, b.id, { layers: stack }));
  expect(x.focus).toMatchObject({ id: b.id, kind: 'symbol', label: 'b()' });
  expect(x.headline.title).toBe('does b');
  expect(x.callers.map((c2) => c2.id).sort()).toEqual([a.id, other.id].sort());
  expect(x.callees.map((c2) => c2.id)).toEqual([c.id]);
  // a and c are already shown as caller and callee, so only d is left under "Also in".
  expect(x.siblings.map((c2) => c2.id)).toEqual([d.id]);
  expect(x.moreSiblings).toBe(0);
  expect(x.focus.parts).toHaveLength(1);
  expect(x.crumbs.map((c2) => c2.id)).toEqual(['root', 'area:.', 'file:m.py', b.id]);
});

test('stubs point at the top-level card holding an outside target', async () => {
  const a = mkSym('x/m.py', 'a');
  const b = mkSym('y/m.py', 'b');
  const s = fake({ areas: { x: ['x/m.py'], y: ['y/m.py'] }, syms: [a, b], changed: [a.id], edges: [call(a, b), call(a, b)] });
  const r = cards(await buildScreen(s, 'file:x/m.py', { layers: stack }));
  // Both calls reach one function: the stub opens that function's screen.
  expect(r.stubs).toEqual([{ from: a.id, to: b.id, label: 'b()', count: 2 }]);
});

test('a stub into several functions of unchanged code points at their card, which can be opened (ruling BD)', async () => {
  const a = mkSym('x/m.py', 'a');
  const b = mkSym('y/m.py', 'b');
  const c = mkSym('y/m.py', 'c', 5);
  const s = fake({ areas: { x: ['x/m.py'], y: ['y/m.py'] }, syms: [a, b, c], changed: [a.id], edges: [call(a, b), call(a, c)] });
  const r = cards(await buildScreen(s, 'file:x/m.py', { layers: stack }));
  expect(r.stubs).toEqual([{ from: a.id, to: 'area:y', label: 'y/', count: 2 }]);
  const y = cards(await buildScreen(s, 'area:y', { layers: stack }));
  expect(y.cards).toEqual([]);
  expect(y.unchanged.map((u) => [u.id, u.drill])).toEqual([['file:y/m.py', true]]);
  const file = cards(await buildScreen(s, 'file:y/m.py', { layers: stack }));
  expect(file.unchanged.map((u) => u.id)).toEqual([b.id, c.id]);
  expect(focus(await buildScreen(s, b.id, { layers: stack })).headline.text).toBe('Not changed in this review. Shown for context.');
});

test('every stub of every reachable screen opens a screen', async () => {
  const sp = flat(4);
  const edges = [call(sp.syms[0]!, sp.syms[1]!), call(sp.syms[1]!, sp.syms[2]!), call(sp.syms[3]!, sp.syms[0]!)];
  const s = fake({ ...sp, changed: [sp.syms[0]!.id, sp.syms[3]!.id], edges });
  const screens = await crawl(s);
  for (const scr of screens.values()) for (const st of scr.stubs) await expect(buildScreen(s, st.to, { layers: stack })).resolves.toBeDefined();
});

test('a large symbol with sub-steps has numbered parts', async () => {
  const big = mkSym('m.py', 'big', 1, 100);
  const small = mkSym('m.py', 'small', 200);
  const s = fake({
    areas: { '.': ['m.py'] }, syms: [big, small], changed: [big.id, small.id],
    steps: [
      { items: [small.id] },
      { items: [big.id], range: { startLine: 51, endLine: 100 }, lines: 20 },
      { items: [big.id], range: { startLine: 1, endLine: 50 }, lines: 30 },
    ],
  });
  const x = focus(await buildScreen(s, big.id, { layers: stack }));
  expect(x.focus.parts.map((p) => [p.stepId, p.n, p.lines, p.range])).toEqual([
    ['g1.s3', '3a', 30, { start: 1, end: 50 }], ['g1.s2', '2b', 20, { start: 51, end: 100 }],
  ]);
  expect(x.focus.steps).toBe(2);
});

test('a removed symbol gives a focus screen without throwing', async () => {
  const keep = mkSym('m.py', 'keep', 1);
  const gone = mkSym('m.py', 'gone', 5);
  const s = fake({ areas: { '.': ['m.py'] }, syms: [keep], changed: [], removed: [gone], steps: [{ items: [gone.id] }] });
  const x = focus(await buildScreen(s, gone.id, { layers: stack }));
  expect(x.focus).toMatchObject({ id: gone.id, tone: 'changed', changes: 1 });
  expect(x.siblings.map((c) => c.id)).toEqual([keep.id]);
  const f = cards(await buildScreen(s, 'file:m.py', { layers: stack }));
  expect(f.cards.map((c) => c.id)).toEqual([gone.id]);
});

test('screenForStep: one symbol, two areas, two files of one area', async () => {
  const a = mkSym('x/m.py', 'a');
  const b = mkSym('y/m.py', 'b');
  const c = mkSym('x/n.py', 'c');
  const s = fake({
    areas: { x: ['x/m.py', 'x/n.py'], y: ['y/m.py'] }, syms: [a, b, c], changed: [a.id, b.id, c.id],
    steps: [{ items: [a.id] }, { items: [a.id, b.id] }, { items: [a.id, c.id] }],
  });
  expect(screenForStep(s, 'g1.s1')).toEqual({ at: a.id, page: 0, lit: [a.id] });
  expect(screenForStep(s, 'g1.s2')).toEqual({ at: 'root', page: 0, lit: ['area:x', 'area:y'] });
  expect(screenForStep(s, 'g1.s3')).toEqual({ at: 'area:x', page: 0, lit: ['file:x/m.py', 'file:x/n.py'] });
});

test('screenForStep resolves a removed symbol through the base', async () => {
  const keep = mkSym('m.py', 'keep');
  const gone = mkSym('m.py', 'gone', 5);
  const s = fake({ areas: { '.': ['m.py'] }, syms: [keep], changed: [], removed: [gone], steps: [{ items: [gone.id] }] });
  expect(screenForStep(s, 'g1.s1')).toEqual({ at: gone.id, page: 0, lit: [gone.id] });
});

test('an unknown id throws', async () => {
  const s = fake(flat(2));
  for (const at of ['nope', 'area:zzz', 'file:zzz.py', 'sym:x#y:function', 'dir:zzz']) {
    await expect(buildScreen(s, at, { layers: stack })).rejects.toThrow('unknown screen');
  }
  expect(() => screenForStep(s, 'g9.s9')).toThrow('unknown step');
});

test('a file with more than 8 changed symbols pages; plus/minus come from the diff', async () => {
  const syms = Array.from({ length: 10 }, (_, i) => mkSym('m.py', i === 0 ? 'a' : `s${i}`, i * 3 + 1));
  const s = fake({ areas: { '.': ['m.py'] }, syms, changed: syms.map((x) => x.id) });
  const p0 = cards(await buildScreen(s, 'file:m.py', { layers: stack }));
  expect(p0.cards).toHaveLength(MAX_CARDS);
  expect(p0.cards.at(-1)).toMatchObject({ kind: 'more', label: '3 more' });
  expect(p0.cards[0]).toMatchObject({ plus: 2, minus: 1, start: true });
  expect(p0.cards[1]!.plus).toBeUndefined();
  const p1 = cards(await buildScreen(s, 'file:m.py', { layers: stack, page: 1 }));
  expect(p1.cards).toHaveLength(3);
  expect(p1.cards.some((c) => c.start)).toBe(false);
  expect(p1.headline.text).toContain('on page 1.');
  const clamped = cards(await buildScreen(s, 'file:m.py', { layers: stack, page: 99 }));
  expect(clamped.page).toEqual({ index: 1, total: 2 });
});

test('focus callers and callees are all listed, changed first; siblings are capped', async () => {
  const target = mkSym('m.py', 'target', 1);
  const callers = Array.from({ length: 10 }, (_, i) => mkSym('c.py', `caller${String(i).padStart(2, '0')}`, i * 3 + 1));
  const sibs = Array.from({ length: 15 }, (_, i) => mkSym('m.py', `sib${String(i).padStart(2, '0')}`, 100 + i * 3));
  const s = fake({
    areas: { '.': ['m.py', 'c.py'] }, syms: [target, ...callers, ...sibs], changed: [target.id, callers[9]!.id, sibs[14]!.id],
    edges: callers.map((c) => call(c, target)),
  });
  const x = focus(await buildScreen(s, target.id, { layers: stack }));
  expect(x.callers).toHaveLength(10);
  expect(x.callers[0]!.id).toBe(callers[9]!.id);
  expect(x.callers[1]!.label).toBe('caller00()');
  expect(x.callees).toEqual([]);
  expect(x.siblings).toHaveLength(12);
  expect(x.siblings[0]!.id).toBe(sibs[14]!.id);
  expect(x.moreSiblings).toBe(3);
});

test('a folder with more than 8 subfolders groups, then pages; everything stays reachable', async () => {
  const sp = flat(0);
  for (let i = 0; i < 9; i++) {
    const dir = `svc/x${i}/p`;
    sp.areas[dir] = [`${dir}/m.py`];
    sp.syms.push(mkSym(`${dir}/m.py`, `f${i}`));
  }
  sp.changed = sp.syms.map((x) => x.id);
  const screens = await crawl(fake(sp));
  for (const scr of screens.values()) expect(scr.cards.length).toBeLessThanOrEqual(MAX_CARDS);
  // One-card levels are skipped, so a skipped card shows up as a crumb of the screen below it.
  const reached = new Set([...screens.values()].flatMap((scr) => [...scr.cards.map((c) => c.id), ...scr.crumbs.map((c) => c.id)]));
  for (const dir of Object.keys(sp.areas)) expect(reached.has(`area:${dir}`)).toBe(true);
  expect(reached.has('dir:svc')).toBe(true);
});

test('a removed file joins the area with the longest matching dir and is counted', async () => {
  const keep = mkSym('old/keep.py', 'keep');
  const gone = mkSym('old/sub/gone.py', 'gone');
  const s = fake({ areas: { '.': ['top.py'], old: ['old/keep.py'] }, syms: [keep], changed: [], removed: [gone], steps: [{ items: [gone.id] }] });
  const root = cards(await buildScreen(s, 'root', { layers: stack }));
  // Root, area, folder and file each hold one changed card, so the reader lands on the file.
  expect(root.at).toBe('file:old/sub/gone.py');
  expect(root.crumbs.map((c) => c.id)).toEqual(['root', 'area:old', 'dir:old/sub', 'file:old/sub/gone.py']);
  expect(root.cards.map((c) => [c.id, c.changes])).toEqual([[gone.id, 1]]);
  expect(root.headline.text).toBe('1 change across 1 function, in 1 step. Start with step 1 in gone().');
  expect(root.cards[0]!.path).toBe('old/sub/gone.py');
  expect(screenForStep(s, 'g1.s1')).toEqual({ at: gone.id, page: 0, lit: [gone.id] });
});

test('a removed file in no area shows at the root', async () => {
  const keep = mkSym('x/keep.py', 'keep');
  const gone = mkSym('zz/gone.py', 'gone');
  const s = fake({ areas: { x: ['x/keep.py'] }, syms: [keep], changed: [], removed: [gone], steps: [{ items: [gone.id] }] });
  const root = cards(await buildScreen(s, 'root', { layers: stack }));
  expect(root.at).toBe('file:zz/gone.py');
  expect(root.crumbs.map((c) => c.id)).toEqual(['root', 'dir:zz', 'file:zz/gone.py']);
  expect(root.cards.map((c) => [c.id, c.kind, c.changes])).toEqual([[gone.id, 'symbol', 1]]);
});

test('layers narrow what is changed; screenForStep follows', async () => {
  const s = fake(flat(3));
  const none = cards(await buildScreen(s, 'root', { layers: { kind: 'one', layer: 1 } }));
  expect(none.cards).toEqual([]);
  expect(none.unchanged).toHaveLength(3);
  expect(screenForStep(s, 'g1.s1', { kind: 'one', layer: 1 })).toEqual({ at: 'root', page: 0, lit: [] });
  expect(screenForStep(s, 'g1.s1', { kind: 'one', layer: 0 }).lit).toEqual(['sym:a00/m.py#f0:function']);
});

test('a dir card and its screen count the same changes, including files of outside areas', async () => {
  const sp = flat(0);
  for (const top of ['svc', 'web']) {
    for (let i = 0; i < 5; i++) {
      const dir = `${top}/p${i}`;
      sp.areas[dir] = [`${dir}/m.py`];
      sp.syms.push(mkSym(`${dir}/m.py`, `f${top}${i}`));
    }
  }
  const extra = mkSym('svc/extra.py', 'extra');
  sp.areas['.'] = ['svc/extra.py'];
  sp.syms.push(extra);
  sp.changed = sp.syms.map((x) => x.id);
  const s = fake(sp);
  const root = cards(await buildScreen(s, 'root', { layers: stack }));
  const svc = root.cards.find((c) => c.id === 'dir:svc')!;
  expect(svc.changes).toBe(6);
  const d = cards(await buildScreen(s, 'dir:svc', { layers: stack }));
  expect(d.headline.text.startsWith('6 changes')).toBe(true);
  expect(d.cards.map((c) => c.id)).toContain('file:svc/extra.py');
});

test('start flag and "Start with" come from the same card, with its page when elsewhere', async () => {
  const s = fake(flat(12, 'svc/'));
  const p0 = cards(await buildScreen(s, 'dir:svc', { layers: stack }));
  expect(p0.cards.filter((c) => c.start).map((c) => c.id)).toEqual(['area:svc/a00']);
  expect(p0.headline.text).toContain('Start with step 1 in a00/.');
  const p1 = cards(await buildScreen(s, 'dir:svc', { layers: stack, page: 1 }));
  expect(p1.cards.some((c) => c.start)).toBe(false);
  expect(p1.headline.text).toContain('Start with step 1 in a00/ on page 1.');
});

test('screenForStep reports the page holding the first lit card', async () => {
  const sp = flat(12, 'svc/');
  const items = [sp.syms[10]!.id];
  const s = fake({ ...sp, steps: [{ items }, { items: [sp.syms[0]!.id, sp.syms[10]!.id] }] });
  expect(screenForStep(s, 'g1.s1').at).toBe('sym:svc/a10/m.py#f10:function');
  const two = screenForStep(s, 'g1.s2');
  expect(two).toEqual({ at: 'dir:svc', page: 0, lit: ['area:svc/a00', 'area:svc/a10'] });
  const s2 = fake({ ...sp, steps: [...sp.syms.slice(0, 10).map((x) => ({ items: [x.id] })), { items: [sp.syms[10]!.id, sp.syms[11]!.id] }] });
  expect(screenForStep(s2, 'g1.s11')).toEqual({ at: 'dir:svc', page: 1, lit: ['area:svc/a10', 'area:svc/a11'] });
});

test('stubs point at the deepest screen outside the current one', async () => {
  const a = mkSym('x/a/m.py', 'a');
  const b = mkSym('x/b/m.py', 'b');
  const y = mkSym('y/m.py', 'y');
  const s = fake({
    areas: { 'x/a': ['x/a/m.py'], 'x/b': ['x/b/m.py'], y: ['y/m.py'] }, syms: [a, b, y], changed: [a.id], edges: [call(a, b), call(a, y), call(a, y)],
  });
  const r = cards(await buildScreen(s, 'file:x/a/m.py', { layers: stack }));
  expect(r.stubs).toEqual([
    { from: a.id, to: y.id, label: 'y()', count: 2 },
    { from: a.id, to: b.id, label: 'b()', count: 1 },
  ]);
});

test('parts ignore ranged steps that hold other items too', async () => {
  const big = mkSym('m.py', 'big', 1, 100);
  const other = mkSym('m.py', 'other', 200);
  const s = fake({
    areas: { '.': ['m.py'] }, syms: [big, other], changed: [big.id, other.id],
    steps: [{ items: [big.id, other.id], range: { startLine: 1, endLine: 10 } }, { items: [big.id], range: { startLine: 11, endLine: 100 }, lines: 9 }],
  });
  const x = focus(await buildScreen(s, big.id, { layers: stack }));
  expect(x.focus.parts.map((p) => [p.n, p.range])).toEqual([['2a', { start: 11, end: 100 }]]);
});

test('a crumb with no matching card gets the last path segment as its label', async () => {
  const s = fake(flat(3, 'svc/'));
  const d = cards(await buildScreen(s, 'dir:svc', { layers: stack }));
  expect(d.crumbs).toEqual([{ id: 'root', label: 'All changes' }, { id: 'dir:svc', label: 'svc/' }]);
});

test('root headline counts every step, the same number as the Start button, even steps no card holds', async () => {
  const sp = flat(3);
  const base = fake(sp);
  const stray = { id: 'g9.s1', group: 'g9', items: ['sym:gone/x.py#transient:function'], lines: 1, dependsOn: [] };
  const withStray = { ...base, analysis: { ...base.analysis, steps: [...base.analysis.steps, stray] } } as unknown as ReviewSession;
  const r = cards(await buildScreen(withStray, 'root', { layers: stack }));
  expect(r.headline.text).toContain('in 4 steps');
  expect(withStray.analysis.steps).toHaveLength(4);
  // A card still counts only the steps touching it.
  expect(r.cards.map((c) => c.steps)).toEqual([1, 1, 1]);
});

/** One area `svc` with `folders` sub-folders (one changed file each) and `loose` changed files directly in it. */
function looseSpec(folders: number, loose: number): Spec {
  const syms: GraphSymbol[] = [];
  const files: string[] = [];
  for (let i = 0; i < folders; i++) { const p = `svc/d${i}/m.py`; files.push(p); syms.push(mkSym(p, `d${i}`)); }
  for (let i = 0; i < loose; i++) { const p = `svc/f${String(i).padStart(2, '0')}.py`; files.push(p); syms.push(mkSym(p, `f${i}`)); }
  return { areas: { svc: files }, syms, changed: syms.map((x) => x.id) };
}

test('3 folders and 12 loose files give 4 cards; the files card opens a paged screen of the files', async () => {
  const s = fake(looseSpec(3, 12));
  const a = cards(await buildScreen(s, 'area:svc', { layers: stack }));
  expect(a.cards.map((c) => [c.id, c.kind])).toEqual([
    ['dir:svc/d0', 'dir'], ['dir:svc/d1', 'dir'], ['dir:svc/d2', 'dir'], ['files:svc', 'files'],
  ]);
  const files = a.cards.find((c) => c.kind === 'files')!;
  expect(files).toMatchObject({ id: 'files:svc', label: '12 files', desc: { text: 'in svc/', stale: false }, changes: 12, steps: 12, layers: [0], drill: true });

  const f = cards(await buildScreen(s, 'files:svc', { layers: stack }));
  expect(f.cards).toHaveLength(MAX_CARDS);
  expect(f.cards.slice(0, 7).every((c) => c.kind === 'file')).toBe(true);
  expect(f.cards[7]).toMatchObject({ kind: 'more', label: '5 more' });
  expect(f.page).toEqual({ index: 0, total: 2 });
  expect(f.crumbs.map((c) => c.label)).toEqual(['All changes', 'svc/', 'files']);
  expect(f.crumbs.map((c) => c.id)).toEqual(['root', 'area:svc', 'files:svc']);
  const p2 = cards(await buildScreen(s, 'files:svc', { layers: stack, page: 1 }));
  expect(p2.cards.map((c) => c.kind)).toEqual(['file', 'file', 'file', 'file', 'file']);
  await expect(buildScreen(s, 'files:nope', { layers: stack })).rejects.toThrow('unknown screen');
});

test('a step lights the files card; two loose files open the files screen', async () => {
  const sp = looseSpec(3, 12);
  const id = (path: string, name: string): string => mkSym(path, name).id;
  const s = fake({ ...sp, steps: [{ items: [id('svc/f00.py', 'f0'), id('svc/d0/m.py', 'd0')] }, { items: [id('svc/f00.py', 'f0'), id('svc/f01.py', 'f1')] }] });
  const mixed = screenForStep(s, 'g1.s1');
  expect(mixed.at).toBe('area:svc');
  expect(mixed.lit.sort()).toEqual(['dir:svc/d0', 'files:svc']);
  const both = screenForStep(s, 'g1.s2');
  expect(both.at).toBe('files:svc');
  expect(both.lit.sort()).toEqual(['file:svc/f00.py', 'file:svc/f01.py']);
});

test('few loose files stay as file cards; every sub-folder is still a card', async () => {
  const a = cards(await buildScreen(fake(looseSpec(3, 3)), 'area:svc', { layers: stack }));
  expect(a.cards.map((c) => c.kind)).toEqual(['dir', 'dir', 'dir', 'file', 'file', 'file']);
});

test('stub labels use the card label: the top-level area is "root files"', async () => {
  const main = mkSym('main.py', 'main');
  const more = mkSym('main.py', 'more', 5);
  const a = mkSym('svc/a.py', 'a');
  const s = fake({ areas: { '.': ['main.py'], svc: ['svc/a.py'] }, syms: [main, more, a], changed: [main.id, more.id, a.id], edges: [call(a, main), call(a, more)] });
  const r = cards(await buildScreen(s, 'area:svc', { layers: stack }));
  expect(r.stubs.map((x) => x.label)).toEqual(['root files']);
  const root = cards(await buildScreen(s, 'root', { layers: stack }));
  expect(root.cards.map((c) => c.label)).toContain('root files');
  expect(JSON.stringify([r, root])).not.toContain('top level');
});

test('an area at the folder itself: no files card, so no label can disagree with its screen', async () => {
  const sp = looseSpec(3, 12);
  const s = fake({ ...sp, areas: { svc: sp.areas.svc!.filter((p) => p.startsWith('svc/f')), 'svc/d0': ['svc/d0/m.py'], 'svc/d1': ['svc/d1/m.py'], 'svc/d2': ['svc/d2/m.py'] }, syms: sp.syms, changed: sp.changed });
  const d = cards(await buildScreen(s, 'dir:svc', { layers: stack }));
  expect(d.cards.some((c) => c.kind === 'files')).toBe(false);
  expect(d.cards.length).toBeLessThanOrEqual(MAX_CARDS);
});

test('cards carry the path they stand for, so highlighting can match by path (ruling BC)', async () => {
  const sp = flat(0);
  const files = ['svc/a/x.py', 'svc/a/y.py', 'svc/b/z.py', 'svc/c/z.py', 'top.py', 'top2.py'];
  for (const f of files) { sp.areas[f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '.'] = [...(sp.areas[f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '.'] ?? []), f]; sp.syms.push(mkSym(f, `f${sp.syms.length}`)); }
  sp.changed = sp.syms.map((x) => x.id);
  const s = fake(sp);
  const root = cards(await buildScreen(s, 'root', { layers: stack }));
  expect(Object.fromEntries(root.cards.map((c) => [c.id, c.path]))).toEqual({ 'area:.': '', 'area:svc/a': 'svc/a', 'area:svc/b': 'svc/b', 'area:svc/c': 'svc/c' });
  const a = cards(await buildScreen(s, 'area:svc/a', { layers: stack }));
  expect(Object.fromEntries(a.cards.map((c) => [c.id, c.path]))).toEqual({ 'file:svc/a/x.py': 'svc/a/x.py', 'file:svc/a/y.py': 'svc/a/y.py' });
  const f = cards(await buildScreen(s, 'file:svc/a/x.py', { layers: stack }));
  expect(f.cards[0]!.path).toBe('svc/a/x.py');
});

test('folder cards carry the folder path', async () => {
  const s = fake(looseSpec(3, 12));
  const a = cards(await buildScreen(s, 'area:svc', { layers: stack }));
  expect(Object.fromEntries(a.cards.map((c) => [c.id, c.path]))).toEqual({ 'dir:svc/d0': 'svc/d0', 'dir:svc/d1': 'svc/d1', 'dir:svc/d2': 'svc/d2', 'files:svc': 'svc' });
});

test('step numbers count the steps in the layer view, in the reading order (ruling BF)', async () => {
  const sp = flat(3);
  const [a, b, c] = sp.syms as [GraphSymbol, GraphSymbol, GraphSymbol];
  const s = fake({ ...sp, steps: [{ items: [a.id] }, { items: [b.id] }, { items: [c.id] }] });
  // Default order: a is step 1.
  expect(cards(await buildScreen(s, 'root', { layers: stack })).headline.text).toContain('Start with step 1 in a00/');
  // A reading order that reaches c's step, then a's: the card holding c is the start, and it is step 1.
  const order = ['g1.s3', 'g1.s1'];
  const r = cards(await buildScreen(s, 'root', { layers: stack, stepOrder: order }));
  expect(r.headline.text).toContain('in 3 steps. Start with step 1 in a02/');
  expect(r.cards.filter((x) => x.start).map((x) => x.id)).toEqual(['area:a02']);
  // g1.s2 was never reached by the order, so it goes last: b's card says step 3.
  const rb = focus(await buildScreen(s, b.id, { layers: stack, stepOrder: order }));
  expect(rb.headline.text).toContain('Start with step 3.');
  expect(rb.focus.parts[0]!.n).toBe('3');
  expect(focus(await buildScreen(s, a.id, { layers: stack, stepOrder: order })).headline.text).toContain('Start with step 2.');
});

test('with a layer view, steps outside it are not counted: the first in-view step is step 1', async () => {
  const x = mkSym('x/m.py', 'x');
  const y = mkSym('y/m.py', 'y');
  const base = fake({ areas: { x: ['x/m.py'], y: ['y/m.py'] }, syms: [x, y], changed: [], steps: [{ items: [x.id] }, { items: [y.id] }] });
  const s = {
    ...base,
    analysis: {
      ...base.analysis,
      report: { layers: [
        { index: 0, branch: 'feat-1', changes: [{ kind: 'modified', id: x.id, path: 'x/m.py', name: '', qualifiedName: '', startLine: 1, endLine: 2 }] },
        { index: 1, branch: 'feat-2', changes: [{ kind: 'modified', id: y.id, path: 'y/m.py', name: '', qualifiedName: '', startLine: 1, endLine: 2 }] },
      ] },
    },
  } as unknown as ReviewSession;
  const only1 = { kind: 'one', layer: 1 } as const;
  const r = focus(await buildScreen(s, y.id, { layers: only1 }));
  expect(r.headline.text).toContain('Start with step 1.');
  const root = cards(await buildScreen(s, 'root', { layers: only1 }));
  expect(root.headline.text).toContain('in 1 step. Start with step 1 in y().');
  expect(root.headline.text).not.toContain('step 2');
});

test('orderStepIndices ranks by first appearance and puts unreached steps last, in their own order', () => {
  const items = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  expect(orderStepIndices(items, null)).toBe(items);
  expect(orderStepIndices(items, ['c', 'a', 'c']).map((x) => x.id)).toEqual(['c', 'a', 'b', 'd']);
});

test('the root title falls back to the top branch and PR count', async () => {
  const base = fake(flat(3));
  const withBranches = (branches: string[]): ReviewSession => ({
    ...base, analysis: { ...base.analysis, report: { layers: branches.map((branch, index) => ({ index, branch, changes: [] })) } },
  }) as unknown as ReviewSession;
  expect(cards(await buildScreen(withBranches(['feat-1', 'feat-2', 'feat-3']), 'root', { layers: stack })).headline.title).toBe('feat-3 · 3 PRs');
  expect(cards(await buildScreen(withBranches(['feat-1']), 'root', { layers: stack })).headline.title).toBe('feat-1 · 1 PR');
  expect(cards(await buildScreen(base, 'root', { layers: stack })).headline.title).toBeNull();
  const described = fake({ ...flat(3), descriptions: { 'dir:.': 'The agent says' } });
  expect(cards(await buildScreen(described, 'root', { layers: stack })).headline.title).toBe('The agent says');
});

test('a removed function lists only neighbours that have a screen of their own', async () => {
  const live = mkSym('m.py', 'live', 5);
  const ghost = mkSym('m.py', 'ghost', 9); // only in the base, and not removed in the selected layers
  const gone = mkSym('m.py', 'gone', 13);
  const f = fake({ areas: { '.': ['m.py'] }, syms: [live], changed: [], removed: [gone] });
  const s = { ...f, base: graph(['m.py'], [live, ghost, gone], [call(gone, ghost), call(gone, live)]) } as unknown as ReviewSession;
  const x = focus(await buildScreen(s, gone.id, { layers: stack }));
  expect(x.callees.map((c) => c.id)).toEqual([live.id]);
  await expect(buildScreen(s, ghost.id, { layers: stack })).rejects.toThrow('unknown screen');
});

test('scope all: every child is a card, changed first, at most 12 per page; scope changes keeps the unchanged list', async () => {
  const sp = flat(20);
  const s = fake({ ...sp, changed: [sp.syms[3]!.id, sp.syms[7]!.id, sp.syms[15]!.id] });
  const onlyChanged = cards(await buildScreen(s, 'root', { layers: stack }));
  expect(onlyChanged.cards.map((c) => c.id)).toEqual(['area:a03', 'area:a07', 'area:a15']);
  expect(onlyChanged.unchanged).toHaveLength(17);

  const all = cards(await buildScreen(s, 'root', { layers: stack, scope: 'all' }));
  expect(all.unchanged).toEqual([]);
  expect(all.cards).toHaveLength(12); // 11 cards and a `more` card
  expect(all.cards.slice(0, 3).map((c) => [c.id, c.tone])).toEqual([['area:a03', 'changed'], ['area:a07', 'changed'], ['area:a15', 'changed']]);
  expect(all.cards[3]!.tone).not.toBe('changed');
  expect(all.cards[11]!.kind).toBe('more');
  expect(all.page).toEqual({ index: 0, total: 2 });
  const second = cards(await buildScreen(s, 'root', { layers: stack, scope: 'all', page: 1 }));
  expect(second.cards).toHaveLength(9);
  expect(new Set([...all.cards, ...second.cards].filter((c) => c.kind !== 'more').map((c) => c.id)).size).toBe(20);
});

test('cards carry the changed-line count of their subtree', async () => {
  const sp = flat(2);
  const s = fake(sp);
  (s.analysis as unknown as { changedLineNos: Record<string, number[]> }).changedLineNos = { 'a00/m.py': [1, 2], 'a01/m.py': [] };
  const r = cards(await buildScreen(s, 'root', { layers: stack }));
  expect(r.cards.find((c) => c.id === 'area:a00')?.lines).toBe(2);
  expect(r.cards.find((c) => c.id === 'area:a01')?.lines).toBeUndefined();
});

test('cards carry added and removed line counts separately', async () => {
  const sp = flat(2);
  const s = fake(sp);
  const a = s.analysis as unknown as { changedLineNos: Record<string, number[]>; removedLineNos: Record<string, number[]> };
  a.changedLineNos = { 'a00/m.py': [1, 2] };
  a.removedLineNos = { 'a00/m.py': [4, 5, 6], 'a01/m.py': [9] };
  const r = cards(await buildScreen(s, 'root', { layers: stack }));
  expect(r.cards.find((c) => c.id === 'area:a00')).toMatchObject({ added: 2, removed: 3 });
  expect(r.cards.find((c) => c.id === 'area:a01')).toMatchObject({ added: 0, removed: 1 });
});

test('line counts follow the layer mode: one layer, up to a layer, or the whole stack', async () => {
  const s = fake(flat(2));
  const a = s.analysis as unknown as { changedLineNos: Record<string, number[]>; removedLineNos: Record<string, number[]>; layerLineNos: unknown; report: { layers: { index: number }[] } };
  const first = a.report.layers[0] as unknown as { index: number; changes: unknown[] };
  a.report.layers = [first, { ...first, index: 1 }] as never;
  a.changedLineNos = { 'a00/m.py': [1, 2, 3, 4, 5] };
  a.removedLineNos = {};
  a.layerLineNos = {
    one: [{ changed: { 'a00/m.py': [1, 2] }, removed: {} }, { changed: { 'a00/m.py': [3, 4, 5] }, removed: { 'a00/m.py': [9] } }],
    upto: [{ changed: { 'a00/m.py': [1, 2] }, removed: {} }, { changed: { 'a00/m.py': [1, 2, 3, 4, 5] }, removed: { 'a00/m.py': [9] } }],
  };
  const added = async (layers: Parameters<typeof buildScreen>[2]['layers']): Promise<number | undefined> =>
    cards(await buildScreen(s, 'root', { layers })).cards.find((c) => c.id === 'area:a00')?.added;
  expect(await added({ kind: 'stack' })).toBe(5);
  expect(await added({ kind: 'one', layer: 0 })).toBe(2);
  expect(await added({ kind: 'one', layer: 1 })).toBe(3);
  expect(await added({ kind: 'upTo', layer: 0 })).toBe(2);
  expect(await added({ kind: 'upTo', layer: 1 })).toBe(5);
});
