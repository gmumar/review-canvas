import type { Edge, EdgeKind, EdgeSource, FileFacts, LanguageId, Trust, UnresolvedRef } from '../graph/types.ts';
import { dirId, fileId, symbolId } from './ids.ts';
import { resolveImport } from './imports.ts';

export interface ResolveInput {
  path: string;
  lang: LanguageId | null;
  facts: FileFacts | null;
}

const MAX_CANDIDATES = 3;
/**
 * A name defined more often than this is looked up in the referring file only. Scanning every definition for every
 * ref is defs × refs work, which a crafted repo could make huge; a name this common links nowhere useful anyway.
 */
const MAX_SAME_NAME = 500;
const RANK: Record<Trust, number> = { ai: 0, likely: 1, certain: 2 };

/** Receivers that mean "this object": a member call on them is looked up like a plain call. */
export const SELF_RECEIVERS: ReadonlySet<string> = new Set(['self', 'this', 'cls', 'super']);

/** The module name a file is imported as: its base name, or its folder's for `__init__.py`, `index.*` and `mod.rs`. */
function moduleName(path: string): string {
  const parts = path.split('/');
  const base = parts[parts.length - 1]!.replace(/\.[^.]*$/, '');
  return (base === '__init__' || base === 'index' || base === 'mod') && parts.length > 1 ? parts[parts.length - 2]! : base;
}

export function family(lang: LanguageId): string {
  return lang === 'javascript' || lang === 'typescript' || lang === 'tsx' ? 'js' : lang;
}

function dirname(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

interface Sym {
  id: string;
  path: string;
  name: string;
  kind: string;
  qualifiedName: string;
}

/** Symbol kinds a 'use' ref may link to: a bare name elsewhere is too often a local of the same name. */
const TYPE_KINDS: ReadonlySet<string> = new Set(['class', 'interface', 'type']);

export function resolveGraph(files: ResolveInput[]): { edges: Edge[]; unresolved: UnresolvedRef[] } {
  const edgeMap = new Map<string, Edge>();
  const unresolved: UnresolvedRef[] = [];
  const add = (src: string, dst: string, kind: EdgeKind, trust: Trust, source: EdgeSource) => {
    if (src === dst) return;
    const key = `${src}\0${dst}\0${kind}`;
    const prev = edgeMap.get(key);
    if (!prev || RANK[trust] > RANK[prev.trust]) edgeMap.set(key, { src, dst, kind, trust, source });
  };

  const paths = new Set(files.map((f) => f.path));
  const filesByDir = new Map<string, string[]>();
  for (const f of files) {
    const d = dirname(f.path);
    (filesByDir.get(d) ?? filesByDir.set(d, []).get(d)!).push(f.path);
  }

  // symbol ids per file + name maps (per family)
  const symIds = new Map<string, string[]>();
  const byName = new Map<string, Map<string, Sym[]>>(); // family -> name -> syms
  const fileLang = new Map<string, LanguageId | null>();
  for (const f of files) {
    fileLang.set(f.path, f.lang);
    if (!f.facts) continue;
    const ids = f.facts.symbols.map((s) => symbolId(f.path, s));
    symIds.set(f.path, ids);
    if (!f.lang) continue;
    const fam = family(f.lang);
    const m = byName.get(fam) ?? byName.set(fam, new Map()).get(fam)!;
    f.facts.symbols.forEach((s, i) => {
      (m.get(s.name) ?? m.set(s.name, []).get(s.name)!).push({ id: ids[i]!, path: f.path, name: s.name, kind: s.kind, qualifiedName: s.qualifiedName });
    });
  }

  const commonByPath = new Map<Sym[], Map<string, Sym[]>>();

  // contains: dirs and files
  for (const f of files) {
    const parts = f.path.split('/');
    let parent = '';
    for (let i = 0; i < parts.length - 1; i++) {
      const cur = parent === '' ? parts[i]! : `${parent}/${parts[i]}`;
      add(dirId(parent), dirId(cur), 'contains', 'certain', 'ast');
      parent = cur;
    }
    add(dirId(parent), fileId(f.path), 'contains', 'certain', 'ast');
  }

  for (const f of files) {
    if (!f.facts) continue;
    const ids = symIds.get(f.path)!;
    const fid = fileId(f.path);

    // contains: symbols
    const byQn = new Map<string, string>();
    f.facts.symbols.forEach((s, i) => {
      if (!byQn.has(s.qualifiedName)) byQn.set(s.qualifiedName, ids[i]!);
    });
    f.facts.symbols.forEach((s, i) => {
      const dot = s.qualifiedName.lastIndexOf('.');
      const parent = dot < 0 ? undefined : byQn.get(s.qualifiedName.slice(0, dot));
      add(parent ?? fid, ids[i]!, 'contains', 'certain', 'ast');
    });

    // imports
    const importedFiles = new Set<string>();
    if (f.lang) {
      for (const imp of f.facts.imports) {
        const r = resolveImport(f.path, f.lang, imp.source, paths);
        if (!r) continue;
        add(fid, r.target, 'imports', r.trust, 'rule');
        if (r.target.startsWith('file:')) importedFiles.add(r.target.slice(5));
        else for (const p of filesByDir.get(r.target.slice(4)) ?? []) importedFiles.add(p);
      }
    }

    // refs
    if (!f.lang) continue;
    const names = byName.get(family(f.lang));
    const pool = (name: string): Sym[] => {
      const all = names?.get(name) ?? [];
      if (all.length <= MAX_SAME_NAME) return all;
      let byPath = commonByPath.get(all);
      if (!byPath) {
        byPath = new Map();
        for (const c of all) (byPath.get(c.path) ?? byPath.set(c.path, []).get(c.path)!).push(c);
        commonByPath.set(all, byPath);
      }
      return byPath.get(f.path) ?? [];
    };
    for (const ref of f.facts.refs) {
      const src = ref.enclosing === null ? fid : (ids[ref.enclosing] ?? fid);
      const kind: EdgeKind = ref.kind === 'call' ? 'calls' : 'references';
      const isUse = ref.kind === 'use';
      const encQn = ref.enclosing === null ? null : f.facts.symbols[ref.enclosing]?.qualifiedName;
      const cands = pool(ref.name).filter(
        // A use links only to a type, and never from a member up to its own container (`Client.copy` naming `Client`).
        (c) => !isUse || (TYPE_KINDS.has(c.kind) && !(c.path === f.path && encQn?.startsWith(`${c.qualifiedName}.`))),
      );
      const receiver = ref.member ? (ref.receiver ?? '?') : null;
      if (receiver !== null && !SELF_RECEIVERS.has(receiver.split('.')[0]!)) {
        // `services.job_status()`: when the receiver names an imported module, look only there.
        const mod = receiver.slice(receiver.lastIndexOf('.') + 1);
        const inModule = cands.filter((c) => importedFiles.has(c.path) && moduleName(c.path) === mod);
        if (inModule.length >= 1) {
          for (const c of inModule.slice(0, MAX_CANDIDATES)) add(src, c.id, kind, 'likely', 'rule');
          continue;
        }
      }
      const same = cands.filter((c) => c.path === f.path);
      if (same.length === 1) {
        if (ref.member) add(src, same[0]!.id, kind, 'likely', 'rule');
        else add(src, same[0]!.id, kind, 'certain', 'ast');
        continue;
      }
      if (same.length >= 2) {
        for (const c of same.slice(0, MAX_CANDIDATES)) add(src, c.id, kind, 'likely', 'rule');
        continue;
      }
      const imported = cands.filter((c) => importedFiles.has(c.path));
      if (imported.length >= 1) {
        for (const c of imported.slice(0, MAX_CANDIDATES)) add(src, c.id, kind, 'likely', 'rule');
        continue;
      }
      if (cands.length === 1) {
        add(src, cands[0]!.id, kind, 'likely', 'rule');
        continue;
      }
      if (isUse) continue; // most capitalized names are not ours (builtins, library types): not worth a gap
      unresolved.push({ src, name: ref.name, kind: ref.kind, path: f.path, line: ref.line, member: ref.member, receiver });
    }
  }

  return { edges: [...edgeMap.values()], unresolved };
}
