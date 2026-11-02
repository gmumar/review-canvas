import type { Config } from '../config/config.ts';
import type { CommitGraph } from '../graph/load.ts';
import type { GraphSymbol, Trust } from '../graph/types.ts';
import type { Store } from '../store/store.ts';
import { isTestPath, isTestSymbol } from './tests.ts';

export interface EntryPoint { id: string; kind: 'main' | 'registered' | 'no-callers' }
export interface EntryPath { nodes: string[]; trust: Trust } // entry ... target; trust = weakest edge

const MAX_DEPTH = 12;
const TRUST_RANK: Record<Trust, number> = { certain: 2, likely: 1, ai: 0 };
const isCallable = (s: GraphSymbol): boolean => s.kind === 'function' || s.kind === 'method';

export function findEntries(store: Store, g: CommitGraph, cfg: Config): EntryPoint[] {
  const found = new Map<string, EntryPoint['kind']>();
  const add = (id: string, kind: EntryPoint['kind']): void => {
    if (!found.has(id)) found.set(id, kind);
  };

  const byName = new Map<string, GraphSymbol[]>();
  for (const s of [...g.symbols.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (!isCallable(s) || isTestSymbol(s, cfg)) continue;
    const list = byName.get(s.name);
    if (list) list.push(s);
    else byName.set(s.name, [s]);
    if (s.name === 'main') add(s.id, 'main');
  }

  const registered: string[] = [];
  for (const f of g.files) {
    if (f.lang === null || f.status !== 'parsed' || isTestPath(f.path, cfg)) continue;
    const facts = store.getBlobFacts(f.blobSha, f.lang);
    for (const e of facts?.entries ?? []) {
      if (e.name === null) {
        add(`file:${f.path}`, 'main');
        continue;
      }
      const cands = byName.get(e.name) ?? [];
      const local = cands.find((s) => s.path === f.path);
      const target = local ?? (cands.length === 1 ? cands[0] : undefined);
      if (target) registered.push(target.id);
    }
  }
  for (const id of registered) add(id, 'registered');

  for (const list of byName.values()) {
    for (const s of list) {
      const incoming = g.in.get(s.id) ?? [];
      if (!incoming.some((e) => e.kind === 'calls' || e.kind === 'references')) add(s.id, 'no-callers');
    }
  }

  return [...found].map(([id, kind]) => ({ id, kind })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Shortest call chains from entries down to `target`: backward BFS over `calls`, one path per entry. */
export function entryPaths(g: CommitGraph, target: string, entries: EntryPoint[], max: number): EntryPath[] {
  const entryIds = new Set(entries.map((e) => e.id));
  if (entryIds.has(target)) return [{ nodes: [target], trust: 'certain' }];

  const next = new Map<string, { to: string; trust: Trust }>(); // node -> its successor towards target
  const seen = new Set<string>([target]);
  const hits: { id: string; depth: number }[] = [];
  let frontier = [target];
  for (let depth = 1; depth <= MAX_DEPTH && frontier.length > 0; depth++) {
    const level: string[] = [];
    for (const id of frontier) {
      const callers = (g.in.get(id) ?? []).filter((e) => e.kind === 'calls').sort((a, b) => (a.src < b.src ? -1 : a.src > b.src ? 1 : 0));
      for (const e of callers) {
        if (seen.has(e.src)) continue;
        seen.add(e.src);
        next.set(e.src, { to: id, trust: e.trust });
        if (entryIds.has(e.src)) hits.push({ id: e.src, depth });
        else level.push(e.src);
      }
    }
    frontier = level;
  }

  const paths = hits.map((h) => {
    const nodes = [h.id];
    let trust: Trust = 'certain';
    for (let cur = next.get(h.id); cur; cur = next.get(cur.to)) {
      nodes.push(cur.to);
      if (TRUST_RANK[cur.trust] < TRUST_RANK[trust]) trust = cur.trust;
    }
    return { nodes, trust };
  });
  paths.sort((a, b) => a.nodes.length - b.nodes.length || (a.nodes[0] < b.nodes[0] ? -1 : a.nodes[0] > b.nodes[0] ? 1 : 0));
  return paths.slice(0, max);
}
