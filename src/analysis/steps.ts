import type { Config } from '../config/config.ts';
import type { Repo } from '../git/repo.ts';
import type { CommitGraph } from '../graph/load.ts';
import type { Edge, GraphSymbol } from '../graph/types.ts';
import { symbolBlocks } from '../index/extract.ts';
import { loadLanguage } from '../lang/registry.ts';
import type { ChangeGroup } from './groups.ts';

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

/** Blocks of each symbol longer than `maxLines`, read from the graph's commit (one blob read per file). */
export async function largeSymbolRanges(
  repo: Repo, g: CommitGraph, ids: string[], maxLines: number,
): Promise<Map<string, Range[]>> {
  const large = ids.map((id) => g.symbols.get(id)).filter((s): s is GraphSymbol => !!s && s.endLine - s.startLine + 1 > maxLines);
  const fileOf = new Map(g.files.map((f) => [f.path, f]));
  const wanted = new Set<string>();
  for (const s of large) {
    const f = fileOf.get(s.path);
    if (f && f.lang) wanted.add(f.blobSha);
  }
  const sources = new Map<string, string>();
  for await (const b of repo.readBlobs([...wanted])) sources.set(b.sha, b.content.toString('utf8'));

  const out = new Map<string, Range[]>();
  for (const s of large) {
    const f = fileOf.get(s.path);
    const src = f && sources.get(f.blobSha);
    if (!f || !f.lang || src === undefined) continue;
    const blocks = symbolBlocks(await loadLanguage(f.lang), src, s);
    if (blocks.length > 0) out.set(s.id, blocks);
  }
  return out;
}

export function splitGroups(a: {
  groups: ChangeGroup[]; head: CommitGraph; base: CommitGraph; entries: Set<string>;
  ranges: Map<string, Range[]>; cfg: Config;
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
    const s = head.symbols.get(id) ?? base.symbols.get(id);
    return s ? s.endLine - s.startLine + 1 : 1;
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
          if (blocks && blocks.length > 0) {
            let start = blocks[0].startLine;
            let end = blocks[0].endLine;
            for (const b of blocks.slice(1)) {
              if (b.endLine - start + 1 > maxLines) {
                push([id], end - start + 1, { startLine: start, endLine: end });
                start = b.startLine;
              }
              end = b.endLine;
            }
            push([id], end - start + 1, { startLine: start, endLine: end });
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
  return steps;
}
