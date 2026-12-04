import type { ReviewSession } from './session.ts';
import { sessionGapKeys } from './session.ts';

export interface Pending {
  descriptions: string[];
  gaps: string[];
  questions: { id: number; target: string; text: string }[];
  unlinked: string[];
  groups: string[];
  steps: string[];
  truncated: boolean;
}

/** `review`: changed and neighbour symbols. `all`: every symbol in head. */
export type DescriptionScope = 'review' | 'all';

/** Areas, then the scope's symbols with their files; sorted and deduped. */
export function descriptionScope(s: ReviewSession, scope: DescriptionScope = 'review'): string[] {
  const { analysis, head } = s;
  const ids = new Set<string>(analysis.areas.map(a => a.id));
  const symbols = scope === 'all' ? head.symbols.keys() : [...analysis.changed, ...Object.keys(analysis.neighbours)];
  for (const id of symbols) {
    const sym = head.symbols.get(id);
    if (!sym) continue;
    ids.add(id);
    ids.add(`file:${sym.path}`);
  }
  return [...ids].sort();
}

export function listPending(s: ReviewSession, limit = 50, scope: DescriptionScope = 'review'): Pending {
  let truncated = false;
  const cap = <T>(xs: T[]): T[] => {
    if (xs.length > limit) truncated = true;
    return xs.slice(0, limit);
  };

  const descriptions = descriptionScope(s, scope).filter((t) => {
    const d = s.describe(t);
    return d === null || d.stale;
  });
  const linked = new Set(s.annotations.list({ kind: 'gap-link' }).filter(a => a.status !== 'rejected').map(a => a.target));
  const gaps = [...new Set(sessionGapKeys(s))].filter(k => !linked.has(k));
  const questions = s.annotations.questions().filter(q => q.answer === null).map(q => ({ id: q.id, target: q.target, text: q.text }));
  const unlinked = s.specView()?.notInSpec ?? [];
  const groups = s.groupsView().filter(g => g.class !== 'cosmetic' && g.title === null).map(g => g.key);
  const steps = s.stepsView().filter(st => st.title === null).map(st => st.key);

  return {
    descriptions: cap(descriptions), gaps: cap(gaps), questions: cap(questions),
    unlinked: cap(unlinked), groups: cap(groups), steps: cap(steps), truncated,
  };
}
