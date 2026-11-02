import type { ChangeKind, SymbolChange } from '../diff/symbols.ts';

export interface Rewrite { id: string; qualifiedName: string; path: string; introducedIn: number; rewrittenIn: number; kind: ChangeKind }

const REWRITE_KINDS: ReadonlySet<ChangeKind> = new Set(['modified', 'removed', 'renamed', 'moved']);

interface Tracked { id: string; qualifiedName: string; path: string; introducedIn: number }

/** Finds symbols introduced in one layer and rewritten in a later one. Layers are in stack order. */
export function findRewrites(layers: { index: number; changes: SymbolChange[] }[]): Rewrite[] {
  const tracked = new Map<string, Tracked>(); // current id -> origin
  const out: Rewrite[] = [];
  for (const layer of [...layers].sort((a, b) => a.index - b.index)) {
    const carried: [string, string, Tracked][] = []; // [oldKey, newKey, origin]
    const dropped: string[] = [];
    for (const c of layer.changes) {
      if (!REWRITE_KINDS.has(c.kind)) continue;
      const key = c.baseId ?? c.id;
      const origin = tracked.get(key);
      if (!origin || origin.introducedIn >= layer.index) continue;
      out.push({ id: origin.id, qualifiedName: origin.qualifiedName, path: origin.path, introducedIn: origin.introducedIn, rewrittenIn: layer.index, kind: c.kind });
      if (c.kind === 'removed') dropped.push(key);
      else if (c.id !== key) carried.push([key, c.id, origin]);
    }
    for (const k of dropped) tracked.delete(k);
    for (const [oldKey] of carried) tracked.delete(oldKey);
    for (const [, newKey, origin] of carried) tracked.set(newKey, origin);
    for (const c of layer.changes) {
      if ((c.kind === 'added' || c.kind === 'modified') && !tracked.has(c.id)) {
        tracked.set(c.id, { id: c.id, qualifiedName: c.qualifiedName, path: c.path, introducedIn: layer.index });
      }
    }
  }
  return out;
}
