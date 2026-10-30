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

function uniqueSuffix(suffix: string, paths: ReadonlySet<string>): string | null {
  let found: string | null = null;
  for (const p of paths) {
    if (p === suffix || p.endsWith('/' + suffix)) {
      if (found !== null) return null;
      found = p;
    }
  }
  return found;
}

const certain = (p: string): ResolvedImport => ({ target: fileId(p), trust: 'certain' });
const likely = (p: string): ResolvedImport => ({ target: fileId(p), trust: 'likely' });

function resolveJs(from: string, source: string, paths: ReadonlySet<string>): ResolvedImport | null {
  if (!source.startsWith('.')) return null;
  const base = join(dirname(from), source);
  if (base === null) return null;
  const candidates = [base, ...JS_EXTS.map((e) => base + e), ...JS_EXTS.map((e) => `${base}/index${e}`)];
  const hit = candidates.find((c) => c !== '' && paths.has(c));
  return hit ? certain(hit) : null;
}

function resolvePython(from: string, source: string, paths: ReadonlySet<string>): ResolvedImport | null {
  const dots = /^\.*/.exec(source)![0].length;
  const segs = source.slice(dots).split('.').filter(Boolean);
  if (segs.length === 0) return null;
  if (dots > 0) {
    let dir = dirname(from);
    for (let i = 1; i < dots; i++) dir = dirname(dir);
    const p = join(dir, segs.join('/'));
    if (p === null) return null;
    const hit = [`${p}.py`, `${p}/__init__.py`].find((c) => paths.has(c));
    return hit ? certain(hit) : null;
  }
  const p = segs.join('/');
  const exact = [`${p}.py`, `${p}/__init__.py`].find((c) => paths.has(c));
  if (exact) return certain(exact);
  const suf = uniqueSuffix(`${p}.py`, paths) ?? uniqueSuffix(`${p}/__init__.py`, paths);
  return suf ? likely(suf) : null;
}

function resolveGo(source: string, paths: ReadonlySet<string>): ResolvedImport | null {
  const dirs = new Set<string>();
  for (const p of paths) if (p.endsWith('.go')) dirs.add(dirname(p));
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
    if (hit) return certain(hit);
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

export function resolveImport(
  fromPath: string,
  lang: LanguageId,
  source: string,
  paths: ReadonlySet<string>,
): ResolvedImport | null {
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
