import type { TreeLink } from '../api.ts';

/** Names shown add up to about three lines of a 180 px label; the rest count towards "+N". */
const BUDGET = 80;
const MAX_NAME = 80;

/** The verb for a link: only calls, only imports, or "uses" for anything else. */
export function linkVerb(kinds: TreeLink['kinds']): 'calls' | 'imports' | 'uses' {
  if (kinds.calls > 0 && kinds.references === 0 && kinds.imports === 0) return 'calls';
  if (kinds.imports > 0 && kinds.calls === 0 && kinds.references === 0) return 'imports';
  return 'uses';
}

/** "uses GraphDiscrepancyDetector, load_nodes_from_file +3": the verb, the names that fit, and how many links are left. */
export function linkLabel(l: Pick<TreeLink, 'kinds' | 'names' | 'count'>): string {
  const shown: string[] = [];
  let used = 0;
  for (const raw of l.names) {
    const name = raw.length > MAX_NAME ? `${raw.slice(0, MAX_NAME - 1)}…` : raw;
    if (shown.length > 0 && (shown.length >= 2 || used + name.length > BUDGET)) break;
    shown.push(name); used += name.length + 2;
  }
  const more = l.count - shown.length;
  return [linkVerb(l.kinds), shown.join(', '), more > 0 ? `+${more}` : ''].filter((s) => s !== '').join(' ');
}

/** The hover text: the verb and every name the server sent, with the count when more links exist than names. */
export function linkTitle(l: Pick<TreeLink, 'kinds' | 'names' | 'count' | 'trust'>): string {
  const extra = l.count - l.names.length;
  const head = `${linkVerb(l.kinds)} ${l.names.join(', ')}${extra > 0 ? ` and ${extra} more` : ''}`;
  return l.trust === 'certain' ? head : `${head} (${l.trust === 'ai' ? 'inferred by AI' : 'likely'})`;
}
