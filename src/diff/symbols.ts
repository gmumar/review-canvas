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
  const baseKids = childNames(base);
  const headKids = childNames(head);

  // Pass 1: renames within one file. Needs real content, so trivial bodies never pair.
  const renamePool = new Map<string, GraphSymbol[]>();
  for (const b of unmatchedBase) push(renamePool, `${b.path}\0${b.kind}\0${b.codeHash}`, b);
  const used = new Set<string>();
  const paired = new Set<string>();
  for (const h of unmatchedHead) {
    const list = renamePool.get(`${h.path}\0${h.kind}\0${h.codeHash}`);
    if (!list) continue;
    const idx = list.findIndex((b) => b.name !== h.name && sameShape(b, h, baseKids, headKids));
    if (idx < 0) continue;
    const [b] = list.splice(idx, 1);
    used.add(b.id);
    paired.add(h.id);
    out.push(change('renamed', h, b));
  }

  // Pass 2: moves across files. Same qualified name and kind, identical code.
  const movePool = new Map<string, GraphSymbol[]>();
  for (const b of unmatchedBase) if (!used.has(b.id)) push(movePool, `${b.qualifiedName}\0${b.kind}\0${b.codeHash}`, b);
  for (const h of unmatchedHead) {
    if (paired.has(h.id)) continue;
    const list = movePool.get(`${h.qualifiedName}\0${h.kind}\0${h.codeHash}`);
    if (!list) continue;
    const idx = list.findIndex((b) => b.path !== h.path);
    if (idx < 0) continue;
    const [b] = list.splice(idx, 1);
    used.add(b.id);
    paired.add(h.id);
    out.push(change('moved', h, b));
  }

  for (const h of unmatchedHead) if (!paired.has(h.id)) out.push(change('added', h));
  for (const b of unmatchedBase) if (!used.has(b.id)) out.push(change('removed', b));

  return out.sort((a, b) => a.path.localeCompare(b.path) || a.startLine - b.startLine);
}

const MIN_RENAME_TOKENS = 8;

function push<T>(m: Map<string, T[]>, key: string, v: T): void {
  const list = m.get(key);
  if (list) list.push(v);
  else m.set(key, [v]);
}

/** path + parent qualified name -> sorted names of direct children, within one file. */
function childNames(syms: GraphSymbol[]): Map<string, string> {
  const lists = new Map<string, string[]>();
  for (const s of syms) {
    if (s.qualifiedName === s.name) continue;
    push(lists, `${s.path}\0${s.qualifiedName.slice(0, -(s.name.length + 1))}`, s.name);
  }
  return new Map([...lists].map(([k, v]) => [k, v.sort().join('\0')]));
}

function sameShape(b: GraphSymbol, h: GraphSymbol, baseKids: Map<string, string>, headKids: Map<string, string>): boolean {
  if (!b.hasChildren && !h.hasChildren) return h.codeTokens >= MIN_RENAME_TOKENS;
  if (b.hasChildren !== h.hasChildren) return false;
  const bk = baseKids.get(`${b.path}\0${b.qualifiedName}`);
  const hk = headKids.get(`${h.path}\0${h.qualifiedName}`);
  return bk !== undefined && bk !== '' && bk === hk;
}
