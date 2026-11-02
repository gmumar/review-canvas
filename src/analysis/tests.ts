import type { Config } from '../config/config.ts';
import { matchGlob } from '../config/glob.ts';
import type { CommitGraph } from '../graph/load.ts';
import type { GraphSymbol } from '../graph/types.ts';

export function isTestPath(path: string, cfg: Config): boolean {
  return cfg.tests.paths.some((g) => matchGlob(path, g));
}

export function isTestSymbol(s: GraphSymbol, cfg: Config): boolean {
  if (isTestPath(s.path, cfg)) return true;
  const res = cfg.tests.names.map((n) => new RegExp(n));
  return s.qualifiedName.split('.').some((seg) => res.some((re) => re.test(seg)));
}

export interface TestEvidence { units: string[]; testedBy: Map<string, string[]> } // target -> test unit ids, sorted, max 20

const MAX_UNITS_PER_TARGET = 20;

/** Static reach from each test unit over calls/references. Every link is `likely`; no code is run. */
export function testEvidence(g: CommitGraph, cfg: Config, maxDepth = 8): TestEvidence {
  const unitSet = new Set<string>();
  for (const f of g.files) if (isTestPath(f.path, cfg)) unitSet.add(`file:${f.path}`);
  for (const s of g.symbols.values()) {
    if ((s.kind === 'function' || s.kind === 'method') && isTestSymbol(s, cfg)) unitSet.add(s.id);
  }
  const units = [...unitSet].sort();

  const reached = new Map<string, string[]>();
  for (const unit of units) {
    const seen = new Set<string>([unit]);
    let frontier = [unit];
    for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const e of g.out.get(id) ?? []) {
          if ((e.kind !== 'calls' && e.kind !== 'references') || seen.has(e.dst) || unitSet.has(e.dst)) continue;
          seen.add(e.dst);
          next.push(e.dst);
          const list = reached.get(e.dst);
          if (list) list.push(unit);
          else reached.set(e.dst, [unit]);
        }
      }
      frontier = next;
    }
  }
  const testedBy = new Map<string, string[]>();
  for (const [target, list] of reached) testedBy.set(target, list.sort().slice(0, MAX_UNITS_PER_TARGET));
  return { units, testedBy };
}
