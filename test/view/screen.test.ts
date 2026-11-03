import { expect, test } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/config/config.ts';
import type { CommitGraph } from '../../src/graph/load.ts';
import type { Edge, GraphSymbol } from '../../src/graph/types.ts';
import type { ReviewSession } from '../../src/session/session.ts';
import { buildScreen, MAX_CARDS, screenForStep, type CardsScreen, type FocusScreen, type Screen } from '../../src/view/screen.ts';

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
  expect(one.headline.text).toBe('1 change across 1 file, in 1 step. Start with step 1 in m.py.');
  const none = cards(await buildScreen(fake({ ...sp, steps: [] }), 'area:a00', { layers: stack }));
  expect(none.headline.text).toBe('1 change across 1 file, in 0 steps.');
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

test('areas sharing one folder page with a more card', async () => {
  const s = fake(flat(12, 'svc/'));
  const root = cards(await buildScreen(s, 'root', { layers: stack }));
  expect(root.cards.map((c) => c.id)).toEqual(['dir:svc']);
  const p0 = cards(await buildScreen(s, 'dir:svc', { layers: stack }));
  expect(p0.cards).toHaveLength(MAX_CARDS);
  expect(p0.cards.at(-1)).toMatchObject({ kind: 'more', drill: true });
  expect(p0.page).toEqual({ index: 0, total: 2 });
  const p1 = cards(await buildScreen(s, 'dir:svc', { layers: stack, page: 1 }));
  expect(p1.cards.map((c) => c.kind)).toEqual(['area', 'area', 'area', 'area', 'area']);
  expect(p0.cards.filter((c) => c.kind === 'area').length + p1.cards.length).toBe(12);
  expect(p1.page).toEqual({ index: 1, total: 2 });
});

test('unchanged children fold into the unchanged list, sorted by label', async () => {
  const a = mkSym('a/m.py', 'f');
  const b = mkSym('b/m.py', 'g');
  const c = mkSym('c/m.py', 'h');
  const s = fake({ areas: { a: ['a/m.py'], b: ['b/m.py'], c: ['c/m.py'] }, syms: [a, b, c], changed: [b.id] });
  const r = cards(await buildScreen(s, 'root', { layers: stack }));
  expect(r.cards.map((x) => x.id)).toEqual(['area:b']);
  expect(r.unchanged.map((x) => [x.id, x.tone])).toEqual([['area:a', 'faded'], ['area:c', 'faded']]);
});

test('file shows its symbols; sym is a focus screen with callers and callees', async () => {
  const a = mkSym('m.py', 'a', 1);
  const b = mkSym('m.py', 'b', 5);
  const c = mkSym('m.py', 'c', 10);
  const other = mkSym('n.py', 'z', 1);
  const s = fake({
    areas: { '.': ['m.py', 'n.py'] }, syms: [a, b, c, other], changed: [a.id, b.id, c.id],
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
  expect(x.siblings.map((c2) => c2.id)).toEqual([a.id, c.id]);
  expect(x.focus.parts).toHaveLength(1);
  expect(x.crumbs.map((c2) => c2.id)).toEqual(['root', 'area:.', 'file:m.py', b.id]);
});

test('stubs point at the top-level card holding an outside target', async () => {
  const a = mkSym('x/m.py', 'a');
  const b = mkSym('y/m.py', 'b');
  const s = fake({ areas: { x: ['x/m.py'], y: ['y/m.py'] }, syms: [a, b], changed: [a.id], edges: [call(a, b), call(a, b)] });
  const r = cards(await buildScreen(s, 'file:x/m.py', { layers: stack }));
  expect(r.stubs).toEqual([{ from: a.id, to: 'area:y', label: 'y/', count: 2 }]);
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
  expect(screenForStep(s, 'g1.s1')).toEqual({ at: a.id, lit: [a.id] });
  expect(screenForStep(s, 'g1.s2')).toEqual({ at: 'root', lit: ['area:x', 'area:y'] });
  expect(screenForStep(s, 'g1.s3')).toEqual({ at: 'area:x', lit: ['file:x/m.py', 'file:x/n.py'] });
});

test('screenForStep resolves a removed symbol through the base', async () => {
  const keep = mkSym('m.py', 'keep');
  const gone = mkSym('m.py', 'gone', 5);
  const s = fake({ areas: { '.': ['m.py'] }, syms: [keep], changed: [], removed: [gone], steps: [{ items: [gone.id] }] });
  expect(screenForStep(s, 'g1.s1')).toEqual({ at: gone.id, lit: [gone.id] });
});

test('an unknown id throws', async () => {
  const s = fake(flat(2));
  for (const at of ['nope', 'area:zzz', 'file:zzz.py', 'sym:x#y:function', 'dir:zzz']) {
    await expect(buildScreen(s, at, { layers: stack })).rejects.toThrow('unknown screen');
  }
  expect(() => screenForStep(s, 'g9.s9')).toThrow('unknown step');
});
