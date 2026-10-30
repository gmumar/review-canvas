import type { GraphSymbol } from '../graph/types.ts';

export type ChangeKind = 'added' | 'removed' | 'modified' | 'format-only' | 'comment-only' | 'moved' | 'renamed';

export interface SymbolChange {
  kind: ChangeKind;
  id: string;
  baseId?: string;
  path: string;
  basePath?: string;
  name: string;
  qualifiedName: string;
  startLine: number;
  endLine: number;
}

const change = (kind: ChangeKind, s: GraphSymbol, base?: GraphSymbol): SymbolChange => ({
  kind,
  id: s.id,
  ...(base ? { baseId: base.id, ...(base.path !== s.path ? { basePath: base.path } : {}) } : {}),
  path: s.path,
  name: s.name,
  qualifiedName: s.qualifiedName,
  startLine: s.startLine,
  endLine: s.endLine,
});

export function diffSymbols(base: GraphSymbol[], head: GraphSymbol[]): SymbolChange[] {
  const out: SymbolChange[] = [];
  const baseById = new Map(base.map((s) => [s.id, s]));
  const headIds = new Set(head.map((s) => s.id));
  const unmatchedHead: GraphSymbol[] = [];

  for (const h of head) {
    const b = baseById.get(h.id);
    if (!b) {
      unmatchedHead.push(h);
    } else if (b.codeHash !== h.codeHash) {
      out.push(change('modified', h));
    } else if (b.tokensHash !== h.tokensHash) {
      out.push(change('comment-only', h));
    } else if (b.textHash !== h.textHash && !h.hasChildren) {
      out.push(change('format-only', h));
    }
  }

  const unmatchedBase = base.filter((b) => !headIds.has(b.id));
  const pool = new Map<string, GraphSymbol[]>();
  for (const b of unmatchedBase) {
    const key = `${b.kind}\0${b.codeHash}`;
    const list = pool.get(key);
    if (list) list.push(b);
    else pool.set(key, [b]);
  }
  const used = new Set<string>();

  for (const h of unmatchedHead) {
    const list = pool.get(`${h.kind}\0${h.codeHash}`);
    if (!list) continue;
    let idx = list.findIndex((b) => b.path === h.path);
    if (idx < 0) idx = 0;
    if (list.length === 0) continue;
    const [b] = list.splice(idx, 1);
    used.add(b.id);
    out.push(change(b.path === h.path ? 'renamed' : 'moved', h, b));
  }
  for (const h of unmatchedHead) {
    if (!out.some((c) => c.id === h.id && c.kind !== 'removed')) out.push(change('added', h));
  }
  for (const b of unmatchedBase) if (!used.has(b.id)) out.push(change('removed', b));

  return out.sort((a, b) => a.path.localeCompare(b.path) || a.startLine - b.startLine);
}
