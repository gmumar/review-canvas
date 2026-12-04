import { diffArrays } from 'diff';
import type { SymbolChange } from '../diff/symbols.ts';
import type { CommitGraph } from '../graph/load.ts';
import { readLines } from '../mcp/read-tools.ts';
import type { ReviewSession } from '../session/session.ts';
import { restSets } from './tree.ts';

export interface DiffLine { kind: 'same' | 'add' | 'del' | 'gap'; base?: number; head?: number; text: string }
export interface SymbolDiff { id: string; path: string; basePath?: string; lang: string | null; kind: string; lines: DiffLine[]; formatOnly: boolean }

const LANG: Record<string, string> = {
  py: 'python', ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript',
  go: 'go', rs: 'rust', java: 'java', rb: 'ruby', c: 'c', h: 'c', cpp: 'cpp', cs: 'csharp',
};
const langOf = (path: string): string | null => LANG[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? null;

async function slice(s: ReviewSession, g: CommitGraph, path: string, from: number, to: number): Promise<string[]> {
  return (await readLines(s, path, g))?.slice(from - 1, to) ?? [];
}

/** Base text against head text, line by line, numbering from `b` and `h`. */
function lineDiff(baseLines: string[], headLines: string[], b: number, h: number): DiffLine[] {
  const lines: DiffLine[] = [];
  for (const part of diffArrays(baseLines, headLines)) {
    for (const text of part.value) {
      if (part.added) lines.push({ kind: 'add', head: h++, text });
      else if (part.removed) lines.push({ kind: 'del', base: b++, text });
      else lines.push({ kind: 'same', base: b++, head: h++, text });
    }
  }
  return lines;
}

/** A whole file (`file:<path>`): base text against head text. Added files are all `add`, removed ones all `del`. */
async function fileDiff(s: ReviewSession, id: string): Promise<SymbolDiff> {
  const path = id.slice('file:'.length);
  const head = await readLines(s, path, s.head);
  const base = await readLines(s, path, s.base);
  if (head === null && base === null) throw new Error(`not found: ${id}`);
  const lines = lineDiff(base ?? [], head ?? [], 1, 1);
  const squash = (xs: string[]): string => xs.map(x => x.replace(/\s+/g, '')).join('\n');
  const formatOnly = head !== null && base !== null && lines.some(l => l.kind !== 'same') && squash(base) === squash(head);
  return { id, path, lang: langOf(path), kind: 'file', lines, formatOnly };
}

/** The lines of a file's `rest:imports:<path>` or `rest:other:<path>` row: the file's diff cut down to them, with a `gap` where lines are skipped. */
async function restDiff(s: ReviewSession, id: string): Promise<SymbolDiff> {
  const m = /^rest:(imports|other):(.+)$/.exec(id);
  if (m === null) throw new Error(`not found: ${id}`);
  const part = m[1] as 'imports' | 'other';
  const path = m[2]!;
  const head = await readLines(s, path, s.head);
  const base = await readLines(s, path, s.base);
  if (head === null && base === null) throw new Error(`not found: ${id}`);
  const sets = await restSets(s, path, { added: s.analysis.changedLineNos[path] ?? [], removed: s.analysis.removedLineNos[path] ?? [] });
  const inHead = new Set(sets?.[part].head);
  const inBase = new Set(sets?.[part].base);
  const all = lineDiff(base ?? [], head ?? [], 1, 1);
  const lines: DiffLine[] = [];
  let prev = -2;
  all.forEach((l, i) => {
    if (!((l.head !== undefined && inHead.has(l.head)) || (l.base !== undefined && inBase.has(l.base)))) return;
    if (prev >= 0 && i !== prev + 1) lines.push({ kind: 'gap', text: '' });
    lines.push(l);
    prev = i;
  });
  return { id, path, lang: langOf(path), kind: part, lines, formatOnly: false };
}

/** Base text against head text of one symbol, or of a whole file for a `file:` id. Added symbols are all `add`, removed ones are all `del` (read from base). */
export async function symbolDiff(s: ReviewSession, id: string): Promise<SymbolDiff> {
  if (id.startsWith('file:')) return fileDiff(s, id);
  if (id.startsWith('rest:')) return restDiff(s, id);
  let change: SymbolChange | undefined;
  for (const l of s.analysis.report.layers) for (const c of l.changes) if (c.id === id || c.baseId === id) change = c;
  const head = s.head.symbols.get(id) ?? (change ? s.head.symbols.get(change.id) : undefined);
  const base = s.base.symbols.get(change?.baseId ?? id);
  if (!head && !base) throw new Error(`not found: ${id}`);

  const headLines = head ? await slice(s, s.head, head.path, head.startLine, head.endLine) : [];
  const baseLines = base ? await slice(s, s.base, base.path, base.startLine, base.endLine) : [];
  const lines = lineDiff(baseLines, headLines, base?.startLine ?? 1, head?.startLine ?? 1);
  const squash = (xs: string[]): string => xs.map(x => x.replace(/\s+/g, '')).join('\n');
  const formatOnly = change?.kind === 'format-only'
    || (head !== undefined && base !== undefined && lines.some(l => l.kind !== 'same') && squash(baseLines) === squash(headLines));
  const shown = head ?? base!;
  return {
    id, path: shown.path, ...(base && head && base.path !== head.path ? { basePath: base.path } : {}),
    lang: langOf(shown.path), kind: shown.kind, lines, formatOnly,
  };
}
