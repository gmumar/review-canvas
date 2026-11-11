import type { CommitGraph } from '../graph/load.ts';

/** One search result: a symbol (`sym:`) or a file (`file:`). */
export interface SearchHit { id: string; kind: string; name: string; path: string; line?: number; changed: boolean }

const MAX_HITS = 30;

/** How well `q` (lower case) matches `text`: 0 exact, 1 prefix, 2 word start, 3 substring, 4 in order (fuzzy), null none. */
export function matchRank(text: string, q: string): number | null {
  const t = text.toLowerCase();
  if (t === q) return 0;
  if (t.startsWith(q)) return 1;
  const i = t.indexOf(q);
  if (i > 0) return /[^a-z0-9]/.test(t[i - 1]!) || (text[i] !== t[i]) ? 2 : 3;
  let at = 0;
  for (const ch of q) { at = t.indexOf(ch, at); if (at < 0) return null; at++; }
  return 4;
}

/**
 * Symbols and files in `g` whose name matches `query`, best first: closer matches, then changed ones, then shorter
 * names. A query with a `/` or `.` also matches against the symbol's path and qualified name.
 */
export function search(g: CommitGraph, query: string, changed: (id: string) => boolean, cap = MAX_HITS): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (q === '') return [];
  const wide = /[/.]/.test(q);
  const scored: { hit: SearchHit; rank: number }[] = [];
  const consider = (hit: SearchHit, texts: string[]): void => {
    let best: number | null = null;
    for (const t of texts) { const r = matchRank(t, q); if (r !== null && (best === null || r < best)) best = r; }
    if (best !== null) scored.push({ hit, rank: best });
  };
  for (const s of g.symbols.values()) {
    if (s.kind === 'module') continue;
    consider({ id: s.id, kind: s.kind, name: s.qualifiedName, path: s.path, line: s.startLine, changed: changed(s.id) },
      wide ? [s.name, s.qualifiedName, `${s.path}/${s.qualifiedName}`] : [s.name, s.qualifiedName]);
  }
  for (const f of g.files) {
    const id = `file:${f.path}`;
    const base = f.path.slice(f.path.lastIndexOf('/') + 1);
    consider({ id, kind: 'file', name: base, path: f.path, changed: changed(id) }, wide ? [base, f.path] : [base]);
  }
  scored.sort((a, b) => a.rank - b.rank || Number(b.hit.changed) - Number(a.hit.changed)
    || a.hit.name.length - b.hit.name.length || a.hit.path.localeCompare(b.hit.path) || a.hit.name.localeCompare(b.hit.name));
  return scored.slice(0, cap).map((s) => s.hit);
}
