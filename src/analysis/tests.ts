import type { Config } from '../config/config.ts';
import { matchGlob } from '../config/glob.ts';
import type { CommitGraph } from '../graph/load.ts';
import type { GraphSymbol } from '../graph/types.ts';

export function isTestPath(path: string, cfg: Config): boolean {
  return cfg.tests.paths.some((g) => matchGlob(path, g));
}

const compiled = new WeakMap<readonly string[], RegExp[]>();
/** The `tests.names` patterns, compiled once per config list (not once per symbol). */
function nameRegexes(names: readonly string[]): RegExp[] {
  let res = compiled.get(names);
  if (!res) { res = names.map((n) => new RegExp(n)); compiled.set(names, res); }
  return res;
}

export function isTestSymbol(s: GraphSymbol, cfg: Config): boolean {
  if (isTestPath(s.path, cfg)) return true;
  const res = nameRegexes(cfg.tests.names);
  return s.qualifiedName.split('.').some((seg) => res.some((re) => re.test(seg)));
}

export interface TestEvidence { units: string[]; testedBy: Map<string, string[]> } // target -> test unit ids, sorted, max 20

const MAX_UNITS_PER_TARGET = 20;

function testUnits(g: CommitGraph, cfg: Config): { units: string[]; unitSet: Set<string> } {
  const unitSet = new Set<string>();
  for (const f of g.files) if (isTestPath(f.path, cfg)) unitSet.add(`file:${f.path}`);
  for (const s of g.symbols.values()) {
    if ((s.kind === 'function' || s.kind === 'method') && isTestSymbol(s, cfg)) unitSet.add(s.id);
  }
  return { units: [...unitSet].sort(), unitSet };
}

/**
 * Static reach from test units over calls/references. Every link is `likely`; no code is run.
 * With `targets`, only those ids are answered, by a backward walk over `in` edges that stops at test
 * units, so the cost follows the targets rather than the repository.
 */
export function testEvidence(g: CommitGraph, cfg: Config, maxDepth = 8, targets?: Iterable<string>): TestEvidence {
  const { units, unitSet } = testUnits(g, cfg);
  const testedBy = new Map<string, string[]>();
  const finish = (target: string, found: Iterable<string>): void => {
    const list = [...found].sort().slice(0, MAX_UNITS_PER_TARGET);
    if (list.length > 0) testedBy.set(target, list);
  };

  if (targets) {
    for (const target of new Set(targets)) {
      if (unitSet.has(target)) continue;
      const seen = new Set<string>([target]);
      const found = new Set<string>();
      let frontier = [target];
      for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
        const next: string[] = [];
        for (const id of frontier) {
          for (const e of g.in.get(id) ?? []) {
            if ((e.kind !== 'calls' && e.kind !== 'references') || seen.has(e.src)) continue;
            seen.add(e.src);
            if (unitSet.has(e.src)) found.add(e.src); // a unit ends the walk: tests reaching it count once
            else next.push(e.src);
          }
        }
        frontier = next;
      }
      finish(target, found);
    }
    return { units, testedBy };
  }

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
  for (const [target, list] of reached) finish(target, list);
  return { units, testedBy };
}
