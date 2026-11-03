import { isCollapsed } from '../config/config.ts';
import type { CommitGraph } from '../graph/load.ts';
import type { Trust } from '../graph/types.ts';
import type { ReviewSession } from '../session/session.ts';
import { symbolDiff } from './diff.ts';
import { byText, rollup, strongest, TRUST_RANK, type LayerMode, type Tone } from './graph-view.ts';

export const MAX_CARDS = 8;
const PER_PAGE = MAX_CARDS - 1; // room for the `more` card
const MAX_UNCHANGED = 40;
const MAX_STUBS = 6;

export type CardKind = 'dir' | 'area' | 'file' | 'symbol' | 'more';
export interface Card {
  id: string; kind: CardKind; label: string;
  desc?: { text: string; stale: boolean };
  tone: Tone; changes: number; steps: number; layers: number[];
  risk?: string;
  drill: boolean;
  start?: boolean;
  path?: string;
  plus?: number; minus?: number;
}
export interface ScreenLink { src: string; dst: string; count: number; trust: Trust; kind: 'calls' | 'references' | 'imports' }
export interface ScreenStub { from: string; to: string; label: string; count: number }
export interface Crumb { id: string; label: string }
export interface Headline { title: string | null; text: string }
export interface CardsScreen {
  kind: 'cards'; at: string; crumbs: Crumb[]; headline: Headline; cards: Card[]; unchanged: Card[];
  links: ScreenLink[]; stubs: ScreenStub[]; page: { index: number; total: number };
}
export interface Part { stepId: string | null; n: string; title: string | null; lines: number; range: { start: number; end: number } | null }
export interface FocusScreen {
  kind: 'focus'; at: string; crumbs: Crumb[]; headline: Headline; focus: Card & { parts: Part[] };
  callers: Card[]; callees: Card[]; siblings: Card[]; links: ScreenLink[];
}
export type Screen = CardsScreen | FocusScreen;

type EdgeKind = ScreenLink['kind'];
const KINDS: EdgeKind[] = ['calls', 'references', 'imports'];
const ROOT_LABEL = 'All changes';

type Node =
  | { kind: 'root' } | { kind: 'dir'; path: string } | { kind: 'area'; id: string }
  | { kind: 'file'; path: string } | { kind: 'sym'; id: string };

/** One thing a screen can show as a card: an area, file, symbol, or a group of those (a folder). */
interface Ent {
  id: string; kind: Exclude<CardKind, 'more'>; label: string;
  path: string; // where it sits, for grouping
  paths: string[]; pathSet: Set<string>; sym?: string;
}
const ent = (id: string, kind: Ent['kind'], label: string, path: string, paths: string[], sym?: string): Ent =>
  ({ id, kind, label, path, paths, pathSet: new Set(paths), ...(sym !== undefined ? { sym } : {}) });

const basename = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
/** `path` relative to `base` ('' = top), or null when it is not inside. */
const rel = (path: string, base: string): string | null =>
  base === '' ? path : path === base ? '' : path.startsWith(`${base}/`) ? path.slice(base.length + 1) : null;
const unknown = (): Error => new Error('unknown screen');

function makeModel(s: ReviewSession, layers: LayerMode) {
  const { head, base, cfg, analysis } = s;
  const R = rollup(s, layers);
  const selected = (i: number): boolean => layers.kind === 'stack' || (layers.kind === 'one' ? i === layers.layer : i <= layers.layer);

  // Changed things: head symbols, removed symbols (still in base), and non-code file items.
  const removed = new Map<string, { path: string; layers: number[] }>();
  const changedIds = new Set<string>(R.changedInfo.keys());
  const extraLayers = new Map<string, Set<number>>();
  const addExtra = (id: string, ls: number[]): void => { const set = extraLayers.get(id) ?? new Set(); ls.forEach((l) => set.add(l)); extraLayers.set(id, set); };
  const locOfChange = new Map<string, string>(); // changed id -> path
  for (const l of analysis.report.layers) {
    if (!selected(l.index)) continue;
    for (const c of l.changes) {
      if (c.kind !== 'removed' || head.symbols.has(c.id) || !base.symbols.has(c.id) || isCollapsed(c.path, cfg)) continue;
      const r = removed.get(c.id) ?? { path: c.path, layers: [] };
      r.layers.push(l.index);
      removed.set(c.id, r);
      changedIds.add(c.id);
    }
  }
  for (const g of analysis.groups) {
    for (const it of g.items) {
      if (it.kind !== 'file' || isCollapsed(it.path, cfg)) continue;
      const ls = it.layers.filter(selected);
      if (ls.length === 0) continue;
      changedIds.add(it.id);
      addExtra(it.id, ls);
    }
  }
  const removedByPath = new Map<string, string[]>();
  for (const [id, r] of removed) removedByPath.set(r.path, [...(removedByPath.get(r.path) ?? []), id]);

  /** Where a graph or item id lives. */
  const loc = (id: string): { path: string; sym?: string } | null => {
    if (id.startsWith('sym:')) { const x = head.symbols.get(id) ?? base.symbols.get(id); return x ? { path: x.path, sym: id } : null; }
    if (id.startsWith('file:')) return { path: id.slice(5) };
    return null;
  };

  const pathChanges = new Map<string, number>();
  for (const id of changedIds) { const l = loc(id); if (l) pathChanges.set(l.path, (pathChanges.get(l.path) ?? 0) + 1); }

  // Steps, in reading order.
  const steps = analysis.steps;
  const pathSteps = new Map<string, Set<number>>();
  const symSteps = new Map<string, Set<number>>();
  const addTo = (m: Map<string, Set<number>>, k: string, i: number): void => { (m.get(k) ?? m.set(k, new Set()).get(k)!).add(i); };
  steps.forEach((st, i) => {
    for (const item of st.items) {
      const l = loc(item);
      if (!l) continue;
      addTo(pathSteps, l.path, i);
      if (l.sym !== undefined) addTo(symSteps, l.sym, i);
    }
  });
  const stepTitles = new Map(s.stepsView().map((v) => [v.id, v.title]));

  const holds = (e: Ent, itemId: string): boolean => {
    const l = loc(itemId);
    if (!l) return false;
    return e.sym !== undefined ? l.sym === e.sym : e.pathSet.has(l.path);
  };

  const firstRisk = new Map<string, string>(); // path -> first risk text
  const symRisk = new Map<string, string>();
  for (const [id, sigs] of Object.entries(analysis.risks)) {
    const l = loc(id);
    if (!l || sigs.length === 0) continue;
    if (l.sym !== undefined) symRisk.set(l.sym, sigs[0]!.detail);
    if (!firstRisk.has(l.path)) firstRisk.set(l.path, sigs[0]!.detail);
  }

  interface Stats { tone: Tone; changes: number; steps: Set<number>; layers: number[] }
  const stats = (e: Ent): Stats => {
    let tone: Tone = 'faded';
    let changes = 0;
    const st = new Set<number>();
    const ls = new Set<number>();
    const addLayers = (id: string): void => {
      R.layersOf.get(id)?.forEach((l) => ls.add(l));
      extraLayers.get(id)?.forEach((l) => ls.add(l));
      removed.get(id)?.layers.forEach((l) => ls.add(l));
    };
    if (e.sym !== undefined) {
      changes = changedIds.has(e.sym) ? 1 : 0;
      tone = changes > 0 ? 'changed' : R.tone(e.sym);
      symSteps.get(e.sym)?.forEach((i) => st.add(i));
      addLayers(e.sym);
    } else {
      for (const p of e.paths) {
        const ch = pathChanges.get(p) ?? 0;
        changes += ch;
        tone = strongest(tone, ch > 0 ? 'changed' : R.tone(`file:${p}`));
        pathSteps.get(p)?.forEach((i) => st.add(i));
        addLayers(`file:${p}`);
        for (const id of removedByPath.get(p) ?? []) addLayers(id);
        for (const id of R.symbolsOf.get(p) ?? []) addLayers(id);
        if (changedIds.has(`file:${p}`)) addLayers(`file:${p}`);
      }
    }
    return { tone, changes, steps: st, layers: [...ls].sort((a, b) => a - b) };
  };
  const isChanged = (e: Ent): boolean => { const x = stats(e); return x.tone === 'changed' || x.changes > 0; };
  const firstStep = (e: Ent): number => Math.min(Infinity, ...stats(e).steps);
  /** Reading order of the steps (the first step touching each card), then label. */
  const byReading = (a: Ent, b: Ent): number => {
    const x = firstStep(a);
    const y = firstStep(b);
    return (x === y ? 0 : x < y ? -1 : 1) || byText(a.label, b.label) || byText(a.id, b.id);
  };

  const symLabel = (id: string): string => {
    const x = head.symbols.get(id) ?? base.symbols.get(id)!;
    return x.kind === 'function' || x.kind === 'method' ? `${x.qualifiedName}()` : x.qualifiedName;
  };
  const symEnt = (id: string): Ent => ent(id, 'symbol', symLabel(id), '', [(head.symbols.get(id) ?? base.symbols.get(id)!).path], id);

  const liveAreas = analysis.areas.filter((a) => (R.liveFiles.get(a.id) ?? []).length > 0);
  const areaDirOf = (a: { dir: string }): string => (a.dir === '.' ? '' : a.dir);
  const within = (path: string, dir: string): boolean => dir === '' || path === dir || path.startsWith(`${dir}/`);
  const allLive = new Set([...R.liveFiles.values()].flat());

  const parse = (at: string): Node => {
    if (at === 'root' || at === 'dir:.') return { kind: 'root' };
    const body = at.slice(at.indexOf(':') + 1);
    if (at.startsWith('dir:')) {
      const path = body.replace(/\/$/, '');
      return path !== '' && [...allLive].some((f) => f.startsWith(`${path}/`)) ? { kind: 'dir', path } : (() => { throw unknown(); })();
    }
    if (at.startsWith('area:')) return liveAreas.some((a) => a.id === at) ? { kind: 'area', id: at } : (() => { throw unknown(); })();
    if (at.startsWith('file:')) return allLive.has(body) ? { kind: 'file', path: body } : (() => { throw unknown(); })();
    if (at.startsWith('sym:')) {
      const x = head.symbols.get(at) ?? (removed.has(at) ? base.symbols.get(at) : undefined);
      return x && allLive.has(x.path) ? { kind: 'sym', id: at } : (() => { throw unknown(); })();
    }
    throw unknown();
  };
  const idOf = (n: Node): string =>
    n.kind === 'root' ? 'root' : n.kind === 'dir' ? `dir:${n.path}` : n.kind === 'area' ? n.id : n.kind === 'file' ? `file:${n.path}` : n.id;
  const nodeOfEnt = (e: Ent): Node =>
    e.kind === 'dir' ? { kind: 'dir', path: e.id.slice(4) } : e.kind === 'area' ? { kind: 'area', id: e.id }
      : e.kind === 'file' ? { kind: 'file', path: e.id.slice(5) } : { kind: 'sym', id: e.id };

  const areaEnt = (a: (typeof liveAreas)[number], baseDir: string): Ent => {
    const dir = areaDirOf(a);
    const r = rel(dir, baseDir);
    const label = a.dir === '.' ? '(top level)' : `${r === null || r === '' ? basename(dir) : r}/`;
    return ent(a.id, 'area', label, dir, R.liveFiles.get(a.id)!);
  };
  const fileEnt = (p: string): Ent => ent(`file:${p}`, 'file', basename(p), p, [p]);

  interface Layout {
    node: Node; base: string; ents: Ent[]; cards: Ent[]; unchanged: Ent[]; changed: Ent[];
    noun: [string, string];
  }
  const layoutMemo = new Map<string, Layout>();
  const layout = (node: Node): Layout => {
    const key = idOf(node);
    const hit = layoutMemo.get(key);
    if (hit) return hit;
    let baseDir = '';
    let ents: Ent[] = [];
    let noun: [string, string] = ['area', 'areas'];
    if (node.kind === 'root') ents = liveAreas.map((a) => areaEnt(a, ''));
    else if (node.kind === 'dir') {
      baseDir = node.path;
      ents = liveAreas.filter((a) => within(areaDirOf(a), node.path)).map((a) => areaEnt(a, node.path));
      for (const a of liveAreas) {
        if (within(areaDirOf(a), node.path)) continue;
        for (const f of R.liveFiles.get(a.id)!) if (f.startsWith(`${node.path}/`)) ents.push(fileEnt(f));
      }
    } else if (node.kind === 'area') {
      const a = liveAreas.find((x) => x.id === node.id)!;
      baseDir = areaDirOf(a);
      ents = R.liveFiles.get(a.id)!.map(fileEnt);
      noun = ['file', 'files'];
    } else if (node.kind === 'file') {
      const ids = [...(R.symbolsOf.get(node.path) ?? []), ...(removedByPath.get(node.path) ?? [])];
      ents = ids.map(symEnt);
      noun = ['function', 'functions'];
    } else throw new Error('a symbol has no card layout');

    const changed = ents.filter(isChanged);
    let cards = changed;
    let unchanged = ents.filter((e) => !changed.includes(e));
    if (node.kind !== 'file' && changed.length > MAX_CARDS) {
      const direct: Ent[] = [];
      const groups = new Map<string, Ent[]>();
      for (const e of changed) {
        const r = rel(e.path, baseDir) ?? e.path;
        const i = r.indexOf('/');
        if (i < 0) direct.push(e);
        else {
          const gp = baseDir === '' ? r.slice(0, i) : `${baseDir}/${r.slice(0, i)}`;
          (groups.get(gp) ?? groups.set(gp, []).get(gp)!).push(e);
        }
      }
      cards = [...direct, ...[...groups].map(([gp, members]) =>
        ent(`dir:${gp}`, 'dir', `${basename(gp)}/`, gp, members.flatMap((m) => m.paths)))];
      const grouped = (e: Ent): boolean => { const r = rel(e.path, baseDir) ?? e.path; return r.includes('/') && groups.has(baseDir === '' ? r.split('/')[0]! : `${baseDir}/${r.split('/')[0]}`); };
      unchanged = unchanged.filter((e) => !grouped(e));
    }
    cards = [...cards].sort(byReading);
    unchanged = [...unchanged].sort((a, b) => byText(a.label, b.label) || byText(a.id, b.id));
    const out = { node, base: baseDir, ents, cards, unchanged, changed, noun };
    layoutMemo.set(key, out);
    return out;
  };

  const pathsOfNode = (n: Node): { paths: Set<string>; sym?: string } => {
    if (n.kind === 'root') return { paths: allLive };
    if (n.kind === 'sym') return { paths: new Set([loc(n.id)!.path]), sym: n.id };
    return { paths: new Set(layout(n).ents.flatMap((e) => e.paths)) };
  };

  const crumbs = (target: Node): Crumb[] => {
    const out: Crumb[] = [{ id: 'root', label: ROOT_LABEL }];
    if (target.kind === 'root') return out;
    const want = pathsOfNode(target);
    const at = idOf(target);
    let node: Node = { kind: 'root' };
    for (let guard = 0; guard < 64; guard++) {
      const l = layout(node);
      const next = [...l.cards, ...l.unchanged].find((e) => e.id === at)
        ?? [...l.cards, ...l.unchanged].find((e) => (e.sym !== undefined ? e.sym === want.sym : [...want.paths].every((p) => e.pathSet.has(p))));
      if (!next) break;
      out.push({ id: next.id, label: next.label });
      if (next.id === at || next.kind === 'symbol') return out;
      node = nodeOfEnt(next);
    }
    out.push({ id: at, label: at.startsWith('sym:') ? symLabel(at) : at });
    return out;
  };

  const cardOf = (e: Ent, extra: Partial<Card> = {}): Card => {
    const st = stats(e);
    const d = s.describe(e.id);
    const risk = e.sym !== undefined ? symRisk.get(e.sym) : e.paths.map((p) => firstRisk.get(p)).find((x) => x !== undefined);
    const first = steps[0]?.items[0];
    return {
      id: e.id, kind: e.kind, label: e.label, ...(d ? { desc: { text: d.text, stale: d.stale } } : {}),
      tone: st.tone, changes: st.changes, steps: st.steps.size, layers: st.layers,
      ...(risk !== undefined ? { risk } : {}), drill: true,
      ...(first !== undefined && holds(e, first) ? { start: true } : {}),
      ...(e.sym !== undefined ? { path: e.paths[0]! } : {}), ...extra,
    };
  };

  /** Aggregated graph edges between the subtrees of `ents` (weakest trust, majority kind). */
  const linksAmong = (ents: Ent[], graphs: CommitGraph[]): ScreenLink[] => {
    const symIdx = new Map<string, number>();
    const pathIdx = new Map<string, number>();
    ents.forEach((e, i) => {
      if (e.sym !== undefined) { if (!symIdx.has(e.sym)) symIdx.set(e.sym, i); } else for (const p of e.paths) if (!pathIdx.has(p)) pathIdx.set(p, i);
    });
    const idxOf = (id: string): number | undefined => {
      const l = loc(id);
      if (!l) return undefined;
      return (l.sym !== undefined ? symIdx.get(l.sym) : undefined) ?? pathIdx.get(l.path);
    };
    interface Acc { i: number; j: number; counts: Record<EdgeKind, number>; trust: Trust }
    const acc = new Map<string, Acc>();
    for (const g of graphs) {
      for (const edges of g.out.values()) {
        for (const e of edges) {
          if (e.kind !== 'calls' && e.kind !== 'references' && e.kind !== 'imports') continue;
          const i = idxOf(e.src);
          const j = idxOf(e.dst);
          if (i === undefined || j === undefined || i === j) continue;
          const k = `${i}\0${j}`;
          let a = acc.get(k);
          if (!a) acc.set(k, a = { i, j, counts: { calls: 0, references: 0, imports: 0 }, trust: e.trust });
          a.counts[e.kind]++;
          if (TRUST_RANK[e.trust] < TRUST_RANK[a.trust]) a.trust = e.trust;
        }
      }
    }
    return [...acc.values()].map((a) => ({
      src: ents[a.i]!.id, dst: ents[a.j]!.id, count: a.counts.calls + a.counts.references + a.counts.imports, trust: a.trust,
      kind: KINDS.reduce((best, k) => (a.counts[k] > a.counts[best] ? k : best), 'calls' as EdgeKind),
    })).sort((x, y) => byText(x.src, y.src) || byText(x.dst, y.dst));
  };

  /** Edges from the shown cards to nodes outside the screen, grouped by the target's top-level card. */
  const stubsFor = (node: Node, shown: Ent[], scope: Set<string>): ScreenStub[] => {
    if (node.kind === 'root') return [];
    const rootLayout = layout({ kind: 'root' });
    const top = new Map<string, Ent>();
    for (const e of [...rootLayout.cards, ...rootLayout.unchanged]) for (const p of e.paths) if (!top.has(p)) top.set(p, e);
    const symIdx = new Map<string, number>();
    const pathIdx = new Map<string, number>();
    shown.forEach((e, i) => { if (e.sym !== undefined) symIdx.set(e.sym, i); else for (const p of e.paths) pathIdx.set(p, i); });
    const acc = new Map<string, ScreenStub>();
    for (const edges of head.out.values()) {
      for (const e of edges) {
        if (e.kind !== 'calls' && e.kind !== 'references' && e.kind !== 'imports') continue;
        const a = loc(e.src);
        const b = loc(e.dst);
        if (!a || !b || scope.has(b.path)) continue;
        const i = (a.sym !== undefined ? symIdx.get(a.sym) : undefined) ?? pathIdx.get(a.path);
        const t = top.get(b.path);
        if (i === undefined || !t) continue;
        const k = `${shown[i]!.id}\0${t.id}`;
        const cur = acc.get(k);
        if (cur) cur.count++;
        else acc.set(k, { from: shown[i]!.id, to: t.id, label: t.label, count: 1 });
      }
    }
    return [...acc.values()].sort((x, y) => y.count - x.count || byText(x.from, y.from) || byText(x.to, y.to)).slice(0, MAX_STUBS);
  };

  const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

  const diffCounts = async (id: string): Promise<{ plus: number; minus: number } | null> => {
    try {
      const d = await symbolDiff(s, id);
      return { plus: d.lines.filter((l) => l.kind === 'add').length, minus: d.lines.filter((l) => l.kind === 'del').length };
    } catch { return null; }
  };

  const titleOf = (node: Node): string | null => s.describe(node.kind === 'root' ? 'dir:.' : idOf(node))?.text ?? null;

  async function cardsScreen(node: Exclude<Node, { kind: 'sym' }>, pageIn: number): Promise<CardsScreen> {
    const L = layout(node);
    const n = L.cards.length;
    let total = 1;
    for (let rest = n; rest > MAX_CARDS; rest -= PER_PAGE) total++;
    const index = Math.min(Math.max(0, Math.floor(pageIn) || 0), total - 1);
    const start = index * PER_PAGE;
    const remaining = n - start;
    const shown = remaining <= MAX_CARDS ? L.cards.slice(start) : L.cards.slice(start, start + PER_PAGE);
    const hidden = remaining <= MAX_CARDS ? [] : L.cards.slice(start + PER_PAGE);

    const diffs = new Map<string, { plus: number; minus: number }>();
    if (node.kind === 'file') {
      await Promise.all(shown.filter((e) => e.sym !== undefined && changedIds.has(e.sym)).map(async (e) => {
        const d = await diffCounts(e.sym!);
        if (d) diffs.set(e.id, d);
      }));
    }
    const cards = shown.map((e) => cardOf(e, diffs.get(e.id) ?? {}));
    if (hidden.length > 0) {
      cards.push({
        id: `more:${idOf(node)}:${index + 1}`, kind: 'more', label: `${hidden.length} more`, tone: 'changed',
        changes: hidden.reduce((sum, e) => sum + stats(e).changes, 0), steps: new Set(hidden.flatMap((e) => [...stats(e).steps])).size,
        layers: [...new Set(hidden.flatMap((e) => stats(e).layers))].sort((a, b) => a - b), drill: true,
      });
    }

    const changes = L.changed.reduce((sum, e) => sum + stats(e).changes, 0);
    const stepSet = new Set(L.changed.flatMap((e) => [...stats(e).steps]));
    let text = `${plural(changes, 'change', 'changes')} across ${plural(L.changed.length, L.noun[0], L.noun[1])}, in ${plural(stepSet.size, 'step', 'steps')}.`;
    for (let i = 0; i < steps.length; i++) {
      const item = steps[i]!.items[0];
      const holder = item === undefined ? undefined : L.cards.find((e) => holds(e, item));
      if (holder) { text += ` Start with step ${i + 1} in ${holder.label}.`; break; }
    }

    const scope = new Set(L.ents.flatMap((e) => e.paths));
    return {
      kind: 'cards', at: idOf(node), crumbs: crumbs(node), headline: { title: titleOf(node), text },
      cards, unchanged: L.unchanged.slice(0, MAX_UNCHANGED).map((e) => cardOf(e)),
      links: linksAmong(shown, [head]), stubs: stubsFor(node, shown, scope), page: { index, total },
    };
  }

  async function focusScreen(node: Extract<Node, { kind: 'sym' }>): Promise<FocusScreen> {
    const id = node.id;
    const isRemoved = removed.has(id);
    const g = isRemoved ? base : head;
    const self = symEnt(id);
    const neighbours = (edges: { src: string; dst: string; kind: string }[], end: 'src' | 'dst'): Ent[] => {
      const ids = new Set<string>();
      for (const e of edges) if ((e.kind === 'calls' || e.kind === 'references') && e[end] !== id && g.symbols.has(e[end])) ids.add(e[end]);
      return [...ids].map(symEnt).sort(byReading);
    };
    const callers = neighbours(g.in.get(id) ?? [], 'src');
    const callees = neighbours(g.out.get(id) ?? [], 'dst');
    const path = self.paths[0]!;
    const siblings = layout({ kind: 'file', path }).ents.filter((e) => e.sym !== id);

    const d = changedIds.has(id) ? await diffCounts(id) : null;
    const st = stats(self);
    const sym = (head.symbols.get(id) ?? base.symbols.get(id))!;
    const own = steps.map((step, i) => ({ step, i })).filter(({ step }) => step.items.includes(id));
    const ranged = own.filter(({ step }) => step.range).sort((a, b) => a.step.range!.startLine - b.step.range!.startLine);
    const letter = (i: number): string => (i < 26 ? String.fromCharCode(97 + i) : String(i + 1));
    const parts: Part[] = ranged.length > 0
      ? ranged.map(({ step, i }, j) => ({
        stepId: step.id, n: `${i + 1}${letter(j)}`, title: stepTitles.get(step.id) ?? null, lines: step.lines,
        range: { start: step.range!.startLine, end: step.range!.endLine },
      }))
      : [{
        stepId: own[0]?.step.id ?? null, n: own[0] ? String(own[0].i + 1) : '', title: own[0] ? stepTitles.get(own[0].step.id) ?? null : null,
        lines: sym.endLine - sym.startLine + 1, range: null,
      }];

    let text: string;
    if (st.changes === 0) text = 'Not changed in this review. Shown for context.';
    else {
      const lines = d ? `${d.plus} added, ${d.minus} removed, ` : '';
      text = `${lines}in ${plural(st.steps.size, 'step', 'steps')}.`;
      if (own[0]) text += ` Start with step ${own[0].i + 1}.`;
    }
    const shown = [self, ...callers, ...callees, ...siblings];
    return {
      kind: 'focus', at: id, crumbs: crumbs(node), headline: { title: titleOf(node), text },
      focus: { ...cardOf(self, d ?? {}), parts },
      callers: callers.map((e) => cardOf(e)), callees: callees.map((e) => cardOf(e)), siblings: siblings.map((e) => cardOf(e)),
      links: linksAmong(shown, [g]),
    };
  }

  /** The deepest screen whose cards hold every item of a step, and those cards. */
  const targetOfStep = (items: string[]): { at: string; lit: string[] } => {
    const placed = items.filter((it) => loc(it) !== null && allLive.has(loc(it)!.path));
    if (placed.length === 0) return { at: 'root', lit: [] };
    let node: Node = { kind: 'root' };
    for (;;) {
      const cards = layout(node).cards;
      const hits = placed.map((it) => cards.find((c) => holds(c, it)));
      const lit = [...new Set(hits.filter((h): h is Ent => h !== undefined).map((h) => h.id))];
      const only = lit.length === 1 ? hits.find((h) => h !== undefined)! : undefined;
      if (only?.kind === 'symbol') return { at: only.id, lit: [only.id] };
      if (only && hits.every((h) => h !== undefined)) {
        const child = nodeOfEnt(only);
        if (child.kind !== 'sym' && layout(child).cards.length > 0 && placed.every((it) => layout(child).cards.some((c) => holds(c, it)))) { node = child; continue; }
      }
      return { at: idOf(node), lit };
    }
  };

  return {
    parse,
    cardsScreen, focusScreen,
    stepTarget: (stepId: string): { at: string; lit: string[] } => {
      const step = steps.find((x) => x.id === stepId) ?? steps.find((x, i) => s.stepsView()[i]?.key === stepId);
      if (!step) throw new Error('unknown step');
      return targetOfStep(step.items);
    },
    allStepTargets: (): Map<string, { at: string; lit: string[] }> => new Map(steps.map((st) => [st.id, targetOfStep(st.items)])),
  };
}

/** The screen at `at` (`root`, `dir:`, `area:`, `file:` or `sym:` id). Throws Error('unknown screen') for ids that do not exist. */
export async function buildScreen(s: ReviewSession, at: string, opts: { layers: LayerMode; page?: number }): Promise<Screen> {
  const m = makeModel(s, opts.layers);
  const node = m.parse(at);
  return node.kind === 'sym' ? m.focusScreen(node) : m.cardsScreen(node, opts.page ?? 0);
}

const STACK: LayerMode = { kind: 'stack' };

/** Where to take the reader for a step: the deepest screen holding all of its items, and the cards that hold them. */
export function screenForStep(s: ReviewSession, stepId: string): { at: string; lit: string[] } {
  return makeModel(s, STACK).stepTarget(stepId);
}

/** `screenForStep` for every step, sharing one model. Keyed by step id. */
export function screensForSteps(s: ReviewSession): Map<string, { at: string; lit: string[] }> {
  return makeModel(s, STACK).allStepTargets();
}
