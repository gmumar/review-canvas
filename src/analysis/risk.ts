import type { Config } from '../config/config.ts';
import { matchGlob } from '../config/glob.ts';
import type { SymbolChange } from '../diff/symbols.ts';
import type { CommitGraph } from '../graph/load.ts';
import { isTestPath, isTestSymbol, type TestEvidence } from './tests.ts';

/** `detail` is the short, human label a card shows: what kind of risk, a middle dot, then the specific. */
export interface RiskSignal { kind: 'size' | 'callers' | 'sensitive-path' | 'untested'; detail: string }

const SKIPPED = new Set<SymbolChange['kind']>(['removed', 'format-only', 'comment-only']);

export function riskSignals(g: CommitGraph, changes: SymbolChange[], ev: TestEvidence, cfg: Config): Map<string, RiskSignal[]> {
  const result = new Map<string, RiskSignal[]>();
  for (const c of changes) {
    if (SKIPPED.has(c.kind)) continue;
    const signals: RiskSignal[] = [];
    const lines = c.endLine - c.startLine + 1;
    if (lines > cfg.risk.maxLines) signals.push({ kind: 'size', detail: `Large change · ${lines} lines` });
    const callers = (g.in.get(c.id) ?? []).filter((e) => e.kind === 'calls').length;
    if (callers >= cfg.risk.minCallers) signals.push({ kind: 'callers', detail: `Widely used · ${callers} callers` });
    const glob = cfg.sensitivePaths.find((p) => matchGlob(c.path, p));
    if (glob) signals.push({ kind: 'sensitive-path', detail: `Sensitive path · ${glob}` });
    const sym = g.symbols.get(c.id);
    if (sym && (sym.kind === 'function' || sym.kind === 'method') && !isTestPath(sym.path, cfg) && !isTestSymbol(sym, cfg) && !ev.testedBy.has(c.id)) {
      signals.push({ kind: 'untested', detail: 'Untested · no test reaches this' });
    }
    if (signals.length > 0) result.set(c.id, signals);
  }
  return result;
}
