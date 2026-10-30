import type { SymbolFact } from '../graph/types.ts';

export function dirId(path: string): string {
  return `dir:${path === '' ? '.' : path}`;
}

export function fileId(path: string): string {
  return `file:${path}`;
}

export function symbolId(path: string, s: Pick<SymbolFact, 'qualifiedName' | 'kind' | 'ordinal'>): string {
  const base = `sym:${path}#${s.qualifiedName}:${s.kind}`;
  return s.ordinal >= 2 ? `${base}~${s.ordinal}` : base;
}
