import type { LanguageId, Trust } from '../graph/types.ts';
import { fileId, dirId } from './ids.ts';

export interface ResolvedImport {
  target: string;
  trust: Trust;
}

const JS_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.d.ts'];

function dirname(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

function join(...parts: string[]): string | null {
  const out: string[] = [];
  for (const part of parts.join('/').split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}

interface PathIndex {
  suffixes: Map<string, string[]>;
  goDirs: Set<string>;
}
const indexCache = new WeakMap<ReadonlySet<string>, PathIndex>();

function indexFor(paths: ReadonlySet<string>): PathIndex {
  let idx = indexCache.get(paths);
  if (idx) return idx;
  idx = { suffixes: new Map(), goDirs: new Set() };
  for (const p of paths) {
    let i = -1;
    do {
      const key = p.slice(i + 1);
      const list = idx.suffixes.get(key);
      if (list) list.push(p);
      else idx.suffixes.set(key, [p]);
      i = p.indexOf('/', i + 1);
    } while (i >= 0);
    if (p.endsWith('.go')) idx.goDirs.add(dirname(p));
  }
  indexCache.set(paths, idx);
  return idx;
}

function uniqueSuffix(suffix: string, paths: ReadonlySet<string>): string | null {
  const list = indexFor(paths).suffixes.get(suffix);
  return list && list.length === 1 ? list[0]! : null;
}

const certain = (p: string): ResolvedImport => ({ target: fileId(p), trust: 'certain' });
const likely = (p: string): ResolvedImport => ({ target: fileId(p), trust: 'likely' });

function resolveJs(from: string, source: string, paths: ReadonlySet<string>): ResolvedImport | null {
  if (!source.startsWith('.')) return null;
  const base = join(dirname(from), source);
  if (base === null) return null;
  const candidates = [base, ...JS_EXTS.map((e) => base + e), ...JS_EXTS.map((e) => `${base}/index${e}`)];
  const m = /^(.*)\.(js|jsx|mjs|cjs)$/.exec(base);
  if (m) {
    const tsExts: Record<string, string[]> = { js: ['.ts', '.tsx'], jsx: ['.tsx'], mjs: ['.mts'], cjs: ['.cts'] };
    for (const e of tsExts[m[2]!]!) candidates.push(m[1]! + e);
  }
  const hit = candidates.find((c) => c !== '' && paths.has(c));
  return hit ? certain(hit) : null;
}

function resolvePython(from: string, source: string, paths: ReadonlySet<string>): ResolvedImport | null {
  const dots = /^\.*/.exec(source)![0].length;
  const segs = source.slice(dots).split('.').filter(Boolean);
  if (segs.length === 0) return null;
  if (dots > 0) {
    let dir = dirname(from);
    for (let i = 1; i < dots; i++) {
      if (dir === '') return null;
      dir = dirname(dir);
    }
    const p = join(dir, segs.join('/'));
    if (p === null) return null;
    const hit = [`${p}.py`, `${p}/__init__.py`].find((c) => paths.has(c));
    return hit ? certain(hit) : null;
  }
  const p = segs.join('/');
  const exact = [`${p}.py`, `${p}/__init__.py`].find((c) => paths.has(c));
  if (exact) return likely(exact);
  const suf = uniqueSuffix(`${p}.py`, paths) ?? uniqueSuffix(`${p}/__init__.py`, paths);
  return suf ? likely(suf) : null;
}

function resolveGo(source: string, paths: ReadonlySet<string>): ResolvedImport | null {
  const dirs = indexFor(paths).goDirs;
  const segs = source.split('/').filter(Boolean);
  for (let i = 0; i < segs.length; i++) {
    const d = segs.slice(i).join('/');
    if (dirs.has(d)) return { target: dirId(d), trust: 'likely' };
  }
  return null;
}

function resolveRust(from: string, source: string, paths: ReadonlySet<string>): ResolvedImport | null {
  if (!source.includes('::')) {
    const dir = dirname(from);
    const hit = [join(dir, `${source}.rs`), join(dir, `${source}/mod.rs`)].find((c) => c && paths.has(c));
    return hit ? certain(hit) : null;
  }
  const segs = source.split('::');
  if (segs[0] !== 'crate') return null;
  const rest = segs.slice(1);
  for (let k = rest.length; k >= 1; k--) {
    const p = `src/${rest.slice(0, k).join('/')}`;
    const hit = [`${p}.rs`, `${p}/mod.rs`].find((c) => paths.has(c));
    if (hit) return likely(hit);
  }
  return null;
}

function resolveJava(source: string, paths: ReadonlySet<string>): ResolvedImport | null {
  const hit = uniqueSuffix(source.split('.').join('/') + '.java', paths);
  return hit ? likely(hit) : null;
}

function resolveC(from: string, source: string, paths: ReadonlySet<string>): ResolvedImport | null {
  const rel = join(dirname(from), source);
  if (rel !== null && paths.has(rel)) return certain(rel);
  const hit = uniqueSuffix(source, paths);
  return hit ? likely(hit) : null;
}

/** No real import path is this long. */
const MAX_IMPORT_LENGTH = 1000;

export function resolveImport(
  fromPath: string,
  lang: LanguageId,
  source: string,
  paths: ReadonlySet<string>,
): ResolvedImport | null {
  // Resolvers try every prefix or suffix of the import's segments: a long one costs its length squared.
  if (source.length > MAX_IMPORT_LENGTH) return null;
  switch (lang) {
    case 'javascript':
    case 'typescript':
    case 'tsx':
      return resolveJs(fromPath, source, paths);
    case 'python':
      return resolvePython(fromPath, source, paths);
    case 'go':
      return resolveGo(source, paths);
    case 'rust':
      return resolveRust(fromPath, source, paths);
    case 'java':
      return resolveJava(source, paths);
    case 'c':
      return resolveC(fromPath, source, paths);
  }
}
