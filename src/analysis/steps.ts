import type { Config } from '../config/config.ts';
import type { Repo } from '../git/repo.ts';
import type { CommitGraph } from '../graph/load.ts';
import type { GraphSymbol } from '../graph/types.ts';
import { symbolBlocksMany } from '../index/extract.ts';
import { loadLanguage } from '../lang/registry.ts';
import type { ChangeGroup } from './groups.ts';

const CONTAINER_KINDS = new Set<string>(['class', 'interface', 'module']);

type Range = { startLine: number; endLine: number };

/** One move in a story: `item` is reached `from` a changed function (or the story's start) `via` unchanged ones. */
export interface Hop {
  item: string;
  from: string | null;
  via: string[];
  /** start: the story's first change. calls: reached by a call. inside: defined inside `from`. uses / used-by: a detour over a reference. also: the tail. */
  how: 'start' | 'calls' | 'inside' | 'uses' | 'used-by' | 'also';
}

/** A story follows one entry point's calls through the changes. */
export interface Story { index: number; entry: string; entryKind: 'main' | 'registered' | 'no-callers' | null; title: string }

export interface ReviewStep {
  id: string; // `story<k>.s<n>`, a part `story<k>.s<n>.<p>`, or `also.s<n>` for the tail
  group: string; // group of the first item
  items: string[];
  range?: Range; // set only for a part of one large symbol
  lines: number;
  dependsOn: string[]; // earlier step ids
  /** Index into the stories; -1 for the "Also changed" tail. Absent on hand-made steps. */
  story?: number;
  role?: 'start' | 'next' | 'detour' | 'also';
  hops?: Hop[];
  part?: { n: number; of: number };
  /** The plain sentence that tells this step, from the graph alone. */
  text?: string;
}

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
export function chunkSymbol(s: { startLine: number; endLine: number }, blocks: Range[], maxLines: number): Range[] {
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
