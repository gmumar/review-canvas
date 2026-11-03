import type { Config } from '../config/config.ts';
import type { Repo } from '../git/repo.ts';
import type { CommitGraph } from '../graph/load.ts';
import type { Edge, GraphSymbol } from '../graph/types.ts';
import { symbolBlocksMany } from '../index/extract.ts';
import { loadLanguage } from '../lang/registry.ts';
import type { ChangeGroup, ChangeItem } from './groups.ts';

const CONTAINER_KINDS = new Set<string>(['class', 'interface', 'module']);

type Range = { startLine: number; endLine: number };

export interface ReviewStep {
  id: string; // `<group id>.s<n>`
  group: string;
  items: string[];
  range?: Range; // set only for a sub-step of one large symbol
  lines: number;
  dependsOn: string[]; // earlier step ids
}

const FLOW = new Set(['calls', 'references']);

function sortKey(id: string, g: CommitGraph): [string, number] {
  const s = g.symbols.get(id);
  return s ? [s.path, s.startLine] : [id.startsWith('file:') ? id.slice(5) : id, 0];
}

/** DFS preorder over `calls` edges inside `ids`, from the callers-less roots (entries first). */
export function flowOrder(ids: string[], g: CommitGraph, entries: Set<string>): string[] {
  const inSet = new Set(ids);
  const callees = (id: string): string[] =>
    (g.out.get(id) ?? []).filter((e) => e.kind === 'calls' && inSet.has(e.dst) && e.dst !== id).map((e) => e.dst);
  const cmp = (a: string, b: string): number => {
    const [pa, la] = sortKey(a, g);
    const [pb, lb] = sortKey(b, g);
    return pa < pb ? -1 : pa > pb ? 1 : la - lb;
  };
  const hasCaller = new Set<string>();
  for (const id of inSet) for (const d of callees(id)) hasCaller.add(d);
  const roots = ids.filter((id) => !hasCaller.has(id)).sort((a, b) => Number(entries.has(b)) - Number(entries.has(a)) || cmp(a, b));

  const seen = new Set<string>();
  const order: string[] = [];
  const visit = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    order.push(id);
    for (const d of callees(id).sort(cmp)) visit(d);
  };
  for (const r of roots) visit(r);
  for (const id of [...inSet].filter((i) => !seen.has(i)).sort(cmp)) order.push(id);
  return order;
}

/** Line intervals of the symbols directly contained in `s` (by `contains` edges), clipped to `s`. */
function childRanges(g: CommitGraph, s: GraphSymbol): Range[] {
  const out: Range[] = [];
  for (const e of g.out.get(s.id) ?? []) {
    if (e.kind !== 'contains') continue;
    const c = g.symbols.get(e.dst);
    if (c && c.path === s.path) out.push({ startLine: Math.max(c.startLine, s.startLine), endLine: Math.min(c.endLine, s.endLine) });
  }
  return out;
}

const inAny = (line: number, ranges: Range[]): boolean => ranges.some((r) => line >= r.startLine && line <= r.endLine);

/** Lines of a symbol that belong to it and not to a symbol it contains. */
export function ownLineCount(g: CommitGraph, s: GraphSymbol): number {
  const kids = childRanges(g, s);
  if (kids.length === 0) return s.endLine - s.startLine + 1;
  let n = 0;
  for (let l = s.startLine; l <= s.endLine; l++) if (!inAny(l, kids)) n++;
  return n;
}

/**
 * Changed head lines inside each modified/moved/renamed item's own lines (child symbols excluded).
 * `linesByPath` holds the new-side changed lines of the whole stack diff, per path.
 */
export function changedLinesByItem(
  head: CommitGraph, groups: ChangeGroup[], linesByPath: Map<string, number[]>,
): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const group of groups) {
    for (const item of group.items) {
      if (item.kind === 'added' || item.kind === 'removed' || item.kind === 'file') continue;
      const s = head.symbols.get(item.id);
      if (!s) continue;
      const kids = childRanges(head, s);
      out.set(item.id, (linesByPath.get(s.path) ?? []).filter((l) => l >= s.startLine && l <= s.endLine && !inAny(l, kids)));
    }
  }
  return out;
}

/**
 * Blocks of each symbol whose size exceeds `maxLines`, read from the graph's commit (one blob read and
 * one parse per file). Size is the item's changed-line count when known, else its own lines. Containers
 * (class, interface, module) are never split: their members are their own items.
 */
export async function largeSymbolRanges(
  repo: Repo, g: CommitGraph, ids: string[], maxLines: number, changedLines?: Map<string, number[]>,
): Promise<Map<string, Range[]>> {
  const sizeOf = (s: GraphSymbol): number => changedLines?.get(s.id)?.length ?? ownLineCount(g, s);
  const large = ids
    .map((id) => g.symbols.get(id))
    .filter((s): s is GraphSymbol => !!s && !CONTAINER_KINDS.has(s.kind) && sizeOf(s) > maxLines);
  const fileOf = new Map(g.files.map((f) => [f.path, f]));
  const byBlob = new Map<string, { lang: NonNullable<(typeof g.files)[number]['lang']>; syms: GraphSymbol[] }>();
  for (const s of large) {
    const f = fileOf.get(s.path);
    if (!f || !f.lang) continue;
    const e = byBlob.get(f.blobSha) ?? { lang: f.lang, syms: [] };
    e.syms.push(s);
    byBlob.set(f.blobSha, e);
  }
  const out = new Map<string, Range[]>();
  for await (const b of repo.readBlobs([...byBlob.keys()])) {
    const e = byBlob.get(b.sha);
    if (!e) continue;
    const blocks = symbolBlocksMany(await loadLanguage(e.lang), b.content.toString('utf8'), e.syms);
    e.syms.forEach((s, i) => { if (blocks[i]!.length > 0) out.set(s.id, blocks[i]!); });
  }
  return out;
}

/**
 * Cut a symbol into contiguous chunks along its statement blocks, each at most `maxLines` of span where
 * possible. The chunks cover the symbol exactly: the first starts at its first line, each next one right
 * after the previous, the last ends at its last line.
 */
function chunkSymbol(s: { startLine: number; endLine: number }, blocks: Range[], maxLines: number): Range[] {
  const chunks: Range[] = [];
  let start = blocks[0]!.startLine;
  let end = blocks[0]!.endLine;
  for (const b of blocks.slice(1)) {
    if (b.endLine - start + 1 > maxLines) {
      chunks.push({ startLine: start, endLine: end });
      start = b.startLine;
    }
    end = b.endLine;
  }
  chunks.push({ startLine: start, endLine: end });
  chunks[0]!.startLine = s.startLine;
  for (let i = 1; i < chunks.length; i++) chunks[i]!.startLine = chunks[i - 1]!.endLine + 1;
  chunks[chunks.length - 1]!.endLine = s.endLine;
  return chunks;
}

export function splitGroups(a: {
  groups: ChangeGroup[]; head: CommitGraph; base: CommitGraph; entries: Set<string>;
  ranges: Map<string, Range[]>; cfg: Config;
  /** Changed head lines per modified/moved/renamed item (see `changedLinesByItem`); absent ids count their own lines. */
  changedLines?: Map<string, number[]>;
  /** Area id per path, for packing small steps. Paths it lacks count as their own folder. */
  areaOf?: Map<string, string>;
}): ReviewStep[] {
  const { head, base, cfg } = a;
  const { maxLines, maxItems } = cfg.steps;

  // Head wins; removed items fall back to base.
  const merged: CommitGraph = {
    commit: head.commit,
    files: head.files,
    symbols: new Map([...base.symbols, ...head.symbols]),
    out: new Map(),
    in: new Map(),
    unresolved: [],
  };
  for (const side of [base, head]) {
    for (const [k, v] of side.out) merged.out.set(k, [...(merged.out.get(k) ?? []), ...v]);
    for (const [k, v] of side.in) merged.in.set(k, [...(merged.in.get(k) ?? []), ...v]);
  }

  const sizeOf = (id: string): number => {
    const changed = a.changedLines?.get(id);
    if (changed) return Math.max(1, changed.length);
    const inHead = head.symbols.get(id);
    const s = inHead ?? base.symbols.get(id);
    return s ? Math.max(1, ownLineCount(inHead ? head : base, s)) : 1;
  };
  const flowEdges = (id: string, dir: 'out' | 'in'): Edge[] => (merged[dir].get(id) ?? []).filter((e) => FLOW.has(e.kind));
  const linked = (id: string, others: string[]): boolean => {
    const set = new Set(others);
    return flowEdges(id, 'out').some((e) => set.has(e.dst)) || flowEdges(id, 'in').some((e) => set.has(e.src));
  };

  const steps: ReviewStep[] = [];
  const stepOfItem = new Map<string, string[]>(); // item id -> step ids holding it (earlier steps only, built as we go)

  for (const group of a.groups) {
    const ids = group.items.map((i) => i.id);
    const total = ids.reduce((n, id) => n + sizeOf(id), 0);
    const first = steps.length;
    const push = (items: string[], lines: number, range?: Range): void => {
      const step: ReviewStep = { id: `${group.id}.s${steps.length - first + 1}`, group: group.id, items, lines, dependsOn: [] };
      if (range) step.range = range;
      steps.push(step);
    };

    if (group.class === 'cosmetic' || group.mechanical || (total <= maxLines && ids.length <= maxItems)) {
      push(ids, total);
    } else {
      let cur: string[] = [];
      let curLines = 0;
      const flush = (): void => {
        if (cur.length > 0) push(cur, curLines);
        cur = [];
        curLines = 0;
      };
      for (const id of flowOrder(ids, merged, a.entries)) {
        const size = sizeOf(id);
        if (size > maxLines) {
          flush();
          const blocks = a.ranges.get(id);
          const sym = head.symbols.get(id);
          if (blocks && blocks.length > 0 && sym) {
            const changed = a.changedLines?.get(id);
            for (const chunk of chunkSymbol(sym, blocks, maxLines)) {
              const own = changed?.filter((l) => l >= chunk.startLine && l <= chunk.endLine);
              if (own && own.length === 0) continue; // nothing changed in this part
              push([id], own ? own.length : chunk.endLine - chunk.startLine + 1, chunk);
            }
          } else {
            push([id], size);
          }
          continue;
        }
        if (cur.length > 0) {
          const overBudget = curLines + size > maxLines || cur.length + 1 > maxItems;
          const half = curLines >= maxLines / 2 || cur.length >= maxItems / 2;
          if (overBudget || (half && !linked(id, cur))) flush();
        }
        cur.push(id);
        curLines += size;
      }
      flush();
    }

    for (let i = first; i < steps.length; i++) {
      const step = steps[i];
      const deps = new Set<string>();
      for (const id of step.items) {
        // Earlier steps holding an item linked to this one by calls/references, in either direction.
        for (const [dir, end] of [['in', 'src'], ['out', 'dst']] as const) {
          for (const e of flowEdges(id, dir)) {
            for (const sid of stepOfItem.get(e[end]) ?? []) if (sid !== step.id) deps.add(sid);
          }
        }
      }
      step.dependsOn = [...deps].sort();
      for (const id of step.items) stepOfItem.set(id, [...(stepOfItem.get(id) ?? []), step.id]);
    }
  }
  return packSteps(steps, a.groups, cfg.steps, a.areaOf ?? new Map());
}

/**
 * Merge runs of consecutive small steps into one, so a repo of many tiny groups reads in digestible steps.
 * Steps merge when they come from the same kind of group, share a PR (the first layer of their items) and
 * an area, neither is a sub-step of a large symbol, and the result stays in budget. The merged step keeps
 * the first step's id; `dependsOn` is rebuilt from the union, mapped to the surviving ids.
 */
function packSteps(
  steps: ReviewStep[], groups: ChangeGroup[], budget: { maxLines: number; maxItems: number }, areaOf: Map<string, string>,
): ReviewStep[] {
  const itemById = new Map<string, ChangeItem>();
  const groupById = new Map(groups.map((g) => [g.id, g]));
  for (const g of groups) for (const it of g.items) if (!itemById.has(it.id)) itemById.set(it.id, it);
  const dirOf = (p: string): string => `dir:${p.slice(0, Math.max(0, p.lastIndexOf('/')))}`;
  /** The PR and area a step belongs to, or null unless all its items share one first layer and one area. */
  const keyOf = (st: ReviewStep): { pr: number; area: string } | null => {
    const items = st.items.map((id) => itemById.get(id));
    if (items.some((i) => !i)) return null;
    const areas = new Set(items.map((i) => areaOf.get(i!.path) ?? dirOf(i!.path)));
    const prs = new Set(items.map((i) => i!.layers[0]));
    const pr = [...prs][0];
    return areas.size === 1 && prs.size === 1 && pr !== undefined ? { pr, area: [...areas][0]! } : null;
  };
  const packable = (st: ReviewStep): boolean => {
    const g = groupById.get(st.group);
    return !st.range && !!g && !g.mechanical && g.class !== 'cosmetic';
  };

  const out: ReviewStep[] = [];
  const mergedInto = new Map<string, string>(); // dropped step id -> surviving id
  let curKey: { pr: number; area: string } | null = null;
  let curClass: string | null = null;
  for (const st of steps) {
    const prev = out[out.length - 1];
    const key = packable(st) ? keyOf(st) : null;
    if (
      prev && key && curKey && key.pr === curKey.pr && key.area === curKey.area && curClass === groupById.get(st.group)!.class &&
      prev.lines + st.lines <= budget.maxLines && prev.items.length + st.items.length <= budget.maxItems
    ) {
      prev.items = [...prev.items, ...st.items.filter((id) => !prev.items.includes(id))];
      prev.lines += st.lines;
      prev.dependsOn = [...new Set([...prev.dependsOn, ...st.dependsOn])];
      mergedInto.set(st.id, prev.id);
      continue;
    }
    out.push({ ...st });
    curKey = key;
    curClass = key ? groupById.get(st.group)!.class : null;
  }
  for (const st of out) {
    const deps = new Set(st.dependsOn.map((d) => mergedInto.get(d) ?? d));
    deps.delete(st.id);
    st.dependsOn = [...deps].sort();
  }
  return out;
}
