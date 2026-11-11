import { isCollapsed, type Config } from '../config/config.ts';
import type { CommitGraph } from '../graph/load.ts';
import type { Edge } from '../graph/types.ts';
import type { EntryPoint } from './entries.ts';
import type { ChangeGroup, ChangeItem } from './groups.ts';
import { chunkSymbol, ownLineCount, type Hop, type ReviewStep, type Story } from './steps.ts';

type Range = { startLine: number; endLine: number };

const MAX_DEPTH = 12;
const CALLABLE = new Set(['function', 'method']);
const ENTRY_RANK: Record<EntryPoint['kind'], number> = { registered: 0, main: 1, 'no-callers': 2 };
/** Two hops merge into one step only when both are this small. */
const TINY = 12;

/** Head wins; removed items fall back to base. */
export function mergeGraphs(head: CommitGraph, base: CommitGraph): CommitGraph {
  const merged: CommitGraph = {
    commit: head.commit, files: head.files, symbols: new Map([...base.symbols, ...head.symbols]), out: new Map(), in: new Map(), unresolved: [],
  };
  for (const side of [base, head]) {
    for (const [k, v] of side.out) merged.out.set(k, [...(merged.out.get(k) ?? []), ...v]);
    for (const [k, v] of side.in) merged.in.set(k, [...(merged.in.get(k) ?? []), ...v]);
  }
  return merged;
}

const short = (id: string): string => id.replace(/^[a-z]+:/, '').replace(/^[^#]*#/, '').replace(/:[a-z]+(~\d+)?$/, '');

/**
 * Review steps told as stories. Each story follows the running code: it starts at an entry point (a route,
 * a command, `main`, or a function nothing calls) and walks its calls, one changed function per step, in the
 * order the code reaches them. Unchanged functions on the way are named in the step (`via`), not shown.
 * A changed type or helper that a story function relies on, but does not call, is a detour placed right after
 * it. Separate entry points are separate stories, one after another. Tests, repeated edits, formatting and
 * changed files with no symbols go last, under "Also changed".
 */
export function buildStories(a: {
  groups: ChangeGroup[]; head: CommitGraph; base: CommitGraph; entries: EntryPoint[];
  ranges: Map<string, Range[]>; cfg: Config; changedLines?: Map<string, number[]>;
}): { stories: Story[]; steps: ReviewStep[] } {
  const g = mergeGraphs(a.head, a.base);
  const { maxLines, maxItems } = a.cfg.steps;
  const nameOf = (id: string): string => g.symbols.get(id)?.name ?? short(id);
  const sizeOf = (id: string): number => {
    const changed = a.changedLines?.get(id);
    if (changed) return Math.max(1, changed.length);
    const inHead = a.head.symbols.get(id);
    const s = inHead ?? a.base.symbols.get(id);
    return s ? Math.max(1, ownLineCount(inHead ? a.head : a.base, s)) : 1;
  };
  const pos = (id: string): [string, number] => {
    const s = g.symbols.get(id);
    return s ? [s.path, s.startLine] : [short(id), 0];
  };
  const cmp = (x: string, y: string): number => {
    const [px, lx] = pos(x);
    const [py, ly] = pos(y);
    return px < py ? -1 : px > py ? 1 : lx - ly || (x < y ? -1 : x > y ? 1 : 0);
  };
  // Collapsed files (lock, vendored, generated) never appear in a story, not even as a hop on the way.
  const live = (id: string): boolean => {
    const s = g.symbols.get(id);
    return !s || !isCollapsed(s.path, a.cfg);
  };
  const edges = (id: string, dir: 'out' | 'in', kind: Edge['kind']): string[] =>
    [...new Set((g[dir].get(id) ?? []).filter((e) => e.kind === kind).map((e) => (dir === 'out' ? e.dst : e.src)))].filter((x) => x !== id && live(x));
  const callableId = (id: string): boolean => CALLABLE.has(g.symbols.get(id)?.kind ?? '');
  /** Callable children defined inside `n` (closures, handlers): they belong to their parent's story. */
  const inner = (n: string): string[] => edges(n, 'out', 'contains').filter(callableId);
  const outer = (n: string): string[] => edges(n, 'in', 'contains').filter(callableId);
  /** Where the flow goes from `n`: its calls, then what it defines inside. */
  const down = (n: string): { to: string; how: 'calls' | 'inside' }[] => [
    ...edges(n, 'out', 'calls').map((to) => ({ to, how: 'calls' as const })),
    ...inner(n).filter((x) => !edges(n, 'out', 'calls').includes(x)).map((to) => ({ to, how: 'inside' as const })),
  ];
  const up = (n: string): string[] => [...new Set([...edges(n, 'in', 'calls'), ...outer(n)])];
  // A function nothing calls but that sits inside another is reached through its parent, not an entry of its own.
  const entries = a.entries.filter((e) => live(e.id) && !(e.kind === 'no-callers' && outer(e.id).length > 0));

  // Which changes tell the story, and which go in the tail.
  const groupOf = new Map<string, ChangeGroup>();
  const itemOf = new Map<string, ChangeItem>();
  for (const gr of a.groups) for (const it of gr.items) if (!groupOf.has(it.id)) { groupOf.set(it.id, gr); itemOf.set(it.id, it); }
  const isCore = (id: string): boolean => {
    const gr = groupOf.get(id)!;
    // Removed code runs nowhere any more: it goes in the tail, not a flow.
    return (gr.class === 'behaviour' || gr.class === 'wiring') && !gr.mechanical && !id.startsWith('file:') && g.symbols.has(id) && itemOf.get(id)?.kind !== 'removed';
  };
  const core = new Set([...groupOf.keys()].filter(isCore));
  const callable = callableId;

  // Backward reach over calls from each changed callable: the entries that reach it and every node on the way.
  const entryKind = new Map(entries.map((e) => [e.id, e.kind]));
  const reachedBy = new Map<string, Set<string>>(); // entry -> core items it reaches
  const ancestors = new Set<string>(); // nodes from which some core item is reachable by calls
  for (const id of [...core].filter(callable)) {
    const seen = new Set([id]);
    let frontier = [id];
    if (entryKind.has(id)) addTo(reachedBy, id, id);
    for (let d = 1; d <= MAX_DEPTH && frontier.length > 0; d++) {
      const next: string[] = [];
      for (const n of frontier) {
        for (const c of up(n)) {
          if (seen.has(c)) continue;
          seen.add(c);
          next.push(c);
          if (entryKind.has(c)) addTo(reachedBy, c, id);
        }
      }
      frontier = next;
    }
    for (const n of seen) ancestors.add(n);
  }

  const placed = new Set<string>();
  const stories: Story[] = [];
  const steps: ReviewStep[] = [];

  const pushStep = (story: number, role: ReviewStep['role'], hops: Hop[]): void => {
    const items = hops.map((h) => h.item);
    const lines = items.reduce((n, id) => n + sizeOf(id), 0);
    const first = items[0]!;
    const id = story < 0 ? `also.s${steps.filter((s) => s.story === -1).length + 1}` : `story${story + 1}.s${steps.filter((s) => s.story === story).length + 1}`;
    const step: ReviewStep = { id, group: groupOf.get(first)?.id ?? '', items, lines, dependsOn: [], story, role, hops, text: '' };
    // A large function is told in parts, one step per part that holds an edit.
    const blocks = items.length === 1 ? a.ranges.get(first) : undefined;
    const sym = a.head.symbols.get(first);
    if (blocks && blocks.length > 0 && sym && sizeOf(first) > maxLines) {
      const changed = a.changedLines?.get(first);
      const parts = chunkSymbol(sym, blocks, maxLines)
        .map((r) => ({ r, own: changed?.filter((l) => l >= r.startLine && l <= r.endLine) }))
        .filter((p) => !p.own || p.own.length > 0);
      parts.forEach((p, i) => {
        steps.push({
          ...step, id: i === 0 ? step.id : `${step.id}.${i + 1}`, range: p.r,
          lines: p.own ? p.own.length : p.r.endLine - p.r.startLine + 1,
          ...(parts.length > 1 ? { part: { n: i + 1, of: parts.length } } : {}),
        });
      });
      return;
    }
    steps.push(step);
  };

  /** Detours: changed things a story item relies on (references) or that rely on it, not yet placed. */
  const detoursOf = (id: string): Hop[] => {
    const out: Hop[] = [];
    for (const d of edges(id, 'out', 'references').filter((x) => core.has(x) && !placed.has(x)).sort(cmp)) out.push({ item: d, from: id, via: [], how: 'uses' });
    for (const d of edges(id, 'in', 'references').filter((x) => core.has(x) && !placed.has(x) && !callable(x)).sort(cmp)) out.push({ item: d, from: id, via: [], how: 'used-by' });
    return out;
  };

  /** Walk calls from `start`, emitting a hop for each changed callable it reaches, in call order. */
  const tell = (start: string, kind: EntryPoint['kind'] | null): void => {
    const index = stories.length;
    const hops: Hop[] = [];
    const visited = new Set<string>();
    const walk = (n: string, from: string | null, via: string[], how: 'calls' | 'inside' = 'calls'): void => {
      if (visited.has(n)) return;
      visited.add(n);
      // An unchanged start still anchors the story: hops below it come `from` it.
      let nextFrom = from ?? n;
      let nextVia = from === null ? [] : [...via, n];
      if (core.has(n) && !placed.has(n)) {
        placed.add(n);
        hops.push({ item: n, from, via, how: hops.length === 0 ? 'start' : via.length === 0 ? how : 'calls' });
        for (const d of detoursOf(n)) { placed.add(d.item); hops.push(d); }
        nextFrom = n;
        nextVia = [];
      }
      for (const c of down(n).filter((x) => ancestors.has(x.to) || core.has(x.to)).sort((x, y) => cmp(x.to, y.to))) walk(c.to, nextFrom, nextVia, c.how);
    };
    walk(start, null, []);
    if (hops.length === 0) return;
    stories.push({
      index, entry: start, entryKind: kind,
      title: `From ${nameOf(start)}${kind === 'registered' ? ' (entry point)' : kind === 'main' ? ' (main)' : ''}`,
    });

    // Tiny direct hops share a step, so a chain of small edits reads as one move.
    let cur: Hop[] = [];
    const flush = (role: ReviewStep['role']): void => { if (cur.length > 0) pushStep(index, role, cur); cur = []; };
    let curRole: ReviewStep['role'] = 'start';
    for (const h of hops) {
      const role: ReviewStep['role'] = h.how === 'start' ? 'start' : h.how === 'calls' || h.how === 'inside' ? 'next' : 'detour';
      const prev = cur[cur.length - 1];
      const fits = prev && role === 'next' && curRole !== 'detour' && h.via.length === 0 && cur.length < Math.min(3, maxItems) &&
        (h.from === prev.item || h.from === prev.from) && sizeOf(h.item) <= TINY && cur.every((x) => sizeOf(x.item) <= TINY);
      if (!fits) { flush(curRole); curRole = role; }
      cur.push(h);
    }
    flush(curRole);
  };

  // Stories from entry points: the one that reaches the most unplaced changes first.
  const pending = new Map(reachedBy);
  while (pending.size > 0) {
    let best: string | null = null;
    let bestN = 0;
    for (const [e, set] of pending) {
      const n = [...set].filter((x) => !placed.has(x)).length;
      if (n === 0) continue;
      const better = best === null || n > bestN || (n === bestN && (ENTRY_RANK[entryKind.get(e)!] - ENTRY_RANK[entryKind.get(best)!] || cmp(e, best)) < 0);
      if (better) { best = e; bestN = n; }
    }
    if (best === null) break;
    pending.delete(best);
    tell(best, entryKind.get(best)!);
  }
  // Changes no entry reaches: start from the topmost of them (no unplaced changed caller).
  for (;;) {
    const left = [...core].filter((x) => !placed.has(x)).sort(cmp);
    if (left.length === 0) break;
    const leftSet = new Set(left);
    const reaches = (x: string): boolean => {
      const seen = new Set<string>();
      const stack = [x];
      while (stack.length) {
        const n = stack.pop()!;
        for (const c of up(n)) {
          if (seen.has(c) || !ancestors.has(c) && !leftSet.has(c)) continue;
          if (leftSet.has(c) && c !== x) return true;
          seen.add(c);
          stack.push(c);
        }
      }
      return false;
    };
    const top = left.find((x) => callable(x) && !reaches(x)) ?? left.find(callable) ?? left[0]!;
    const before = placed.size;
    tell(top, null);
    if (placed.size === before) { // a type or constant nothing calls: its own one-step story
      placed.add(top);
      stories.push({ index: stories.length, entry: top, entryKind: null, title: `${nameOf(top)} changed` });
      pushStep(stories.length - 1, 'start', [{ item: top, from: null, via: [], how: 'start' }, ...detoursOf(top).map((d) => { placed.add(d.item); return d; })]);
    }
  }

  // The tail: everything else, pooled by kind. Repeated edits and formatting stay whole, one step per group.
  const pools: Record<'removed' | 'other' | 'files' | 'tests', string[]> = { removed: [], other: [], files: [], tests: [] };
  const whole: string[][] = [];
  for (const gr of a.groups) {
    const ids = gr.items.map((i) => i.id).filter((id) => !placed.has(id) && groupOf.get(id) === gr);
    ids.forEach((id) => placed.add(id));
    if (ids.length === 0) continue;
    if (gr.mechanical || gr.class === 'cosmetic') { whole.push(ids); continue; }
    for (const id of ids) {
      const pool = itemOf.get(id)?.kind === 'removed' ? 'removed' : gr.class === 'tests' ? 'tests' : id.startsWith('file:') ? 'files' : 'other';
      pools[pool].push(id);
    }
  }
  const tail = (ids: string[]): void => pushStep(-1, 'also', ids.map((id) => ({ item: id, from: null, via: [], how: 'also' as const })));
  for (const pool of ['removed', 'other', 'files', 'tests'] as const) {
    const ids = pools[pool].sort(cmp);
    for (let i = 0; i < ids.length; i += maxItems) tail(ids.slice(i, i + maxItems));
  }
  for (const ids of whole) tail(ids);

  // dependsOn: earlier steps holding an item linked to this one by calls or references.
  const stepOf = new Map<string, string[]>();
  for (const st of steps) {
    const deps = new Set<string>();
    for (const id of st.items) {
      for (const kind of ['calls', 'references'] as const) {
        for (const dir of ['in', 'out'] as const) for (const o of edges(id, dir, kind)) for (const sid of stepOf.get(o) ?? []) if (sid !== st.id) deps.add(sid);
      }
    }
    st.dependsOn = [...deps].sort();
    for (const id of st.items) stepOf.set(id, [...(stepOf.get(id) ?? []), st.id]);
  }

  for (const st of steps) st.text = stepText(st, { nameOf, kindOf: (id) => g.symbols.get(id)?.kind, groupOf: (id) => groupOf.get(id), itemOf: (id) => itemOf.get(id), story: st.story !== undefined ? stories[st.story] : undefined });
  return { stories, steps };
}

function addTo(m: Map<string, Set<string>>, k: string, v: string): void {
  const s = m.get(k);
  if (s) s.add(v);
  else m.set(k, new Set([v]));
}

const ENTRY_WORDS: Record<EntryPoint['kind'], string> = {
  registered: 'an entry point',
  main: 'the program start',
  'no-callers': 'no direct callers found',
};

/** The plain sentence that tells a step, built from the graph alone. */
export function stepText(st: ReviewStep, h: {
  nameOf: (id: string) => string; kindOf: (id: string) => string | undefined;
  groupOf: (id: string) => ChangeGroup | undefined; itemOf: (id: string) => ChangeItem | undefined; story: Story | undefined;
}): string {
  const n = (id: string): string => `\`${h.nameOf(id)}\``;
  const chain = (via: string[]): string => via.map(n).join(' → ');
  const kindWord = (id: string): string => {
    const it = h.itemOf(id);
    return it?.kind === 'added' ? 'new' : it?.kind === 'removed' ? 'removed' : 'changed';
  };
  const part = st.part ? ` (part ${st.part.n} of ${st.part.of})` : '';
  if (st.role === 'also') {
    const gr = h.groupOf(st.items[0]!);
    const uniq = [...new Set(st.items.map(h.nameOf))].map((x) => `\`${x}\``);
    const names = uniq.join(', '); // every name, never shortened
    if (st.items.every((id) => h.itemOf(id)?.kind === 'removed')) return `Removed: ${names}.`;
    if (gr?.mechanical) return `The same edit, repeated in ${st.items.length} places: ${names}.`;
    if (st.items.every((id) => h.groupOf(id)?.class === 'tests')) return `Tests: ${names}.`;
    if (st.items.every((id) => id.startsWith('file:'))) return `Other changed files: ${names}.`;
    if (gr?.class === 'cosmetic') return `Formatting or comments only: ${names}.`;
    if (gr?.class === 'rename-move') return `Renamed or moved: ${names}.`;
    return `Also changed: ${names}.`;
  }
  const sentences: string[] = [];
  const hops = st.hops ?? [];
  const list = (all: string[]): string => {
    const ids = [...new Map(all.map((id) => [h.nameOf(id), id])).values()];
    return ids.length === 1 ? n(ids[0]!) : `${ids.slice(0, -1).map(n).join(', ')} and ${n(ids[ids.length - 1]!)}`;
  };
  for (let i = 0; i < hops.length; i++) {
    const hop = hops[i]!;
    const x = n(hop.item);
    if ((hop.how === 'calls' || hop.how === 'inside') && hop.via.length === 0) {
      // A run of hops from the same function reads as one sentence.
      const run = [hop.item];
      while (i + 1 < hops.length && hops[i + 1]!.how === hop.how && hops[i + 1]!.from === hop.from && hops[i + 1]!.via.length === 0) run.push(hops[++i]!.item);
      const from = hop.from ? n(hop.from) : 'it';
      const lead = sentences.length === 0 ? 'Then ' : '';
      sentences.push(hop.how === 'calls' ? `${lead}${from} calls ${list(run)}.` : `${lead}${from} defines ${list(run)} inside it.`);
      continue;
    }
    if (hop.how === 'start') {
      const entry = h.story?.entry;
      const kind = h.story?.entryKind;
      if (entry === hop.item || !entry) sentences.push(`The flow starts at ${x} (${kindWord(hop.item)})${kind ? `, ${ENTRY_WORDS[kind]}` : ''}.`);
      else sentences.push(`The flow starts at ${n(entry)} (unchanged${kind ? `, ${ENTRY_WORDS[kind]}` : ''}), which calls ${x}${hop.via.length > 0 ? ` through ${chain(hop.via)}` : ''}.`);
    } else if (hop.how === 'calls') {
      const from = hop.from ? n(hop.from) : 'it';
      sentences.push(`${sentences.length === 0 ? 'Then ' : ''}${from} calls ${x}${hop.via.length > 0 ? ` through ${chain(hop.via)} (unchanged)` : ''}.`);
    } else if (hop.how === 'uses') {
      sentences.push(`${n(hop.from!)} relies on ${x}, so ${x} changed too.`);
    } else if (hop.how === 'used-by') {
      sentences.push(`${x} uses ${n(hop.from!)}, so it changed along with it.`);
    }
  }
  return sentences.join(' ') + part;
}
