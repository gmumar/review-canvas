import { isCollapsed } from '../config/config.ts';
import type { CommitGraph } from '../graph/load.ts';
import type { Edge, Trust } from '../graph/types.ts';
import type { ReviewSession } from '../session/session.ts';
import { symbolDiff } from './diff.ts';
import { byText, rollup, strongest, TRUST_RANK, type LayerMode, type Tone } from './graph-view.ts';

export const MAX_CARDS = 8;
/** Cards per screen when the screen shows everything, changed and unchanged. */
export const MAX_CARDS_ALL = 12;
/** 'changes': only changed children are cards; 'all': every child is a card, changed ones first. */
export type Scope = 'changes' | 'all';
const MAX_UNCHANGED = 40;
const MAX_STUBS = 6;
const MAX_SIBLINGS = 12;

export type CardKind = 'dir' | 'area' | 'files' | 'file' | 'symbol' | 'more';
export interface Card {
  id: string; kind: CardKind; label: string;
  desc?: { text: string; stale: boolean };
  tone: Tone; changes: number; steps: number; layers: number[];
  risk?: string;
  /** Lines the stack changed inside the card (head side; a removed function counts its old length). */
  lines?: number;
  /** Lines added or changed (new side) and removed or changed (old side) inside the card; set when either is above 0. */
  added?: number; removed?: number;
  drill: boolean;
  start?: boolean;
  path?: string;
  plus?: number; minus?: number;
}
export interface ScreenLink { src: string; dst: string; count: number; trust: Trust; kind: 'calls' | 'references' | 'imports' }
export interface ScreenStub { from: string; to: string; label: string; count: number }
/** `skipped`: this level has one changed card only, so opening it lands on the next level (Esc must not stop there). */
export interface Crumb { id: string; label: string; skipped?: boolean }
export interface Headline { title: string | null; text: string }
export interface CardsScreen {
  kind: 'cards'; at: string; crumbs: Crumb[]; headline: Headline; cards: Card[]; unchanged: Card[];
  links: ScreenLink[]; stubs: ScreenStub[]; page: { index: number; total: number };
}
export interface Part { stepId: string | null; n: string; title: string | null; lines: number; range: { start: number; end: number } | null }
export interface FocusScreen {
  kind: 'focus'; at: string; crumbs: Crumb[]; headline: Headline; focus: Card & { parts: Part[] };
  callers: Card[]; callees: Card[]; siblings: Card[]; links: ScreenLink[];
  /** How many more siblings exist beyond the capped list. Callers and callees are never capped. */
  moreSiblings: number;
}
export type Screen = CardsScreen | FocusScreen;

type EdgeKind = ScreenLink['kind'];
const KINDS: EdgeKind[] = ['calls', 'references', 'imports'];
const ROOT_LABEL = 'All changes';

export interface StepTarget { at: string; page: number; lit: string[] }

type Node =
  | { kind: 'root' } | { kind: 'dir'; path: string } | { kind: 'area'; id: string }
  | { kind: 'files'; dir: string } | { kind: 'file'; path: string } | { kind: 'sym'; id: string };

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
const last = (id: string): string => id.slice(id.indexOf(':') + 1).replace(/\/$/, '').split('/').pop() ?? id;
// One slot per page is kept for the `more` card.
const pageCount = (n: number, cap: number): number => { let total = 1; for (let rest = n; rest > cap; rest -= cap - 1) total++; return total; };
const pageOfIndex = (i: number, n: number, cap: number): number => Math.min(Math.floor(i / (cap - 1)), pageCount(n, cap) - 1);
const DEBUG = !!process.env.REVIEW_CANVAS_DEBUG;

/** Items sorted by where a reading order first reaches them (`order` is step ids, as the reading path lists them); steps it never reaches go last. Null keeps the given order. */
export function orderStepIndices<T extends { id: string }>(items: T[], order: string[] | null): T[] {
  if (order === null) return items;
  const rank = new Map<string, number>();
  for (const id of order) if (!rank.has(id)) rank.set(id, rank.size);
  return [...items].sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
}

export function makeModel(s: ReviewSession, layers: LayerMode, stepOrder: string[] | null = null, scope: Scope = 'changes') {
  const cap = scope === 'all' ? MAX_CARDS_ALL : MAX_CARDS;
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

  // Changed paths with no head file (removed files) join the area whose dir is their longest prefix, else the root.
  const areaDirOf = (a: { dir: string }): string => (a.dir === '.' ? '' : a.dir);
  const within = (path: string, dir: string): boolean => dir === '' || path === dir || path.startsWith(`${dir}/`);
  const liveSet = new Set([...R.liveFiles.values()].flat());
  const gone = new Set<string>();
  for (const r of removed.values()) if (!liveSet.has(r.path)) gone.add(r.path);
  for (const id of changedIds) if (id.startsWith('file:') && !liveSet.has(id.slice(5)) && !isCollapsed(id.slice(5), cfg)) gone.add(id.slice(5));
  const extraFiles = new Map<string, string[]>();
  const orphans: string[] = [];
  const byDirLength = [...analysis.areas].sort((a, b) => areaDirOf(b).length - areaDirOf(a).length);
  for (const p of [...gone].sort(byText)) {
    const best = byDirLength.find((a) => within(p, areaDirOf(a)));
    if (best) extraFiles.set(best.id, [...(extraFiles.get(best.id) ?? []), p]);
    else orphans.push(p);
  }
  const filesOf = (areaId: string): string[] => [...(R.liveFiles.get(areaId) ?? []), ...(extraFiles.get(areaId) ?? [])];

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
  // Steps in the layer view: all of them for the whole stack, else those with an item changed in a selected layer.
  const itemLayers = new Map<string, number[]>();
  for (const g of analysis.groups) for (const it of g.items) itemLayers.set(it.id, it.layers);
  const inView = (st: (typeof steps)[number]): boolean =>
    layers.kind === 'stack' || st.items.some((id) => changedIds.has(id) || (itemLayers.get(id) ?? []).some(selected));
  // The steps the reader walks: those in the layer view, in the selected reading order. Every step number on a screen counts in this list.
  const viewList = orderStepIndices(steps.map((st, i) => ({ id: st.id, i })).filter(({ i }) => inView(steps[i]!)), stepOrder).map((x) => x.i);
  const viewSteps = viewList.length;
  const numOf = new Map(viewList.map((i, n) => [i, n + 1]));
  const stepViews = s.stepsView();
  const stepTitles = new Map(stepViews.map((v) => [v.id, v.title]));
  const stepByKey = new Map(stepViews.map((v) => [v.key, v.id]));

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

  interface Stats { tone: Tone; changes: number; steps: Set<number>; layers: number[]; first: number }
  const statsMemo = new Map<Ent, Stats>();
  const stats = (e: Ent): Stats => {
    const hit = statsMemo.get(e);
    if (hit) return hit;
    const x = computeStats(e);
    statsMemo.set(e, x);
    return x;
  };
  const computeStats = (e: Ent): Stats => {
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
    return { tone, changes, steps: st, layers: [...ls].sort((a, b) => a - b), first: Math.min(Infinity, ...st) };
  };
  const isChanged = (e: Ent): boolean => { const x = stats(e); return x.tone === 'changed' || x.changes > 0; };
  const firstStep = (e: Ent): number => stats(e).first;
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

  const liveAreas = analysis.areas.filter((a) => filesOf(a.id).length > 0);
  const allLive = new Set([...liveSet, ...gone]);

  /** The live files sitting directly in `dir` ('' = top level). */
  const looseFiles = (dir: string): string[] =>
    [...allLive].filter((p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '') === (dir === '.' ? '' : dir)).sort(byText);

  /** Whether `id` is a function with a screen of its own (parse accepts it). */
  const hasScreen = (id: string): boolean => {
    const x = head.symbols.get(id) ?? (removed.has(id) ? base.symbols.get(id) : undefined);
    return x !== undefined && allLive.has(x.path);
  };

  const parse = (at: string): Node => {
    if (at === 'root' || at === 'dir:.') return { kind: 'root' };
    const body = at.slice(at.indexOf(':') + 1);
    if (at.startsWith('dir:')) {
      const path = body.replace(/\/$/, '');
      return path !== '' && [...allLive].some((f) => f.startsWith(`${path}/`)) ? { kind: 'dir', path } : (() => { throw unknown(); })();
    }
    if (at.startsWith('area:')) return liveAreas.some((a) => a.id === at) ? { kind: 'area', id: at } : (() => { throw unknown(); })();
    if (at.startsWith('files:')) return looseFiles(body).length > 0 ? { kind: 'files', dir: body } : (() => { throw unknown(); })();
    if (at.startsWith('file:')) return allLive.has(body) ? { kind: 'file', path: body } : (() => { throw unknown(); })();
    if (at.startsWith('sym:')) return hasScreen(at) ? { kind: 'sym', id: at } : (() => { throw unknown(); })();
    throw unknown();
  };
  const idOf = (n: Node): string =>
    n.kind === 'root' ? 'root' : n.kind === 'dir' ? `dir:${n.path}` : n.kind === 'area' ? n.id : n.kind === 'files' ? `files:${n.dir}`
      : n.kind === 'file' ? `file:${n.path}` : n.id;
  const nodeOfEnt = (e: Ent): Node =>
    e.kind === 'dir' ? { kind: 'dir', path: e.id.slice(4) } : e.kind === 'area' ? { kind: 'area', id: e.id }
      : e.kind === 'files' ? { kind: 'files', dir: e.id.slice(6) }
      : e.kind === 'file' ? { kind: 'file', path: e.id.slice(5) } : { kind: 'sym', id: e.id };

  const areaEnt = (a: (typeof liveAreas)[number], baseDir: string): Ent => {
    const dir = areaDirOf(a);
    const r = rel(dir, baseDir);
    const label = a.dir === '.' ? 'root files' : `${r === null || r === '' ? basename(dir) : r}/`;
    return ent(a.id, 'area', label, dir, filesOf(a.id));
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
    if (node.kind === 'root') ents = [...liveAreas.map((a) => areaEnt(a, '')), ...orphans.map(fileEnt)];
    else if (node.kind === 'dir') {
      baseDir = node.path;
      ents = liveAreas.filter((a) => within(areaDirOf(a), node.path)).map((a) => areaEnt(a, node.path));
      for (const a of liveAreas) {
        if (within(areaDirOf(a), node.path)) continue;
        for (const f of filesOf(a.id)) if (f.startsWith(`${node.path}/`)) ents.push(fileEnt(f));
      }
      for (const f of orphans) if (f.startsWith(`${node.path}/`)) ents.push(fileEnt(f));
    } else if (node.kind === 'area') {
      const a = liveAreas.find((x) => x.id === node.id)!;
      baseDir = areaDirOf(a);
      ents = filesOf(a.id).map(fileEnt);
      noun = ['file', 'files'];
    } else if (node.kind === 'files') {
      baseDir = node.dir === '.' ? '' : node.dir;
      ents = looseFiles(node.dir).map(fileEnt);
      noun = ['file', 'files'];
    } else if (node.kind === 'file') {
      const ids = [...(R.symbolsOf.get(node.path) ?? []), ...(removedByPath.get(node.path) ?? [])];
      ents = ids.map(symEnt);
      noun = ['function', 'functions'];
    } else throw new Error('a symbol has no card layout');

    const changed = ents.filter(isChanged);
    const changedSet = new Set(changed);
    // The entities that become cards: the changed ones, or everything when the screen shows all.
    const pool = scope === 'all' ? ents : changed;
    let cards = pool;
    let unchanged = scope === 'all' ? [] : ents.filter((e) => !changedSet.has(e));
    // Every subfolder is a card of its own; loose files only fold into one `N files` card past the cap.
    if (node.kind !== 'file' && node.kind !== 'files') {
      const direct: Ent[] = [];
      const groups = new Map<string, Ent[]>();
      for (const e of pool) {
        const r = rel(e.path, baseDir) ?? e.path;
        const i = r.indexOf('/');
        // Areas are folders already: they only fold into a parent folder card past the cap.
        if (i < 0 || (e.kind === 'area' && pool.length <= cap)) direct.push(e);
        else {
          const gp = baseDir === '' ? r.slice(0, i) : `${baseDir}/${r.slice(0, i)}`;
          (groups.get(gp) ?? groups.set(gp, []).get(gp)!).push(e);
        }
      }
      // Loose files (not areas) collapse into one card once folders are cards too.
      // Not when an area sits at this very folder: `files:<dir>` would then list that area's files too.
      const areaHere = ents.some((e) => e.kind === 'area' && e.path === baseDir);
      const loose = groups.size > 0 && !areaHere && pool.length > cap ? direct.filter((e) => e.kind === 'file') : [];
      const looseDir = baseDir === '' ? '.' : baseDir;
      const folders = [...groups].map(([gp]) =>
        ent(`dir:${gp}`, 'dir', `${basename(gp)}/`, gp, ents.flatMap((m) => m.paths).filter((q) => within(q, gp))));
      cards = [
        ...(loose.length > 1 ? direct.filter((e) => !loose.includes(e)) : direct), ...folders,
        ...(loose.length > 1 ? [ent(`files:${looseDir}`, 'files', `${loose.length} files`, baseDir, loose.flatMap((e) => e.paths))] : []),
      ];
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

  /** The one changed card that opening `node` leads straight into, when there is just that one (and it is not a function). */
  const soleCard = (node: Node): Ent | null => {
    if (node.kind === 'sym' || node.kind === 'file') return null;
    const { cards } = layout(node);
    return cards.length === 1 && cards[0]!.kind !== 'symbol' ? cards[0]! : null;
  };
  /** A screen with one changed card is never shown: the reader lands on the next level (the crumbs keep the skipped ones). */
  const descend = (node: Node): Node => {
    for (let guard = 0; guard < 64; guard++) {
      const only = soleCard(node);
      if (only === null) return node;
      node = nodeOfEnt(only);
    }
    return node;
  };

  const crumbs = (target: Node): Crumb[] => {
    const out: Crumb[] = [{ id: 'root', label: ROOT_LABEL }];
    if (soleCard({ kind: 'root' }) !== null) out[0]!.skipped = true;
    if (target.kind === 'root') return out;
    const want = pathsOfNode(target);
    const at = idOf(target);
    let node: Node = { kind: 'root' };
    for (let guard = 0; guard < 64; guard++) {
      const l = layout(node);
      const next = [...l.cards, ...l.unchanged].find((e) => e.id === at)
        ?? [...l.cards, ...l.unchanged].find((e) => (e.sym !== undefined ? e.sym === want.sym : [...want.paths].every((p) => e.pathSet.has(p))));
      if (!next) break;
      const crumb: Crumb = { id: next.id, label: next.kind === 'files' ? 'files' : next.label };
      out.push(crumb);
      if (next.id === at || next.kind === 'symbol') return out;
      node = nodeOfEnt(next);
      if (soleCard(node) !== null) crumb.skipped = true;
    }
    out.push({ id: at, label: at.startsWith('sym:') ? symLabel(at) : at.startsWith('files:') ? 'files' : at.startsWith('file:') ? last(at) : `${last(at)}/` });
    return out;
  };

  // Pick the line numbers that match the layer mode. Symbol ranges are the head symbol's (final head), so in `one:n` and
  // `upto:n` a symbol count is exact only when n is the last layer; file and folder counts are exact.
  const perLayer = analysis.layerLineNos;
  const pos = layers.kind === 'stack' ? -1 : analysis.report.layers.findIndex((l) => l.index === layers.layer);
  const picked = perLayer && pos >= 0 ? (layers.kind === 'one' ? perLayer.one : perLayer.upto)[pos] : undefined;
  const lineNos: Record<string, number[]> = picked?.changed ?? analysis.changedLineNos ?? {};
  const goneNos: Record<string, number[]> = picked?.removed ?? analysis.removedLineNos ?? {};
  const countIn = (nos: number[] | undefined, from: number, to: number): number => (nos ?? []).filter((n) => n >= from && n <= to).length;
  /** Added (new side) and removed (old side) lines inside an entity: a symbol counts its own range on each side. */
  const addRemoveOf = (e: Ent): { added: number; removed: number } => {
    if (e.sym !== undefined) {
      const h = head.symbols.get(e.sym); const b = base.symbols.get(e.sym);
      return {
        added: h ? countIn(lineNos[h.path], h.startLine, h.endLine) : 0,
        removed: b ? (h ? countIn(goneNos[b.path], b.startLine, b.endLine) : b.endLine - b.startLine + 1) : 0,
      };
    }
    return { added: e.paths.reduce((n, p) => n + (lineNos[p]?.length ?? 0), 0), removed: e.paths.reduce((n, p) => n + (goneNos[p]?.length ?? 0), 0) };
  };
  const linesOf = (e: Ent): number => {
    if (e.sym !== undefined) {
      const h = head.symbols.get(e.sym);
      if (h) return (lineNos[h.path] ?? []).filter((n) => n >= h.startLine && n <= h.endLine).length;
      const b = base.symbols.get(e.sym);
      return b ? b.endLine - b.startLine + 1 : 0;
    }
    return e.paths.reduce((n, p) => n + (lineNos[p]?.length ?? 0), 0);
  };

  const cardOf = (e: Ent, extra: Partial<Card> = {}): Card => {
    const st = stats(e);
    const lines = linesOf(e);
    const ar = addRemoveOf(e);
    const d = s.describe(e.id);
    const risk = e.sym !== undefined ? symRisk.get(e.sym) : e.paths.map((p) => firstRisk.get(p)).find((x) => x !== undefined);
    return {
      id: e.id, kind: e.kind, label: e.label,
      ...(e.kind === 'files' ? { desc: { text: `in ${e.path === '' ? '.' : e.path}/`, stale: false } } : d ? { desc: { text: d.text, stale: d.stale } } : {}),
      tone: st.tone, changes: st.changes, steps: st.steps.size, layers: st.layers,
      ...(risk !== undefined ? { risk } : {}), ...(lines > 0 ? { lines } : {}), ...(ar.added + ar.removed > 0 ? ar : {}), drill: true,
      // Where the card sits (the folder, area folder or file; '' = loose top-level files), so highlighting can match by path.
      path: e.sym !== undefined ? e.paths[0]! : e.path, ...extra,
    };
  };

  /** Calls every calls, references or imports edge of `graphs`; with `withRemoved`, also the base edges that touch a removed symbol. */
  const walkEdges = (graphs: CommitGraph[], withRemoved: boolean, fn: (e: Edge & { kind: EdgeKind }) => void): void => {
    // Removed symbols only exist in base: take the base edges that touch one.
    const sources: [CommitGraph, (src: string, dst: string) => boolean][] = graphs.map((g) => [g, () => true]);
    if (withRemoved && removed.size > 0) sources.push([base, (a, b) => removed.has(a) || removed.has(b)]);
    for (const [g, keep] of sources) {
      for (const edges of g.out.values()) {
        for (const e of edges) {
          if (e.kind !== 'calls' && e.kind !== 'references' && e.kind !== 'imports') continue;
          if (!keep(e.src, e.dst)) continue;
          fn(e as Edge & { kind: EdgeKind });
        }
      }
    }
  };

  /** Aggregated graph edges between the subtrees of `ents` (weakest trust, majority kind). */
  const linksAmong = (ents: Ent[], graphs: CommitGraph[], withRemoved = false): ScreenLink[] => {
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
    walkEdges(graphs, withRemoved, (e) => {
      const i = idxOf(e.src);
      const j = idxOf(e.dst);
      if (i === undefined || j === undefined || i === j) return;
      const k = `${i}\0${j}`;
      let a = acc.get(k);
      if (!a) acc.set(k, a = { i, j, counts: { calls: 0, references: 0, imports: 0 }, trust: e.trust });
      a.counts[e.kind]++;
      if (TRUST_RANK[e.trust] < TRUST_RANK[a.trust]) a.trust = e.trust;
    });
    return [...acc.values()].map((a) => ({
      src: ents[a.i]!.id, dst: ents[a.j]!.id, count: a.counts.calls + a.counts.references + a.counts.imports, trust: a.trust,
      kind: KINDS.reduce((best, k) => (a.counts[k] > a.counts[best] ? k : best), 'calls' as EdgeKind),
    })).sort((x, y) => byText(x.src, y.src) || byText(x.dst, y.dst));
  };

  /** The entities from the root down to the one holding `path` (stops at the file). */
  const chainMemo = new Map<string, Ent[]>();
  const chainOf = (path: string): Ent[] => {
    const hit = chainMemo.get(path);
    if (hit) return hit;
    const out: Ent[] = [];
    let node: Node = { kind: 'root' };
    for (let guard = 0; guard < 64; guard++) {
      const l = layout(node);
      const e = [...l.cards, ...l.unchanged].find((x) => x.sym === undefined && x.pathSet.has(path));
      if (!e) break;
      out.push(e);
      if (e.kind === 'file') break;
      node = nodeOfEnt(e);
    }
    chainMemo.set(path, out);
    return out;
  };

  /** Edges from the shown cards to nodes outside the screen. The target is the deepest screen outside this one that holds it: the child of the lowest common ancestor, on the target's side. */
  const stubsFor = (node: Node, shown: Ent[], scope: Set<string>, mine: string[]): ScreenStub[] => {
    if (node.kind === 'root') return [];
    const symIdx = new Map<string, number>();
    const pathIdx = new Map<string, number>();
    shown.forEach((e, i) => { if (e.sym !== undefined) symIdx.set(e.sym, i); else for (const p of e.paths) pathIdx.set(p, i); });
    const acc = new Map<string, ScreenStub>();
    const targets = new Map<string, Set<string | undefined>>(); // per stub: the functions it points at
    for (const edges of head.out.values()) {
      for (const e of edges) {
        if (e.kind !== 'calls' && e.kind !== 'references' && e.kind !== 'imports') continue;
        const a = loc(e.src);
        const b = loc(e.dst);
        if (!a || !b || scope.has(b.path)) continue;
        const i = (a.sym !== undefined ? symIdx.get(a.sym) : undefined) ?? pathIdx.get(a.path);
        if (i === undefined) continue;
        const chain = chainOf(b.path);
        let m = 0;
        while (m < mine.length && m < chain.length && chain[m]!.id === mine[m]) m++;
        const t = chain[m];
        if (!t || mine.includes(t.id)) continue;
        const k = `${shown[i]!.id}\0${t.id}`;
        const cur = acc.get(k);
        if (cur) cur.count++;
        else acc.set(k, { from: shown[i]!.id, to: t.id, label: t.label, count: 1 });
        (targets.get(k) ?? targets.set(k, new Set()).get(k)!).add(b.sym);
      }
    }
    // A stub that points at a single function goes straight to that function's screen.
    for (const [k, st] of acc) {
      const only = [...targets.get(k)!];
      if (only.length === 1 && only[0] !== undefined && hasScreen(only[0])) { st.to = only[0]; st.label = symLabel(only[0]); }
    }
    return [...acc.values()].sort((x, y) => y.count - x.count || byText(x.from, y.from) || byText(x.to, y.to)).slice(0, MAX_STUBS);
  };

  const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

  const diffCounts = async (id: string): Promise<{ plus: number; minus: number } | null> => {
    try {
      const d = await symbolDiff(s, id);
      return { plus: d.lines.filter((l) => l.kind === 'add').length, minus: d.lines.filter((l) => l.kind === 'del').length };
    } catch (err) {
      // A symbol with no readable text (not found) simply has no counts; anything else is worth a trace.
      if (DEBUG && !(err instanceof Error && err.message.startsWith('not found:'))) console.debug(`screen: symbolDiff(${id}) failed`, err);
      return null;
    }
  };

  const stackTitle = (): string | null => {
    const ls = analysis.report.layers;
    const top = ls.at(-1)?.branch;
    return top ? `${top} · ${ls.length} ${ls.length === 1 ? 'PR' : 'PRs'}` : null;
  };
  const titleOf = (node: Node): string | null =>
    s.describe(node.kind === 'root' ? 'dir:.' : idOf(node))?.text ?? (node.kind === 'root' ? stackTitle() : null);

  async function cardsScreen(node: Exclude<Node, { kind: 'sym' }>, pageIn: number): Promise<CardsScreen> {
    const L = layout(node);
    const n = L.cards.length;
    const total = pageCount(n, cap);
    const index = Math.min(Math.max(0, Math.floor(pageIn) || 0), total - 1);
    const start = index * (cap - 1);
    const remaining = n - start;
    const shown = remaining <= cap ? L.cards.slice(start) : L.cards.slice(start, start + cap - 1);
    const hidden = remaining <= cap ? [] : L.cards.slice(start + cap - 1);

    const diffs = new Map<string, { plus: number; minus: number }>();
    if (node.kind === 'file') {
      await Promise.all(shown.filter((e) => e.sym !== undefined && changedIds.has(e.sym)).map(async (e) => {
        const d = await diffCounts(e.sym!);
        if (d) diffs.set(e.id, d);
      }));
    }

    // The card where reading starts: the first step whose first item is on this screen.
    let startEnt: Ent | undefined;
    let startStep = 0;
    for (const i of viewList) {
      const item = steps[i]!.items[0];
      if (item === undefined) continue;
      startEnt = L.cards.find((e) => holds(e, item));
      if (startEnt) { startStep = numOf.get(i)!; break; }
    }

    const cards = shown.map((e) => cardOf(e, { ...(diffs.get(e.id) ?? {}), ...(e === startEnt ? { start: true } : {}) }));
    if (hidden.length > 0) {
      cards.push({
        id: `more:${idOf(node)}:${index + 1}`, kind: 'more', label: `${hidden.length} more`, tone: 'changed',
        changes: hidden.reduce((sum, e) => sum + stats(e).changes, 0), steps: new Set(hidden.flatMap((e) => [...stats(e).steps])).size,
        layers: [...new Set(hidden.flatMap((e) => stats(e).layers))].sort((a, b) => a - b), drill: true,
      });
    }

    const changes = L.changed.reduce((sum, e) => sum + stats(e).changes, 0);
    // The root counts every step in the layer view, the number the Start button shows; a deeper screen counts the steps touching it.
    const stepCount = node.kind === 'root' ? viewSteps : new Set(L.changed.flatMap((e) => [...stats(e).steps])).size;
    let text = `${plural(changes, 'change', 'changes')} across ${plural(L.changed.length, L.noun[0], L.noun[1])}, in ${plural(stepCount, 'step', 'steps')}.`;
    if (startEnt) {
      const onPage = shown.includes(startEnt);
      text += ` Start with step ${startStep} in ${startEnt.label}${onPage ? '' : ` on page ${pageOfIndex(L.cards.indexOf(startEnt), n, cap) + 1}`}.`;
    }

    const scope = new Set(L.ents.flatMap((e) => e.paths));
    const cr = crumbs(node);
    return {
      kind: 'cards', at: idOf(node), crumbs: cr, headline: { title: titleOf(node), text },
      cards, unchanged: L.unchanged.slice(0, MAX_UNCHANGED).map((e) => cardOf(e)),
      links: linksAmong(shown, [head], node.kind === 'file'),
      stubs: stubsFor(node, shown, scope, cr.slice(1).map((c) => c.id)), page: { index, total },
    };
  }

  async function focusScreen(node: Extract<Node, { kind: 'sym' }>): Promise<FocusScreen> {
    const id = node.id;
    const g = removed.has(id) ? base : head;
    const self = symEnt(id);
    const changedFirst = (a: Ent, b: Ent): number => Number(isChanged(b)) - Number(isChanged(a));
    const neighbours = (edges: { src: string; dst: string; kind: string }[], end: 'src' | 'dst'): Ent[] => {
      const ids = new Set<string>();
      for (const e of edges) if ((e.kind === 'calls' || e.kind === 'references') && e[end] !== id && hasScreen(e[end])) ids.add(e[end]);
      return [...ids].map(symEnt).sort((a, b) => changedFirst(a, b) || byText(a.label, b.label) || byText(a.id, b.id));
    };
    const allCallers = neighbours(g.in.get(id) ?? [], 'src');
    const allCallees = neighbours(g.out.get(id) ?? [], 'dst');
    const callers = allCallers;
    const callees = allCallees;
    // A neighbour already shown as a caller or callee is not repeated under "Also in <file>".
    const shownNeighbours = new Set([...callers, ...callees].map((e) => e.sym));
    const allSiblings = layout({ kind: 'file', path: self.paths[0]! }).ents.filter((e) => e.sym !== id && !shownNeighbours.has(e.sym))
      .sort((a, b) => changedFirst(a, b) || byReading(a, b));
    const siblings = allSiblings.slice(0, MAX_SIBLINGS);

    const d = changedIds.has(id) ? await diffCounts(id) : null;
    const st = stats(self);
    const sym = (head.symbols.get(id) ?? base.symbols.get(id))!;
    const own = [...(symSteps.get(id) ?? [])].filter((i) => numOf.has(i)).sort((a, b) => numOf.get(a)! - numOf.get(b)!).map((i) => ({ step: steps[i]!, n: numOf.get(i)! }));
    // A range belongs to this symbol only when the step holds nothing else.
    const ranged = own.filter(({ step }) => step.range && step.items.length === 1).sort((a, b) => a.step.range!.startLine - b.step.range!.startLine);
    const letter = (i: number): string => (i < 26 ? String.fromCharCode(97 + i) : String(i + 1));
    const parts: Part[] = ranged.length > 0
      ? ranged.map(({ step, n }, j) => ({
        stepId: step.id, n: `${n}${letter(j)}`, title: stepTitles.get(step.id) ?? null, lines: step.lines,
        range: { start: step.range!.startLine, end: step.range!.endLine },
      }))
      : [{
        stepId: own[0]?.step.id ?? null, n: own[0] ? String(own[0].n) : '', title: own[0] ? stepTitles.get(own[0].step.id) ?? null : null,
        lines: sym.endLine - sym.startLine + 1, range: null,
      }];

    let text: string;
    if (st.changes === 0) text = 'Not changed in this review. Shown for context.';
    else {
      const lines = d ? `${d.plus} added, ${d.minus} removed, ` : '';
      text = `${lines}in ${plural(st.steps.size, 'step', 'steps')}.`;
      if (own[0]) text += ` Start with step ${own[0].n}.`;
    }
    return {
      kind: 'focus', at: id, crumbs: crumbs(node), headline: { title: titleOf(node), text },
      focus: { ...cardOf(self, d ?? {}), parts },
      callers: callers.map((e) => cardOf(e)), callees: callees.map((e) => cardOf(e)), siblings: siblings.map((e) => cardOf(e)),
      moreSiblings: allSiblings.length - siblings.length,
      links: linksAmong([self, ...callers, ...callees, ...siblings], [g]),
    };
  }

  /** The deepest screen whose cards hold every item of a step, the page showing the first of those cards, and the cards. */
  const targetOfStep = (items: string[]): StepTarget => {
    const placed = items.filter((it) => { const l = loc(it); return l !== null && allLive.has(l.path); });
    if (placed.length === 0) return { at: 'root', page: 0, lit: [] };
    let node: Node = { kind: 'root' };
    for (;;) {
      const cards = layout(node).cards;
      const hits = placed.map((it) => cards.find((c) => holds(c, it)));
      const found = hits.filter((h): h is Ent => h !== undefined);
      const lit = [...new Set(found.map((h) => h.id))];
      const only = lit.length === 1 ? found[0] : undefined;
      if (only?.kind === 'symbol') return { at: only.id, page: 0, lit: [only.id] };
      if (only && found.length === hits.length) {
        const child = nodeOfEnt(only);
        if (child.kind !== 'sym') {
          const inner = layout(child).cards;
          if (placed.every((it) => inner.some((c) => holds(c, it)))) { node = child; continue; }
        }
      }
      const first = Math.min(...found.map((h) => cards.indexOf(h)));
      return { at: idOf(node), page: found.length > 0 ? pageOfIndex(first, cards.length, cap) : 0, lit };
    }
  };

  /** A short name for the graph id `id` (qualified name of a symbol, file name of a file). */
  const nameOf = (id: string): string => {
    const x = head.symbols.get(id) ?? base.symbols.get(id);
    return x ? x.qualifiedName : id.startsWith('file:') ? basename(id.slice(5)) : id;
  };

  /** Changed line numbers of a file: added on the head side, removed on the base side (for the layer view in use). */
  const changedLines = (path: string): { added: number[]; removed: number[] } => ({ added: lineNos[path] ?? [], removed: goneNos[path] ?? [] });

  return {
    parse, descend, layout, cardOf, chainOf, loc, idOf, walkEdges, nameOf, viewSteps,
    cardsScreen, focusScreen, changedLines,
    stepTarget: (stepId: string): StepTarget => {
      const id = stepByKey.get(stepId) ?? stepId;
      const step = steps.find((x) => x.id === id);
      if (!step) throw new Error('unknown step');
      return targetOfStep(step.items);
    },
    allStepTargets: (): Map<string, StepTarget> => new Map(steps.map((st) => [st.id, targetOfStep(st.items)])),
  };
}

/** The screen at `at` (`root`, `dir:`, `area:`, `file:` or `sym:` id). Throws Error('unknown screen') for ids that do not exist. */
export async function buildScreen(s: ReviewSession, at: string, opts: { layers: LayerMode; page?: number; stepOrder?: string[] | null; scope?: Scope }): Promise<Screen> {
  const m = makeModel(s, opts.layers, opts.stepOrder ?? null, opts.scope ?? 'changes');
  const node = m.descend(m.parse(at));
  return node.kind === 'sym' ? m.focusScreen(node) : m.cardsScreen(node, opts.page ?? 0);
}

/** Where to take the reader for a step: the deepest screen holding all of its items, the page showing the first lit card, and the lit cards. */
export function screenForStep(s: ReviewSession, stepId: string, layers: LayerMode = { kind: 'stack' }, scope: Scope = 'changes'): StepTarget {
  return makeModel(s, layers, null, scope).stepTarget(stepId);
}

/** `screenForStep` for every step, sharing one model. Keyed by step id. */
export function screensForSteps(s: ReviewSession, layers: LayerMode = { kind: 'stack' }, scope: Scope = 'changes'): Map<string, StepTarget> {
  return makeModel(s, layers, null, scope).allStepTargets();
}
